/** A read-only insertion-ordered table. The caller transfers ownership of
 * both maps; only disjoint keys can extend a published generation. Compact
 * runs of equal weight, so neither reads nor snapshots retain a linear chain. */
type SnapshotTable<T> = Pick<ReadonlyMap<string, T>, "size" | "get" | "has"> & { values(): IterableIterator<T> };

class Runs<T> implements SnapshotTable<T> {
	constructor(
		readonly parts: readonly ReadonlyMap<string, T>[],
		readonly size: number,
	) {}
	get(key: string) {
		for (const part of this.parts) if (part.has(key)) return part.get(key);
		return undefined;
	}
	has(key: string) {
		return this.parts.some((part) => part.has(key));
	}
	*values() {
		for (const part of this.parts) yield* part.values();
	}
}

export function appendSnapshot<T>(base: ReadonlyMap<string, T> | Runs<T>, delta: ReadonlyMap<string, T>): ReadonlyMap<string, T> | Runs<T> {
	if (!delta.size) return base;
	const parts = base instanceof Runs ? [...base.parts] : [base];
	// The cold index remains a separate immutable run even if it is tiny.
	let last = delta;
	while (parts.length > 1 && (parts.at(-1)?.size ?? Infinity) <= last.size) {
		const merged = new Map(parts.pop());
		for (const [key, value] of last) merged.set(key, value);
		last = merged;
	}
	parts.push(last);
	return new Runs(parts, base.size + delta.size);
}

export type AppendTable<T> = ReadonlyMap<string, T> | Runs<T>;
