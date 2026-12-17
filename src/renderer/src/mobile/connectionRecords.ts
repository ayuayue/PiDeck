export type SavedConnection = {
	origin: string;
	label: string;
	lastUsedAt: number;
};

export const MAX_SAVED_CONNECTIONS = 12;

function cleanLabel(value: unknown, origin: string): string {
	const label = typeof value === "string" ? value.trim() : "";
	if (label) return label.slice(0, 80);
	try {
		return new URL(origin).hostname;
	} catch {
		return origin;
	}
}

export function parseConnections(raw: string | null): SavedConnection[] {
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const seen = new Set<string>();
	const records: SavedConnection[] = [];
	for (const row of parsed) {
		if (!row || typeof row !== "object") continue;
		const origin = "origin" in row && typeof row.origin === "string" ? row.origin : "";
		const lastUsedAt = "lastUsedAt" in row && typeof row.lastUsedAt === "number" && Number.isFinite(row.lastUsedAt) ? row.lastUsedAt : 0;
		if (!origin || seen.has(origin)) continue;
		seen.add(origin);
		records.push({ origin, label: cleanLabel("label" in row ? row.label : "", origin), lastUsedAt });
	}
	return records.sort((left, right) => right.lastUsedAt - left.lastUsedAt).slice(0, MAX_SAVED_CONNECTIONS);
}

export function upsertConnection(records: SavedConnection[], next: SavedConnection): SavedConnection[] {
	return [{ ...next, label: cleanLabel(next.label, next.origin) }, ...records.filter((row) => row.origin !== next.origin)].sort((left, right) => right.lastUsedAt - left.lastUsedAt).slice(0, MAX_SAVED_CONNECTIONS);
}

export function serializeConnections(records: SavedConnection[]): string {
	return JSON.stringify(parseConnections(JSON.stringify(records)));
}
