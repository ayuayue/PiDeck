/**
 * 提示词增强宿主服务（EnhancePromptService）的回归测试。
 *
 * 用假子进程替换 spawn，锁定常驻单进程多 run 的生命周期语义：新 run 打断旧
 * run、取消、超时、进程死亡都会结算回调（每个回调恰好一次），旧 id 的迟到
 * 记录被丢弃。这些是「点了增强没反应/回填错会话」类反馈的直接防线。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { EnhanceHostPool, EnhancePromptService, MAX_ENHANCE_HOST_LINE_CHARS, buildEnhanceHostArgs } = loadTsCommonJs("src/main/pi/enhance/EnhancePromptService.ts");
const { DEFAULT_ENHANCE_SYSTEM_PROMPT } = loadTsCommonJs("src/shared/enhanceSystemPrompt.ts");

const OK_LAUNCH = { ok: true, nodeExe: "node", helperPath: "/tmp/pi-enhance-host.mjs", sdkEntry: "/tmp/pi/dist/index.js", env: { PIDECK_PI_SDK_ENTRY: "/tmp/pi/dist/index.js" } };

/** 假子进程：stdin 记录指令，stdout 供测试按行注入协议记录。 */
function createHarness() {
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const child = new EventEmitter();
	const writes = [];
	child.stdout = stdout;
	child.stderr = stderr;
	child.stdin = new EventEmitter();
	child.stdin.destroyed = false;
	child.stdin.write = (chunk) => {
		writes.push(String(chunk));
		return true;
	};
	child.killed = false;
	child.pid = 10_000 + Math.floor(Math.random() * 50_000);
	child.kill = () => {
		child.killed = true;
		return true;
	};
	return {
		child,
		writes,
		commands: () => writes.map((line) => JSON.parse(line)),
		emitLine: (message) => stdout.write(`${JSON.stringify(message)}\n`),
		emitRaw: (text) => stdout.write(text),
		emitClose: (code) => child.emit("close", code),
	};
}

function createRecorder() {
	const events = [];
	return {
		events,
		callbacks: {
			onDelta: (text) => events.push({ kind: "delta", text }),
			onDone: (text) => events.push({ kind: "done", text }),
			onAborted: () => events.push({ kind: "aborted" }),
			onError: (errorKind, message) => events.push({ kind: "error", errorKind, message }),
		},
	};
}

function createService(overrides = {}) {
	const harnesses = [];
	const spawnCalls = [];
	const service = new EnhancePromptService({
		resolveLaunch: overrides.resolveLaunch ?? (() => OK_LAUNCH),
		spawnFn: (command, args, options) => {
			spawnCalls.push({ command, args, options });
			const harness = createHarness();
			harnesses.push(harness);
			return harness.child;
		},
		...(overrides.resolveSystemPrompt ? { resolveSystemPrompt: overrides.resolveSystemPrompt } : {}),
		logger: overrides.logger ?? { debug: () => {}, warn: () => {}, error: () => {} },
		timeouts: { boot: overrides.bootTimeout ?? 500, run: overrides.runTimeout ?? 5_000, ...(overrides.idleExit !== undefined ? { idleExit: overrides.idleExit } : {}) },
	});
	return { service, harnesses, spawnCalls, latest: () => harnesses.at(-1) };
}

/** 受理一个 run：spawn → ready → enhance → 等受理结果。 */
async function acceptRun(service, latest, input) {
	const recorder = createRecorder();
	const pending = service.enhance(input ?? { provider: "kimi-coding", modelId: "kimi-k2", userText: "帮我写个爬虫" }, recorder.callbacks);
	// 受理路径经 acceptChain 串行化（微任务）后才 spawn；先冲刷微任务队列再注入 ready。
	await new Promise((resolve) => setImmediate(resolve));
	latest().emitLine({ type: "ready", protocolVersion: 1 });
	const result = await pending;
	return { recorder, result };
}

test("受理：下发 complete 指令并转发 started/delta/done", async () => {
	const { service, latest } = createService();
	const { recorder, result } = await acceptRun(service, latest);
	assert.equal(result.ok, true);
	const command = latest().commands().at(-1);
	assert.equal(command.cmd, "complete");
	assert.equal(command.provider, "kimi-coding");
	assert.equal(command.modelId, "kimi-k2");
	assert.equal(command.userText, "帮我写个爬虫");
	// 内置模板必须随指令下发（重构提示词，含语言一致、原话锚点与逐字附原话约束）。
	assert.ok(command.systemPrompt.includes("提示词工程专家"));
	assert.ok(command.systemPrompt.includes("语言一致"));
	assert.ok(command.systemPrompt.includes("用户原话是唯一锚点"));
	assert.ok(command.systemPrompt.includes("## 原话"));
	assert.ok(command.systemPrompt.includes("3000 字"));

	latest().emitLine({ type: "delta", id: result.runId, text: "增强后" });
	latest().emitLine({ type: "delta", id: result.runId, text: "的提示词" });
	latest().emitLine({ type: "done", id: result.runId, text: "增强后的提示词" });
	await Promise.resolve();
	assert.deepEqual(recorder.events, [
		{ kind: "delta", text: "增强后" },
		{ kind: "delta", text: "的提示词" },
		{ kind: "done", text: "增强后的提示词" },
	]);
});

