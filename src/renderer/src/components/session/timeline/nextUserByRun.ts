import type { ChatMessage } from "../../../../../shared/types";
import type { RenderMessage } from "../../app/AppUtils";

/**
 * 为每个 AI 回合 run 预先解析「它之后最近的一条用户消息」。
 *
 * 为什么用于 AI 回复下的「分叉」：pi 原生 `fork` RPC 只接受 user entryId，
 * 且固定 `position: "before"`（新分支 leaf = 该 user 的 `parentId`）。
 * 因此对「第 k 轮 AI 回复之后分叉」，用紧接着的第 k+1 条用户消息作为锚点，
 * 新分支恰好包含本轮回复、不含下一轮及之后的提问。
 * 缺少下一问既可能是末轮，也可能只到达了分页边界。
 *
 * 逆序一次扫描 O(N)，按 run id 索引（不用位置下标，滚动窗口扩展/收缩不影响引用稳定性）。
 */
export function buildNextUserMessageByRunId(runs: readonly RenderMessage[]): Map<string, ChatMessage> {
	const result = new Map<string, ChatMessage>();
	let nearestUserAfter: ChatMessage | undefined;
	for (let index = runs.length - 1; index >= 0; index -= 1) {
		const item = runs[index];
		if (item.kind === "agent-run") {
			if (nearestUserAfter) result.set(item.id, nearestUserAfter);
		} else if (item.kind === "message" && item.message.role === "user") {
			nearestUserAfter = item.message;
		}
	}
	return result;
}

/** 没有锚点的分叉会克隆整个会话。还有后页时，等下一问加载再开放该操作。 */
export function replyForkProps(next: ChatMessage | undefined, hasNewer: boolean, fork: ((nextUserMessage: ChatMessage | undefined) => void) | undefined) {
	return { onForkAssistantTurn: hasNewer && !next ? undefined : fork, forkNextUserMessage: next };
}

export interface CachedUserTailSource {
	readonly messages?: readonly ChatMessage[];
	readonly page?: { readonly nextAfterEntryId?: string };
	readonly history?: { readonly nextAfterEntryId?: string; readonly isolated?: boolean };
}

/**
 * 判断目标用户消息是否为全会话最后一条用户消息（供 fork 化编辑决定替换 `supersededBy` 还是保留原会话分支）。
 * 当磁盘分页或独立历史窗口之后仍有未加载的新页（`nextAfterEntryId` / `isolated`）时，当前窗口末条并非全会话末条，必须返回 false。
 */
export function isTailUserMessageInCacheEntry(entry: CachedUserTailSource | undefined, messageId: string): boolean {
	const messages = entry?.messages;
	if (!messages?.length) return false;
	if (entry?.page?.nextAfterEntryId || entry?.history?.nextAfterEntryId || entry?.history?.isolated) return false;
	const index = messages.findIndex((candidate) => candidate.id === messageId);
	if (index < 0) return false;
	return !messages.slice(index + 1).some((candidate) => candidate.role === "user");
}

/**
 * 解析当前窗口可暴露「尾部原地重发（treeRewind）」的用户消息身份。
 * 后面仍有未加载新页（`hasNewer`）时，当前窗口末条只是分页边界而非会话末轮，禁止暴露尾部重发入口。
 */
export function resolveTailUserActions(messages: readonly ChatMessage[], hasNewer: boolean): { lastUserMessageId: string | undefined; resendableMessageIds: Set<string> } {
	const resendableMessageIds = new Set<string>();
	if (hasNewer) return { lastUserMessageId: undefined, resendableMessageIds };
	let lastUserMessageId: string | undefined;
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const msg = messages[i];
		if (msg.role !== "user") continue;
		lastUserMessageId = msg.id;
		let hasAbortOrError = false;
		for (let j = i + 1; j < messages.length; j += 1) {
			const next = messages[j];
			if (next.role === "user") break;
			if (next.role === "error") {
				hasAbortOrError = true;
				break;
			}
			if (next.role === "system") {
				const meta = next.meta as Record<string, unknown> | undefined;
				if (meta?.i18nKey === "app.abortRequested") {
					hasAbortOrError = true;
					break;
				}
			}
			if (next.role === "assistant" && next.text?.trim()) {
				const am = next.meta as Record<string, unknown> | undefined;
				if (am?.done === true || am?.stopReason) break;
				continue;
			}
		}
		if (hasAbortOrError) resendableMessageIds.add(msg.id);
		break;
	}
	return { lastUserMessageId, resendableMessageIds };
}
