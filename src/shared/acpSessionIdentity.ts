import type { SessionRecord } from "./types/session";

/** Original cwd is required for native resume, not a Pi transcript location. */
export type AcpSessionOrigin = { namespace: string; cwd: string };

/** Link copies, never merge histories or guess identity from titles/paths/times. */
export function linkAcpImportedCopies(records: SessionRecord[]): SessionRecord[] {
	const native = new Map<string, SessionRecord[]>();
	const imports = new Map<string, SessionRecord[]>();
	for (const record of records) {
		if (record.environment !== "native" || record.locator?.kind === "ssh") continue;
		if (record.backend === "acp" && record.acpSessionId && record.acpOrigin) {
			const key = JSON.stringify([record.acpOrigin.namespace, record.acpSessionId]);
			const group = native.get(key) ?? [];
			group.push(record);
			native.set(key, group);
		} else if ((!record.backend || record.backend === "pi") && record.filePath && record.acpImportedSessionId && (record.source === "codex" || record.source === "claude" || record.source === "codebuddy")) {
			const key = JSON.stringify([record.source, record.acpImportedSessionId]);
			const group = imports.get(key) ?? [];
			group.push(record);
			imports.set(key, group);
		}
	}
	const links = new Map<string, string[]>();
	for (const [key, originals] of native) {
		const copies = imports.get(key);
		if (!copies) continue;
		for (const original of originals) links.set(original.id, copies.map((copy) => copy.id).sort());
		for (const copy of copies) links.set(copy.id, originals.map((original) => original.id).sort());
	}
	return records.map((record) => {
		const linkedSessionIds = links.get(record.id);
		return linkedSessionIds || record.linkedSessionIds ? { ...record, linkedSessionIds } : record;
	});
}