test("角色设定：主进程内部调用可覆盖 systemPrompt，缺省/空白仍回落内置模板", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	// 智能体市场的一次性调用带自己的角色设定（主进程按 agentId 解析后注入）。
	// 该字段只存在于服务层入参（EnhanceServiceRunInput），渲染层契约里没有。
	const first = await acceptRun(service, latest, { provider: "p", modelId: "m", userText: "Good morning", systemPrompt: "你是专业翻译，只输出译文。" });
	assert.equal(first.result.ok, true);
	assert.equal(latest().commands().at(-1).systemPrompt, "你是专业翻译，只输出译文。");
	latest().emitLine({ type: "done", id: first.result.runId, text: "早上好" });

	// 空白覆盖视作未提供：提示词增强的默认行为必须逐字节不变。
	const blank = await acceptRun(service, latest, { provider: "p", modelId: "m", userText: "草稿", systemPrompt: "  \n " });
	assert.equal(blank.result.ok, true);
	assert.equal(latest().commands().at(-1).systemPrompt, DEFAULT_ENHANCE_SYSTEM_PROMPT);
});

test("用户自定义增强模板优先于内置模板，显式角色设定仍最高优先", async (t) => {
	const custom = "你是自定义提示词增强器，只输出改写结果。";
	const { service, latest } = createService({ resolveSystemPrompt: () => custom });
	t.after(() => service.dispose());

	// 输入框增强不传 systemPrompt：走用户保存的自定义模板。
	const first = await acceptRun(service, latest);
	assert.equal(first.result.ok, true);
	assert.equal(latest().commands().at(-1).systemPrompt, custom);
	latest().emitLine({ type: "done", id: first.result.runId, text: "增强结果" });

	// 智能体市场等内部调用自带 role：不能被用户自定义模板替换。
	const explicit = await acceptRun(service, latest, { provider: "p", modelId: "m", userText: "draft", systemPrompt: "你是专业翻译。" });
	assert.equal(explicit.result.ok, true);
	assert.equal(latest().commands().at(-1).systemPrompt, "你是专业翻译。");
});

test("自定义模板为空或空白时回落内置模板", async (t) => {
	const { service, latest } = createService({ resolveSystemPrompt: () => " \n\t " });
	t.after(() => service.dispose());
	const { result } = await acceptRun(service, latest);
	assert.equal(result.ok, true);
	assert.equal(latest().commands().at(-1).systemPrompt, DEFAULT_ENHANCE_SYSTEM_PROMPT);
});

test("新 run 打断旧 run：先取消后台旧请求，旧回调立即 aborted，迟到记录被丢弃", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	const first = await acceptRun(service, latest);
	const second = await acceptRun(service, latest);
	// 仅清 UI 不会停掉助手里的模型流：必须先取消旧 id，再下发新请求。
	assert.deepEqual(
		latest()
			.commands()
			.map(({ cmd, id }) => ({ cmd, id })),
		[
			{ cmd: "complete", id: first.result.runId },
			{ cmd: "cancel", id: first.result.runId },
			{ cmd: "complete", id: second.result.runId },
		],
	);
	// 旧 run 在新 run 受理路径里被本地结算（不等助手响应）。
	assert.deepEqual(first.recorder.events, [{ kind: "aborted" }]);

	// 旧 id 的迟到 delta/done 不产生任何回调。
	latest().emitLine({ type: "delta", id: first.result.runId, text: "过期输出" });
	latest().emitLine({ type: "done", id: first.result.runId, text: "过期结果" });
	latest().emitLine({ type: "delta", id: second.result.runId, text: "新输出" });
	await Promise.resolve();
	assert.deepEqual(second.recorder.events, [{ kind: "delta", text: "新输出" }]);
	// 第二次受理没有重新 spawn：常驻进程复用。
});

test("cancel：下发 cancel 指令并本地结算为 aborted", async () => {
	const { service, latest } = createService();
	const { recorder, result } = await acceptRun(service, latest);
	service.cancel();
	assert.deepEqual(recorder.events, [{ kind: "aborted" }]);
	assert.deepEqual(latest().commands().at(-1), { cmd: "cancel", id: result.runId });
	// 助手稍后补发的 aborted 因 runId 已清空被忽略，不会二次回调。
	latest().emitLine({ type: "error", id: result.runId, errorKind: "aborted", message: "aborted" });
	await Promise.resolve();
	assert.deepEqual(recorder.events, [{ kind: "aborted" }]);
});

