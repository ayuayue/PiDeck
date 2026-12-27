import type { ChatMessage, ImageContent, SessionRuntimeTarget } from "../../../shared/types";
import { t } from "../i18n";
import type { NoticeKind } from "./notice";

/**
 * AI 回复左下角「独立分叉」的纯编排逻辑（技术路线 B，依赖注入便于 node:test）。
 *
 * 语义：包含本条 AI 回复分叉出一个**独立的新会话**并切换过去；原会话的进程、文件与运行状态完全不被触碰：
 * - 主进程起临时原生 `pi --mode rpc --fork <原文件>` 进程生成官方分支文件，非末轮在该新分支进程内退到下一条
 *   用户消息之前（位置落点 = 本条回复末尾），随后临时进程退出；
 * - 注册成新的独立 SessionRecord 并激活它自己的长期 runtime（不激活冷的原会话、不打断运行中的原会话）；
 * - 切到新会话（标准侧栏打开链路，原会话在后台保留运行），非末轮把下一轮原话（含图片）预填进新输入框、不自动发；
 *   末轮分叉后面没有下一轮原话，输入框留空。
 */
export interface AssistantTurnForkDeps {
	sessionId: string;
	projectId: string;
	forkIndependent: (args: { projectId: string; sourceSessionId: string; nextUser?: { entryId?: string; text: string } }) => Promise<{ targetSessionId: string }>;
	/** 按目标会话 sessionId 精准回填草稿/附件/引用 chip（不自动发送、不串其他分屏栏）。 */
	fillComposerForSession: (sessionId: string, text: string, images?: ImageContent[]) => void;
	openSession: (projectId: string, sessionId: string) => Promise<unknown>;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	setOverlayKind: (kind: "forking" | null) => void;
}

/** 解析 user 消息在会话文件里的 entryId（撤销/重发用）：meta.entryId → -history- 后缀 → get_fork_messages 文本倒序回退。 */
export async function resolveUserForkAnchorId(message: ChatMessage, target: SessionRuntimeTarget, getForkMessages: (target: SessionRuntimeTarget) => Promise<Array<{ entryId: string; text: string }>>): Promise<string | undefined> {
	const metaEntryId = message.meta?.entryId;
	if (typeof metaEntryId === "string" && metaEntryId) return metaEntryId;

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

/** 执行「从这条 AI 回复之后独立分叉」。失败清 overlay 且不切换会话。 */
export async function runForkAfterAssistant(deps: AssistantTurnForkDeps, nextUserMessage: ChatMessage | undefined): Promise<boolean> {
	deps.setOverlayKind("forking");
	try {
		const result = await deps.forkIndependent({
			projectId: deps.projectId,
			sourceSessionId: deps.sessionId,
			nextUser: nextUserMessage ? { entryId: typeof nextUserMessage.meta?.entryId === "string" ? nextUserMessage.meta.entryId : undefined, text: nextUserMessage.text } : undefined,
		});
		if (!result?.targetSessionId) throw new Error(t("app.forkEmptyTarget"));
		await deps.openSession(deps.projectId, result.targetSessionId);
		if (nextUserMessage) {
			deps.fillComposerForSession(result.targetSessionId, nextUserMessage.text, nextUserMessage.images);
			deps.showToast(t("app.forkFromReplyDoneWithDraft"), 3500);
		} else {
			deps.showToast(t("app.forkFromReplyDone"), 3500);
		}
		return true;
	} catch (error) {
		deps.showToast(t("app.forkFailed", { error: error instanceof Error ? error.message : String(error) }), 5000, "error");
		return false;
	} finally {
		deps.setOverlayKind(null);
	}
}
