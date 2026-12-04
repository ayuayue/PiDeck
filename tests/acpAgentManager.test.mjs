/**
 * AcpAgentManager 单测:伪造 ACP CLI 子进程(spawn stub + 内存 NDJSON 回环),
 * 不依赖真实 CLI。覆盖:握手/恢复(load 失败回退 new)、prompt 回合与投影 flush、
 * abort 的 session/cancel、permission 审批应答(selected/cancelled)、
 * 进程退出终态与 stop 清理。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/** 等待谓词为真(轮询 10ms,上限 2s)——flush 有 80ms 节流,断言前先等落盘。 */
async function waitFor(predicate, label = "condition") {
	const deadline = Date.now() + 2000;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await sleep(10);
	}
	assert.fail(`timeout waiting for ${label}`);
}

/**
 * 伪造一个 ACP agent CLI 进程:stdin 收 manager 发出的 JSON-RPC 帧,
 * handler(frame) 返回 result 即时应答;返回 error 对象应答错误;undefined 挂起。
 * writeFromCli() 让用例直接向 manager 推通知/请求。
 */
function fakeAgentProcess(t, { handler = () => undefined, spawnError = undefined } = {}) {
	const stdin = new PassThrough(); // manager → CLI(测试读)
	const stdout = new PassThrough(); // CLI → manager(测试写)
	const stderr = new PassThrough();
	const frames = []; // manager 发出的全部帧(请求/通知/响应)
	stdin.on("data", (chunk) => {
		for (const line of chunk.toString("utf8").split("\n")) {
			if (!line.trim()) continue;
			const frame = JSON.parse(line);
			frames.push(frame);
			if (frame.method && frame.id !== undefined) {
				// 第二参数 { writeFromCli }:用例可在应答前先推通知(模拟 ACP 规范的 load 重放时序)
				const outcome = handler(frame, { writeFromCli: (obj) => stdout.write(`${JSON.stringify(obj)}\n`) });
				if (outcome?.__error) {
					// data 原样透传：agent 的拒绝细节（如 unknown permission_mode）只写在这里
					const error = { code: outcome.code ?? -32000, message: outcome.message ?? "fail", ...(outcome.data !== undefined ? { data: outcome.data } : {}) };
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: frame.id, error })}\n`);
				} else if (outcome !== undefined) {
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: outcome })}\n`);
				}
			}
		}
	});
	const proc = Object.assign(new EventEmitter(), {
		stdin,
		stdout,
		stderr,
		pid: 4321,
		exitCode: null,
		signalCode: null,
		kill() {
			proc.exitCode = 0;
			stdin.destroy();
			stdout.destroy();
			stderr.destroy();
		},
	});
	// ENOENT 等 spawn 失败在 spawn 返回后异步经 error 事件抛出（与真 Node 一致）。
	if (spawnError) setImmediate(() => proc.emit("error", spawnError));
	t.after(() => {
		try {
			stdin.destroy();
		} catch {}
		try {
			stdout.destroy();
		} catch {}
		try {
			stderr.destroy();
		} catch {}
	});
	const writeFromCli = (obj) => stdout.write(`${JSON.stringify(obj)}\n`);
	const methodFrames = (method) => frames.filter((frame) => frame.method === method);
	return { proc, frames, methodFrames, writeFromCli };
}