test("受理队列尚未启动时取消：不 spawn、不下发模型请求", async (t) => {
	const { service, spawnCalls } = createService();
	t.after(() => service.dispose());
	const recorder = createRecorder();
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "预测下一句", purpose: "suggest" }, recorder.callbacks);
	service.cancel();
	const result = await pending;
	assert.equal(result.ok, false);
	assert.equal(result.errorKind, "aborted");
	assert.deepEqual(spawnCalls, []);
	assert.deepEqual(recorder.events, [], "未受理请求只返回取消结果，不再发终态回调");
});

test("预测冷启动期间取消：ready 后不能晚发 complete，新请求仍可复用助手", async (t) => {
	const { service, latest, spawnCalls } = createService();
	t.after(() => service.dispose());
	const recorder = createRecorder();
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "预测下一句", purpose: "suggest" }, recorder.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	service.cancel();
	latest().emitLine({ type: "ready", protocolVersion: 1 });
	const result = await pending;
	assert.equal(result.ok, false);
	assert.equal(result.errorKind, "aborted");
	assert.deepEqual(latest().commands(), [], "取消后不允许向模型下发旧预测");
	assert.deepEqual(recorder.events, []);

	const next = await acceptRun(service, latest);
	assert.equal(next.result.ok, true);
	assert.equal(spawnCalls.length, 1, "取消调用不必销毁已就绪的常驻助手");
	assert.equal(latest().commands().length, 1);
	assert.equal(latest().commands()[0].cmd, "complete");
});

test("冷启动期间取消同时作废已排队的请求，不影响取消后新提交的请求", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	const input = { provider: "p", modelId: "m", userText: "预测下一句", purpose: "suggest" };
	const first = service.enhance(input, createRecorder().callbacks);
	const queued = service.enhance(input, createRecorder().callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	service.cancel();
	const current = service.enhance(input, createRecorder().callbacks);
	latest().emitLine({ type: "ready", protocolVersion: 1 });
	for (const pending of [first, queued]) {
		const result = await pending;
		assert.equal(result.ok, false);
		assert.equal(result.errorKind, "aborted");
	}
	assert.equal((await current).ok, true);
	assert.equal(
		latest()
			.commands()
			.filter(({ cmd }) => cmd === "complete").length,
		1,
	);
});

test("run 超时：下发 cancel 并结算为 timeout", async () => {
	const { service, latest } = createService({ runTimeout: 40 });
	const { recorder, result } = await acceptRun(service, latest);
	const events = await new Promise((resolve) => {
		const original = recorder.callbacks.onError;
		recorder.callbacks.onError = (kind, message) => {
			original(kind, message);
			resolve(recorder.events);
		};
	});
	assert.deepEqual(events, [{ kind: "error", errorKind: "timeout", message: "增强请求超时，已自动停止" }]);
	assert.deepEqual(latest().commands().at(-1), { cmd: "cancel", id: result.runId });
});

test("助手进程退出：run 结算为 protocol，下次调用重新 spawn", async () => {
	const { service, harnesses, spawnCalls, latest } = createService();
	const { recorder } = await acceptRun(service, latest);
	latest().emitClose(1);
	assert.deepEqual(recorder.events, [{ kind: "error", errorKind: "protocol", message: "增强助手意外退出（code 1）" }]);

	const again = await acceptRun(service, latest);
	assert.equal(again.result.ok, true);
	assert.equal(spawnCalls.length, 2);
	assert.notEqual(harnesses.at(-1), harnesses[0]);
});

test("首个 complete 同步写入失败：不伪装 started，并允许重拉助手", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	const recorder = createRecorder();
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	latest().child.stdin.write = () => {
		throw new Error("sync EPIPE");
	};
	latest().emitLine({ type: "ready", protocolVersion: 1 });
	const result = await pending;
	assert.equal(result.ok, false);
	assert.equal(result.errorKind, "protocol");
	assert.equal(result.message, "增强助手输入管道错误：sync EPIPE");
	assert.deepEqual(recorder.events, []);
	assert.equal(latest().child.killed, true);

	const retry = await acceptRun(service, latest);
	assert.equal(retry.result.ok, true);
});

test("stdin 同步错误：立即结算当前 run 并允许重拉助手", async (t) => {
	const { service, spawnCalls, latest } = createService();
	t.after(() => service.dispose());
	const first = await acceptRun(service, latest);
	const old = latest();
	old.child.stdin.write = () => {
		throw new Error("sync EPIPE");
	};
	service.cancel();
	assert.equal(old.child.killed, true);
	assert.deepEqual(first.recorder.events, [{ kind: "error", errorKind: "protocol", message: "增强助手输入管道错误：sync EPIPE" }]);
	const second = await acceptRun(service, latest);
	assert.equal(second.result.ok, true);
	assert.equal(spawnCalls.length, 2);
});

