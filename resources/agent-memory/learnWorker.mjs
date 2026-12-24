/** 一次只做一个学习任务，不持有模型回调或跨回合的 SQLite 连接。 */
import { parentPort, workerData } from "node:worker_threads";
import { closeDatabase, sessionMessages } from "./db.mjs";
import { indexSources } from "./sessions.mjs";
import { addMemory } from "./tools.mjs";

/** 增量采集失败时仍允许读取上一次可用的索引。 */
function snapshot({ root, sources, sessionId, limit }) {
	let indexError;
	try {
		indexSources(root, sources);
	} catch (error) {
		indexError = error instanceof Error ? error.message : String(error);
	}
	return { ...sessionMessages(root, sessionId, { limit }), indexError };
}

/** 逐条走原有工具闸门；一条被拒不能阻断后续条目。 */
function writeEntries({ root, entries }) {
	return entries.map((entry) => {
		try {
			const { duplicate, scope, projectId } = addMemory(root, entry);
			return { duplicate, scope, projectId };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	});
}

try {
	if (workerData.kind === "snapshot") parentPort.postMessage(snapshot(workerData));
	else if (workerData.kind === "write") parentPort.postMessage(writeEntries(workerData));
	else throw new Error("unknown-learn-job");
} finally {
	closeDatabase(workerData.root);
}
