import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as drain } from "node:timers/promises";
import { harness, waitFor } from "./helpers/acpAgentHarness.mjs";

const TOOL = { id: "native-codex", name: "Codex App Server", command: "codex", args: ["app-server"], protocol: "codex-app-server", enabled: true };
const MODEL = { id: "codex-test", model: "codex-test", displayName: "Codex test", supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Medium" }], defaultReasoningEffort: "medium", inputModalities: ["text", "image"], isDefault: true };
const THREAD = { id: "thread-1", turns: [] };

function nativeHarness(t, overrides = {}, deps = {}) {
	return harness(
		t,
		{
			handler(frame, io) {
				if (Object.hasOwn(overrides, frame.method)) return overrides[frame.method](frame, io);
				if (frame.method === "initialize") return { userAgent: "codex-test" };
				if (frame.method === "model/list") return { data: [MODEL], nextCursor: null };
				if (frame.method === "thread/start" || frame.method === "thread/resume") return { thread: THREAD, model: MODEL.model, reasoningEffort: "medium", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite", networkAccess: false } };
				if (frame.method === "turn/start") return { turn: { id: "turn-1", items: [], status: "inProgress" } };
				if (frame.method === "turn/interrupt") {
					io.writeFromCli({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "interrupted", items: [] } } });
					return {};
				}
				return undefined;
			},
		},
		{ getTools: () => [TOOL], ...deps },
	);
}

function notify(cli, method, params) {
	cli.writeFromCli({ method, params: { threadId: "thread-1", turnId: "turn-1", ...params } });
}

function complete(cli) {
	notify(cli, "turn/completed", { turn: { id: "turn-1", status: "completed", items: [] } });
}

/** 复用真实连接、管理器和内存管道，模拟原生 Codex 长回合，不启动用户 CLI。 */
async function waitingTurn(t, deps = {}, overrides = {}) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
	t.after(() => setup.procs.forEach((cli) => cli.proc.kill()));
	const setup = nativeHarness(t, overrides, { promptTurnTimeoutMs: 100_000, ...deps });
	const tab = await setup.createAgent(TOOL.id);
	const cli = setup.lastProc();
	const send = () => setup.manager.sendPrompt({ agentId: tab.id, message: "keep this turn" });
	const pending = send();
	await drain();
	const notice = async () => (await setup.manager.getRuntimeState(tab.id)).codexWait;
	const reply = async (notice, confirmed = true) => (await setup.manager.sendUIResponse(tab.id, notice.requestId, { confirmed })).accepted;
	return { ...setup, tab, cli, pending, send, notice, reply, advance: (ms) => t.mock.timers.tick(ms) };
}

test("native wait: tool completion, default silence, 60s warning cap and repeated extensions never resend", async (t) => {
	const { cli, pending, notice, reply, advance } = await waitingTurn(t, { promptTurnTimeoutMs: undefined });
	const item = { type: "commandExecution", id: "tool", command: "git status" };
	notify(cli, "item/started", { item });
	advance(12_000);
	notify(cli, "item/completed", { item: { ...item, exitCode: 0 } });
	const progress = Date.now();
	advance(182_800);
	assert.equal(cli.methodFrames("turn/interrupt").length, 0);
	advance(267_200);
	const half = await notice();
	assert.equal(half.phase, "model");
	assert.equal(half.actionable, false);
	assert.equal(await reply(half), false);
	advance(389_999);
	assert.equal((await notice()).actionable, false);
	advance(1);
	for (let i = 0; i < 2; i++) {
		const choice = await notice();
		assert.equal(choice.deadline - Date.now(), 60_000);
		assert.equal(choice.lastProgressAt, progress);
		assert.equal(await reply(choice), true);
		assert.equal(await reply(choice), false);
		assert.equal(await notice(), null);
		advance(840_000);
	}
	const old = await notice();
	notify(cli, "item/agentMessage/delta", { itemId: "a", delta: "done" });
	assert.equal(await notice(), null);
	assert.equal(await reply(old), false);
	complete(cli);
	assert.equal((await pending).accepted, true);
	assert.equal(cli.methodFrames("turn/start").length, 1);
	assert.equal(cli.methodFrames("turn/interrupt").length, 0);
});

