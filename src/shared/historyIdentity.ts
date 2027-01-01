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