test("stdin 异步错误：不抛异常、只结算一次并允许重拉助手", async (t) => {
	const { service, spawnCalls, latest } = createService();
	t.after(() => service.dispose());
	const first = await acceptRun(service, latest);
	const old = latest();
	await new Promise((resolve) => setImmediate(resolve));
	assert.doesNotThrow(() => old.child.stdin.emit("error", new Error("write EPIPE")));
	assert.equal(old.child.killed, true);
	assert.deepEqual(first.recorder.events, [{ kind: "error", errorKind: "protocol", message: "增强助手输入管道错误：write EPIPE" }]);
	old.emitClose(1);
	assert.equal(first.recorder.events.length, 1);

	const second = await acceptRun(service, latest);
	assert.equal(second.result.ok, true);
	assert.equal(spawnCalls.length, 2);
	assert.doesNotThrow(() => old.child.stdin.emit("error", new Error("late pipe error")));
	assert.deepEqual(second.recorder.events, []);
	latest().emitLine({ type: "done", id: second.result.runId, text: "重试成功" });
	assert.deepEqual(second.recorder.events, [{ kind: "done", text: "重试成功" }]);
});

test("启动参数变化：代理指纹/入口变了必须重建侧车，同一指纹继续复用", async (t) => {
	const launchArgs = [];
	let proxyKey = "off";
	const { service, harnesses, spawnCalls, latest } = createService({
		resolveLaunch: (run) => {
			launchArgs.push(run);
			return { ...OK_LAUNCH, proxyKey, env: { ...OK_LAUNCH.env, ...(proxyKey === "off" ? {} : { HTTPS_PROXY: "http://127.0.0.1:7890" }) } };
		},
	});
	t.after(() => service.dispose());

	// 名单外的模型：直连（不注入代理）。
	const first = await acceptRun(service, latest, { provider: "deepseek", modelId: "deepseek-chat", userText: "草稿" });
	assert.equal(first.result.ok, true);
	assert.equal(spawnCalls.length, 1);
	assert.equal(spawnCalls[0].options.env.HTTPS_PROXY, undefined);
	latest().emitLine({ type: "done", id: first.result.runId, text: "直连结果" });
	const firstChild = harnesses[0].child;

	// 名单内的模型：env 在 spawn 时定格，必须换一个进程才真走代理。
	proxyKey = "on|http://127.0.0.1:7890|";
	const second = await acceptRun(service, latest, { provider: "kimi-coding", modelId: "kimi-k2", userText: "草稿" });
	assert.equal(second.result.ok, true);
	assert.equal(spawnCalls.length, 2);
	assert.equal(firstChild.killed, true);
	assert.equal(spawnCalls[1].options.env.HTTPS_PROXY, "http://127.0.0.1:7890");
	// 模型信息要传到装配层：代理名单是按模型判定的，丢了就回到「不看名单」的老行为。
	assert.equal(launchArgs.at(-1)?.provider, "kimi-coding");
	assert.equal(launchArgs.at(-1)?.modelId, "kimi-k2");

	// 同一指纹的后续 run 仍复用同一个进程（换模型不盲目重启）。
	const third = await acceptRun(service, latest, { provider: "kimi-coding", modelId: "kimi-k2", userText: "草稿二" });
	assert.equal(third.result.ok, true);
	assert.equal(spawnCalls.length, 2);
	assert.equal(harnesses.length, 2);
});

test("boot 期间 stdin 异步错误：立即拒绝受理并回收进程", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	const recorder = createRecorder();
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	assert.doesNotThrow(() => latest().child.stdin.emit("error", new Error("write EPIPE")));
	assert.equal(latest().child.killed, true);
	assert.equal((await pending).ok, false);
	assert.deepEqual(recorder.events, []);
});

test("取消后迟到 stdin 错误：不重复结算已中止的 run", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	const { recorder } = await acceptRun(service, latest);
	service.cancel();
	assert.doesNotThrow(() => latest().child.stdin.emit("error", new Error("write EPIPE")));
	assert.deepEqual(recorder.events, [{ kind: "aborted" }]);
	assert.equal(latest().child.killed, true);
});

for (const event of ["close", "error"]) {
	test(`旧助手迟到 ${event}：不应结算新进程上的 run`, async (t) => {
		const { service, latest } = createService();
		t.after(() => service.dispose());
		const first = await acceptRun(service, latest);
		const old = latest();
		old.emitLine({ type: "fatal", stage: "sdk-load", message: "old host failed" });
		assert.equal(old.child.killed, true);
		assert.equal(first.recorder.events.at(-1).kind, "error");

		const second = await acceptRun(service, latest);
		assert.equal(second.result.ok, true);
		const current = latest();
		if (event === "close") old.emitClose(1);
		else old.child.emit("error", new Error("late old host error"));

		assert.deepEqual(second.recorder.events, []);
		assert.equal(current.child.killed, false);
		current.emitLine({ type: "done", id: second.result.runId, text: "新进程结果" });
		assert.deepEqual(second.recorder.events, [{ kind: "done", text: "新进程结果" }]);
	});
}