function harness(t, cliOptions, depsExtra = {}) {
	const events = { uiRequests: [], messages: [], runtimeStates: [], notices: [] };
	const procs = [];
	const spawnCalls = [];
	const { AcpAgentManager } = loadTsCommonJs("src/main/acp/AcpAgentManager.ts", {
		stubs: {
			"node:child_process": {
				spawn: (command, args, options) => {
					// Windows 树杀出口:同步模拟 taskkill /pid <pid> /T /F(找到匹配 fake 进程并 kill),
					// 不计入 spawnCalls(那里只记 agent CLI 的 spawn,索引有断言)。
					if (command === "taskkill") {
						const pid = Number(args?.[1]);
						const target = procs.find((record) => record.proc.pid === pid && record.proc.exitCode === null);
						target?.proc.kill();
						return Object.assign(new EventEmitter(), { pid: 9999, exitCode: 0, kill() {} });
					}
					const record = fakeAgentProcess(t, cliOptions);
					procs.push(record);
					spawnCalls.push({ command, args, options });
					return record.proc;
				},
			},
		},
	});
	const manager = new AcpAgentManager({
		piLocator: { createInvocation: (command, args) => ({ command, args, shell: false }), createProcessEnv: () => ({}) },
		getProject: (id) => ({ path: `D:/proj-${id}` }),
		getTools: () => [{ id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--experimental-acp"], enabled: true }],
		isEnabled: () => true,
		onTitleChanged: () => {},
		...depsExtra,
	});
	const unsubscribe = manager.onOutput((channel, payload) => {
		if (channel === "agents:ui-request") events.uiRequests.push(payload);
		if (channel === "agents:message") events.messages.push(payload);
		if (channel === "agents:runtime-state") events.runtimeStates.push(payload);
		if (channel === "agents:notice") events.notices.push(payload);
	});
	t.after(() => {
		unsubscribe();
		void manager.stopAll();
	});
	const createAgent = async (preset = "gemini", extra = {}) => manager.create({ projectId: "p1", title: "t", deckSessionId: "deck-1", backend: "acp", agentPreset: preset, ...extra });
	const lastProc = () => procs[procs.length - 1];
	return { manager, events, spawnCalls, createAgent, procs, lastProc };
}

const TOOL = { id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--experimental-acp"], enabled: true };

test("总开关运行时判定:关闭时拒绝 spawn,打开后同一实例立即可用(不必重启应用)", async (t) => {
	let enabled = false;
	const { createAgent, spawnCalls, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: false } };
				if (frame.method === "session/new") return { sessionId: "sess-1" };
				return {};
			},
		},
		{ isEnabled: () => enabled },
	);
	// 开关在 create 边界实时判定：关闭时既不起进程，也覆盖「从历史恢复 ACP 会话」这条不经过后端下拉的路径
	await assert.rejects(() => createAgent(), /ACP backend is disabled/);
	assert.equal(spawnCalls.length, 0, "关闭时不得 spawn 任何 CLI");
	// 设置页打开开关后同一 manager 实例立即生效（网关启动时已常驻注册，开关不需要重启）
	enabled = true;
	const tab = await createAgent();
	assert.equal(tab.backend, "acp");
	assert.equal(spawnCalls.length, 1, "打开后立即允许 spawn");
	assert.equal(lastProc().methodFrames("initialize").length, 1, "新进程完成握手");
});

test("握手:initialize → session/new;工具命令与项目 cwd 传给 spawn", async (t) => {
	const calls = [];
	const { manager, spawnCalls, createAgent, lastProc } = harness(t, {
		handler: (frame) => {
			calls.push(frame.method);
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: false } };
			if (frame.method === "session/new") return { sessionId: "sess-new", title: "New ACP Session" };
			return {};
		},
	});
	const tab = await createAgent();
	assert.equal(tab.status, "idle");
	assert.deepEqual(calls, ["initialize", "session/new"]);
	// mcpServers 必传空数组(ACP v1 规范必填;opencode 缺它 -32602,会话创建即失败)
	const newParams = lastProc().methodFrames("session/new")[0]?.params;
	assert.ok(String(newParams?.cwd).endsWith("proj-p1"), "session/new cwd 指向项目");
	assert.deepEqual(newParams?.mcpServers, [], "session/new 必须携带 mcpServers: []");
	// #560 ③：逐次模型调用指标要显式 opt-in，否则 CodeBuddy 会把 usage.model_calls 剥掉。
	const initMeta = lastProc().methodFrames("initialize")[0]?.params?.clientCapabilities?._meta?.["codebuddy.ai"];
	assert.equal(initMeta?.mainAgentSupport, true, "mainAgentSupport 不能被新 opt-in 覆盖");
	assert.equal(initMeta?.modelCallMetrics, true, "modelCallMetrics 必须声明");
	assert.equal(spawnCalls[0].command, "gemini");
	assert.deepEqual(spawnCalls[0].args, ["--experimental-acp"]);
	assert.ok(spawnCalls[0].options.cwd.endsWith("proj-p1"));

	const state = await manager.getRuntimeState(tab.id);
	assert.equal(state.provider, "acp");
	assert.equal(state.modelName, TOOL.name);
});

test("恢复:声明 loadSession 且 load 成功时不发 session/new", async (t) => {
	const { manager, lastProc, events } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
			if (frame.method === "session/load") return { sessionId: "sess-restored" };
			if (frame.method === "session/new") return { sessionId: "should-not-happen" };
			return {};
		},
	});
	const tab = await manager.create({ projectId: "p1", deckSessionId: "deck-1", backend: "acp", agentPreset: "gemini", acpSessionId: "sess-old" });
	assert.equal(tab.status, "idle");
	const load = lastProc().methodFrames("session/load");
	assert.equal(load.length, 1);
	assert.equal(load[0].params.sessionId, "sess-old");
	assert.equal(lastProc().methodFrames("session/new").length, 0);
	// load 会话身份记录在 runtime:restart 传 acpSessionId 复用(下个用例展开回退分支)
	void events;
	void manager;
	void tab;
});

test("恢复:load 失败回退 session/new(拿新 sessionId 继续工作)", async (t) => {
	const { manager, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
			if (frame.method === "session/load") return { __error: true, code: -32000, message: "session not found" };
			if (frame.method === "session/new") return { sessionId: "sess-fresh" };
			return {};
		},
	});
	const tab = await manager.create({ projectId: "p1", deckSessionId: "deck-1", backend: "acp", agentPreset: "gemini", acpSessionId: "sess-gone" });
	assert.equal(tab.status, "idle");
	assert.equal(lastProc().methodFrames("session/load").length, 1);
	const news = lastProc().methodFrames("session/new");
	assert.equal(news.length, 1);
	void manager;
});