test("native wait: extension before ACK renews the start RPC too; late ACK invalidates its prompt", async (t) => {
	const { cli, advance, reply, notice, pending } = await waitingTurn(t, {}, { "turn/start": () => undefined });
	advance(90_000);
	const ack = await notice();
	assert.equal(ack.phase, "ack");
	assert.equal(await reply(ack), true);
	advance(90_000);
	await drain();
	const second = await notice();
	assert.equal(second.phase, "ack");
	cli.writeFromCli({ id: cli.methodFrames("turn/start")[0].id, result: { turn: { id: "turn-1" } } });
	await drain();
	assert.equal(await reply(second), false);
	advance(50_000);
	assert.equal((await notice()).phase, "model");
	notify(cli, "item/agentMessage/delta", { itemId: "a", delta: "ok" });
	complete(cli);
	assert.equal((await pending).accepted, true);
	assert.equal(cli.methodFrames("turn/start").length, 1);
});

test("native wait: keeping the original deadline survives immediate interrupt completion, even with no output", async (t) => {
	const { advance, notice, reply, cli, pending, manager, tab } = await waitingTurn(t);
	advance(90_000);
	const choice = await notice();
	notify(cli, "ping", {});
	notify(cli, "thread/name/updated", { threadName: "renamed" });
	notify(cli, "thread/tokenUsage/updated", { turnId: "other", tokenUsage: {} });
	await drain();
	assert.equal((await notice()).requestId, choice.requestId);
	assert.equal(await reply(choice, false), true);
	assert.equal(await notice(), null);
	assert.equal(await reply(choice), false);
	advance(10_000);
	await drain();
	advance(5); // Windows 模拟进程的有序退出宽限。
	const result = await pending;
	assert.equal(result.i18nKey, "acp.turnTimeout");
	assert.equal(result.delivery, "unknown");
	assert.equal(JSON.parse(result.debugDetails).reason, "deadline");
	assert.equal(cli.methodFrames("turn/interrupt").length, 1);
	assert.equal(manager.getMessages(tab.id)[0].text, "keep this turn");
});

test("native wait: shorter silence budget refreshes independently of real progress; no empty-turn fallback", async (t) => {
	const { cli, advance, notice, reply, pending } = await waitingTurn(t, { promptStallTimeoutMs: 20_000 });
	advance(18_000);
	assert.equal(await reply(await notice()), true);
	advance(19_999);
	assert.equal(cli.methodFrames("turn/interrupt").length, 0);
	advance(1);
	const result = await pending;
	assert.equal(result.i18nKey, "acp.stallForceStopped");
	assert.equal(result.delivery, "unknown");
	const details = JSON.parse(result.debugDetails);
	assert.equal(details.silentMs, 38_000);
	assert.equal(details.budgetUsedMs, 20_000);
	assert.equal(details.extensions, 1);
	assert.equal(cli.methodFrames("turn/interrupt").length, 1);
});

test("native wait: overlapping tools and confirmed children suppress only short silence, never unrelated thread updates", async (t) => {
	const { cli, advance, notice, reply, pending } = await waitingTurn(t, { promptStallTimeoutMs: 20_000 });
	const item = (type, id, data = {}, method = "item/completed") => notify(cli, method, { item: { type, id, ...data } });
	item("commandExecution", "cmd", { command: "git status" }, "item/started");
	advance(50_000);
	assert.equal((await notice()).phase, "tool");
	item("collabAgentToolCall", "call", {}, "item/started");
	item("commandExecution", "cmd", { exitCode: 0 });
	advance(50_000);
	assert.equal((await notice()).phase, "subagent");
	item("collabAgentToolCall", "call", { agentsStates: { a: { status: "pendingInit" }, b: { status: "running" } } });
	item("subAgentActivity", "act", { agentThreadId: "c", kind: "started" });
	item("subAgentActivity", "act2", { agentThreadId: "c", kind: "interacted" });
	item("collabAgentToolCall", "poll", { agentsStates: { a: { status: "errored" }, b: { status: "completed" } } });
	advance(90_000);
	const child = await notice();
	assert.equal(child.phase, "subagent");
	assert.equal(child.deadline - Date.now(), 10_000);
	notify(cli, "item/completed", { threadId: "other", item: { type: "subAgentActivity", agentThreadId: "c", kind: "completed" } });
	assert.equal((await notice()).requestId, child.requestId);
	item("subAgentActivity", "act3", { agentThreadId: "c", kind: "interrupted" });
	assert.equal(await reply(child), false);
	advance(10_000);
	assert.equal((await notice()).phase, "model");
	assert.equal(cli.methodFrames("turn/interrupt").length, 0);
	notify(cli, "item/agentMessage/delta", { itemId: "a", delta: "done" });
	complete(cli);
	assert.equal((await pending).accepted, true);
});

