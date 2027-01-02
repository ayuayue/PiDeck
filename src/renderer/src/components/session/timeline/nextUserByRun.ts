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
