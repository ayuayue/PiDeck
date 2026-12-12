import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// 手动放行 execFile / 冷启动重试，不依赖 sleep 或真实 CLI 的调度速度。
function harness(config = { providers: {} }) {
	const calls = [];
	const retries = [];
	const waiting = [];
	const api = loadTsCommonJs("src/main/pi/modelListCache.ts", {
		stubs: {
			"node:child_process": {
				execFile: (_command, args, _options, callback) => {
					const call = { args: [...args], callback };
					calls.push(call);
					waiting.shift()?.(call);
				},
			},
			"node:timers": {
				setTimeout: (callback, ms) => {
					assert.equal(ms, 500);
					retries.push(callback);
					return { unref() {} };
				},
			},
		},
	});
	let consumed = 0;
	const next = () =>
		calls.length > consumed
			? Promise.resolve(calls[consumed++])
			: new Promise((resolve) =>
					waiting.push((call) => {
						consumed++;
						resolve(call);
					}),
				);
	const deps = [
		{
			resolveCommand: () => "pi",
			createInvocation: (command, args) => ({ command, args, shell: false }),
			createProcessEnv: () => ({}),
			check: async () => ({ installed: true, version: "1.0.0" }),
		},
		{ get: () => ({}) },
		{ getModelsConfig: async () => ({ parsed: config }) },
	];
	const finish = (call, id) => call.callback(null, id ? `provider model context max-out thinking images\ncustom ${id} 128K 4K no no` : "", "");
	const tick = () => new Promise((resolve) => setImmediate(resolve));
	return { api, calls, retries, next, deps, finish, tick };
}

test("old finally cannot erase chained refresh pending or cause a duplicate fork", async () => {
	const h = harness();
	const old = h.api.fetchModelList(...h.deps);
	const first = await h.next();
	h.api.invalidateModelListCache();
	const refresh = h.api.refreshModelList(...h.deps);
	h.finish(first, "old");
	await old;
	const second = await h.next();
	assert.equal(h.api.getCachedModelList(), null);
	const joined = h.api.fetchModelList(...h.deps);
	assert.equal(joined, refresh, "fetch must join the newer refresh, not start another CLI");
	h.finish(second, "new");
	await refresh;
	assert.equal(h.calls.length, 2);
	assert.equal(h.api.getCachedModelList()[0].id, "new");
});

test("invalidate without explicit refresh allows the next fresh fetch to cache", async () => {
	const h = harness();
	const old = h.api.fetchModelList(...h.deps);
	h.finish(await h.next(), "old");
	await old;
	h.api.invalidateModelListCache();
	const fresh = h.api.fetchModelList(...h.deps);
	h.finish(await h.next(), "new");
	await fresh;
	assert.equal(h.api.getCachedModelList()?.[0].id, "new");
	assert.equal((await h.api.fetchModelList(...h.deps))[0].id, "new");
	assert.equal(h.calls.length, 2);
});

test("fetch after invalidation does not reuse a pre-invalidation pending result", async () => {
	const h = harness();
	const old = h.api.fetchModelList(...h.deps);
	const first = await h.next();
	h.api.invalidateModelListCache();
	const fresh = h.api.fetchModelList(...h.deps);
	assert.notEqual(fresh, old);
	h.finish(first, "old");
	await old;
	h.finish(await h.next(), "new");
	assert.equal((await fresh)[0].id, "new");
	assert.equal(h.api.getCachedModelList()[0].id, "new");
});

test("multiple queued refreshes retain the latest pending until it settles", async () => {
	const h = harness();
	const old = h.api.fetchModelList(...h.deps);
	const first = await h.next();
	h.api.invalidateModelListCache();
	const middle = h.api.refreshModelList(...h.deps);
	h.api.invalidateModelListCache();
	const latest = h.api.refreshModelList(...h.deps);
	h.finish(first, "old");
	await old;
	const second = await h.next();
	assert.equal(h.api.fetchModelList(...h.deps), latest);
	h.finish(second, "middle");
	await middle;
	const third = await h.next();
	assert.equal(h.api.getCachedModelList(), null, "an obsolete queued refresh cannot publish into a newer generation");
	assert.equal(h.api.fetchModelList(...h.deps), latest);
	h.finish(third, "latest");
	await latest;
	assert.equal(h.api.getCachedModelList()[0].id, "latest");
	assert.equal(h.calls.length, 3);
});

test("an old forced report cannot overwrite a newer fetch after invalidation", async () => {
	const h = harness();
	const report = h.api.resolveModelListReport(...h.deps, true);
	const first = await h.next();
	h.api.invalidateModelListCache();
	const fresh = h.api.fetchModelList(...h.deps);
	const second = await h.next();
	h.finish(second, "new");
	await fresh;
	h.finish(first, "old");
	assert.equal((await report).models[0].id, "old");
	assert.equal(h.api.getCachedModelList()[0].id, "new");
});

test("empty results are retried but never cached, including after invalidation", async () => {
	const h = harness();
	h.api.invalidateModelListCache();
	const empty = h.api.fetchModelList(...h.deps);
	h.finish(await h.next(), null);
	await h.tick();
	assert.equal(h.retries.length, 1);
	h.retries.shift()();
	h.finish(await h.next(), null);
	assert.equal((await empty).length, 0);
	assert.equal(h.api.getCachedModelList(), null);
	const fresh = h.api.fetchModelList(...h.deps);
	h.finish(await h.next(), "ready");
	await fresh;
	assert.equal(h.api.getCachedModelList()?.[0].id, "ready");
});

test("report joins fetch pending and preserves the actual CLI source", async () => {
	const h = harness();
	const fetched = h.api.fetchModelList(...h.deps);
	const report = h.api.resolveModelListReport(...h.deps);
	const call = await h.next();
	h.finish(call, "shared");
	assert.equal((await fetched)[0].id, "shared");
	const result = await report;
	assert.equal(result.source, "cli");
	assert.equal(result.models[0].id, "shared");
	assert.equal(h.calls.length, 1);
});

test("CLI extension failure and unknown flags still degrade to compatible arguments", async () => {
	const h = harness();
	const result = h.api.fetchModelList(...h.deps);
	const extension = await h.next();
	assert.ok(!extension.args.includes("--no-extensions"));
	extension.callback(new Error("bad extension"), "", "bad extension");
	const fast = await h.next();
	assert.ok(fast.args.includes("--no-extensions"));
	fast.callback(new Error("unknown option '--offline'"), "", "unknown option '--offline'");
	const compat = await h.next();
	assert.deepEqual(compat.args, ["--list-models"]);
	h.finish(compat, "compat");
	assert.equal((await result)[0].id, "compat");
});

test("real CLI failures preserve local config fallback and report diagnostics", async () => {
	const h = harness({ providers: { local: { models: [{ id: "fallback" }] } } });
	const result = h.api.resolveModelListReport(...h.deps, true, { retryOnEmpty: false });
	(await h.next()).callback(new Error("broken extension"), "", "broken extension");
	(await h.next()).callback(new Error("invalid models.json"), "", "invalid models.json");
	const report = await result;
	assert.equal(h.calls.length, 2, "real errors in the fast tier must not run the compat tier");
	assert.equal(report.source, "config-fallback");
	assert.equal(report.models[0].id, "fallback");
	assert.match(report.detail, /invalid models.json/);
});
