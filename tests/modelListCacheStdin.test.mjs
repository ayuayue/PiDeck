import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 一次性 pi CLI 命令（--list-models / update --models）启动后必须立刻关闭子进程 stdin。
 *
 * 故障形态：execFile 默认替子进程开着不会关闭的 stdin 管道；部分子命令/pi 版本在
 * stdin 非 TTY 时会读它直到 EOF，命令干完活仍挂着，只能耗到 runPiCliCommand 的 20s
 * timeout 才被杀，表现为模型列表刷新超时、目录刷新失败。这里不断言 EOF 对所有版本
 * 必需，只锁「非交互进程不留给它一个永不关闭的输入管道」。
 *
 * 测试锁两件事：execFile 返回后立刻 end()（不依赖 CLI 输出），以及旧 stub 不返回
 * 子进程句柄时仍然可用。
 */
function harness() {
	const calls = [];
	const api = loadTsCommonJs("src/main/pi/modelListCache.ts", {
		stubs: {
			"node:child_process": {
				execFile: (command, args, options, callback) => {
					const call = { command, args: [...args], options, callback, events: [] };
					calls.push(call);
					return { stdin: { end: () => call.events.push("stdin.end") } };
				},
			},
		},
	});
	const deps = {
		resolveCommand: () => "pi",
		createInvocation: (command, args) => ({ command, args, shell: false }),
		createProcessEnv: () => ({}),
	};
	const settings = { get: () => ({}) };
	const tick = () => new Promise((resolve) => setImmediate(resolve));
	return { api, calls, deps, settings, tick };
}

const TABLE = "provider  model  context  max-out  thinking  images\nopenai    gpt-5  200K     64K      no        no";

test("--list-models closes child stdin immediately, before the CLI callback settles", async () => {
	const h = harness();
	const pending = h.api.fetchModelList(h.deps, h.settings);
	await h.tick();
	assert.equal(h.calls.length, 1, "first tier forks pi --list-models once");
	const call = h.calls[0];
	assert.equal(call.args[0], "--list-models");
	assert.deepEqual(call.events, ["stdin.end"], "EOF must be sent without waiting for CLI output");
	call.callback(null, TABLE, "");
	const models = await pending;
	assert.equal(models[0].id, "gpt-5");
});

test("pi update --models (model catalog refresh) closes child stdin too", async () => {
	const h = harness();
	const pending = h.api.refreshModelCatalogStore(h.deps, h.settings);
	await h.tick();
	assert.equal(h.calls.length, 1);
	const call = h.calls[0];
	assert.deepEqual(call.args, ["update", "--models"]);
	assert.deepEqual(call.events, ["stdin.end"]);
	call.callback(null, "Model catalogs refreshed", "");
	assert.equal(await pending, true, "catalog refresh must not stall until the 20s timeout");
});

test("stubs that return no child handle keep working (no stdin to close)", async () => {
	// 既有 stub（modelListCache / piCliUpdates 等）的 execFile 只收集回调、不返回子进程，
	// 关闭 stdin 不能引入对这些替身的强依赖。
	const calls = [];
	const api = loadTsCommonJs("src/main/pi/modelListCache.ts", {
		stubs: {
			"node:child_process": {
				execFile: (_command, _args, _options, callback) => {
					calls.push(callback);
				},
			},
		},
	});
	const deps = {
		resolveCommand: () => "pi",
		createInvocation: (command, args) => ({ command, args, shell: false }),
		createProcessEnv: () => ({}),
	};
	const settings = { get: () => ({}) };
	const pending = api.fetchModelList(deps, settings);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(calls.length, 1);
	calls[0](null, TABLE, "");
	assert.equal((await pending)[0].id, "gpt-5");
});