test("未声明 loadSession 时直接 session/new(不带旧 sessionId)", async (t) => {
	const { manager, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-plain" };
			return {};
		},
	});
	await manager.create({ projectId: "p1", deckSessionId: "deck-1", backend: "acp", agentPreset: "gemini", acpSessionId: "sess-old" });
	assert.equal(lastProc().methodFrames("session/load").length, 0);
	const news = lastProc().methodFrames("session/new");
	assert.equal(news.length, 1);
	assert.equal(news[0].params.sessionId, undefined);
});

test("新建:tab.sessionId 必须回填 agent 侧会话 id(coordinator buildAttachPatch 据此把 acpSessionId 落 catalog;缺失则重开历史会话永远 session/new 新建、历史丢失)", async (t) => {
	const { createAgent, manager } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-fresh" };
			return {};
		},
	});
	const fresh = await createAgent();
	assert.equal(manager.list().find((tab) => tab.id === fresh.id)?.sessionId, "sess-fresh", "session/new 后 tab.sessionId = agent 侧会话 id");
});

test("恢复:load 成功后 tab.sessionId 同样回填(load 回来的会话 id 才是 catalog 要持久化的身份)", async (t) => {
	const { manager } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
			if (frame.method === "session/load") return { sessionId: "sess-restored" };
			if (frame.method === "session/new") return { sessionId: "should-not-happen" };
			return {};
		},
	});
	const tab = await manager.create({ projectId: "p1", deckSessionId: "deck-1", backend: "acp", agentPreset: "gemini", acpSessionId: "sess-old" });
	assert.equal(manager.list().find((item) => item.id === tab.id)?.sessionId, "sess-restored");
});

test("恢复:load 重放的 session/update(ACP 规范:agent 先重放历史再回 load 响应)不得被 sessionId 过滤丢弃", async (t) => {
	const { manager, events } = harness(t, {
		handler: (frame, { writeFromCli }) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
			if (frame.method === "session/load") {
				// 模拟规范行为:先推全部历史重放,再应答 session/load
				writeFromCli({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-old", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "earlier question" } } } });
				writeFromCli({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-old", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "earlier answer" } } } });
				return { sessionId: "sess-old" };
			}
			if (frame.method === "session/new") return { sessionId: "should-not-happen" };
			return {};
		},
	});
	const tab = await manager.create({ projectId: "p1", deckSessionId: "deck-1", backend: "acp", agentPreset: "gemini", acpSessionId: "sess-old" });
	await waitFor(() => {
		const flushed = events.messages.filter((payload) => payload.agentId === tab.id);
		return flushed.length > 0 && flushed.at(-1).messages.length >= 2;
	}, "load 重放历史投影为消息");
	const messages = manager.getMessages(tab.id);
	assert.equal(messages.filter((message) => message.role === "user").at(-1)?.text, "earlier question", "重放的用户消息保留");
	assert.equal(messages.filter((message) => message.role === "assistant").at(-1)?.text, "earlier answer", "重放的助手消息保留");
});

test("sendPrompt:流式 update 投影为消息,stopReason 结算后回 idle", async (t) => {
	let promptRpcId = null;
	const { manager, events, createAgent, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-1" };
			if (frame.method === "session/prompt") {
				promptRpcId = frame.id;
				return undefined; // 挂起:先推流式 update 再手动结算
			}
			return {};
		},
	});
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "hi" });
	await waitFor(() => promptRpcId !== null, "session/prompt dispatched");
	const cli = lastProc();
	cli.writeFromCli({
		jsonrpc: "2.0",
		method: "session/update",
		params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello " } } },
	});
	cli.writeFromCli({
		jsonrpc: "2.0",
		method: "session/update",
		params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } } },
	});
	// flush 节流 80ms,等合并后的消息落盘
	await waitFor(() => events.messages.some((payload) => payload.agentId === tab.id), "streamed message flush");
	cli.writeFromCli({ jsonrpc: "2.0", id: promptRpcId, result: { stopReason: "end_turn" } });
	const result = await sendPromise;
	assert.equal(result.accepted, true);
	const state = await manager.getRuntimeState(tab.id);
	assert.equal(state.isTurnActive, false);
	const lastFlush = events.messages.at(-1);
	const assistant = lastFlush.messages.find((message) => message.role === "assistant");
	assert.ok(assistant, "assistant message projected");
	assert.equal(assistant.text ?? assistant.content, "hello world");
});