test("native wait: pending approval withdraws reminders, then stop invalidates the next one", async (t) => {
	const { cli, advance, notice, reply, pending, manager, tab, events } = await waitingTurn(t);
	advance(90_000);
	const old = await notice();
	cli.writeFromCli({ id: "approval", method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId: "turn-1", itemId: "cmd", command: "git status" } });
	await drain();
	assert.equal(await notice(), null);
	assert.equal(await reply(old), false);
	for (let i = 0; i < 25; i++) advance(5000);
	assert.equal(cli.methodFrames("turn/interrupt").length, 0);
	const request = events.uiRequests.find((event) => event.method === "select");
	await manager.sendUIResponse(tab.id, request.requestId, { value: "Allow once" });
	advance(90_000);
	const current = await notice();
	assert.equal(current.actionable, true);
	await manager.abort(tab.id);
	assert.equal(await reply(current), false);
	assert.equal((await pending).accepted, true);
	assert.equal(await notice(), null);
	assert.equal(cli.methodFrames("turn/interrupt").length, 1);
});

test("native wait: disconnect before ACK is unknown and never retried", async (t) => {
	const { cli, advance, notice, reply, pending, spawnCalls, manager, tab } = await waitingTurn(t, { readAcpTurnRetrySettings: () => ({ enabled: true, maxRetries: 2 }) }, { "turn/start": () => undefined });
	advance(90_000);
	const old = await notice();
	cli.proc.stdout.end();
	const result = await pending;
	assert.equal(await reply(old), false);
	assert.equal(result.i18nKey, "acp.turnDisconnected");
	assert.equal(result.delivery, "unknown");
	assert.equal(JSON.parse(result.debugDetails).phase, "ack");
	assert.equal(manager.getMessages(tab.id)[0].text, "keep this turn");
	assert.equal(spawnCalls.length, 1);
});

test("native wait: unresponsive silence cancellation still escalates after five seconds", async (t) => {
	const { advance, pending, cli } = await waitingTurn(t, { promptStallTimeoutMs: 20_000 }, { "turn/interrupt": () => ({}) });
	advance(20_000);
	assert.equal(cli.methodFrames("turn/interrupt").length, 1);
	advance(4999);
	assert.equal(cli.proc.exitCode, null);
	advance(1);
	await drain();
	advance(5);
	const result = await pending;
	assert.equal(result.i18nKey, "acp.stallForceStopped");
	assert.equal(result.delivery, "unknown");
	assert.equal(JSON.parse(result.debugDetails).escalated, true);
	assert.equal(cli.methodFrames("turn/interrupt").length, 1);
	assert.notEqual(cli.proc.exitCode, null);
});

