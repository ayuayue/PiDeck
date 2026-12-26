import { extname, join } from "node:path";
import { Worker } from "node:worker_threads";
import type { LocalFileTransferEntry } from "./localTransferDestinations";

/** Run the batch in one worker so slow filesystem metadata calls cannot block other windows. */
export async function moveLocalEntries(entries: readonly LocalFileTransferEntry[]): Promise<void> {
	if (!entries.length) return;
	await new Promise<void>((resolve, reject) => {
		const worker = new Worker(join(__dirname, `moveLocalEntries.worker${extname(__filename)}`), { workerData: entries });
		worker.once("error", reject);
		worker.once("message", (failure: { message: string; code?: string } | null) => {
			if (failure) reject(Object.assign(new Error(failure.message), { code: failure.code }));
			else resolve();
		});
		worker.once("exit", () => reject(new Error("PROJECT_FILE_MOVE_WORKER_EXITED")));
	});
}
