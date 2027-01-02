// An entry identifies a stored record. Neither a runtime ID nor a display
// alias is evidence of persistence.
export function storedEntryId(meta: unknown): string | undefined {
	const id = (meta as { entryId?: unknown } | undefined)?.entryId;
	return typeof id === "string" && id.length > 0 ? id : undefined;
}
export function entryIdOf(message: { meta?: unknown } | undefined) {
	return storedEntryId(message?.meta);
}
export function historyKey(id: string, meta: unknown): string {
	const entry = storedEntryId(meta);
	return entry ? "e:" + entry : "m:" + id;
}

// One user turn can contain consecutive inputs and tool/system records.
// Only an assistant response opens the next user boundary.
export function forEachTurnStart(rows: readonly { role?: string }[], visit: (index: number) => void) {
	let open = false;
	for (let i = 0; i < rows.length; i++) {
		const role = rows[i].role;
		if (role === "assistant") open = false;
		if (role !== "user" || open) continue;
		open = true;
		visit(i);
	}
}

// Preserve source order. Only a resident hit marks a seam; a duplicate
// inside the incoming page cannot prove that it touched the live window.
export function historyDifference<T>(incoming: readonly T[], resident: readonly T[], key: (row: T) => string) {
	const existing = new Set(resident.map(key));
	const added = new Set<string>();
	const messages: T[] = [];
	let seam = -1;
	for (const row of incoming) {
		const id = key(row);
		if (existing.has(id)) {
			seam = messages.length;
			continue;
		}
		if (added.has(id)) continue;
		added.add(id);
		messages.push(row);
	}
	return { messages, joined: seam >= 0, trailingCount: seam < 0 ? 0 : messages.length - seam };
}

/** A tool request or an interrupted stream does not prove normal completion. */
export function endsAnswer(reason: unknown) {
	return reason === "stop";
}

/** Keep the resident payload at an overlap, with any disk suffix after it. */
export function joinHistory<T>(history: { messages: T[]; trailingCount?: number }, resident: T[]): T[] {
	const { messages, trailingCount: n } = history;
	if (!messages.length) return resident;
	return n ? [...messages.slice(0, -n), ...resident, ...messages.slice(-n)] : [...messages, ...resident];
}
