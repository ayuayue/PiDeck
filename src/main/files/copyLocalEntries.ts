import { constants } from "node:fs";
import { cp, lstat } from "node:fs/promises";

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

/** Check the batch first so a known name collision cannot leave a partially copied selection. */
export async function copyLocalEntries(entries: readonly LocalCopyEntry[]): Promise<void> {
	const destinations = new Set<string>();
	for (const { destination } of entries) {
		if (destinations.has(destination)) throw new Error("PROJECT_FILE_COPY_DESTINATION_EXISTS");
		destinations.add(destination);
		await assertDestinationAbsent(destination);
	}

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
