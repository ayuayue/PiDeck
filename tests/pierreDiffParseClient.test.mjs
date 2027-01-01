import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 解析 worker 客户端行为测试：
 * - worker 复用（内容变化不再重复创建/销毁 worker）；
 * - 解析串行排队；取消排队请求不打扰正在进行的解析；
 * - 取消进行中的请求会终止 worker，后续请求按需重建；
 * - worker 构造/发包失败转为结构化失败响应，不抛异常。
 */

class FakeWorker {
	static instances = [];
	static throwOnConstruct = false;
	static throwOnPost = false;
	constructor() {
		if (FakeWorker.throwOnConstruct) throw new Error("spawn failed");
		this.posted = [];
		this.terminated = false;
		this.onmessage = null;
		this.onerror = null;
		FakeWorker.instances.push(this);
	}
	postMessage(message) {
		if (FakeWorker.throwOnPost) throw new Error("clone failed");
		this.posted.push(message);
	}
	terminate() {
		this.terminated = true;
	}
	emit(data) {
		this.onmessage?.({ data });
	}
}

function loadClient() {
	FakeWorker.instances = [];
	FakeWorker.throwOnConstruct = false;
	FakeWorker.throwOnPost = false;
	return loadTsCommonJs("src/renderer/src/utils/pierreDiffParseClient.ts", {
		stubs: {
			"../workers/pierreDiffParseWorker?worker": FakeWorker,
		},
	});
}

const request = (fileName = "a.ts") => ({ fileName, oldContent: "old", newContent: "new", parseOptions: { context: 0, preferredDiffLib: "@pierre/patches" } });

test("reuses one idle worker across sequential requests", () => {
	const { requestDiffParse, resetDiffParseClientForTests } = loadClient();
	const results = [];
	const cancelA = requestDiffParse(request(), (response) => results.push(response));
	assert.equal(FakeWorker.instances.length, 1);
	const first = FakeWorker.instances[0];
	assert.equal(first.posted.length, 1);
	assert.equal(first.posted[0].id, 1);
	first.emit({ id: 1, ok: true, fileDiff: { name: "a.ts" } });
	assert.equal(results.length, 1);
	assert.equal(results[0].ok, true);
	cancelA();
	const cancelB = requestDiffParse(request(), (response) => results.push(response));
	assert.equal(FakeWorker.instances.length, 1, "第二次请求应复用常驻 worker");
	assert.equal(FakeWorker.instances[0].posted.length, 2);
	assert.equal(FakeWorker.instances[0].posted[1].id, 2);
	FakeWorker.instances[0].emit({ id: 2, ok: true, fileDiff: { name: "a.ts" } });
	assert.equal(results.length, 2);
	cancelB();
	resetDiffParseClientForTests();
});

test("queues concurrent requests and ignores stale ids", () => {
	const { requestDiffParse, resetDiffParseClientForTests } = loadClient();
	const results = [];
	requestDiffParse(request("a.ts"), (response) => results.push(response));
	requestDiffParse(request("b.ts"), (response) => results.push(response));
	const worker = FakeWorker.instances[0];
	assert.equal(worker.posted.length, 1, "第二个请求排队，不并发 post");
	worker.emit({ id: 999, ok: true, fileDiff: { name: "stale" } });
	assert.equal(results.length, 0, "过期 id 的响应必须被忽略");
	worker.emit({ id: 1, ok: true, fileDiff: { name: "a.ts" } });
	assert.equal(results.length, 1);
	assert.equal(worker.posted.length, 2);
	assert.equal(worker.posted[1].fileName, "b.ts");
	worker.emit({ id: 2, ok: true, fileDiff: { name: "b.ts" } });
	assert.equal(results.length, 2);
	resetDiffParseClientForTests();
});

test("canceling a queued request drops it without touching the worker", () => {
	const { requestDiffParse, resetDiffParseClientForTests } = loadClient();
	const results = [];
	requestDiffParse(request("a.ts"), (response) => results.push(response));
	const cancelQueued = requestDiffParse(request("b.ts"), (response) => results.push(response));
	const worker = FakeWorker.instances[0];
	cancelQueued();
	worker.emit({ id: 1, ok: true, fileDiff: { name: "a.ts" } });
	assert.equal(results.length, 1);
	assert.equal(worker.posted.length, 1, "取消的排队请求不应被发出");
	assert.equal(worker.terminated, false);
	resetDiffParseClientForTests();
});

test("canceling the active request terminates the worker and recreates it for the next one", () => {
	const { requestDiffParse, resetDiffParseClientForTests } = loadClient();
	const results = [];
	const cancelActive = requestDiffParse(request("a.ts"), (response) => results.push(response));
	const first = FakeWorker.instances[0];
	cancelActive();
	assert.equal(first.terminated, true, "同步解析无法靠消息中断，只能终止 worker");
	const cancelNext = requestDiffParse(request("c.ts"), (response) => results.push(response));
	assert.equal(FakeWorker.instances.length, 2, "被终止后按需重建 worker");
	assert.equal(FakeWorker.instances[1].posted[0].fileName, "c.ts");
	assert.equal(results.length, 0, "已取消请求的回调不应被调用");
	cancelNext();
	resetDiffParseClientForTests();
});

test("worker failure surfaces as an error response and drops the worker", () => {
	const { requestDiffParse, resetDiffParseClientForTests } = loadClient();
	const results = [];
	requestDiffParse(request(), (response) => results.push(response));
	const worker = FakeWorker.instances[0];
	worker.onerror();
	assert.equal(results.length, 1);
	assert.equal(results[0].ok, false);
	assert.equal(worker.terminated, true);
	FakeWorker.throwOnConstruct = true;
	requestDiffParse(request(), (response) => results.push(response));
	assert.equal(results.length, 2);
	assert.equal(results[1].ok, false);
	FakeWorker.throwOnConstruct = false;
	resetDiffParseClientForTests();
});

test("postMessage failure reports an error instead of throwing out of the request", () => {
	const { requestDiffParse, resetDiffParseClientForTests } = loadClient();
	const results = [];
	FakeWorker.throwOnPost = true;
	requestDiffParse(request(), (response) => results.push(response));
	assert.equal(results.length, 1);
	assert.equal(results[0].ok, false);
	assert.equal(FakeWorker.instances[0].terminated, true);
	FakeWorker.throwOnPost = false;
	resetDiffParseClientForTests();
});
