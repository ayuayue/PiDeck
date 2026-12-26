import type { ChatMessage, ImageContent, SessionRuntimeTarget } from "../../../shared/types";
import { t } from "../i18n";
import type { NoticeKind } from "./notice";

/**
 * AI 回复左下角「分叉」的纯编排逻辑（依赖注入，零 React / DOM 依赖，可直接 node:test 测行为）。
 *
 * 语义：包含本条 AI 回复分叉出一个新会话并切换过去，原会话保留可见，新会话输入框留空。
 * 底层全部走 pi / DSH 已有 RPC 与主进程 `sessionForkCommands` 管线（不新增 IPC 通道）：
 * - 非最后一轮（后面有下一条用户消息）：`forkRuntimeSession(target, nextUserEntryId)`（不传 mutationFork，
 *   主进程走 `markForked: true`，新会话带 `(fork)` 后缀且新旧都在列表里）。
 *   pi `fork` 固定 position="before"，新分支 leaf = nextUser.parentId（本轮回复末尾），并把这条下一轮
 *   用户消息原文作为 `result.text` 返回 —— 分叉完成后把原文（含图片）回填【新会话】输入框，不自动发送。
 * - 最后一轮（后面没有下一条用户消息）：`cloneRuntime(target)`（pi `clone` = position:"at" 当前叶；
 *   DSH `clone` = 复制到最后一个完成的 turn）。后面没有下一轮原话，输入框保持留空。
 */
export interface AssistantTurnForkDeps {
	sessionId: string;
	projectId: string;
	/** 当前会话 runtime 是否 live（starting/idle/running）：live 直接复用 target，否则先 activateRuntime。 */
	isLive: () => boolean;
	getLiveTarget: () => SessionRuntimeTarget | undefined;
	activateRuntime: (sessionId: string) => Promise<{ agentId: string; runtimeGeneration: number }>;
	forkRuntimeSession: (target: SessionRuntimeTarget, entryId: string) => Promise<{ cancelled?: boolean; targetSessionId?: string; text?: string }>;
	cloneRuntime: (target: SessionRuntimeTarget) => Promise<{ cancelled?: boolean; targetSessionId?: string }>;
	/** 按目标会话 sessionId 精准回填草稿/附件/引用 chip（不自动发送、不串其他分屏栏）。 */
	fillComposerForSession: (sessionId: string, text: string, images?: ImageContent[]) => void;
	getForkMessages: (target: SessionRuntimeTarget) => Promise<Array<{ entryId: string; text: string }>>;
	openSession: (projectId: string, sessionId: string) => Promise<unknown>;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	/** 复用时间线历史遮罩（activating / forking / null 清除），点击后立即可见反馈。 */
	setOverlayKind: (kind: "activating" | "forking" | null) => void;
	translateError?: (raw: string) => string;
}

/** 解析 user 消息在会话文件里的 entryId：meta.entryId → -history- 后缀 → get_fork_messages 文本倒序回退。 */
export async function resolveUserForkAnchorId(message: ChatMessage, target: SessionRuntimeTarget, getForkMessages: AssistantTurnForkDeps["getForkMessages"]): Promise<string | undefined> {
	const metaEntryId = message.meta?.entryId;
	if (typeof metaEntryId === "string" && metaEntryId) return metaEntryId;

	// DSH：消息 id 形如 "dsh:<seq>"，seq 即 fork 锚点（session.fork 的 atSeq），不依赖文本匹配。
	const dshMatch = /^dsh:(\d+)$/.exec(message.id);
	if (dshMatch) return `seq:${dshMatch[1]}`;

	const marker = "-history-";
	const historyIndex = message.id.lastIndexOf(marker);
	if (historyIndex >= 0) {
		const fromId = message.id.slice(historyIndex + marker.length).trim();
		if (fromId && fromId !== String(message.meta?._piDeckMsgSeq ?? "") && !/^\d+$/.test(fromId)) return fromId;
	}

	const items = await getForkMessages(target);
	const targetText = message.text.trim();
	if (!targetText || !Array.isArray(items)) return undefined;
	for (let i = items.length - 1; i >= 0; i -= 1) {
		const item = items[i];
		if (item?.entryId && item.text?.trim() === targetText) return item.entryId;
	}
	return undefined;
}

/**
 * 执行「从这条 AI 回复之后分叉」。返回是否成功切换到了新分支会话。
 * 失败/取消一定清 overlay，不留全屏遮罩；失败不切换会话、不动当前分支。
 */
export async function runForkAfterAssistant(deps: AssistantTurnForkDeps, nextUserMessage: ChatMessage | undefined): Promise<boolean> {
	deps.setOverlayKind("forking");
	try {
		let target = deps.isLive() ? deps.getLiveTarget() : undefined;
		if (!target) {
			deps.setOverlayKind("activating");
			const activated = await deps.activateRuntime(deps.sessionId);
			target = { sessionId: deps.sessionId, agentId: activated.agentId, runtimeGeneration: activated.runtimeGeneration };
			deps.setOverlayKind("forking");
		}

		let result: { cancelled?: boolean; targetSessionId?: string; text?: string };
		if (nextUserMessage) {
			const entryId = await resolveUserForkAnchorId(nextUserMessage, target, deps.getForkMessages);
			if (!entryId) {
				deps.showToast(t("app.forkMissingEntryId"), 4000);
				return false;
			}
			// 只传 (target, entryId)：不传 mutationFork / branchMode，明确走「保留原会话的分支模式」。
			result = await deps.forkRuntimeSession(target, entryId);
		} else {
			result = await deps.cloneRuntime(target);
		}

		if (result.cancelled) {
			deps.showToast(t("app.forkCancelled"), 3500);
			return false;
		}
		if (!result.targetSessionId) {
			deps.showToast(t("app.forkFailed", { error: t("app.forkEmptyTarget") }), 4000, "error");
			return false;
		}
		await deps.openSession(deps.projectId, result.targetSessionId);
		// 非末轮分叉：pi fork 返回的 result.text 正是下一轮用户消息原文（空则兜底消息自身 text）。填入【新会话】输入框、不自动发。
		if (nextUserMessage) {
			const promptText = typeof result.text === "string" && result.text.length > 0 ? result.text : nextUserMessage.text;
			deps.fillComposerForSession(result.targetSessionId, promptText, nextUserMessage.images);
		}
		deps.showToast(nextUserMessage ? t("app.forkFromReplyDoneWithDraft") : t("app.forkFromReplyDone"), 3500);
		return true;
	} catch (error) {
		const raw = error instanceof Error ? error.message : String(error);
		const translated = deps.translateError ? deps.translateError(raw) : raw;
		deps.showToast(t("app.forkFailed", { error: translated }), 5000, "error");
		return false;
	} finally {
		deps.setOverlayKind(null);
	}
}
