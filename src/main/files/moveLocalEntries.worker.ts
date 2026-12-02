import { parentPort, workerData } from "node:worker_threads";
import { cp, lstat, mkdtemp, readdir, readlink, rm, rmdir, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { assertBatchDestinationsAbsent, assertDestinationAbsent, hasErrorCode, type LocalFileTransferEntry } from "./localTransferDestinations.ts";
import { renameExclusive } from "./renameExclusive.ts";
import { windowsLinkType } from "./windowsLinkType.ts";

const conflictCode = "PROJECT_FILE_MOVE_DESTINATION_EXISTS";

/** Some case-insensitive filesystems report EEXIST for a spelling change of the same entry. */
async function isCaseOnlyRename(source: string, destination: string): Promise<boolean> {
	if (dirname(source) !== dirname(destination) || basename(source).normalize("NFC").toLowerCase() !== basename(destination).normalize("NFC").toLowerCase()) return false;
	const [from, to] = await Promise.all([lstat(source, { bigint: true }), lstat(destination, { bigint: true })]);
	if (!from.ino || from.dev !== to.dev || from.ino !== to.ino) return false;
	// Distinct hard links can share an inode; both spellings then appear in the directory.
	const names = await readdir(dirname(source));
	return names.includes(basename(source)) && !names.includes(basename(destination));
}

async function renameCaseOnly(source: string, destination: string): Promise<void> {
	const dir = await mkdtemp(join(dirname(source), ".pideck-move-"));
	const staged = join(dir, "entry");
	let keepForRecovery = false;
	try {
		renameExclusive(source, staged);
		try {
			renameExclusive(staged, destination);
		} catch (error) {
			try {
				renameExclusive(staged, source);
			} catch (cause) {
				keepForRecovery = true;
				throw Object.assign(new Error(`Could not restore the original from ${staged}`, { cause }), { code: "PROJECT_FILE_MOVE_RECOVERY_REQUIRED" });
			}
			throw error;
		}
	} finally {
		// If another writer occupied both names, keep the staged original for recovery.
		if (!keepForRecovery) await rmdir(dir);
	}
}

// fs.cp infers a Windows symlink's type at its new location. Relative targets may not exist in staging.
async function copyWindowsLinkOrIncludeEntry(source: string, staged: string): Promise<boolean> {
	if (!(await lstat(source)).isSymbolicLink()) return true;
	await symlink(await readlink(source), staged, windowsLinkType(source));
	return false;
}

async function moveAcrossDevices(source: string, destination: string): Promise<void> {
	await assertDestinationAbsent(destination, conflictCode);
	const dir = await mkdtemp(join(dirname(destination), ".pideck-move-"));
	const staged = join(dir, "entry");
	try {
		await cp(source, staged, {
			recursive: true,
			verbatimSymlinks: true,
			preserveTimestamps: true,
			filter: process.platform === "win32" ? copyWindowsLinkOrIncludeEntry : undefined,
		});
		// A target created during the copy wins. Never merge directories or remove the source on conflict.
		renameExclusive(staged, destination);
		await rm(source, { recursive: true });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function moveEntry({ source, destination }: LocalFileTransferEntry, single: boolean): Promise<void> {
	let caseOnly = false;
	if (single) {
		try {
			await assertDestinationAbsent(destination, conflictCode);
		} catch (error) {
			if (!(error instanceof Error) || error.message !== conflictCode || !(await isCaseOnlyRename(source, destination))) throw error;
			caseOnly = true;
		}
	}
	try {
		renameExclusive(source, destination);
	} catch (error) {
		if (hasErrorCode(error, "EXDEV")) await moveAcrossDevices(source, destination);
		else if (caseOnly && (hasErrorCode(error, "EEXIST") || hasErrorCode(error, "EACCES"))) await renameCaseOnly(source, destination);
		else throw error;
	}
}

export async function moveLocalEntries(entries: readonly LocalFileTransferEntry[]): Promise<void> {
	const moves = [];
	for (const entry of entries) {
		if (entry.source === entry.destination) await lstat(entry.source);
		else moves.push(entry);
	}
	if (entries.length > 1) await assertBatchDestinationsAbsent(moves, conflictCode);
	try {
		for (const entry of moves) await moveEntry(entry, entries.length === 1);
	} catch (error) {
		if (hasErrorCode(error, "EEXIST") || hasErrorCode(error, "ENOTEMPTY")) throw new Error(conflictCode, { cause: error });
		throw error;
	}
}

// One worker per user operation. Even a rename on an unresponsive mounted volume stays off the Electron main thread.
if (parentPort) {
	const port = parentPort;
	void moveLocalEntries(workerData).then(
		() => port.postMessage(null),
		(error: NodeJS.ErrnoException) => port.postMessage({ message: error.message, code: error.code }),
	);
}