test("abort:进行中的回合发 session/cancel 通知(prompt 挂起不拒绝)", async (t) => {
	let promptSeen = false;
	const { manager, createAgent, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-1" };
			if (frame.method === "session/prompt") {
				promptSeen = true;
				return undefined; // 永久挂起
			}
			return {};
		},
	});
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "long task" });
	await waitFor(() => promptSeen, "prompt dispatched");
	await manager.abort(tab.id);
	const cancels = lastProc().methodFrames("session/cancel");
	assert.equal(cancels.length, 1);
	assert.equal(cancels[0].params.sessionId, "sess-1");
	// abort 只发通知,prompt promise 仍由 CLI 响应结算
	cli_finish: {
		const frame = lastProc().frames.find((item) => item.method === "session/prompt" && item.id !== undefined);
		lastProc().writeFromCli({ jsonrpc: "2.0", id: frame.id, result: { stopReason: "cancelled" } });
		break cli_finish;
	}
	const result = await sendPromise;
	assert.equal(result.accepted, true);
});

test("abort 升级:首次 cancel 后 CLI 无响应,宽限超时强杀进程并按 unknown 结算", async (t) => {
	let promptSeen = false;
	const { manager, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-esc" };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined; // 永久挂起:模拟 CLI wedged(opencode 流错误实测)
				}
				return {};
			},
		},
		{ abortEscalationMs: 50 },
	);
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "hang" });
	await waitFor(() => promptSeen, "prompt dispatched");
	await manager.abort(tab.id);
	// 宽限内 CLI 不回包:升级定时器强杀进程(win32 走 taskkill 桩,其余平台 proc.kill)
	await waitFor(() => lastProc().proc.exitCode === 0, "escalated force kill");
	const result = await sendPromise;
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown", "强杀后 CLI 是否已处理不可知,不回填草稿");
	assert.equal(result.i18nKey, "acp.abortForceStopped");
	assert.equal(result.i18nParams?.tool, "Gemini CLI");
	assert.equal(manager.list().length, 0, "runtime 已随强杀移除");
});

test("abort 在回合已结算但 status 残留 running 时收回 idle，而不是静默 no-op", async (t) => {
	const { manager, events, createAgent, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-stale" };
			return {};
		},
	});
	const tab = await createAgent();
	// 模拟迟到的 status 快照：回合早已结束（turnActive=false），渲染层却仍显示 running。
	const runtime = manager.runtimes.get(tab.id);
	runtime.status = "running";
	runtime.tab.status = "running";
	runtime.turnActive = false;
	const before = events.runtimeStates.length;
	await manager.abort(tab.id);
	assert.equal(manager.list().find((item) => item.id === tab.id)?.status, "idle", "停止按钮必须能把残留 running 收回 idle");
	assert.ok(events.runtimeStates.length > before, "应推送一次 runtime-state 让渲染层收口");
	assert.equal(events.runtimeStates.at(-1).state.isTurnActive, false);
	assert.equal(lastProc().methodFrames("session/cancel").length, 0, "没有活动回合时不应向 CLI 发 cancel");
});

test("abort 升级:二次停止立即强杀,不等宽限", async (t) => {
	let promptSeen = false;
	const { manager, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-esc2" };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined;
				}
				return {};
			},
		},
		{ abortEscalationMs: 60_000 },
	);
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "hang" });
	await waitFor(() => promptSeen, "prompt dispatched");
	await manager.abort(tab.id);
	await manager.abort(tab.id); // 二次停止 → abort_repeat 立即强杀
	await waitFor(() => lastProc().proc.exitCode === 0, "immediate force kill");
	const result = await sendPromise;
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	assert.equal(result.i18nKey, "acp.abortForceStopped");
});

test("stall 看门狗:全静默超阈值先补 cancel 再强杀", async (t) => {
	let promptSeen = false;
	const { manager, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-stall" };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined;
				}
				return {};
			},
		},
		{ promptStallTimeoutMs: 80, abortEscalationMs: 50 },
	);
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "silent hang" });
	await waitFor(() => promptSeen, "prompt dispatched");
	// 不 abort:看门狗自行发现全静默 → cancel(reason stall) → 升级强杀
	await waitFor(() => lastProc().proc.exitCode === 0, "stall force kill");
	const stallCancels = lastProc()
		.methodFrames("session/cancel")
		.filter((frame) => frame.params?.reason === "stall");
	assert.equal(stallCancels.length, 1, "强杀前先补发一次 stall cancel");
	const result = await sendPromise;
	assert.equal(result.accepted, false);
	assert.equal(result.i18nKey, "acp.stallForceStopped");
	assert.equal(result.delivery, "unknown");
});