test("旧助手迟到 fatal：不应杀掉新助手或终止新 run", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	await acceptRun(service, latest);
	const old = latest();
	old.emitLine({ type: "fatal", stage: "sdk-load", message: "old host failed" });

	const second = await acceptRun(service, latest);
	const current = latest();
	old.emitLine({ type: "fatal", stage: "sdk-load", message: "late fatal" });
	assert.equal(current.child.killed, false);
	assert.deepEqual(second.recorder.events, []);
	current.emitLine({ type: "done", id: second.result.runId, text: "新进程结果" });
	assert.deepEqual(second.recorder.events, [{ kind: "done", text: "新进程结果" }]);
});

test("新助手必须自行握手：旧助手迟到 ready 不能受理新请求", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	await acceptRun(service, latest);
	const old = latest();
	old.emitLine({ type: "fatal", stage: "sdk-load", message: "old host failed" });

	const recorder = createRecorder();
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	const current = latest();
	old.emitLine({ type: "ready", protocolVersion: 1 });
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(current.commands(), []);

	current.emitLine({ type: "ready", protocolVersion: 1 });
	const result = await pending;
	assert.equal(result.ok, true);
	assert.equal(current.commands().at(-1).cmd, "complete");
});

test("新助手退出诊断：不应混入旧助手迟到 stderr", async (t) => {
	const { service, latest } = createService();
	t.after(() => service.dispose());
	await acceptRun(service, latest);
	const old = latest();
	old.emitLine({ type: "fatal", stage: "sdk-load", message: "old host failed" });

	const second = await acceptRun(service, latest);
	old.child.stderr.write("old process diagnostic\n");
	latest().emitClose(2);
	assert.deepEqual(second.recorder.events, [{ kind: "error", errorKind: "protocol", message: "增强助手意外退出（code 2）" }]);
});

for (const fragment of [Buffer.from('{"type":"ready"'), Buffer.from([0xe4, 0xb8])]) {
	test(`重拉助手：丢弃旧进程的 ${fragment[0] === 0x7b ? "JSON 半帧" : "UTF-8 半字符"}`, async (t) => {
		const { service, latest } = createService();
		t.after(() => service.dispose());
		const recorder = createRecorder();
		const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
		await new Promise((resolve) => setImmediate(resolve));
		latest().emitRaw(fragment);
		latest().emitClose(1);
		assert.equal((await pending).ok, false);
		assert.deepEqual(recorder.events, []);

		const retry = await acceptRun(service, latest);
		assert.equal(retry.result.ok, true);
		latest().emitLine({ type: "done", id: retry.result.runId, text: "重试成功" });
		assert.deepEqual(retry.recorder.events, [{ kind: "done", text: "重试成功" }]);
	});
}

test("boot 超时：受理失败 sdk-unavailable，且不残留占位", async () => {
	const { service, latest } = createService({ bootTimeout: 40 });
	const recorder = createRecorder();
	const result = await service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
	assert.equal(result.ok, false);
	assert.equal(result.errorKind, "sdk-unavailable");
	assert.deepEqual(recorder.events, []);
	// boot 失败后下次调用重试新进程（childReady 复位路径）。
	const retry = await acceptRun(service, latest);
	assert.equal(retry.result.ok, true);
});

test("boot 超时诊断：告警带实测耗时与子进程 stderr 摘要", async () => {
	const warnings = [];
	const { service, latest } = createService({ bootTimeout: 40, logger: { debug: () => {}, warn: (message) => warnings.push(message), error: () => {} } });
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, createRecorder().callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	// issue #341 的反馈里只有一行「boot 超时」，子进程到底卡在哪一段无从判断：
	// 告警必须把实测耗时和 stderr 尾巴一起带出去。
	latest().child.stderr.write("Error: Cannot find module '/pi/dist/index.js'\n");
	const result = await pending;
	assert.equal(result.ok, false);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /boot 超时（\d+ms\/\d+s）/);
	assert.ok(warnings[0].includes("Cannot find module"), warnings[0]);
});

