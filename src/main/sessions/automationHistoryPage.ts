import { createHash } from "node:crypto";
import { firstAutomationCursor, isAutomationMessageId } from "../../shared/automationSessionEntries";
import type { SessionMessagePage } from "../../shared/types";
import type { SessionCatalog, SessionCatalogEntry } from "./SessionCatalog";
import { timelineEntryId, materializedTimelinePage, type MaterializedTimelinePageTarget } from "./materializedTimelinePage";
import { indexMaterializedTimelineProcesses } from "./materializedTimelineProcesses";

// A retained window can end entirely in legacy history. Reaching its
// last message must still allow scrolling back into the saved executions.
export async function continueIntoAutomation(catalog: Pick<SessionCatalog, "readAutomationTurns">, entry: SessionCatalogEntry, page: SessionMessagePage, options: MaterializedTimelinePageTarget | undefined, size?: number) {
	if (!entry.automationRun || !options || (!options.afterEntryId && !options.includeBeforeEntry) || options.entryOnly || page.anchorLost || page.unavailable || page.nextAfterEntryId) return page;
	const rows = await catalog.readAutomationTurns(entry.id);
	if (!rows.length || (!page.messages.length && !options.afterEntryId)) return page;
	const last = page.messages.at(-1);
	if (last) return { ...page, nextAfterEntryId: timelineEntryId(last) };
	const source = indexMaterializedTimelineProcesses(rows).messages;
	if (!source.length) return page;
	return { ...materializedTimelinePage(source, undefined, size, { beforeEntryId: timelineEntryId(source[0]), includeBeforeEntry: true }), indexVersion: page.indexVersion };
}

export function automationCursor(entry: SessionCatalogEntry, start: number) {
	const mixed = entry.backend === "dsh" ? entry.dshSessionId : entry.filePath;
	return mixed ? firstAutomationCursor + start : start || null;
}
type PageOrLegacy<T> = { page: SessionMessagePage } | { before?: number; options?: T };

/** The caller retains its native Pi/DSH reader and its error handling.
 * An explicit entry address takes precedence over a possibly stale numeric position. */
export async function automationHistoryPage<T extends MaterializedTimelinePageTarget>(catalog: Pick<SessionCatalog, "readAutomationTurns">, entry: SessionCatalogEntry, before: number | undefined, pageSize: number | undefined, options?: T, projectProcesses = false): Promise<PageOrLegacy<T>> {
	const mixed = automationCursor(entry, 0) !== null;
	const address = options?.afterEntryId ?? options?.beforeEntryId;
	if (mixed) {
		if (address && !isAutomationMessageId(address)) return { before: before !== undefined && before >= firstAutomationCursor ? undefined : before, options };
		if (!address && before !== undefined && before <= firstAutomationCursor) return before === firstAutomationCursor ? {} : { before, options };
	}
	const rows = await catalog.readAutomationTurns(entry.id);
	if (mixed && !address && rows.length === 0) return {};
	if (mixed && address && address === rows[0]?.id && !options?.includeBeforeEntry && !options?.entryOnly && !options?.afterEntryId) return {};
	const position = mixed && before !== undefined ? before - firstAutomationCursor : before;
	// Desktop exposes addressable process nodes. Web renders the raw rows.
	const source = projectProcesses && !options?.entryOnly ? indexMaterializedTimelineProcesses(rows).messages : rows;
	const page = materializedTimelinePage(source, position, pageSize, options);
	// Web retains pages across refreshes. Immutable runs can disappear or be
	// replaced without changing the total or the first row of the latest page.
	if (!projectProcesses && rows.length) {
		const hash = createHash("sha256");
		for (const row of rows) hash.update(row.id).update("\n");
		page.automationVersion = hash.digest("hex");
	}
	if (!mixed || options?.entryOnly || !page.messages.length) return { page };
	return { page: { ...page, nextBefore: automationCursor(entry, page.nextBefore ?? 0), nextBeforeEntryId: page.messages[0].id } };
}