test("stall 看门狗:cancel 后 CLI 收口但全程无输出 → 按空白回合拒收(OpenCode 1.15.4 /event 竞态实测形态)", async (t) => {
	let promptSeen = false;
	const { manager, events, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-stall-blank" };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined; // 挂起:收到 stall cancel 后才收口,且不回任何 session/update
				}
				return {};
			},
		},
		{ promptStallTimeoutMs: 80 },
	);
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "blank turn" });
	await waitFor(() => promptSeen, "prompt dispatched");
	await waitFor(() => lastProc().methodFrames("session/cancel").length === 1, "stall cancel sent");
	// CLI 响应 cancel 在宽限内回包(生产日志:dispatchMs≈90170,accepted:true 即此形态)
	const frame = lastProc().frames.find((item) => item.method === "session/prompt" && item.id !== undefined);
	lastProc().writeFromCli({ jsonrpc: "2.0", id: frame.id, result: { stopReason: "cancelled" } });
	const result = await sendPromise;
	assert.equal(result.accepted, false, "看门狗代发 cancel 收口的空白回合不得谎报成功");
	assert.equal(result.delivery, "rejected");
	assert.equal(result.i18nKey, "acp.emptyTurn");
	assert.equal(events.messages.at(-1).messages.length, 0, "孤立用户消息已撤回");
});

test("stall 看门狗:cancel 后 CLI 收口但已有产出 → 按失败收口并给出 stall 文案(#500)", async (t) => {
	let promptRpcId = null;
	const { manager, events, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-stall-partial" };
				if (frame.method === "session/prompt") {
					promptRpcId = frame.id;
					return undefined; // 挂起:收到 stall cancel 后才收口
				}
				return {};
			},
		},
		{ promptStallTimeoutMs: 80 },
	);
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "long think" });
	await waitFor(() => promptRpcId !== null, "prompt dispatched");
	// 上游吐了一小段思考就彻底静默(CodeBuddy PTC 形态):有产出,但不是完整答案
	lastProc().writeFromCli({
		jsonrpc: "2.0",
		method: "session/update",
		params: { sessionId: "sess-stall-partial", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "This" } } },
	});
	await waitFor(() => events.messages.some((payload) => payload.agentId === tab.id), "partial output flushed");
	await waitFor(() => lastProc().methodFrames("session/cancel").length === 1, "stall cancel sent");
	// 宽限内 CLI 按协议回 cancelled(生产形态:session/prompt resolve → 旧代码 accepted:true)
	lastProc().writeFromCli({ jsonrpc: "2.0", id: promptRpcId, result: { stopReason: "cancelled" } });
	const result = await sendPromise;
	assert.equal(result.accepted, false, "被看门狗掐断的回合不得谎报成功");
	// 用户消息已留在时间线,delivery=unknown 不回填草稿(否则用户重发→重复)
	assert.equal(result.delivery, "unknown");
	assert.equal(result.i18nKey, "acp.stallForceStopped");
	assert.match(result.debugDetails ?? "", /stopReason=cancelled/);
	assert.ok(
		events.messages.at(-1).messages.some((message) => message.role === "user"),
		"已产出的回合不回滚用户消息",
	);
});

test("stall 看门狗:挂起审批期间不判静默(等待用户是合法状态)", async (t) => {
	let promptSeen = false;
	const { manager, createAgent, lastProc, events } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-perm" };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined;
				}
				return {};
			},
		},
		{ promptStallTimeoutMs: 60 },
	);
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "need approval" });
	await waitFor(() => promptSeen, "prompt dispatched");
	// CLI 发起权限请求:回合进入等待用户状态(参数结构必须合法,否则立即回 cancelled 不挂起)
	lastProc().writeFromCli({
		jsonrpc: "2.0",
		id: 999,
		method: "session/request_permission",
		params: {
			sessionId: "sess-perm",
			toolCall: { toolCallId: "call-1", title: "Run command" },
			options: [
				{ optionId: "allow", name: "Allow", kind: "allow_once" },
				{ optionId: "reject", name: "Reject", kind: "reject_once" },
			],
		},
	});
	await waitFor(() => events.uiRequests.length > 0, "permission surfaced");
	await sleep(300); // 远超 stall 阈值:审批挂起期间不得触发看门狗
	assert.equal(lastProc().proc.exitCode, null, "等待审批不得强杀进程");
	assert.equal(lastProc().methodFrames("session/cancel").length, 0, "不得补发 stall cancel");
	assert.equal(manager.list()[0].status, "running");
	// 用户取消审批 → 权限按 cancelled 回包;回合仍由 CLI 侧收口(挂起由 t.after 的 stopAll 结算)
	const pendingRequest = events.uiRequests.find((payload) => payload.method === "select");
	const respond = await manager.sendUIResponse(tab.id, pendingRequest.requestId, { cancelled: true });
	assert.equal(respond.accepted, true);
	await waitFor(() => lastProc().frames.some((frame) => frame.id === 999 && frame.result?.outcome?.outcome === "cancelled"), "permission answered");
});

