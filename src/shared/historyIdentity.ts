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
	let before: Map<string, string> | undefined;
	for (const row of incoming) {
		const id = key(row);
		if (existing.has(id)) {
			// A page may fill several holes in the live window. Only interior
			// rows need an anchor; the prefix and suffix keep their existing policies.
			if (seam >= 0 && seam < messages.length) {
				before ??= new Map();
				for (let i = seam; i < messages.length; i++) before.set(key(messages[i]), id);
			}
			seam = messages.length;
			continue;
		}
		if (added.has(id)) continue;
		added.add(id);
		messages.push(row);
	}
	return { messages, before, joined: seam >= 0, trailingCount: seam < 0 ? 0 : messages.length - seam };
}

/** A tool request or an interrupted stream does not prove normal completion. */
export function endsAnswer(reason: unknown) {
	return reason === "stop";
}

/** Keep the resident payload at an overlap, with any disk suffix after it. */
export function joinHistory<T>(history: { messages: T[]; trailingCount?: number; before?: ReadonlyMap<string, string> }, resident: T[], key: (row: T) => string): T[] {
	const { messages, trailingCount: n } = history;
	if (!messages.length) return resident;
	if (history.before?.size) {
		const positions = new Map<string, number>();
		resident.forEach((row, i) => {
			if (!positions.has(key(row))) positions.set(key(row), i);
		});
		const output: T[] = [];
		let cursor = 0;
		const end = messages.length - (n ?? 0);
		for (let i = 0; i < end; i++) {
			const anchor = history.before.get(key(messages[i]));
			const at = anchor === undefined ? undefined : positions.get(anchor);
			if (at !== undefined) while (cursor < at) output.push(resident[cursor++]);
			output.push(messages[i]);
		}
		return output.concat(resident.slice(cursor), messages.slice(end));
	}
	return n ? [...messages.slice(0, -n), ...resident, ...messages.slice(-n)] : [...messages, ...resident];
}
