import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 一次性非交互 pi CLI（扩展管理 / --version 探测）启动后必须立刻关闭子进程 stdin，
 * 不能依赖 CLI 先输出结束。
 *
 * 故障形态：execFile 默认替子进程开着不会关闭的 stdin 管道；部分子命令/pi 版本在
 * stdin 非 TTY 时会读它直到 EOF，命令干完活仍挂着，只能耗到 timeout 才被杀。
 * 这里不断言 EOF 对所有版本都必需，锁的是「非交互进程不留给它一个永不关闭的输入管道」。
 * 交互式流程（如 mcp 登录）不走这些入口，不在本测试范围。
 */

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeExecFile(calls) {
	return (command, args, options, callback) => {
		const call = { command, args: [...args], options, callback, events: [] };
		calls.push(call);
		return { stdin: { end: () => call.events.push("stdin.end") } };
	};
}

function loadExtensionManager(calls) {
	return loadTsCommonJs("src/main/extensions/ExtensionManager.ts", {
		stubs: {
			"node:child_process": { execFile: fakeExecFile(calls) },
			"../fs/trash": { trashPath: async () => {} },
			"../logging/sharedLogger": { getAppLogger: () => null },
			"../pi/PiProcess": { PiProcess: { invalidateVersionCache: () => {} } },
			"./PiProcess": { PiProcess: { invalidateVersionCache: () => {} } },
			electron: {
				net: {
					fetch: async () => {
						throw new Error("no network in test");
					},
				},
			},
		},
	});
}

test("ExtensionManager.runPi closes child stdin before the CLI callback settles", async () => {
	const calls = [];
	const { ExtensionManager } = loadExtensionManager(calls);
	const manager = new ExtensionManager(
		{
			check: async () => ({ installed: true, version: "0.79.0", command: "pi", searchedDirs: [] }),
			createInvocation: (command, args) => ({ command, args, shell: false }),
			createProcessEnv: () => ({}),
			warmWslCommand: async () => undefined,
			resolveCommand: () => "pi",
		},
		() => ({ customPiPath: "", wslEnabled: false, wslDistro: "", wslUser: "" }),
	);
	const pending = manager.runPi(["list"], 20_000);
	await tick();
	assert.equal(calls.length, 1, "pi list forks once");
	const call = calls[0];
	assert.deepEqual(call.args, ["list", "--no-approve"]);
	assert.deepEqual(call.events, ["stdin.end"], "EOF must be sent without waiting for CLI output");
	call.callback(null, "my-ext\n", "");
	assert.equal(await pending, "my-ext\n", "runPi resolves with stdout");
});

test("runPiVersionCheck closes child stdin before --version output arrives", async () => {
	const calls = [];
	const api = loadTsCommonJs("src/main/pi/piLocator/piVersionCheck.ts", {
		stubs: { "node:child_process": { execFile: fakeExecFile(calls) } },
	});
	const host = {
		createInvocation: (command, args) => ({ command, args, shell: false }),
		createProcessEnv: () => ({}),
	};
	const pending = api.runPiVersionCheck(host, (key) => key, "pi", [], { quiet: true });
	await tick();
	assert.equal(calls.length, 1, "version probe forks once");
	assert.deepEqual(calls[0].args, ["--version"]);
	assert.deepEqual(calls[0].events, ["stdin.end"], "EOF must be sent without waiting for --version output");
	calls[0].callback(null, Buffer.from("0.80.1\n", "utf8"), Buffer.alloc(0));
	const status = await pending;
	assert.equal(status.installed, true);
	assert.equal(status.version, "0.80.1");
});

test("runPiVersionCheck still resolves when the child handle is missing", async () => {
	// 旧 stub 的 execFile 只收集回调、不返回子进程；关闭 stdin 不能成为硬依赖。
	const calls = [];
	const api = loadTsCommonJs("src/main/pi/piLocator/piVersionCheck.ts", {
		stubs: {
			"node:child_process": {
				execFile: (command, args, options, callback) => {
					calls.push({ command, args: [...args], options, callback });
				},
			},
		},
	});
	const host = {
		createInvocation: (command, args) => ({ command, args, shell: false }),
		createProcessEnv: () => ({}),
	};
	const pending = api.runPiVersionCheck(host, (key) => key, "pi", [], { quiet: true });
	await tick();
	assert.equal(calls.length, 1);
	calls[0].callback(new Error("ENOENT"), Buffer.alloc(0), Buffer.from("spawn pi ENOENT"));
	const status = await pending;
	assert.equal(status.installed, false);
});