test("native wait: concurrent sessions and later turns cannot reuse a choice", async (t) => {
	const { advance, pending, cli, manager, tab, notice, reply, send, createAgent, lastProc } = await waitingTurn(t);
	const other = await createAgent(TOOL.id);
	const otherCli = lastProc();
	const second = manager.sendPrompt({ agentId: other.id, message: "second" });
	await drain();
	advance(90_000);
	const choice = await notice();
	const otherNotice = (await manager.getRuntimeState(other.id)).codexWait;
	assert.equal((await manager.sendUIResponse(other.id, choice.requestId, { confirmed: true })).accepted, false);
	assert.equal(await reply(choice), true);
	assert.equal((await manager.getRuntimeState(other.id)).codexWait.requestId, otherNotice.requestId);
	for (const proc of [cli, otherCli]) {
		notify(proc, "item/agentMessage/delta", { itemId: "a", delta: "done" });
		complete(proc);
	}
	assert.equal((await pending).accepted, true);
	assert.equal((await second).accepted, true);
	const next = send();
	await drain();
	advance(90_000);
	assert.equal(await reply(choice), false);
	assert.equal((await notice()).actionable, true);
	await manager.abort(tab.id);
	await next;
});

test("manager launches the user's native CLI and projects the native turn through the existing session lifecycle", async (t) => {
	const envPrefixes = [];
	const { manager, createAgent, spawnCalls, lastProc } = nativeHarness(
		t,
		{},
		{
			piLocator: {
				createInvocation: (command, args) => ({ command, args, shell: false, pathPrefix: "C:/user/node" }),
				createProcessEnv: (_proxy, prefix) => {
					envPrefixes.push(prefix);
					return { PATH: prefix };
				},
			},
		},
	);
	const tab = await createAgent(TOOL.id);
	assert.equal(tab.sessionId, "thread-1");
	assert.equal(spawnCalls[0].command, "codex");
	assert.equal(spawnCalls[0].args.join(" "), "app-server");
	assert.deepEqual(envPrefixes, ["C:/user/node"]);
	assert.equal(lastProc().methodFrames("session/new").length, 0);
	assert.ok(lastProc().frames.every((frame) => !("jsonrpc" in frame)));
	const send = manager.sendPrompt({ agentId: tab.id, message: "hello" });
	await waitFor(() => lastProc().methodFrames("turn/start").length === 1, "native turn dispatched");
	notify(lastProc(), "item/agentMessage/delta", { itemId: "answer", delta: "Native answer" });
	complete(lastProc());
	assert.equal((await send).accepted, true);
	assert.equal((await manager.getRuntimeState(tab.id)).isTurnActive, false);
	assert.equal(manager.getMessages(tab.id).find((message) => message.role === "assistant")?.text, "Native answer");
	await manager.stop(tab.id);
	assert.equal(lastProc().proc.stdin.writableEnded, true);
	assert.notEqual(lastProc().proc.exitCode, null);
});

test("native reverse approvals use the existing UI and stop sends exactly one native interrupt", async (t) => {
	const { manager, createAgent, lastProc, events } = nativeHarness(t);
	const tab = await createAgent(TOOL.id);
	const send = manager.sendPrompt({ agentId: tab.id, message: "check status" });
	await waitFor(() => lastProc().methodFrames("turn/start").length === 1);
	lastProc().writeFromCli({ id: "approve-1", method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId: "turn-1", itemId: "cmd-1", command: "git status", cwd: "D:/proj-p1" } });
	await waitFor(() => events.uiRequests.some((event) => event.method === "select"), "approval UI");
	assert.equal(
		lastProc().frames.find((frame) => frame.id === "approve-1"),
		undefined,
		"must not auto-approve default CLI permissions",
	);
	const request = events.uiRequests.find((event) => event.method === "select");
	assert.equal((await manager.sendUIResponse(tab.id, request.requestId, { type: "select", value: "Allow once" })).accepted, true);
	await waitFor(() => lastProc().frames.some((frame) => frame.id === "approve-1"));
	assert.deepEqual(lastProc().frames.find((frame) => frame.id === "approve-1").result, { decision: "accept" });
	assert.ok(events.uiRequests.some((event) => event.requestId === request.requestId && event.completed));
	await manager.abort(tab.id);
	await send;
	assert.equal(lastProc().methodFrames("turn/interrupt").length, 1);
	assert.equal(lastProc().methodFrames("session/cancel").length, 0);
	assert.equal((await manager.getRuntimeState(tab.id)).isTurnActive, false);
});

