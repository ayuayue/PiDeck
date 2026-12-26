import type { ChatMessage, ImageContent, RewindCheckpointSummary, SessionRuntimeTarget } from "../../../shared/types";
import { t } from "../i18n";
import type { NoticeKind } from "./notice";
import { resolveUserForkAnchorId } from "./assistantTurnFork";

/**
 * 用户栏「撤销」纯编排（方案 A+，依赖注入便于 node:test 测行为与顺序）。
 *
 * 语义与反重力「仅回退对话 / 同时回滚文件」对齐：
 * - 对话回退：走 pi 原生 `navigateTree`（主进程内部扩展命令 + get_entries leafId 核验），
 *   在【当前同一个会话文件】里原地拨回 leaf —— 不新建分支文件、不换 sessionId、侧栏不多条目。
 * - 用户勾选「同时回滚代码」时：【先回滚代码文件、成功后再回退对话】（顺序写死）：
 *   - 文件回滚失败 → 直接中止，对话一根毫毛不动，不谎报成功；
 *   - 文件成功但对话失败 → 明确提示「代码已回滚，对话未完成」，不掩盖部分状态；
 *   - 勾选但无可用检查点 → 仍回退对话，并明确 toast 告知「代码文件未改动」。
 * - 成功后把原话（含引用 XML 与图片）交给 `fillComposer` 回填【当前会话】输入框。
 */
export interface UserTurnUndoDeps {
	sessionId: string;
	isLive: () => boolean;
	getLiveTarget: () => SessionRuntimeTarget | undefined;
	activateRuntime: (sessionId: string) => Promise<SessionRuntimeTarget>;
	listCheckpoints: (target: SessionRuntimeTarget) => Promise<RewindCheckpointSummary[]>;
	pickFileCheckpoint: (checkpoints: readonly RewindCheckpointSummary[], messageTimestamp: number) => RewindCheckpointSummary | undefined;
	restoreFiles: (target: SessionRuntimeTarget, checkpointId: string) => Promise<unknown>;
	treeRewind: (target: SessionRuntimeTarget, entryId: string) => Promise<{ cancelled?: boolean }>;
	getForkMessages: (target: SessionRuntimeTarget) => Promise<Array<{ entryId: string; text: string }>>;
	fillComposer: (text: string, images?: ImageContent[]) => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	setOverlay: (kind: "activating" | "reloading" | null) => void;
	formatError: (error: unknown) => string;
}

export type UserTurnUndoOutcome = { ok: true; revertedFiles: boolean } | { ok: false; filesRestored: boolean; reason: "not-activated" | "missing-entry" | "file-failed" | "conv-failed" };

export async function runUserTurnUndo(deps: UserTurnUndoDeps, input: { message: ChatMessage; revertFiles: boolean }): Promise<UserTurnUndoOutcome> {
	deps.setOverlay("reloading");
	try {
		let target = deps.isLive() ? deps.getLiveTarget() : undefined;
		if (!target) {
			deps.setOverlay("activating");
			try {
				target = await deps.activateRuntime(deps.sessionId);
			} catch (error) {
				deps.showToast(t("app.treeUndoFailed", { error: deps.formatError(error) }), 5000, "error");
				return { ok: false, filesRestored: false, reason: "not-activated" };
			}
		}
		deps.setOverlay("reloading");

		let entryId: string | undefined;
		try {
			entryId = await resolveUserForkAnchorId(input.message, target, deps.getForkMessages);
		} catch {
			entryId = undefined;
		}
		if (!entryId) {
			deps.showToast(t("app.forkMissingEntryId"), 4000, "warning");
			return { ok: false, filesRestored: false, reason: "missing-entry" };
		}

		let filesRestored = false;
		let missingCheckpoint = false;
		if (input.revertFiles) {
			let checkpoint: RewindCheckpointSummary | undefined;
			try {
				const list = await deps.listCheckpoints(target);
				checkpoint = deps.pickFileCheckpoint(list, input.message.timestamp);
			} catch {
				checkpoint = undefined;
			}
			if (checkpoint) {
				try {
					await deps.restoreFiles(target, checkpoint.id);
					filesRestored = true;
				} catch (error) {
					// 先回文件失败直接中止：对话绝不动，杜绝「对话没了文件还在」的不对称。
					deps.showToast(t("app.treeUndoFileFailed", { error: deps.formatError(error) }), 5000, "error");
					return { ok: false, filesRestored: false, reason: "file-failed" };
				}
			} else {
				missingCheckpoint = true;
			}
		}

		try {
			const result = await deps.treeRewind(target, entryId);
			if (result?.cancelled === true) throw new Error(t("app.forkCancelled"));
		} catch (error) {
			deps.showToast(filesRestored ? t("app.treeUndoFilesOnlyDone", { error: deps.formatError(error) }) : t("app.treeUndoFailed", { error: deps.formatError(error) }), 5500, filesRestored ? "warning" : "error");
			return { ok: false, filesRestored, reason: "conv-failed" };
		}

		deps.fillComposer(input.message.text, input.message.images);
		deps.showToast(missingCheckpoint ? t("app.treeUndoDoneNoCheckpoint") : t("app.treeUndoDone"), 3500);
		return { ok: true, revertedFiles: filesRestored };
	} finally {
		deps.setOverlay(null);
	}
}

/**
 * 用户栏「重发」（原地版）：与「撤销」共用同一条原地回退链路，区别只在退到这句之前后
 * 自动把原话投递出去（走标准 `submitPromptSnapshot`，不填输入框、不换 sessionId、不新建文件）。
 * 投递失败时底层 `submitPrompt` 已弹具体原因（模型/压缩/网络），这里不重复刷屏。
 */
export interface InPlaceResendDeps {
	sessionId: string;
	isLive: () => boolean;
	getLiveTarget: () => SessionRuntimeTarget | undefined;
	activateRuntime: (sessionId: string) => Promise<SessionRuntimeTarget>;
	treeRewind: (target: SessionRuntimeTarget, entryId: string) => Promise<{ cancelled?: boolean }>;
	getForkMessages: (target: SessionRuntimeTarget) => Promise<Array<{ entryId: string; text: string }>>;
	submitPrompt: (text: string, images?: ImageContent[]) => Promise<boolean | "unknown">;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	setOverlay: (kind: "activating" | "resending" | null) => void;
	formatError: (error: unknown) => string;
}

export async function runInPlaceResend(deps: InPlaceResendDeps, message: ChatMessage): Promise<boolean> {
	deps.setOverlay("resending");
	try {
		let target = deps.isLive() ? deps.getLiveTarget() : undefined;
		if (!target) {
			deps.setOverlay("activating");
			target = await deps.activateRuntime(deps.sessionId);
		}
		deps.setOverlay("resending");
		const entryId = await resolveUserForkAnchorId(message, target, deps.getForkMessages);
		if (!entryId) {
			deps.showToast(t("app.forkMissingEntryId"), 4000, "warning");
			return false;
		}
		const rewound = await deps.treeRewind(target, entryId);
		if (rewound?.cancelled) {
			deps.showToast(t("app.forkCancelled"), 3500);
			return false;
		}
		const delivered = await deps.submitPrompt(message.text, message.images);
		// 确定失败给一句轻 warning（底层已弹具体原因）；unknown 不重复弹。均不自动重试。
		if (delivered === false) deps.showToast(t("app.resendNotDelivered"), 4000, "warning");
		return true;
	} catch (error) {
		deps.showToast(`${t("message.resendFailed")}: ${deps.formatError(error)}`, 5000, "error");
		return false;
	} finally {
		deps.setOverlay(null);
	}
}