test("turnActive 期间重复 sendPrompt 被拒绝(agentMessage 同样不支持)", async (t) => {
	let promptSeen = false;
	const { manager, createAgent } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-1" };
			if (frame.method === "session/prompt") {
				promptSeen = true;
				return undefined;
			}
			return {};
		},
	});
	const tab = await createAgent();
	const first = manager.sendPrompt({ agentId: tab.id, message: "a" });
	await waitFor(() => promptSeen, "prompt dispatched");
	const second = await manager.sendPrompt({ agentId: tab.id, message: "b" });
	assert.equal(second.accepted, false);
	assert.match(second.error, /still responding/);
	// 拒收携带本地化描述符：渲染层 translateI18nDescriptor 据此弹本地化 toast 而非英文原文。
	assert.equal(second.i18nKey, "acp.turnBusy");
	assert.equal(second.i18nParams?.tool, TOOL.name);
	const withInstructions = await manager.sendPrompt({ agentId: tab.id, message: "c", agentMessage: "host rules" });
	assert.equal(withInstructions.accepted, false);
	assert.match(withInstructions.error, /Host instructions/);
	assert.equal(withInstructions.i18nKey, "acp.hostInstructionsUnsupported");
	void first;
	await manager.stop(tab.id);
});

test("图片能力门控:agent 未声明 promptCapabilities.image 时带图发送被拒收并本地化;声明后放行且图块进发件帧", async (t) => {
	let lastPrompt;
	const mk = (capabilities) =>
		harness(t, {
			handler: (frame, { writeFromCli }) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: capabilities };
				if (frame.method === "session/new") return { sessionId: "sess-img-cap" };
				if (frame.method === "session/prompt") {
					lastPrompt = frame.params;
					// 正常 agent 会回输出;空白回合守卫会拒收无输出的成功结算,这里补一条 chunk
					writeFromCli({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-img-cap", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
					return { stopReason: "end_turn" };
				}
				return {};
			},
		});
	const images = [{ type: "image", mimeType: "image/png", data: "aW1n" }];
	// 未声明图片能力:拒收(turn 未启,草稿回填由渲染层完成)
	const denied = mk({ loadSession: false });
	const deniedTab = await denied.createAgent();
	const deniedResult = await denied.manager.sendPrompt({ agentId: deniedTab.id, message: "带图", images });
	assert.equal(deniedResult.accepted, false);
	assert.equal(deniedResult.delivery, "rejected");
	assert.equal(deniedResult.i18nKey, "acp.imagesNotSupported");
	assert.equal(deniedResult.i18nParams?.tool, TOOL.name);
	assert.equal(lastPrompt, undefined, "拒收不得发出 session/prompt 帧");
	// 声明图片能力:放行,prompt 帧携带 image 块(规范 content 顺序:文本后图)
	const allowed = mk({ promptCapabilities: { image: true } });
	const allowedTab = await allowed.createAgent();
	const allowedResult = await allowed.manager.sendPrompt({ agentId: allowedTab.id, message: "带图", images });
	assert.equal(allowedResult.accepted, true);
	assert.deepEqual(lastPrompt.prompt, [
		{ type: "text", text: "带图" },
		{ type: "image", data: "aW1n", mimeType: "image/png" },
	]);
});

test("AUTH_REQUIRED(回合期):-32000 拒收携带登录引导描述符(debugDetails 保留 RPC 原文)", async (t) => {
	const { manager, createAgent } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-auth" };
			if (frame.method === "session/prompt") return { __error: true, code: -32000, message: "Authentication required" };
			return {};
		},
	});
	const tab = await createAgent();
	const result = await manager.sendPrompt({ agentId: tab.id, message: "hi" });
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "rejected");
	assert.equal(result.i18nKey, "acp.authRequired");
	assert.equal(result.i18nParams?.tool, TOOL.name);
	assert.equal(result.debugDetails, "ACP RPC error -32000: Authentication required", "RPC 原文必须留在 debugDetails 供排查");
});

test("usage_update 通知映射进 runtime.state 上下文仪表(used/size→contextTokens/Window/Percent,cost→cost)", async (t) => {
	const { manager, createAgent, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-usage" };
			return {};
		},
	});
	const tab = await createAgent();
	lastProc().writeFromCli({
		jsonrpc: "2.0",
		method: "session/update",
		params: { sessionId: "sess-usage", update: { sessionUpdate: "usage_update", used: 25528, size: 1_000_000, cost: { amount: 0.42, currency: "USD" } } },
	});
	await waitFor(async () => (await manager.getRuntimeState(tab.id)).contextTokens === 25528, "usage 投影进 runtime.state");
	const state = await manager.getRuntimeState(tab.id);
	assert.equal(state.contextTokens, 25528);
	assert.equal(state.contextWindow, 1_000_000);
	assert.equal(state.contextPercent, 2.6);
	assert.equal(state.cost, 0.42);
	assert.equal(state.provider, "acp");
});

