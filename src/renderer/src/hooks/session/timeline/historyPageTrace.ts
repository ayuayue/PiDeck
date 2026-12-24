export interface HistoryPageCommitTrace {
	source: string;
	nextRevision: number;
	nextBefore?: number | null;
	nextBeforeEntryId?: string;
	nextAfterEntryId?: string;
	addedEntryKeys: string[];
	previousEntryKeys: string[];
	retainedEntryKeys: string[];
}

export interface HistoryPageTracePoint {
	traceId: number;
	phase: "requested" | "returned" | "committing" | "applied";
	at: number;
	direction: "older" | "newer";
	cursor: string | number;
	beforeOffset?: number;
	revision: number;
	ownerKey: string;
	commit?: HistoryPageCommitTrace;
}

let traceId = 0;

/** Opt-in renderer diagnostic. This reports logical history pages, not physical I/O. */
export function beginHistoryPageTrace(context: Omit<HistoryPageTracePoint, "traceId" | "phase" | "at" | "commit">) {
	const sink = (globalThis as typeof globalThis & { __pideckHistoryPageTrace?: (point: HistoryPageTracePoint) => void }).__pideckHistoryPageTrace;
	if (typeof sink !== "function") return;
	const id = ++traceId;
	const record = (phase: HistoryPageTracePoint["phase"], commit?: HistoryPageCommitTrace) => {
		try {
			sink({ ...context, traceId: id, phase, at: performance.now(), ...(commit && { commit }) });
		} catch {
			// A diagnostic consumer cannot interrupt the paging path.
		}
	};
	record("requested");
	return record;
}
