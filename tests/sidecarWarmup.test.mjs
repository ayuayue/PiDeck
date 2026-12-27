/** 延迟 sidecar 预热调度：到点才触发，失败静默收口，配置与 roots 每次现读。 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { scheduleDeferredSidecarWarmup, SESSION_STORE_WARMUP_DELAY_MS, SESSION_INDEX_WARMUP_DELAY_MS } = loadTsCommonJs("src/main/startup/sidecarWarmup.ts");

test("延迟预热在指定错峰时间触发，且先于/晚于首帧的启动路径不立即 spawn", async () => {
	const scheduled = [];
	const calls = [];
	scheduleDeferredSidecarWarmup({
		sessionStoreEnabled: () => true,
		warmSessionStore: () => calls.push(["store"]),
		loadIndexRoots: async () => {
			calls.push(["roots"]);
			return ["/root/a"];
		},
		warmSessionIndex: (roots) => calls.push(["index", roots]),
		schedule: (run, delayMs) => scheduled.push({ run, delayMs }),
	});
	assert.equal(calls.length, 0);
	assert.deepEqual(
		scheduled.map((item) => item.delayMs),
		[SESSION_STORE_WARMUP_DELAY_MS, SESSION_INDEX_WARMUP_DELAY_MS],
	);
	// 到点顺序不依赖调度器先跑哪个回调：store 独立、index 先解析 roots 再 warmup
	scheduled[1].run();
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(calls, [["roots"], ["index", ["/root/a"]]]);
	scheduled[0].run();
	assert.deepEqual(calls.at(-1), ["store"]);
});

test("触发时现读 sessionStoreEnabled：启动时开启之后改 false 不预热", () => {
	let enabled = true;
	let warmed = 0;
	const scheduled = [];
	scheduleDeferredSidecarWarmup({
		sessionStoreEnabled: () => enabled,
		warmSessionStore: () => (warmed += 1),
		loadIndexRoots: async () => [],
		warmSessionIndex: () => {
			throw new Error("empty roots must not warm");
		},
		schedule: (run) => scheduled.push(run),
	});
	enabled = false;
	scheduled[0]();
	assert.equal(warmed, 0);
	enabled = true;
	scheduled[0]();
	assert.equal(warmed, 1);
});

test("roots 为空跳过 session-index 预热；解析失败只上报 onError 不抛异常", async () => {
	const events = [];
	const scheduled = [];
	const errors = [];
	scheduleDeferredSidecarWarmup({
		sessionStoreEnabled: () => true,
		warmSessionStore: () => {},
		loadIndexRoots: async () => [],
		warmSessionIndex: () => events.push("index"),
		onError: (error, source) => errors.push(`${source}:${String(error)}`),
		schedule: (run) => scheduled.push(run),
	});
	scheduled[1]();
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(events, []);
	assert.deepEqual(errors, []);

	const scheduled2 = [];
	scheduleDeferredSidecarWarmup({
		sessionStoreEnabled: () => true,
		warmSessionStore: () => {
			throw new Error("warmup boom");
		},
		loadIndexRoots: async () => {
			throw new Error("roots boom");
		},
		warmSessionIndex: () => {},
		onError: (error, source) => errors.push(`${source}:${String(error)}`),
		schedule: (run) => scheduled2.push(run),
	});
	assert.doesNotThrow(() => scheduled2[0]());
	scheduled2[1]();
	await new Promise((resolve) => setImmediate(resolve));
	assert.match(errors[0], /^session-store:Error: warmup boom/);
	assert.match(errors[1], /^session-index:Error: roots boom/);

	const errors3 = [];
	const scheduled3 = [];
	scheduleDeferredSidecarWarmup({
		sessionStoreEnabled: () => true,
		warmSessionStore: () => {},
		loadIndexRoots: async () => ["/root/a"],
		warmSessionIndex: async () => {
			throw new Error("index warmup boom");
		},
		onError: (error, source) => errors3.push(`${source}:${String(error)}`),
		schedule: (run) => scheduled3.push(run),
	});
	scheduled3[1]();
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.match(errors3[0], /^session-index:Error: index warmup boom/);
});