test("stdout 混入非法行：留痕告警，不再静默丢弃", async () => {
	const warnings = [];
	const { service, latest } = createService({ bootTimeout: 40, logger: { debug: () => {}, warn: (message) => warnings.push(message), error: () => {} } });
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, createRecorder().callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	// SDK/扩展往 stdout 混进一行无换行日志时，它会和紧随其后的 ready 拼成一行，
	// 两边都解析失败 —— 旧实现把这种行静默丢掉，外部只能看到 boot 超时。
	latest().emitRaw("node: DeprecationWarning");
	latest().emitLine({ type: "ready", protocolVersion: 1 });
	const result = await pending;
	assert.equal(result.ok, false);
	assert.ok(
		warnings.some((message) => message.includes("stdout 非法行") && message.includes("DeprecationWarning")),
		warnings.join(" | "),
	);
});

test("协议版本不匹配：杀进程并按 protocol 结算", async () => {
	const { service, harnesses, latest } = createService();
	const recorder = createRecorder();
	const pending = service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	latest().emitLine({ type: "ready", protocolVersion: 99 });
	const result = await pending;
	assert.equal(result.ok, false);
	assert.equal(result.errorKind, "sdk-unavailable");
	assert.equal(harnesses[0].child.killed, true);
});

test("stdout 行缓冲溢出：按 protocol 结算并杀进程", async () => {
	const { service, harnesses, latest } = createService();
	const { recorder } = await acceptRun(service, latest);
	latest().emitRaw("x".repeat(MAX_ENHANCE_HOST_LINE_CHARS + 1));
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual(recorder.events, [{ kind: "error", errorKind: "protocol", message: "增强助手 stdout 行缓冲溢出" }]);
	assert.equal(harnesses[0].child.killed, true);
});

test("启动参数解析失败：受理直接拒绝，不 spawn", async () => {
	const { service, spawnCalls } = createService({ resolveLaunch: () => ({ ok: false, reason: "helper-missing", detail: "/missing" }) });
	const recorder = createRecorder();
	const result = await service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, recorder.callbacks);
	assert.equal(result.ok, false);
	assert.equal(result.errorKind, "sdk-unavailable");
	assert.deepEqual(recorder.events, []);
	assert.deepEqual(spawnCalls, []);
});

test("dispose：结算进行中的 run 并杀掉助手进程", async () => {
	const { service, latest } = createService();
	const { recorder } = await acceptRun(service, latest);
	service.dispose();
	assert.deepEqual(recorder.events, [{ kind: "aborted" }]);
	assert.equal(latest().child.killed, true);
	// dispose 后再受理直接拒绝。
	const after = await service.enhance({ provider: "p", modelId: "m", userText: "草稿" }, createRecorder().callbacks);
	assert.equal(after.ok, false);
	assert.equal(after.errorKind, "sdk-unavailable");
});

test("fatal：结算为 sdk-unavailable 并杀进程", async () => {
	const { service, harnesses, latest } = createService();
	const { recorder } = await acceptRun(service, latest);
	latest().emitLine({ type: "fatal", stage: "sdk-load", message: "cannot import pi" });
	await Promise.resolve();
	assert.deepEqual(recorder.events, [{ kind: "error", errorKind: "sdk-unavailable", message: "cannot import pi" }]);
	assert.equal(harnesses[0].child.killed, true);
});

function createTimedService(overrides = {}) {
	const { EnhancePromptService: TimedService } = loadTsCommonJs("src/main/pi/enhance/EnhancePromptService.ts");
	const harnesses = [];
	const spawnCalls = [];
	const service = new TimedService({
		resolveLaunch: overrides.resolveLaunch ?? (() => OK_LAUNCH),
		spawnFn: (command, args, options) => {
			spawnCalls.push({ command, args, options });
			const harness = createHarness();
			harnesses.push(harness);
			return harness.child;
		},
		logger: overrides.logger ?? { debug: () => {}, warn: () => {}, error: () => {} },
		timeouts: { boot: overrides.bootTimeout ?? 500, run: overrides.runTimeout ?? 10_000, ...(overrides.idleExit !== undefined ? { idleExit: overrides.idleExit } : {}) },
	});
	return { service, harnesses, spawnCalls, latest: () => harnesses.at(-1) };
}

test("空闲退出：run 结算后助手进程闲置到点被停掉，下次受理重新 spawn", async (t) => {
	// mock.timers 必须在加载沙箱模块之前启用，这样 vm 上下文捕获到的才是假 setTimeout/clearTimeout。
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { service, latest, spawnCalls, harnesses } = createTimedService({ idleExit: 1_000, runTimeout: 10_000 });
	t.after(() => service.dispose());
	const first = await acceptRun(service, latest);
	// run 进行中不计时（tick 5s 小于 runTimeout 10s，不触发运行超时）
	t.mock.timers.tick(5_000);
	assert.equal(latest().child.killed, false);
	latest().emitLine({ type: "done", id: first.result.runId, text: "ok" });
	await new Promise((resolve) => setImmediate(resolve));
	t.mock.timers.tick(999);
	assert.equal(latest().child.killed, false);
	t.mock.timers.tick(2);
	assert.equal(latest().child.killed, true);
	assert.equal(spawnCalls.length, 1);
	const second = await acceptRun(service, latest);
	assert.equal(second.result.ok, true);
	assert.equal(spawnCalls.length, 2);
	assert.equal(harnesses[1].child.killed, false);
});

