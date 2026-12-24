/** 学习循环的短命 I/O worker：只传可克隆的数据，不把宿主端口或配置送入线程。 */
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import type { sessionMessages } from "../../../resources/agent-memory/db.mjs";
import type { AddMemoryResult } from "../../../resources/agent-memory/tools.mjs";
import { resolveAgentMemoryServerPath, type AgentMemorySource } from "./agentMemoryMounts";

type SnapshotJob = { kind: "snapshot"; root: string; sources: readonly AgentMemorySource[]; sessionId: string; limit: number };
type Snapshot = ReturnType<typeof sessionMessages> & { indexError?: string };
export type LearnWriteEntry = { target: string; content: string; category?: string; projectId: string };
type WriteJob = { kind: "write"; root: string; entries: LearnWriteEntry[] };
type WriteResult = Pick<AddMemoryResult, "duplicate" | "scope" | "projectId"> | { error: string };

/** Electron 两态均与 MCP 入口同目录；纯 Node 从源码目录运行，不依赖启动 cwd。 */
async function learnWorkerPath(): Promise<string> {
	if (!process.versions.electron) return join(__dirname, "../../../resources/agent-memory/learnWorker.mjs");
	const { app } = await import("electron");
	const server = resolveAgentMemoryServerPath({ isPackaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath });
	return join(dirname(server), "learnWorker.mjs");
}

/** 等 exit 才交还单飞权，保证连接已经关闭；无回包退出（含码 0）也必须结算。 */
export function runLearnWorker(job: SnapshotJob): Promise<Snapshot>;
export function runLearnWorker(job: WriteJob): Promise<WriteResult[]>;
export async function runLearnWorker(job: SnapshotJob | WriteJob): Promise<Snapshot | WriteResult[]> {
	const path = await learnWorkerPath();
	return new Promise((resolve, reject) => {
		const worker = new Worker(path, { workerData: job, execArgv: [] });
		let result: Snapshot | WriteResult[] | undefined;
		let failure: Error | undefined;
		const timeout = setTimeout(() => {
			failure = new Error("learn-worker-timeout");
			void worker.terminate().catch(reject);
		}, 120_000);
		worker.once("message", (value: Snapshot | WriteResult[]) => {
			result = value;
		});
		const recordFailure = (error: Error) => {
			failure ??= error;
		};
		worker.once("error", recordFailure);
		worker.once("messageerror", recordFailure);
		worker.once("exit", (code) => {
			clearTimeout(timeout);
			if (failure) reject(failure);
			else if (code !== 0 || result === undefined) reject(new Error(`learn-worker-exit:${code}`));
			else resolve(result);
		});
		// 自动学习不能拖住 Electron 退出。
		timeout.unref();
		if (process.versions.electron) worker.unref();
	});
}
