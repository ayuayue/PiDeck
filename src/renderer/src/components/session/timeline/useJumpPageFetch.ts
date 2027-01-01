/**
 * 一次有界文件读取包含目标条目并替换旧阅读窗口。
 * 通过 revision 和调用方的实时所有权检查拒绝过期响应；拒绝后不得清空历史并向新缓存代数重试。
 */
import type { SessionMessagePage } from "../../../../../shared/types";
import { sessionHistoryUnavailableState } from "../../../utils/sessionHistoryAvailability";
import { JUMP_PAGE_TURN_SIZE } from "./historyPagePolicy";

export interface JumpPageFetchPorts {
	revision: number | undefined;
	readVersions?: ReadonlySet<string>;
	deferPlainToolBodies?: boolean;
	readRecordMessagePage: (sessionId: string, before?: number, pageSize?: number, options?: { beforeEntryId?: string; includeBeforeEntry?: boolean; afterEntryId?: string; deferPlainToolBodies?: boolean }) => Promise<SessionMessagePage>;
	prependHistoryPage: (input: { sessionId: string; expectedRevision: number; readVersions?: ReadonlySet<string>; before?: number | null; page: SessionMessagePage; replace?: boolean; targetEntryId?: string }) => boolean;
}
export function firstPageHistoryOptions(record?: { filePath?: string; backend?: string; locator?: { kind: string } }) {
	if (!record?.filePath || (record.backend && record.backend !== "pi") || record.locator?.kind === "ssh" || typeof location === "undefined") return undefined;
	return { deferPlainToolBodies: true };
}

/** Only choose a source page. Geometry belongs to the flat viewport. */
export async function readTimelineJumpPage({
	sessionId,
	entryId,
	revision,
	readVersions,
	isCurrent,
	readRecordMessagePage,
	prependHistoryPage,
	deferPlainToolBodies,
}: Pick<JumpPageFetchPorts, "revision" | "readVersions" | "readRecordMessagePage" | "prependHistoryPage" | "deferPlainToolBodies"> & { sessionId: string; entryId: string; isCurrent: () => boolean }) {
	try {
		if (!isCurrent()) return "superseded";
		const page = await readRecordMessagePage(sessionId, undefined, JUMP_PAGE_TURN_SIZE, { beforeEntryId: entryId, includeBeforeEntry: true, ...(deferPlainToolBodies ? { deferPlainToolBodies: true } : {}) });
		if (!isCurrent()) return "superseded";
		if (sessionHistoryUnavailableState(page) || !page.messages.some((message) => message.meta?.entryId === entryId)) return "unavailable";
		return prependHistoryPage({ sessionId, expectedRevision: revision ?? 0, readVersions, replace: true, page, targetEntryId: entryId }) ? "applied" : "superseded";
	} catch (error) {
		if (!isCurrent()) return "superseded";
		return /(?:REMOTE|DSH)_TIMELINE_ADDRESS_WINDOW_LIMIT/.test(String(error)) ? "remote-limit" : "unavailable";
	}
}