test("native stop defers sends until turn/completed, then accepts the next prompt on the same thread", async (t) => {
	let turn = 0;
	const { manager, tab, cli, pending, advance, spawnCalls } = await waitingTurn(
		t,
		{},
		{
			"turn/start": () => ({ turn: { id: `turn-${++turn}`, status: "inProgress", items: [] } }),
			"turn/interrupt": () => ({}), // ACK only: the old turn still owns the thread.
		},
	);
	const followUp = { agentId: tab.id, message: "after stop" };
	await manager.abort(tab.id);
	await drain();
	const interrupts = cli.methodFrames("turn/interrupt");
	assert.equal(interrupts.length, 1);
	assert.deepEqual(interrupts[0].params, { threadId: THREAD.id, turnId: "turn-1" });
	const deferred = await manager.sendPrompt(followUp);
	assert.equal(deferred.accepted, false);
	assert.equal(deferred.deferral, "abort-in-progress");
	assert.equal(cli.methodFrames("turn/start").length, 1);

	const interrupted = { turn: { id: "turn-1", status: "interrupted", items: [] } };
	notify(cli, "turn/completed", interrupted);
	assert.equal((await pending).accepted, true);
	const next = manager.sendPrompt(followUp);
	await drain();
	const starts = cli.methodFrames("turn/start");
	assert.equal(starts.length, 2, "the follow-up must reach the original CLI without closing the agent");
	assert.equal(starts[1].params.threadId, THREAD.id);
	assert.equal(starts[1].params.input[0].text, followUp.message);

	// Neither a late completion nor the previous stop's escalation timer may finish turn 2.
	notify(cli, "turn/completed", interrupted);
	advance(5001);
	await drain();
	assert.equal((await manager.getRuntimeState(tab.id)).isTurnActive, true);
	notify(cli, "item/agentMessage/delta", { turnId: "turn-2", itemId: "reply", delta: "second answer" });
	notify(cli, "turn/completed", { turnId: "turn-2", turn: { id: "turn-2", status: "completed", items: [] } });
	assert.equal((await next).accepted, true);
	assert.equal(manager.getMessages(tab.id).at(-1).text, "second answer");
	assert.equal(spawnCalls.length, 1);
});

test("unconfirmed native turn timeout kills the owned process without reconnecting or resending", async (t) => {
	const { manager, createAgent, lastProc, spawnCalls } = nativeHarness(t, { "turn/start": () => undefined }, { promptTurnTimeoutMs: 30, readAcpTurnRetrySettings: () => ({ enabled: true, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 1 }) });
	const tab = await createAgent(TOOL.id);
	const result = await manager.sendPrompt({ agentId: tab.id, message: "do not replay an uncertain request" });
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	assert.equal(result.i18nKey, "acp.turnTimeout");
	await waitFor(() => lastProc().proc.exitCode !== null, "owned CLI terminated");
	assert.equal(manager.list()[0].status, "error");
	assert.equal(spawnCalls.length, 1);
	assert.equal(lastProc().methodFrames("turn/start").length, 1);
	assert.equal((await manager.sendPrompt({ agentId: tab.id, message: "next" })).accepted, false);
});

test("confirmed turn timeout also closes the CLI instead of replaying an uncertain execution", async (t) => {
	const { manager, createAgent, lastProc, spawnCalls } = nativeHarness(t, { "turn/interrupt": () => ({}), "turn/completed": () => undefined }, { promptTurnTimeoutMs: 30, readAcpTurnRetrySettings: () => ({ enabled: true, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 1 }) });
	const tab = await createAgent(TOOL.id);
	const result = await manager.sendPrompt({ agentId: tab.id, message: "execution may have started" });
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	assert.equal(result.i18nKey, "acp.turnTimeout");
	await waitFor(() => lastProc().proc.exitCode !== null, "uncertain CLI terminated");
	assert.equal(manager.list()[0].status, "error");
	assert.equal(spawnCalls.length, 1);
	assert.equal(lastProc().methodFrames("turn/start").length, 1);
	assert.equal(lastProc().methodFrames("turn/interrupt").length, 1);
});

