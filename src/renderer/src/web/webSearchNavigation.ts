// Manual reads validate the response; search rechecks the committed cursor.
export function olderCursorAdvanced(before: number, after: number | null | undefined) {
	return after === null || (typeof after === "number" && Number.isSafeInteger(after) && after >= 0 && after < before);
}
/** Only the newest search may reposition the viewport, even when its target was already loaded. */
export async function navigateWebSearch(options: {
	intent: { current: number };
	active: () => boolean;
	jump: () => boolean;
	cursor: () => number | null | undefined;
	load: (intent: number) => Promise<boolean>;
	failed: () => void;
	settled?: (result: "found" | "exhausted" | "limit") => void;
	frame: () => Promise<void>;
	limit: number;
}) {
	const intent = ++options.intent.current;
	const current = () => options.intent.current === intent && options.active();
	for (let page = 0; page <= options.limit && current(); page++) {
		if (options.jump()) {
			if (current()) options.settled?.("found");
			return;
		}
		const before = options.cursor();
		if (page === options.limit || before == null) {
			options.settled?.(before == null ? "exhausted" : "limit");
			return;
		}
		const advanced = await options.load(intent);
		if (!current()) return;
		const after = options.cursor();
		if (!advanced || !olderCursorAdvanced(before, after)) {
			options.failed();
			return;
		}
		await options.frame();
	}
}

/** Share the read, never the intent. The caller checks the owner before committing. */
export type OlderRead<T> = { sessionId: string; snapshot: object; before: number; result: Promise<T>; committed?: object };
export function shareOlderRead<T>(slot: { current: OlderRead<T> | undefined }, sessionId: string, snapshot: object, before: number, read: (id: string, before: number) => Promise<T>): OlderRead<T> {
	const pending = slot.current;
	if (pending?.sessionId === sessionId && pending.snapshot === snapshot && pending.before === before) return pending;
	const next = { sessionId, snapshot, before, result: read(sessionId, before) };
	slot.current = next;
	return next;
}
