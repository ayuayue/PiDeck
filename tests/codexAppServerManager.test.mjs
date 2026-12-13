import assert from "node:assert/strict";
import test from "node:test";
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

test("unconfirmed native turn timeout kills the owned process without reconnecting or resending", async (t) => {
	const { manager, createAgent, lastProc, spawnCalls } = nativeHarness(t, { "turn/start": () => undefined }, { promptTurnTimeoutMs: 30, readAcpTurnRetrySettings: () => ({ enabled: true, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 1 }) });
	const tab = await createAgent(TOOL.id);
	const result = await manager.sendPrompt({ agentId: tab.id, message: "do not replay an uncertain request" });
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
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
	await waitFor(() => lastProc().proc.exitCode !== null, "uncertain CLI terminated");
	assert.equal(manager.list()[0].status, "error");
	assert.equal(spawnCalls.length, 1);
	assert.equal(lastProc().methodFrames("turn/start").length, 1);
	assert.equal(lastProc().methodFrames("turn/interrupt").length, 1);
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