test("native reasoning and retry events without timeline output refresh only the matching turn's stall clock", async (context) => {
	context.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000_000 });
	context.after(() => lastProc().proc.kill());
	const { manager, createAgent, lastProc } = nativeHarness(context, {}, { promptStallTimeoutMs: 60_000 });
	const tab = await createAgent(TOOL.id);
	const pending = manager.sendPrompt({ agentId: tab.id, message: "think" });
	await drain();
	const cli = lastProc();
	context.mock.timers.tick(50_000);
	notify(cli, "item/started", { item: { type: "reasoning", id: "reason", summary: [] } });
	context.mock.timers.tick(50_000);
	notify(cli, "error", { willRetry: true, error: { message: "retrying" } });
	context.mock.timers.tick(50_000);
	assert.equal(cli.methodFrames("turn/interrupt").length, 0);
	assert.equal(manager.getMessages(tab.id).length, 1);
	notify(cli, "item/started", { turnId: "old", item: { type: "reasoning", id: "old" } });
	notify(cli, "error", { threadId: "other", willRetry: true });
	notify(cli, "thread/tokenUsage/updated", { turnId: "old", tokenUsage: { last: { totalTokens: 123 } } });
	await drain();
	context.mock.timers.tick(10_000);
	assert.equal(cli.methodFrames("turn/interrupt").length, 1);
	assert.equal((await pending).accepted, false);
});

test("native turn/start acknowledgement alone prevents reconnect and replay on disconnect", async (context) => {
	const { manager, createAgent, lastProc, spawnCalls } = nativeHarness(context, {}, { readAcpTurnRetrySettings: () => ({ enabled: true, maxRetries: 1, baseDelayMs: 200 }), promptTurnTimeoutMs: 1000 });
	const tab = await createAgent(TOOL.id);
	const pending = manager.sendPrompt({ agentId: tab.id, message: "already submitted" });
	await drain();
	lastProc().proc.stdout.end();
	const result = await pending;
	assert.equal(spawnCalls.length, 1);
	assert.equal(result.delivery, "unknown");
	assert.equal(manager.getMessages(tab.id).find((message) => message.role === "user")?.text, "already submitted");
});

test("an unsolicited interrupted native turn stays visible as an unknown delivery failure", async (t) => {
	const { manager, createAgent, lastProc } = nativeHarness(t);
	const tab = await createAgent(TOOL.id);
	const pending = manager.sendPrompt({ agentId: tab.id, message: "run a change" });
	await waitFor(() => lastProc().methodFrames("turn/start").length === 1);
	notify(lastProc(), "item/agentMessage/delta", { itemId: "answer", delta: "Partial work" });
	notify(lastProc(), "turn/completed", { turn: { id: "turn-1", status: "interrupted", items: [] } });
	const result = await pending;
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	assert.equal(result.i18nKey, "acp.turnInterrupted");
	const messages = manager.getMessages(tab.id);
	assert.equal(messages.find((message) => message.role === "assistant")?.stopReason, "error");
	assert.ok(messages.some((message) => message.meta?.i18nKey === "acp.turnInterrupted"));
	assert.equal(lastProc().methodFrames("turn/start").length, 1, "an acknowledged request must never be replayed");
});

test("Codex failed-turn diagnostics retain structured upstream error evidence", async (t) => {
	const { manager, createAgent, lastProc } = nativeHarness(t);
	const tab = await createAgent(TOOL.id);
	const pending = manager.sendPrompt({ agentId: tab.id, message: "check upstream failure" });
	await waitFor(() => lastProc().methodFrames("turn/start").length === 1);
	lastProc().proc.stderr.write("provider rejected request sk-secretcredential123456789\n");
	notify(lastProc(), "turn/completed", { turn: { id: "turn-1", status: "failed", error: { code: "rate_limited", message: "quota exceeded", httpStatus: 429, requestId: "req-123" }, items: [] } });
	const result = await pending;
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	const diagnostic = manager.getMessages(tab.id).find((message) => message.meta?.i18nKey === "acp.turnFailed");
	assert.match(diagnostic?.meta?.debugDetails ?? "", /rate_limited/);
	assert.match(diagnostic?.meta?.debugDetails ?? "", /429/);
	assert.match(diagnostic?.meta?.debugDetails ?? "", /req-123/);
	assert.match(diagnostic?.meta?.debugDetails ?? "", /sk-\[redacted\]/);
	assert.doesNotMatch(diagnostic?.meta?.debugDetails ?? "", /sk-secretcredential/);
});