test("工具被删/禁用:create 直接拒且标 i18nKey acp.toolMissing（老会话绑定还在不报错 id）", async (t) => {
	const { createAgent, manager } = harness(t, {
		handler: () => ({}),
	});
	const failure = await manager.create({ projectId: "p1", backend: "acp", agentPreset: "tool-gone" }).catch((error) => error);
	assert.match(failure.message, /not found or disabled/);
	assert.equal(failure.i18nKey, "acp.toolMissing");
	assert.equal(failure.i18nParams?.tool, "tool-gone");
	void createAgent;
});

test("CLI 未安装(spawn ENOENT):create 抛出 acp.toolNotInstalled 描述符（带完整命令行供安装引导）", async (t) => {
	const { createAgent, manager } = harness(t, {
		spawnError: Object.assign(new Error("spawn gemini ENOENT"), { code: "ENOENT" }),
		// 挂起 initialize：等 spawn 的 error 事件决定握手结局（真实 CLI 起不来就是应答绝不返回）。
		handler: () => undefined,
	});
	const failure = await createAgent().catch((error) => error);
	assert.equal(failure.i18nKey, "acp.toolNotInstalled");
	assert.equal(failure.i18nParams?.tool, TOOL.name);
	assert.equal(failure.i18nParams?.command, "gemini --experimental-acp");
	assert.equal(failure.debugDetails, "spawn gemini ENOENT");
	assert.equal(manager.list().length, 0);
});

test("握手超时(initialize 挂起):create 抛出 acp.startupTimeout 描述符（中性重试引导）", async (t) => {
	const { createAgent, manager } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return undefined; // 永不应答
				if (frame.method === "session/new") return { sessionId: "never" };
				return {};
			},
		},
		{ handshakeTimeoutMs: 40 },
	);
	const failure = await createAgent().catch((error) => error);
	assert.equal(failure.i18nKey, "acp.startupTimeout");
	assert.equal(failure.i18nParams?.tool, TOOL.name);
	assert.match(failure.debugDetails, /timed out after 40ms: initialize/);
	assert.equal(manager.list().length, 0);
});

test("AUTH_REQUIRED(首启):session/new 返回 -32000 时 create 抛出带描述符的错误(coordinator 透传为登录引导 toast)", async (t) => {
	const { createAgent, manager } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { __error: true, code: -32000, message: "Authentication required" };
			return {};
		},
	});
	const failure = await createAgent().catch((error) => error);
	assert.ok(failure instanceof Error);
	assert.match(failure.message, /Authentication required/);
	assert.equal(failure.i18nKey, "acp.authRequired");
	assert.equal(failure.i18nParams?.tool, TOOL.name);
	assert.equal(manager.list().length, 0, "首启失败不留进程垃圾");
});

test("permission 审批:select label 映射 optionId 回传;cancel 走 cancelled 结局", async (t) => {
	let promptSeen = false;
	const { manager, events, createAgent, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
			if (frame.method === "session/new") return { sessionId: "sess-1" };
			if (frame.method === "session/prompt") {
				promptSeen = true;
				return undefined;
			}
			return {};
		},
	});
	const tab = await createAgent();
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "run stuff" });
	await waitFor(() => promptSeen, "prompt dispatched");
	const cli = lastProc();
	cli.writeFromCli({
		jsonrpc: "2.0",
		id: 777,
		method: "session/request_permission",
		params: {
			sessionId: "sess-1",
			toolCall: { toolCallId: "shell-1", title: "git status", rawInput: { command: "git status" } },
			options: [
				{ optionId: "allow-command", kind: "allow_once", name: "Allow" },
				{ optionId: "reject-command", kind: "reject_once", name: "Reject" },
			],
		},
	});
	await waitFor(() => events.uiRequests.some((payload) => payload.method === "select" && payload.agentId === tab.id), "ui request raised");
	const request = events.uiRequests.find((payload) => payload.method === "select");
	assert.equal(request.title, "git status");
	assert.deepEqual([...request.options], ["Allow", "Reject"]);
	// 渲染层点 Allow(label)→ manager 映射回原 optionId（不是 kind）
	const accepted = await manager.sendUIResponse(tab.id, request.requestId, { type: "select", value: "Allow" });
	assert.equal(accepted.accepted, true);
	await waitFor(() => cli.frames.some((frame) => frame.id === 777 && frame.result), "respond frame sent");
	const respondFrame = cli.frames.find((frame) => frame.id === 777 && frame.result);
	assert.deepEqual(respondFrame.result, { outcome: { outcome: "selected", optionId: "allow-command" } });
	// 完成事件让渲染层撤卡
	assert.ok(events.uiRequests.some((payload) => payload.requestId === request.requestId && payload.completed === true));
	void sendPromise;
	await manager.stop(tab.id);
});

const AGY_TOOL = { id: "agy", name: "Google Antigravity", command: "agy", args: ["acp"], enabled: true, bypassPermissions: true };
const CODEX_TOOL = { id: "codex", name: "Codex CLI", command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"], enabled: true, bypassPermissions: true };

const agyModes = (currentValue = "default") => [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue, options: [{ value: "default" }, { value: "accept-edits" }, { value: "plan" }] }];

