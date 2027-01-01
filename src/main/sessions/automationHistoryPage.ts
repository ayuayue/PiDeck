import { isAutomationMessageId } from "../../shared/automationSessionEntries";
import type { SessionMessagePage } from "../../shared/types";
import type { SessionCatalog, SessionCatalogEntry } from "./SessionCatalog";
import { materializedTimelinePage, type MaterializedTimelinePageTarget } from "./materializedTimelinePage";
import { indexMaterializedTimelineProcesses } from "./materializedTimelineProcesses";

// Only mixed histories need a separate cursor range. A JS array has at most
// 2^32 - 1 entries. Its zero cursor leads to the newest page of the older source.
const firstAutomationCursor = Number.MAX_SAFE_INTEGER - 0xffffffff;

type PageOrLegacy<T> = { page: SessionMessagePage } | { before?: number; options?: T };

/** The caller retains its native Pi/DSH reader and its error handling.
 * An explicit entry address takes precedence over a possibly stale numeric position. */
export async function automationHistoryPage<T extends MaterializedTimelinePageTarget>(catalog: Pick<SessionCatalog, "readAutomationTurns">, entry: SessionCatalogEntry, before: number | undefined, pageSize: number | undefined, options?: T, projectProcesses = false): Promise<PageOrLegacy<T>> {
	const mixed = Boolean(entry.backend === "dsh" ? entry.dshSessionId : entry.filePath);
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
	if (!mixed || options?.entryOnly || !page.messages.length) return { page };
	return { page: { ...page, nextBefore: firstAutomationCursor + (page.nextBefore ?? 0), nextBeforeEntryId: page.messages[0].id } };
}