test("unexpected idle disconnect leaves a persistent connection diagnostic", async (t) => {
	const { manager, createAgent, lastProc } = nativeHarness(t);
	const tab = await createAgent(TOOL.id);
	lastProc().proc.stdout.end();
	await waitFor(() => manager.getMessages(tab.id).some((message) => message.meta?.i18nKey === "acp.connectionLost"));
	assert.equal(manager.list()[0].status, "error");
});

test("server-resolved native approvals and forms withdraw their own UI once without replying", async (t) => {
	const { manager, createAgent, lastProc, events } = nativeHarness(t);
	const tab = await createAgent(TOOL.id);
	const send = manager.sendPrompt({ agentId: tab.id, message: "ask" });
	await waitFor(() => lastProc().methodFrames("turn/start").length === 1);
	lastProc().writeFromCli({ id: "approval", method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId: "turn-1", itemId: "cmd", command: "git status" } });
	lastProc().writeFromCli({ id: "form", method: "mcpServer/elicitation/request", params: { threadId: "thread-1", turnId: null, mode: "form", message: "Consent", requestedSchema: { type: "object", properties: {} } } });
	await waitFor(() => events.uiRequests.filter((event) => event.method).length === 2, "approval and uncorrelated form UI");
	const requests = events.uiRequests.filter((event) => event.method);
	notify(lastProc(), "serverRequest/resolved", { threadId: "other", requestId: "approval" });
	assert.equal(events.uiRequests.filter((event) => event.completed).length, 0);
	for (const requestId of ["approval", "form", "approval", "form"]) notify(lastProc(), "serverRequest/resolved", { requestId });
	await waitFor(() => events.uiRequests.filter((event) => event.completed).length === 2);
	for (const request of requests) {
		assert.equal(events.uiRequests.filter((event) => event.requestId === request.requestId && event.completed).length, 1);
		assert.equal((await manager.sendUIResponse(tab.id, request.requestId, { type: "confirm", value: true })).accepted, false);
	}
	assert.equal(
		lastProc().frames.some((frame) => frame.id === "approval" || frame.id === "form"),
		false,
	);
	complete(lastProc());
	await send;
});

test("native thread IDs resume on reconnect and replay user/assistant history", async (t) => {
	const { manager, lastProc } = nativeHarness(t, {
		"thread/resume": () => ({
			thread: {
				id: "thread-1",
				turns: [
					{
						id: "old-turn",
						status: "completed",
						items: [
							{ id: "u", type: "userMessage", content: [{ type: "text", text: "earlier question" }] },
							{ id: "a", type: "agentMessage", text: "earlier answer" },
						],
					},
				],
			},
			model: MODEL.model,
			reasoningEffort: "medium",
			approvalPolicy: "on-request",
			sandbox: { type: "workspaceWrite", networkAccess: false },
		}),
	});
	const tab = await manager.create({ projectId: "p1", title: "restored", deckSessionId: "deck-1", backend: "acp", agentPreset: TOOL.id, acpSessionId: "thread-1" });
	assert.equal(tab.sessionId, "thread-1");
	assert.equal(lastProc().methodFrames("thread/resume")[0].params.threadId, "thread-1");
	assert.equal(lastProc().methodFrames("thread/start").length, 0);
	assert.equal(manager.getMessages(tab.id).find((message) => message.role === "user")?.text, "earlier question");
	assert.equal(manager.getMessages(tab.id).find((message) => message.role === "assistant")?.text, "earlier answer");
});
