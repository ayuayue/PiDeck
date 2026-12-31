/**
 * 复用的差异解析 worker 客户端。
 *
 * - worker 常驻复用（不再每次内容变化都新建/销毁并重新加载 @pierre/diffs 模块）。
 * - 同一时刻只有一个解析在进行（解析是同步 CPU 任务）；其余请求排队，取消排队中的请求无需终止 worker。
 * - 取消正在执行的请求会终止 worker（同步解析无法靠消息中断），后续请求按需重建。
 * - worker 创建 / postMessage 失败都转为结构化错误响应，不向调用方抛异常。
 */
import PierreDiffParseWorker from "../workers/pierreDiffParseWorker?worker";
import type { PierreDiffParseRequest, PierreDiffParseResponse } from "../workers/pierreDiffParseWorker";

export type DiffParseRequestInput = Omit<PierreDiffParseRequest, "id">;
export type DiffParseHandler = (response: PierreDiffParseResponse) => void;

type Task = {
	id: number;
	request: DiffParseRequestInput;
	onDone: DiffParseHandler;
	cancelled: boolean;
};

let worker: Worker | null = null;
let active: Task | null = null;
const queue: Task[] = [];
let nextRequestId = 1;

function disposeWorker() {
	const current = worker;
	worker = null;
	if (current == null) return;
	current.onmessage = null;
	current.onerror = null;
	current.terminate();
}

function ensureWorker(): Worker | null {
	if (worker != null) return worker;
	try {
		const created = new PierreDiffParseWorker();
		created.onmessage = (event: MessageEvent<PierreDiffParseResponse>) => {
			const task = active;
			if (task == null || event.data?.id !== task.id) return;
			settle(task, event.data);
		};
		created.onerror = () => {
			const task = active;
			if (task == null) return;
			disposeWorker();
			settle(task, { id: task.id, ok: false, error: "diff parse worker error" });
		};
		worker = created;
		return created;
	} catch {
		return null;
	}
}

function settle(task: Task, response: PierreDiffParseResponse) {
	if (active === task) active = null;
	if (!task.cancelled) task.onDone(response);
	pump();
}

function pump() {
	if (active != null) return;
	while (queue.length > 0) {
		const task = queue.shift()!;
		if (task.cancelled) continue;
		const target = ensureWorker();
		if (target == null) {
			task.onDone({ id: task.id, ok: false, error: "diff parse worker unavailable" });
			continue;
		}
		active = task;
		try {
			const request: PierreDiffParseRequest = { ...task.request, id: task.id };
			target.postMessage(request);
		} catch {
			active = null;
			disposeWorker();
			task.onDone({ id: task.id, ok: false, error: "diff parse worker post failed" });
			continue;
		}
		return;
	}
}

/** 提交一次 diff 解析；返回取消函数（幂等）。 */
export function requestDiffParse(request: DiffParseRequestInput, onDone: DiffParseHandler): () => void {
	const task: Task = { id: nextRequestId++, request, onDone, cancelled: false };
	queue.push(task);
	pump();
	return () => {
		if (task.cancelled) return;
		task.cancelled = true;
		const index = queue.indexOf(task);
		if (index !== -1) {
			queue.splice(index, 1);
			return;
		}
		if (active === task) {
			active = null;
			disposeWorker();
			pump();
		}
	};
}

/** 仅测试用：重置模块级单例状态。 */
export function resetDiffParseClientForTests() {
	disposeWorker();
	active = null;
	queue.length = 0;
}
