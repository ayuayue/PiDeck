/**
 * 一次有界文件读取包含目标条目并替换旧阅读窗口。
 * 通过 revision 和调用方的实时所有权检查拒绝过期响应；拒绝后不得清空历史并向新缓存代数重试。
 */
import type { Dispatch, SetStateAction } from "react";
import type { SessionMessagePage } from "../../../../../shared/types";
import { JUMP_PAGE_TURN_SIZE } from "./historyPagePolicy";
import { planJumpPageRequest } from "./jumpWindowPolicy";
import type { TaggedTimelineJumpRequest } from "../../../hooks/session/timeline/useTimelineJumpNavigation";

/** 文件条目 id 与投影消息 id 属于不同身份空间。 */
export function jumpEntryIdOf(id: string): string {
	const marker = "-history-";
	const at = id.indexOf(marker);
	return at >= 0 ? id.slice(at + marker.length) : id;
}
export interface JumpPageFetchPorts {
	sessionId: string | undefined;
	revision: number | undefined;
	isRequestCurrent: (request: TaggedTimelineJumpRequest) => boolean;
	readRecordMessagePage: (sessionId: string, before?: number, pageSize?: number, options?: { beforeEntryId?: string; includeBeforeEntry?: boolean; afterEntryId?: string; beforeRank?: number; beforeTurnRank?: number }) => Promise<SessionMessagePage>;
	prependHistoryPage: (input: { sessionId: string; expectedRevision: number; before?: number | null; page: SessionMessagePage; replace?: boolean }) => boolean;
	setPendingJump: Dispatch<SetStateAction<TaggedTimelineJumpRequest | undefined>>;
	/** 取页失败要能在界面上看见并重试；静默吞掉就等于「点了没反应」。 */
	onFetchError?: (message: string) => void;
}
/** 精确条目读取持有请求期间返回 true，包含 effect 重跑。 */
export function useJumpPageFetch(ports: JumpPageFetchPorts) {
	return (pendingJump: TaggedTimelineJumpRequest, currentOwnerKey: string, targetInLoadedData: boolean): boolean => {
		const { sessionId, revision, readRecordMessagePage, prependHistoryPage, setPendingJump, isRequestCurrent, onFetchError } = ports;
		if (!sessionId || currentOwnerKey !== pendingJump.ownerKey) return false;
		// 请求发出后仍未完成；并发补页会改变 revision，
		// 导致精确条目响应被拒，使阅读位置偏到无关轮次。
		if (pendingJump.value.pageFetching) return true;
		if (pendingJump.value.pageFetched || targetInLoadedData) return false;
		const jumpRank = pendingJump.value.jumpRank;
		const plan =
			jumpRank === undefined
				? planJumpPageRequest({
						entryId: jumpEntryIdOf(pendingJump.value.messageId),
						pageFetched: false,
						pageAttempts: pendingJump.value.pageAttempts ?? 0,
						expandAttempts: pendingJump.value.expandAttempts,
					})
				: { kind: "fetch-page" as const, beforeEntryId: jumpEntryIdOf(pendingJump.value.messageId) };
		if (plan.kind !== "fetch-page") return false;
		const request = {
			ownerKey: pendingJump.ownerKey,
			value: {
				...pendingJump.value,
				pageFetched: true,
				pageFetching: true,
				pageAttempts: (pendingJump.value.pageAttempts ?? 0) + 1,
				nonce: pendingJump.value.nonce + 1,
			},
		};
		setPendingJump(request);
		const pageRequest = { before: jumpRank === undefined ? undefined : jumpRank + 1, pageSize: JUMP_PAGE_TURN_SIZE, options: { beforeEntryId: plan.beforeEntryId, includeBeforeEntry: true, ...(jumpRank === undefined ? {} : { beforeTurnRank: jumpRank }) } };
		void readRecordMessagePage(sessionId, pageRequest.before, pageRequest.pageSize, pageRequest.options)
			.then((page) => {
				if (!isRequestCurrent(request)) return;
				const applied = prependHistoryPage({ sessionId, expectedRevision: revision ?? 0, before: undefined, page, replace: true });
				if (applied) return;
				setPendingJump((current) => (current === request ? { ...current, value: { ...current.value, pageFetched: false, pageFetching: false, nonce: current.value.nonce + 1 } } : current));
			})
			.catch((error: unknown) => {
				onFetchError?.(error instanceof Error ? error.message : String(error));
				setPendingJump((current) => (current === request ? { ...current, value: { ...current.value, pageFetched: false, pageFetching: false, nonce: current.value.nonce + 1 } } : current));
			})
			.finally(() => {
				setPendingJump((current) => (current === request ? { ...current, value: { ...current.value, pageFetching: false, nonce: current.value.nonce + 1 } } : current));
			});
		return true;
	};
}
