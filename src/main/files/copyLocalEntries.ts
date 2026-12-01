import { constants } from "node:fs";
import { cp, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

type LocalCopyEntry = { source: string; destination: string };

function hasErrorCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

async function assertDestinationAbsent(path: string): Promise<void> {
	try {
		await lstat(path);
	} catch (error) {
		if (hasErrorCode(error, "ENOENT")) return;
		throw error;
	}
	throw new Error("PROJECT_FILE_COPY_DESTINATION_EXISTS");
}

/** Probe name equivalence with exclusive creates beside the final destinations. */
async function assertDistinctDestinationNames(parent: string, names: ReadonlySet<string>): Promise<void> {
	// Use the destination filesystem's name rules (including Unicode equivalence), while keeping final paths untouched.
	const probeDir = await mkdtemp(join(parent, ".pideck-copy-"));
	try {
		for (const name of names) await writeFile(join(probeDir, name), "", { flag: "wx" });
	} catch (error) {
		if (hasErrorCode(error, "EEXIST")) throw new Error("PROJECT_FILE_COPY_DESTINATION_EXISTS", { cause: error });
		throw error;
	} finally {
		await rm(probeDir, { recursive: true, force: true });
	}
}

/** Check existing destinations and batch collisions before copying anything. */
async function assertBatchDestinationsAbsent(entries: readonly LocalCopyEntry[]): Promise<void> {
	const namesByParent = new Map<string, Set<string>>();
	for (const { destination } of entries) {
		const parent = dirname(destination);
		const name = basename(destination);
		let names = namesByParent.get(parent);
		if (!names) {
			names = new Set();
			namesByParent.set(parent, names);
		}
		if (names.has(name)) throw new Error("PROJECT_FILE_COPY_DESTINATION_EXISTS");
		names.add(name);
		await assertDestinationAbsent(destination);
	}
	for (const [parent, names] of namesByParent) {
		if (names.size > 1) await assertDistinctDestinationNames(parent, names);
	}
}

/** Copy local entries without replacing existing destinations. */
export async function copyLocalEntries(entries: readonly LocalCopyEntry[]): Promise<void> {
	await assertBatchDestinationsAbsent(entries);

	for (const { source, destination } of entries) {
		try {
			await cp(source, destination, {
				recursive: true,
				force: false,
				errorOnExist: true,
				mode: constants.COPYFILE_EXCL,
				filter: async (_source, target) => {
					await assertDestinationAbsent(target);
					return true;
				},
			});
		} catch (error) {
			if (hasErrorCode(error, "EEXIST") || hasErrorCode(error, "ERR_FS_CP_EEXIST")) throw new Error("PROJECT_FILE_COPY_DESTINATION_EXISTS", { cause: error });
			throw error;
		}
	}
}
