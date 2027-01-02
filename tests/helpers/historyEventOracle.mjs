// Independent Pi JSONL reference for ordinary text, thinking and tool-result
// history. Never import the production branch finder, paging index or row tree.
export function historyEventOracle(entries, leaf) {
	const byId = new Map();
	for (const entry of entries) {
		if (entry.type === "session") continue;
		if (!entry.id || byId.has(entry.id)) throw new Error("ambiguous source identity");
		byId.set(entry.id, entry);
	}
	const path = [];
	const seen = new Set();
	for (let id = leaf; id != null; ) {
		const entry = byId.get(id);
		if (!entry || seen.has(id)) throw new Error("broken source chain");
		seen.add(id);
		path.push(entry);
		id = entry.parentId;
	}
	const replacements = new Map();
	path.reverse();
	for (const entry of path) {
		if (entry.type !== "context_edit") continue;
		if (!seen.has(entry.targetId) || entry.replacement === undefined) throw new Error("invalid edit target");
		replacements.set(entry.targetId, entry.replacement);
	}
	const events = [];
	let turn;
	for (const entry of path) {
		if (entry.type !== "message" || replacements.get(entry.id) === null) continue;
		const { role, toolCallId } = entry.message;
		const content = replacements.get(entry.id)?.content ?? entry.message.content;
		if (role === "system") continue;
		if (!["assistant", "toolResult", "user"].includes(role)) throw new Error("unsupported source role");
		const blocks = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
		if (role !== "toolResult" && !blocks.some((b) => (b.type === "text" && b.text?.trim()) || (b.type === "thinking" && b.thinking?.trim()) || b.type === "image")) continue;
		if (role === "user") turn = entry.id;
		events.push({ id: entry.id, turn, role: role === "toolResult" ? "tool" : role, call: role === "toolResult" ? toolCallId : undefined });
	}
	return events;
}

// Page arrival order is transport state. Validate the assembled sequence after
// the requested source intervals are present, without sorting rows or deduping.
export function firstEventDifference(expected, actual) {
	const length = Math.max(expected.length, actual.length);
	for (let index = 0; index < length; index++) {
		const a = expected[index];
		const b = actual[index];
		if (!a || !b) return { index, field: "length" };
		for (const field of ["id", "role", "turn", "call"]) if (a[field] !== b[field]) return { index, field };
	}
	return null;
}