test("空闲退出：新受理清除计时，idleExit=0 保持常驻", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const resident = createTimedService({ idleExit: 0, runTimeout: 10_000 });
	t.after(() => resident.service.dispose());
	const one = await acceptRun(resident.service, resident.latest);
	resident.latest().emitLine({ type: "done", id: one.result.runId, text: "ok" });
	await new Promise((resolve) => setImmediate(resolve));
	t.mock.timers.tick(24 * 3_600_000);
	assert.equal(resident.latest().child.killed, false);

	const busy = createTimedService({ idleExit: 1_000, runTimeout: 10_000 });
	t.after(() => busy.service.dispose());
	const a = await acceptRun(busy.service, busy.latest);
	busy.latest().emitLine({ type: "done", id: a.result.runId, text: "ok" });
	await new Promise((resolve) => setImmediate(resolve));
	t.mock.timers.tick(900);
	// 新 run 在计时内到达：不得被旧计时杀掉
	const pending = busy.service.enhance({ provider: "p", modelId: "m", userText: "again" }, createRecorder().callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	t.mock.timers.tick(5_000);
	const b = await pending;
	assert.equal(b.ok, true);
	assert.equal(busy.latest().child.killed, false);
	assert.equal(busy.spawnCalls.length, 1);
});

test("buildEnhanceHostArgs：仅对 Node 运行时注入低内存 V8 旗标，bun 保持原样", () => {
	assert.deepEqual(Array.from(buildEnhanceHostArgs("node", "/tmp/pi-enhance-host.mjs")), ["--optimize-for-size", "--max-semi-space-size=1", "/tmp/pi-enhance-host.mjs"]);
	assert.deepEqual(Array.from(buildEnhanceHostArgs("D:\\nodejs\\node.exe", "D:\\PiDeck\\resources\\pi-enhance-host.mjs")), ["--optimize-for-size", "--max-semi-space-size=1", "D:\\PiDeck\\resources\\pi-enhance-host.mjs"]);
	assert.deepEqual(Array.from(buildEnhanceHostArgs("C:\\Users\\a\\.bun\\bin\\bun.exe", "/tmp/pi-enhance-host.mjs")), ["/tmp/pi-enhance-host.mjs"]);
	assert.deepEqual(Array.from(buildEnhanceHostArgs("bun", "/tmp/pi-enhance-host.mjs")), ["/tmp/pi-enhance-host.mjs"]);
});

function createSharedPoolHarness(overrides = {}) {
	const harnesses = [];
	const spawnCalls = [];
	const pool = new EnhanceHostPool({
		spawnFn: (command, args, options) => {
			spawnCalls.push({ command, args, options });
			const harness = createHarness();
			harness.child.pid = 20_000 + harnesses.length;
			harnesses.push(harness);
			return harness.child;
		},
		bootTimeoutMs: overrides.bootTimeoutMs ?? 500,
		idleExitMs: overrides.idleExitMs ?? 0,
		logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
	});
	const addLane = (laneOverrides = {}) =>
		new EnhancePromptService({
			pool,
			resolveLaunch: laneOverrides.resolveLaunch ?? overrides.resolveLaunch ?? (() => OK_LAUNCH),
			...(laneOverrides.resolveSystemPrompt ? { resolveSystemPrompt: laneOverrides.resolveSystemPrompt } : {}),
			logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
			timeouts: { run: laneOverrides.runTimeout ?? 5_000 },
		});
	return { pool, harnesses, spawnCalls, addLane, latest: () => harnesses.at(-1) };
}

