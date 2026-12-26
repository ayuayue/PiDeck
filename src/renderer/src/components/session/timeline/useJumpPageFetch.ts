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
	readRecordMessagePage: (sessionId: string, before?: number, pageSize?: number, options?: { beforeEntryId?: string; includeBeforeEntry?: boolean; afterEntryId?: string; deferPlainToolBodies?: boolean }) => Promise<SessionMessagePage>;
	prependHistoryPage: (input: { sessionId: string; expectedRevision: number; before?: number | null; page: SessionMessagePage; replace?: boolean; targetEntryId?: string }) => boolean;
	setPendingJump: Dispatch<SetStateAction<TaggedTimelineJumpRequest | undefined>>;
}
export function firstPagePilotOptions(record?: { filePath?: string; backend?: string; locator?: { kind: string } }) {
	if (!record?.filePath || (record.backend && record.backend !== "pi") || record.locator?.kind === "ssh" || typeof location === "undefined") return undefined;
	return new URLSearchParams(location.search).get("storedHistoryPilot") !== "0" ? { deferPlainToolBodies: true } : undefined;
}

/** Only choose a source page. Geometry belongs to the flat viewport. */
export async function readPilotJumpPage({ sessionId, messageId, revision, isCurrent, readRecordMessagePage, prependHistoryPage }: Pick<JumpPageFetchPorts, "revision" | "readRecordMessagePage" | "prependHistoryPage"> & { sessionId: string; messageId: string; isCurrent: () => boolean }) {
	const entryId = jumpEntryIdOf(messageId);
	try {
		const page = await readRecordMessagePage(sessionId, undefined, JUMP_PAGE_TURN_SIZE, { beforeEntryId: entryId, includeBeforeEntry: true, deferPlainToolBodies: true });
		if (!isCurrent()) return "superseded";
		if (!page.messages.some((message) => message.meta?.entryId === entryId || message.id === messageId)) return "unavailable";
		return prependHistoryPage({ sessionId, expectedRevision: revision ?? 0, replace: true, page, targetEntryId: entryId }) ? "applied" : "superseded";
	} catch {
		return isCurrent() ? "unavailable" : "superseded";
	}
}

/** 精确条目读取持有请求期间返回 true，包含 effect 重跑。 */
export function useJumpPageFetch(ports: JumpPageFetchPorts) {
	return (pendingJump: TaggedTimelineJumpRequest, currentOwnerKey: string, targetInLoadedData: boolean): boolean => {
		const { sessionId, revision, readRecordMessagePage, prependHistoryPage, setPendingJump, isRequestCurrent } = ports;
		if (!sessionId || currentOwnerKey !== pendingJump.ownerKey) return false;
		// 请求发出后仍未完成；并发补页会改变 revision，
		// 导致精确条目响应被拒，使阅读位置偏到无关轮次。
		if (pendingJump.value.pageFetching) return true;
		if (pendingJump.value.pageFetched || targetInLoadedData) return false;
		const plan = planJumpPageRequest({ entryId: jumpEntryIdOf(pendingJump.value.messageId), pageFetched: false, expandAttempts: pendingJump.value.expandAttempts });
		if (plan.kind !== "fetch-page") return false;
		const request = { ownerKey: pendingJump.ownerKey, value: { ...pendingJump.value, pageFetched: true, pageFetching: true, nonce: pendingJump.value.nonce + 1 } };
		setPendingJump(request);
		void readRecordMessagePage(sessionId, undefined, JUMP_PAGE_TURN_SIZE, { beforeEntryId: plan.beforeEntryId, includeBeforeEntry: true })
			.then((page) => {
				if (!isRequestCurrent(request)) return;
				prependHistoryPage({ sessionId, expectedRevision: revision ?? 0, before: undefined, page, replace: true, targetEntryId: plan.beforeEntryId });
			})
			// 挂起跳转已有有界失败路径，此处不启动重试循环。
			.catch(() => {})
			.finally(() => {
				setPendingJump((current) => (current === request ? { ...current, value: { ...current.value, pageFetching: false, nonce: current.value.nonce + 1 } } : current));
			});
		return true;
	};
}
