import { constants } from "node:fs";
import { cp } from "node:fs/promises";
import { assertBatchDestinationsAbsent, assertDestinationAbsent, hasErrorCode, type LocalFileTransferEntry } from "./localTransferDestinations";

const conflictCode = "PROJECT_FILE_COPY_DESTINATION_EXISTS";

/** Copy local entries without replacing existing destinations. */
export async function copyLocalEntries(entries: readonly LocalFileTransferEntry[]): Promise<void> {
	await assertBatchDestinationsAbsent(entries, conflictCode);

	for (const { source, destination } of entries) {
		try {
			await cp(source, destination, {
				recursive: true,
				force: false,
				errorOnExist: true,
				mode: constants.COPYFILE_EXCL,
				filter: async (_source, target) => {
					await assertDestinationAbsent(target, conflictCode);
					return true;
				},
			});
		} catch (error) {
			if (hasErrorCode(error, "EEXIST") || hasErrorCode(error, "ERR_FS_CP_EEXIST")) throw new Error(conflictCode, { cause: error });
			throw error;
		}
	}
}