test("共享池：多命名空间并发共享 1 个进程，各自隔离 delta/done/cancel/systemPrompt 且同时 boot 只 spawn 一次", async (t) => {
	const h = createSharedPoolHarness();
	const suggest = h.addLane();
	const enhance = h.addLane({ resolveSystemPrompt: () => "自定义增强模板" });
	t.after(() => {
		suggest.dispose();
		enhance.dispose();
	});

	const r1 = createRecorder();
	const r2 = createRecorder();
	const p1 = suggest.enhance({ provider: "p", modelId: "m", userText: "ctx", systemPrompt: "预测模板", purpose: "suggest" }, r1.callbacks);
	const p2 = enhance.enhance({ provider: "p", modelId: "m", userText: "草稿" }, r2.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(h.spawnCalls.length, 1);
	assert.deepEqual(Array.from(h.spawnCalls[0].args), ["--optimize-for-size", "--max-semi-space-size=1", OK_LAUNCH.helperPath]);
	assert.deepEqual(Array.from(h.pool.getIdlePids()), [], "boot 中不应返回空闲 PID");

	h.latest().emitLine({ type: "ready", protocolVersion: 1 });
	const [a1, a2] = await Promise.all([p1, p2]);
	assert.equal(a1.ok, true);
	assert.equal(a2.ok, true);
	assert.deepEqual(Array.from(h.pool.getIdlePids()), [], "存在活动 run 时不应返回空闲 PID");

	const cmds = h.latest().commands();
	assert.equal(cmds.find((c) => c.id === a1.runId).systemPrompt, "预测模板");
	assert.equal(cmds.find((c) => c.id === a2.runId).systemPrompt, "自定义增强模板");

	// 取消 suggest 不得打断 enhance；各自事件按 runId 隔离。
	suggest.cancel();
	assert.deepEqual(r1.events, [{ kind: "aborted" }]);
	assert.deepEqual(r2.events, []);
	h.latest().emitLine({ type: "delta", id: a1.runId, text: "过期预测" });
	h.latest().emitLine({ type: "delta", id: a2.runId, text: "增强片段" });
	h.latest().emitLine({ type: "done", id: a2.runId, text: "最终增强" });
	await Promise.resolve();
	assert.deepEqual(r1.events, [{ kind: "aborted" }]);
	assert.deepEqual(r2.events, [
		{ kind: "delta", text: "增强片段" },
		{ kind: "done", text: "最终增强" },
	]);
	assert.deepEqual(Array.from(h.pool.getIdlePids()), [h.latest().child.pid]);
});

test("共享池：代理指纹变化时忙旧进程转 draining，不误杀同伴且完成后自退", async (t) => {
	let proxyKey = "off";
	const h = createSharedPoolHarness({
		resolveLaunch: () => ({ ...OK_LAUNCH, proxyKey, env: { ...OK_LAUNCH.env, ...(proxyKey === "off" ? {} : { HTTPS_PROXY: "http://127.0.0.1:7890" }) } }),
	});
	const lane1 = h.addLane();
	const lane2 = h.addLane();
	t.after(() => {
		lane1.dispose();
		lane2.dispose();
	});

	const first = await acceptRun(lane1, h.latest, { provider: "deepseek", modelId: "chat", userText: "a" });
	const worker1 = h.harnesses[0];
	proxyKey = "on|http://127.0.0.1:7890|";
	const second = await acceptRun(lane2, h.latest, { provider: "kimi", modelId: "k2", userText: "b" });
	const worker2 = h.harnesses[1];
	assert.equal(h.spawnCalls.length, 2);
	assert.equal(worker1.child.killed, false, "忙旧进程不得被新指纹立即杀死");
	assert.equal(second.result.ok, true);

	worker1.emitLine({ type: "done", id: first.result.runId, text: "done-1" });
	assert.deepEqual(first.recorder.events, [{ kind: "done", text: "done-1" }]);
	assert.equal(worker1.child.killed, true, "旧进程排空后必须自动退出");
	assert.equal(worker2.child.killed, false);

	worker2.emitLine({ type: "done", id: second.result.runId, text: "done-2" });
	assert.deepEqual(Array.from(h.pool.getIdlePids()), [worker2.child.pid]);
});

test("共享池：进程崩溃结算全部消费方并允许重拉；dispose 按 lane 引用计数收尾", async (t) => {
	const h = createSharedPoolHarness();
	const lane1 = h.addLane();
	const lane2 = h.addLane();

	const r1 = createRecorder();
	const r2 = createRecorder();
	const p1 = lane1.enhance({ provider: "p", modelId: "m", userText: "1" }, r1.callbacks);
	const p2 = lane2.enhance({ provider: "p", modelId: "m", userText: "2" }, r2.callbacks);
	await new Promise((resolve) => setImmediate(resolve));
	const deadWorker = h.latest();
	deadWorker.emitLine({ type: "ready", protocolVersion: 1 });
	await Promise.all([p1, p2]);
	deadWorker.emitClose(7);
	assert.equal(r1.events.at(-1).kind, "error");
	assert.equal(r2.events.at(-1).kind, "error");
	assert.equal(r1.events.length, 1);
	assert.equal(r2.events.length, 1);

	const recovered = await acceptRun(lane2, h.latest, { provider: "p", modelId: "m", userText: "3" });
	assert.equal(recovered.result.ok, true);
	assert.equal(h.spawnCalls.length, 2);
	const liveWorker = h.latest();
	// 仅释放 lane1 不得杀掉 lane2 仍在用的共享进程。
	lane1.dispose();
	assert.equal(liveWorker.child.killed, false);
	// 最后一个消费方释放后才杀进程。
	lane2.dispose();
	assert.equal(liveWorker.child.killed, true);
	assert.deepEqual(recovered.recorder.events, [{ kind: "aborted" }]);
});
