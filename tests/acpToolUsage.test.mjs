/**
 * ACP 工具配额用量探测单测（Antigravity `agy usage --json`）：
 * - parseAntigravityUsageOutput：真机 JSON 结构解析、5h/周排序、remaining_fraction→已用%、
 *   resetsAt 透传、缺字段桶跳过、前置杂讯行容错与各类错误兜底；
 * - fetchAcpToolUsage：仅支持 Antigravity 命令、固定参数数组、env 注入、error 监听、
 *   超时 kill 与并发 in-flight 去重；
 * - registerAcpIpc `acp:tool-usage`：边界入参校验与查表路由。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const acpUsage = loadTsCommonJs("src/main/acp/acpToolUsage.ts");
const { isAntigravityAcpCommand, supportsAcpToolUsage } = loadTsCommonJs("src/shared/acpToolPresets.ts");

function fakeProc() {
	const proc = new EventEmitter();
	proc.stdout = new EventEmitter();
	proc.stderr = new EventEmitter();
	proc.killed = false;
	proc.kill = () => {
		proc.killed = true;
	};
	return proc;
}

const SAMPLE_AGY_JSON = JSON.stringify({
	conversation_id: "",
	status: "SUCCESS",
	response: "Gemini Models\tWeekly Limit Remaining\t71%\t2026-12-13T10:55:47Z\n",
	duration_seconds: 0,
	num_turns: 0,
	usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
	command: {
		name: "usage",
		data: {
			groups: [
				{
					name: "Gemini Models",
					description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
					buckets: [
						{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.7124568, reset_time: "2026-12-13T10:55:47Z" },
						{ id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.9399333, reset_time: "2026-12-11T19:07:17Z" },
					],
				},
				{
					name: "Claude and GPT models",
					description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
					buckets: [
						{ id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.9828488, reset_time: "2026-12-13T11:25:02Z" },
						{ id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 },
					],
				},
			],
		},
	},
});

const AGY_TOOL = { id: "tool-agy-1", name: "Google Antigravity", command: "agy", args: ["acp"], env: { HTTPS_PROXY: "http://127.0.0.1:7890" }, enabled: true };
const GEMINI_TOOL = { id: "tool-gemini-1", name: "Gemini CLI", command: "gemini", args: ["--acp"], enabled: true };

test("supportsAcpToolUsage 仅命中 agy 命令（含路径与 Windows 扩展名）", () => {
	assert.equal(isAntigravityAcpCommand("agy"), true);
	assert.equal(isAntigravityAcpCommand("C:\\Users\\demo\\bin\\AGY.exe"), true);
	assert.equal(isAntigravityAcpCommand("/usr/local/bin/agy"), true);
	assert.equal(isAntigravityAcpCommand("gemini"), false);
	assert.equal(isAntigravityAcpCommand("my-agy-wrapper"), false);
	assert.equal(supportsAcpToolUsage(AGY_TOOL), true);
	assert.equal(supportsAcpToolUsage(GEMINI_TOOL), false);
	assert.equal(supportsAcpToolUsage(undefined), false);
});

test("parseAntigravityUsageOutput 解析多组窗口、5h 排在周前、remaining_fraction 反转为已用百分比", () => {
	const result = acpUsage.parseAntigravityUsageOutput(SAMPLE_AGY_JSON, "", 0, 123456);
	assert.equal(result.success, true);
	assert.equal(result.kind, "credits");
	assert.equal(result.intervalMinutes, 5);
	assert.equal(result.at, 123456);
	const windows = result.credits?.windows ?? [];
	assert.equal(windows.length, 4);
	// Gemini 组：5h 在 weekly 之前
	assert.equal(windows[0].group, "Gemini Models");
	assert.equal(windows[0].groupDescription, "Models within this group: Gemini 4 Neon, Gemini 4 Carbon");
	assert.equal(windows[0].key, "fiveHour");
	assert.equal(windows[0].percent, 6);
	assert.equal(windows[0].resetsAt, "2026-12-11T19:07:17Z");
	assert.equal(windows[1].group, "Gemini Models");
	assert.equal(windows[1].key, "weekly");
	assert.equal(windows[1].percent, 28.8);
	assert.equal(windows[1].resetsAt, "2026-12-13T10:55:47Z");
	// Claude/GPT 组：5h 剩余 100%（无 reset_time）→ 已用 0%，无 resetsAt
	assert.equal(windows[2].group, "Claude and GPT models");
	assert.equal(windows[2].key, "fiveHour");
	assert.equal(windows[2].percent, 0);
	assert.equal(windows[2].resetsAt, undefined);
	assert.equal(windows[3].group, "Claude and GPT models");
	assert.equal(windows[3].key, "weekly");
	assert.equal(windows[3].percent, 1.7);
	assert.equal(windows[3].resetsAt, "2026-12-13T11:25:02Z");
});

test("parseAntigravityUsageOutput 跳过缺失 remaining_fraction 的桶并容忍 stdout 前置告警行", () => {
	const noisy = `W1211 warning line\n${JSON.stringify({
		status: "SUCCESS",
		command: {
			name: "usage",
			data: {
				groups: [
					{
						name: "Gemini Models",
						buckets: [
							{ id: "missing", window: "5h" },
							{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-13T10:55:47Z" },
						],
					},
				],
			},
		},
	})}\n`;
	const result = acpUsage.parseAntigravityUsageOutput(noisy);
	assert.equal(result.success, true);
	assert.equal(result.credits.windows.length, 1);
	assert.equal(result.credits.windows[0].key, "weekly");
	assert.equal(result.credits.windows[0].percent, 100);
});

test("parseAntigravityUsageOutput 对非 SUCCESS、非法 JSON 与空窗口返回结构化失败", () => {
	const errStatus = acpUsage.parseAntigravityUsageOutput(JSON.stringify({ status: "ERROR", error: "not signed in" }));
	assert.equal(errStatus.success, false);
	assert.match(errStatus.error, /not signed in/);

	const badJson = acpUsage.parseAntigravityUsageOutput("not json", "auth expired", 1);
	assert.equal(badJson.success, false);
	assert.match(badJson.error, /auth expired/);

	const emptyGroups = acpUsage.parseAntigravityUsageOutput(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }));
	assert.equal(emptyGroups.success, false);
});

test("fetchAcpToolUsage 拒绝非 Antigravity 工具且不 spawn 子进程", async () => {
	let spawned = 0;
	const result = await acpUsage.fetchAcpToolUsage(GEMINI_TOOL, {
		createInvocation: (command, args) => ({ command, args }),
		createEnv: () => ({}),
		spawn: () => {
			spawned += 1;
			return fakeProc();
		},
	});
	assert.equal(result.success, false);
	assert.equal(result.provider, GEMINI_TOOL.id);
	assert.equal(spawned, 0);
});

test("fetchAcpToolUsage 用固定参数数组、注入 env、挂 error 监听并按 close 结算", async () => {
	const calls = [];
	const result = await acpUsage.fetchAcpToolUsage(AGY_TOOL, {
		createInvocation: (command, args) => ({ command, args, shell: false, windowsVerbatimArguments: true }),
		createEnv: (tool) => ({ CUSTOM: tool.env?.HTTPS_PROXY }),
		spawn: (command, args, options) => {
			const proc = fakeProc();
			calls.push({ command, args, options, proc });
			queueMicrotask(() => {
				assert.ok(proc.listenerCount("error") > 0, "spawn 进程必须挂 error 监听");
				proc.stdout.emit("data", Buffer.from(SAMPLE_AGY_JSON));
				proc.emit("close", 0);
			});
			return proc;
		},
	});
	assert.equal(result.success, true);
	assert.equal(result.provider, AGY_TOOL.id);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, "agy");
	assert.deepEqual([...calls[0].args], ["usage", "--json"]);
	assert.deepEqual([...calls[0].options.stdio], ["ignore", "pipe", "pipe"]);
	assert.equal(calls[0].options.windowsHide, true);
	assert.equal(calls[0].options.windowsVerbatimArguments, true);
	assert.equal(calls[0].options.env.CUSTOM, "http://127.0.0.1:7890");
	assert.equal(calls[0].options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
});

test("fetchAcpToolUsage 保留调用方显式设置的 AGY_CLI_DISABLE_AUTO_UPDATE（含大小写变体）", async () => {
	const calls = [];
	const runWithEnv = (env) =>
		acpUsage.fetchAcpToolUsage(AGY_TOOL, {
			createInvocation: (command, args) => ({ command, args, shell: false }),
			createEnv: () => env,
			spawn: (command, args, options) => {
				const proc = fakeProc();
				calls.push({ command, args, options });
				queueMicrotask(() => {
					proc.stdout.emit("data", Buffer.from(SAMPLE_AGY_JSON));
					proc.emit("close", 0);
				});
				return proc;
			},
		});

	await runWithEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: "false" });
	await runWithEnv({ agy_cli_disable_auto_update: "false" });
	assert.equal(calls[0].options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "false");
	assert.equal(calls[1].options.env.agy_cli_disable_auto_update, "false");
	assert.equal(calls[1].options.env.AGY_CLI_DISABLE_AUTO_UPDATE, undefined);
});

test("fetchAcpToolUsage 处理 ENOENT error、超时强杀与同工具并发去重", async () => {
	// 1) ENOENT error 不崩溃
	const errRes = await acpUsage.fetchAcpToolUsage(AGY_TOOL, {
		createInvocation: (command, args) => ({ command, args }),
		createEnv: () => ({}),
		spawn: () => {
			const proc = fakeProc();
			queueMicrotask(() => proc.emit("error", new Error("spawn agy ENOENT")));
			return proc;
		},
	});
	assert.equal(errRes.success, false);
	assert.match(errRes.error, /ENOENT/);

	// 2) 超时 kill
	let timedProc;
	const timeoutRes = await acpUsage.fetchAcpToolUsage(AGY_TOOL, {
		createInvocation: (command, args) => ({ command, args }),
		createEnv: () => ({}),
		timeoutMs: 25,
		spawn: () => {
			timedProc = fakeProc();
			return timedProc;
		},
	});
	assert.equal(timeoutRes.success, false);
	assert.equal(timedProc.killed, true);
	assert.match(timeoutRes.error, /Timed out/);

	// 3) 同 toolId 并发查询共享单次 spawn
	let spawnCount = 0;
	let release;
	const deps = {
		createInvocation: (command, args) => ({ command, args }),
		createEnv: () => ({}),
		spawn: () => {
			spawnCount += 1;
			const proc = fakeProc();
			release = () => {
				proc.stdout.emit("data", Buffer.from(SAMPLE_AGY_JSON));
				proc.emit("close", 0);
			};
			return proc;
		},
	};
	const first = acpUsage.fetchAcpToolUsage(AGY_TOOL, deps);
	const second = acpUsage.fetchAcpToolUsage(AGY_TOOL, deps);
	assert.equal(spawnCount, 1);
	release();
	const [r1, r2] = await Promise.all([first, second]);
	assert.equal(r1.success, true);
	assert.equal(r2.success, true);
});

test("fetchAcpToolUsage Windows 直启 PATH 中的 agy.exe、回退时透传 windowsVerbatimArguments 并按进程树强杀", async () => {
	// 1) Windows 且 PATH 中找到 agy.exe：绕开 cmd.exe 壳层直接 spawn .exe
	let fallbackCalled = 0;
	const directCalls = [];
	const directRes = await acpUsage.fetchAcpToolUsage(AGY_TOOL, {
		platform: "win32",
		fileExists: (candidate) => candidate.toLowerCase() === "c:\\tools\\agy\\agy.exe",
		createInvocation: (command, args) => {
			fallbackCalled += 1;
			return { command: "cmd.exe", args: ["/d", "/s", "/c", `${command} ${args.join(" ")}`], shell: false, windowsVerbatimArguments: true };
		},
		createEnv: () => ({ PATH: "C:\\Windows\\System32;C:\\tools\\agy" }),
		spawn: (command, args, options) => {
			const proc = fakeProc();
			directCalls.push({ command, args, options });
			queueMicrotask(() => {
				proc.stdout.emit("data", Buffer.from(SAMPLE_AGY_JSON));
				proc.emit("close", 0);
			});
			return proc;
		},
	});
	assert.equal(directRes.success, true);
	assert.equal(fallbackCalled, 0, "命中原生 agy.exe 时不应走 cmd.exe 壳层");
	assert.equal(directCalls[0].command, "C:\\tools\\agy\\agy.exe");
	assert.deepEqual([...directCalls[0].args], ["usage", "--json"]);
	assert.equal(directCalls[0].options.shell, false);
	assert.equal(directCalls[0].options.windowsHide, true);
	assert.equal(directCalls[0].options.windowsVerbatimArguments, undefined);

	// 2) 未命中 .exe 回退 createInvocation 时透传 windowsVerbatimArguments，且超时经 killProcess 清理进程树
	const fallbackCalls = [];
	let killedByTree = false;
	const fallbackRes = await acpUsage.fetchAcpToolUsage(AGY_TOOL, {
		platform: "win32",
		fileExists: () => false,
		timeoutMs: 25,
		createInvocation: () => ({ command: "C:\\WINDOWS\\system32\\cmd.exe", args: ["/d", "/s", "/c", '"C:\\Program Files\\agy\\agy.cmd" usage --json'], shell: false, windowsVerbatimArguments: true }),
		createEnv: () => ({ PATH: "C:\\Windows\\System32" }),
		killProcess: (proc) => {
			killedByTree = true;
			proc.kill();
		},
		spawn: (command, args, options) => {
			const proc = fakeProc();
			fallbackCalls.push({ command, args, options });
			return proc;
		},
	});
	assert.equal(fallbackRes.success, false);
	assert.equal(fallbackCalls[0].options.windowsVerbatimArguments, true);
	assert.equal(killedByTree, true);
});

test("registerAcpIpc acp:tool-usage 边界校验、正常轮询不刷 PowerShell PATH、缺命令时按需刷新并重试", async () => {
	const handlers = new Map();
	let pathRefreshCalls = 0;
	let pathRefreshReturn = [];
	const { registerAcpIpc } = loadTsCommonJs("src/main/ipc/acpIpc.ts", {
		stubs: {
			electron: {
				ipcMain: {
					handle: (channel, handler) => handlers.set(channel, handler),
				},
			},
			"../process/windowsPathRefresh": {
				ensureWindowsPathFresh: async () => {
					pathRefreshCalls += 1;
					return pathRefreshReturn;
				},
			},
			"../logging/sharedLogger": {
				getAppLogger: () => ({ info: () => undefined, warn: () => undefined }),
			},
		},
	});

	let mode = "ok";
	let spawnCount = 0;
	registerAcpIpc({
		settingsStore: {
			get: () => ({ acpTools: [AGY_TOOL, GEMINI_TOOL] }),
			update: () => undefined,
		},
		getUsageDeps: () => ({
			createInvocation: (command, args) => ({ command, args }),
			createEnv: () => ({}),
			spawn: () => {
				spawnCount += 1;
				const proc = fakeProc();
				queueMicrotask(() => {
					if (mode === "missing-then-ok" && spawnCount === 1) {
						proc.stderr.emit("data", Buffer.from("'agy' 不是内部或外部命令，也不是可运行的程序"));
						proc.emit("close", 1);
						return;
					}
					proc.stdout.emit("data", Buffer.from(SAMPLE_AGY_JSON));
					proc.emit("close", 0);
				});
				return proc;
			},
		}),
	});

	const handler = handlers.get("acp:tool-usage");
	assert.ok(handler, "acp:tool-usage handler must be registered");

	assert.equal((await handler({}, "")).success, false);
	assert.equal((await handler({}, 123)).success, false);
	assert.equal((await handler({}, "unknown-id")).success, false);
	assert.equal((await handler({}, GEMINI_TOOL.id)).success, false);

	const ok = await handler({}, AGY_TOOL.id);
	assert.equal(ok.success, true);
	assert.equal(ok.provider, AGY_TOOL.id);
	assert.equal(ok.credits.windows.length, 4);
	assert.equal(pathRefreshCalls, 0, "正常查询成功时不得无条件触发 PowerShell PATH 刷新");

	// 命令缺失且注册表确实补回了新目录：按需刷新一次并重试成功
	mode = "missing-then-ok";
	spawnCount = 0;
	pathRefreshReturn = ["C:\\Users\\demo\\AppData\\Local\\agy\\bin"];
	const recovered = await handler({}, AGY_TOOL.id);
	assert.equal(recovered.success, true);
	assert.equal(pathRefreshCalls, 1);
	assert.equal(spawnCount, 2);
});
