import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export type LocalFileTransferEntry = { source: string; destination: string };

export function hasErrorCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export async function assertDestinationAbsent(path: string, conflictCode: string): Promise<void> {
	try {
		await lstat(path);
	} catch (error) {
		if (hasErrorCode(error, "ENOENT")) return;
		throw error;
	}
	throw new Error(conflictCode);
}

/** Probe name equivalence with exclusive creates beside the final destinations. */
async function assertDistinctDestinationNames(parent: string, names: ReadonlySet<string>, conflictCode: string): Promise<void> {
	// Use the destination filesystem's name rules (including Unicode equivalence), while keeping final paths untouched.
	const probeDir = await mkdtemp(join(parent, ".pideck-names-"));
	try {
		for (const name of names) await writeFile(join(probeDir, name), "", { flag: "wx" });
	} catch (error) {
		if (hasErrorCode(error, "EEXIST")) throw new Error(conflictCode, { cause: error });
		throw error;
	} finally {
		await rm(probeDir, { recursive: true, force: true });
	}
}

/** Check existing destinations and batch collisions before changing any source. */
export async function assertBatchDestinationsAbsent(entries: readonly LocalFileTransferEntry[], conflictCode: string): Promise<void> {
	const namesByParent = new Map<string, Set<string>>();
	for (const { destination } of entries) {
		const parent = dirname(destination);
		const name = basename(destination);
		let names = namesByParent.get(parent);
		if (!names) {
			names = new Set();
			namesByParent.set(parent, names);
		}
		if (names.has(name)) throw new Error(conflictCode);
		names.add(name);
		await assertDestinationAbsent(destination, conflictCode);
	}
	for (const [parent, names] of namesByParent) {
		if (names.size > 1) await assertDistinctDestinationNames(parent, names, conflictCode);
	}
}