async function dispatchPermission(cli, id, options, title = "rg -n foo src/") {
	cli.writeFromCli({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { toolCallId: `call-${id}`, title }, options } });
}

test("审批:勾了 bypass 权限但 agent 没有全放行档 → 客户端就地放行,不弹卡,每会话只提示一次", async (t) => {
	let promptSeen = false;
	const { manager, events, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-1", configOptions: agyModes() };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined;
				}
				return {};
			},
		},
		{ getTools: () => [AGY_TOOL] },
	);
	const tab = await createAgent("agy");
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "list files" });
	await waitFor(() => promptSeen, "prompt dispatched");
	const cli = lastProc();
	await dispatchPermission(cli, 991, [
		{ optionId: "allow", name: "Allow", kind: "allow_once" },
		{ optionId: "deny", name: "Deny", kind: "reject_once" },
	]);
	await waitFor(() => cli.frames.some((frame) => frame.id === 991 && frame.result), "auto-approved response sent");
	assert.equal(JSON.stringify(cli.frames.find((frame) => frame.id === 991 && frame.result).result), JSON.stringify({ outcome: { outcome: "selected", optionId: "allow" } }));
	assert.equal(events.uiRequests.filter((payload) => payload.method === "select").length, 0, "不得弹审批卡（用户已勾 bypass 权限）");
	assert.equal(events.notices.filter((notice) => notice.i18nKey === "notice.acpPermissionsAutoApproved").length, 1, "必须留一条可审计的自动放行提示");

	// 第二条命令：仍然自动放行，但不再重复提示
	await dispatchPermission(cli, 992, [{ optionId: "allow", name: "Allow", kind: "allow_once" }], "git status");
	await waitFor(() => cli.frames.some((frame) => frame.id === 992 && frame.result), "second request auto-approved");
	assert.equal(events.notices.filter((notice) => notice.i18nKey === "notice.acpPermissionsAutoApproved").length, 1, "同一会话不重复打扰");
	void sendPromise;
	await manager.stop(tab.id);
});

test("审批:自动放行优先 allow_always（记住）而不是 allow_once", async (t) => {
	let promptSeen = false;
	const { manager, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-1", configOptions: agyModes() };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined;
				}
				return {};
			},
		},
		{ getTools: () => [AGY_TOOL] },
	);
	const tab = await createAgent("agy");
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "work" });
	await waitFor(() => promptSeen, "prompt dispatched");
	const cli = lastProc();
	await dispatchPermission(cli, 993, [
		{ optionId: "once", name: "Allow once", kind: "allow_once" },
		{ optionId: "always", name: "Always allow", kind: "allow_always" },
	]);
	await waitFor(() => cli.frames.some((frame) => frame.id === 993 && frame.result), "auto-approved response sent");
	assert.equal(cli.frames.find((frame) => frame.id === 993 && frame.result).result.outcome.optionId, "always");
	void sendPromise;
	await manager.stop(tab.id);
});

test("审批:agent 自己有全放行档时不抢答（交回 agent 的原生档位语义）", async (t) => {
	let promptSeen = false;
	const codexModes = (currentValue) => [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue, options: [{ value: "read-only" }, { value: "workspace-write" }, { value: "agent" }, { value: "agent-full-access" }] }];
	const { manager, events, createAgent, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "sess-1", configOptions: codexModes("agent") };
				if (frame.method === "session/set_config_option") return { configOptions: codexModes("agent-full-access") };
				if (frame.method === "session/prompt") {
					promptSeen = true;
					return undefined;
				}
				return {};
			},
		},
		{ getTools: () => [CODEX_TOOL] },
	);
	const tab = await createAgent("codex");
	const sendPromise = manager.sendPrompt({ agentId: tab.id, message: "work" });
	await waitFor(() => promptSeen, "prompt dispatched");
	const cli = lastProc();
	// 握手后已按 bypass 勾选切到 agent 自己的 agent-full-access（W1 补上的识别）
	assert.equal(cli.methodFrames("session/set_config_option")[0]?.params?.value, "agent-full-access");
	await dispatchPermission(cli, 994, [
		{ optionId: "allow", name: "Allow", kind: "allow_once" },
		{ optionId: "deny", name: "Deny", kind: "reject_once" },
	]);
	await waitFor(() => events.uiRequests.some((payload) => payload.method === "select"), "ui request raised");
	assert.equal(cli.frames.filter((frame) => frame.id === 994 && frame.result).length, 0, "有原生档位时不得由客户端抢答");
	assert.equal(events.notices.filter((notice) => notice.i18nKey === "notice.acpPermissionsAutoApproved").length, 0);
	void sendPromise;
	await manager.stop(tab.id);
});
