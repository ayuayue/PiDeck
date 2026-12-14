import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const transport = loadTsCommonJs("src/main/acp/AcpConnection.ts");
const { CodexAppServerConnection } = loadTsCommonJs("src/main/codex/CodexAppServerConnection.ts", { stubs: { "../acp/AcpConnection": transport } });
const model = { id: "native-id", model: "native-model", displayName: "Native Model", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], defaultReasoningEffort: "low", isDefault: true };

function harness(t, overrides = {}, options) {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const sent = [];
	const updates = [];
	const conn = new CodexAppServerConnection(stdin, stdout, options);
	const send = (value) => stdout.write(`${JSON.stringify(value)}\n`);
	const reply = (request, result) => send({ id: request.id, result });
	const handlers = {
		initialize: (request) => reply(request, { userAgent: "codex-test" }),
		"model/list": (request) => reply(request, { data: [model], nextCursor: null }),
		"thread/start": (request) => reply(request, { thread: { id: "thread-1", turns: [] }, model: model.model, reasoningEffort: "low", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } }),
		"turn/start": (request) => reply(request, { turn: { id: "turn-1", status: "inProgress", items: [] } }),
		"turn/interrupt": (request) => reply(request, {}),
		...overrides,
	};
	stdin.on("data", (chunk) => {
		for (const line of chunk.toString().trim().split("\n")) {
			const message = JSON.parse(line);
			sent.push(message);
			if (message.method && message.id !== undefined) queueMicrotask(() => handlers[message.method]?.(message, reply));
		}
	});
	conn.on("notification", (event) => updates.push(event.params.update));
	t.after(() => {
		conn.close();
		stdin.destroy();
		stdout.destroy();
	});
	return { conn, sent, updates, send, reply, event: (method, params = {}) => send({ method, params: { threadId: "thread-1", turnId: "turn-1", ...params } }) };
}
async function open(h) {
	await h.conn.request("initialize", { protocolVersion: 1 });
	return h.conn.request("session/new", { cwd: "/workspace", mcpServers: [{ name: "not-written-to-codex-config" }] });
}
async function start(h, timeout = 1000) {
	const pending = h.conn.request("session/prompt", { sessionId: "thread-1", prompt: [{ type: "text", text: "hello" }] }, timeout);
	await tick();
	return { pending };
}
function complete(h, status = "completed", extra = {}) {
	h.event("turn/completed", { turn: { id: "turn-1", status, ...extra } });
}

test("native error notifications retain the active turn until authoritative completion", async (t) => {
	const h = harness(t);
	await open(h);
	const { pending } = await start(h);
	let settled = false;
	pending.then(
		() => {
			settled = true;
		},
		() => {
			settled = true;
		},
	);
	h.event("error", { willRetry: false, error: { message: "upstream disconnected", codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 502 } } } });
	await tick();
	assert.equal(settled, false, "an error notification must not release a still-active server turn");
	await assert.rejects(h.conn.request("session/prompt", { sessionId: "thread-1", prompt: [] }), /already running/);
	h.event("item/agentMessage/delta", { itemId: "partial", delta: "last partial output" });
	const rejection = assert.rejects(pending, /upstream disconnected/);
	complete(h, "failed");
	await rejection;
	assert.ok(h.updates.some((update) => update.content?.text === "last partial output"));
});

test("native initialize/discovery/new session never sends ACP or changes CLI config", async (t) => {
	const h = harness(t);
	const session = await open(h);
	assert.equal(session.sessionId, "thread-1");
	assert.deepEqual(
		h.sent.map((frame) => frame.method),
		["initialize", "initialized", "model/list", "thread/start"],
	);
	for (const frame of h.sent) assert.equal("jsonrpc" in frame, false);
	assert.deepEqual(h.sent[0].params.clientInfo, { name: "codex_cli_rs", title: "Codex CLI", version: "unknown" });
	assert.equal(JSON.stringify(h.sent[0].params.clientInfo).toLowerCase().includes("pideck"), false);
	assert.equal("protocolVersion" in h.sent[0].params, false);
	assert.deepEqual(h.sent.at(-1).params, { cwd: "/workspace" });
	assert.equal(session.configOptions.find((option) => option.id === "model").options[0].value, model.model);
});

test("native discovery sends only initialize and paginated thread/list, and projects metadata", async (t) => {
	const h = harness(
		t,
		{
			"thread/list": (request, reply) =>
				reply(
					request,
					request.params.cursor
						? { data: [], nextCursor: null }
						: {
								data: [
									{ id: "original-thread", cwd: "/workspace/repo/sub", name: "Original title", createdAt: 10, updatedAt: 20, turns: [{ id: "not-projected" }] },
									{ id: "ephemeral", cwd: "/workspace/repo", ephemeral: true },
								],
								nextCursor: "native-cursor",
							},
				),
		},
		{ discoveryOnly: true },
	);
	const init = await h.conn.request("initialize", { protocolVersion: 1 });
	assert.ok(init.agentCapabilities.loadSession && init.agentCapabilities.sessionCapabilities.list);
	const firstPage = await h.conn.request("session/list");
	const secondPage = await h.conn.request("session/list", { cursor: firstPage.nextCursor });
	assert.deepEqual(JSON.parse(JSON.stringify(firstPage)), { sessions: [{ sessionId: "original-thread", cwd: "/workspace/repo/sub", title: "Original title", createdAt: 10_000, updatedAt: 20_000 }], nextCursor: "native-cursor" });
	assert.equal(secondPage.sessions.length, 0);
	assert.equal(secondPage.nextCursor, null);
	assert.deepEqual(
		h.sent.map(({ method }) => method),
		["initialize", "initialized", "thread/list", "thread/list"],
	);
	const requestParams = { limit: 100, sortKey: "updated_at", archived: false, modelProviders: [], sourceKinds: ["cli", "vscode", "exec", "appServer"] };
	assert.deepEqual(h.sent[2].params, requestParams);
	assert.deepEqual(h.sent[3].params, { ...requestParams, cursor: "native-cursor" });
});

test("turn/start acknowledgement is not completion; streaming is deduplicated and stale turns ignored", async (t) => {
	const h = harness(t);
	await open(h);
	const { pending } = await start(h);
	let settled = false;
	pending.then(() => {
		settled = true;
	});
	await tick();
	assert.equal(settled, false);
	h.event("item/agentMessage/delta", { itemId: "a", delta: "wrong", turnId: "stale" });
	h.event("item/reasoning/summaryTextDelta", { itemId: "r", delta: "thinking" });
	h.event("item/agentMessage/delta", { itemId: "a", delta: "hello" });
	h.event("item/completed", { item: { id: "a", type: "agentMessage", text: "hello world" } });
	h.event("item/completed", { item: { id: "r", type: "reasoning", summary: ["thinking"] } });
	complete(h);
	assert.equal((await pending).stopReason, "end_turn");
	assert.equal(
		h.updates
			.filter((event) => event.sessionUpdate === "agent_message_chunk")
			.map((event) => event.content.text)
			.join(""),
		"hello world",
	);
	assert.equal(h.updates.filter((event) => event.sessionUpdate === "agent_thought_chunk").length, 1);
	assert.equal("approvalPolicy" in h.sent.find((frame) => frame.method === "turn/start").params, false);
});

test("buffers output/completion before native turn/start response", async (t) => {
	const h = harness(t, {
		"turn/start": (request, reply) => {
			h.event("item/agentMessage/delta", { itemId: "a", delta: "early" });
			complete(h);
			reply(request, { turn: { id: "turn-1" } });
		},
	});
	await open(h);
	const { pending } = await start(h);
	assert.equal((await pending).stopReason, "end_turn");
	assert.equal(h.updates[0].content.text, "early");
});

test("native commands, file changes, plans and usage project into shared timeline", async (t) => {
	const h = harness(t);
	await open(h);
	const { pending } = await start(h);
	h.event("item/started", { item: { id: "cmd", type: "commandExecution", command: "git status", cwd: "/workspace" } });
	h.event("item/commandExecution/outputDelta", { itemId: "cmd", delta: "clean" });
	h.event("item/completed", { item: { id: "cmd", type: "commandExecution", command: "git status", aggregatedOutput: "clean", exitCode: 0 } });
	h.event("item/completed", { item: { id: "patch", type: "fileChange", status: "completed", changes: [{ path: "/workspace/a", diff: "+a" }] } });
	h.event("turn/plan/updated", { plan: [{ step: "check", status: "inProgress" }] });
	h.event("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 11, outputTokens: 4, cachedInputTokens: 3 }, last: { totalTokens: 15 }, modelContextWindow: 1000 } });
	complete(h);
	await pending;
	assert.equal(h.updates.find((event) => event.toolCallId === "cmd" && event.status === "completed").rawOutput.output, "clean");
	assert.equal(h.updates.find((event) => event.toolCallId === "patch").locations[0].path, "/workspace/a");
	assert.equal(h.updates.find((event) => event.sessionUpdate === "plan").entries[0].status, "in_progress");
	assert.equal(h.updates.find((event) => event.sessionUpdate === "usage_update").used, 15);
});

test("approval roundtrip uses native IDs and denies wrong-thread or unknown requests", async (t) => {
	const h = harness(t);
	await open(h);
	h.conn.handleRequest("session/request_permission", (params) => {
		assert.equal(params.sessionId, "thread-1");
		return transport.ACP_DEFER_RESPONSE;
	});
	const { pending } = await start(h);
	h.send({ id: "approval-1", method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId: "turn-1", itemId: "cmd", command: "git status" } });
	await tick();
	assert.equal(
		h.sent.some((frame) => frame.id === "approval-1"),
		false,
	);
	h.conn.respond("approval-1", { outcome: { outcome: "selected", optionId: "accept" } });
	assert.deepEqual(h.sent.at(-1), { id: "approval-1", result: { decision: "accept" } });
	h.send({ id: "bad-thread", method: "item/fileChange/requestApproval", params: { threadId: "other", turnId: "turn-1", itemId: "file" } });
	h.send({ id: "unknown", method: "not-a-supported-request", params: {} });
	await tick();
	assert.equal(h.sent.find((frame) => frame.id === "bad-thread").result.decision, "cancel");
	assert.equal(h.sent.find((frame) => frame.id === "unknown").error.code, -32601);
	complete(h);
	await pending;
});

test("cancel before turn ACK sends one turn/interrupt request after its ID arrives", async (t) => {
	let acknowledge;
	const h = harness(t, {
		"turn/start": (request, reply) => {
			acknowledge = () => reply(request, { turn: { id: "turn-1" } });
		},
	});
	await open(h);
	const { pending } = await start(h);
	h.conn.notify("session/cancel");
	assert.equal(
		h.sent.some((frame) => frame.method === "turn/interrupt"),
		false,
	);
	acknowledge();
	await tick();
	h.conn.notify("session/cancel");
	assert.equal(h.sent.filter((frame) => frame.method === "turn/interrupt").length, 1);
	assert.equal(typeof h.sent.at(-1).id, "number");
	complete(h, "interrupted");
	assert.equal((await pending).stopReason, "cancelled");
});

test("ACK timeout closes an unconfirmed turn instead of allowing a new turn", async (t) => {
	let acknowledge;
	const h = harness(t, {
		"turn/start": (request, reply) => {
			acknowledge = () => reply(request, { turn: { id: "turn-1" } });
		},
	});
	await open(h);
	const { pending } = await start(h, 30);
	await assert.rejects(pending, /timed out/);
	assert.equal(h.conn.isClosed(), true);
	acknowledge();
	await assert.rejects(h.conn.request("session/prompt", { sessionId: "thread-1", prompt: [{ type: "text", text: "next" }] }), /closed|timed out/);
	assert.equal(h.sent.filter((frame) => frame.method === "turn/start").length, 1);
});

test("approvals before ACK wait for the authoritative turn ID and reject stale turns", async (t) => {
	let acknowledge;
	const h = harness(t, {
		"turn/start": (request, reply) => {
			acknowledge = () => reply(request, { turn: { id: "turn-1" } });
		},
	});
	await open(h);
	const handled = [];
	h.conn.handleRequest("session/request_permission", (_params, id) => {
		handled.push(id);
		return { outcome: { outcome: "selected", optionId: "accept" } };
	});
	const { pending } = await start(h);
	for (const [id, turnId] of [
		["old-approval", "old-turn"],
		["current-approval", "turn-1"],
	])
		h.send({ id, method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId, itemId: "cmd" } });
	await tick();
	assert.deepEqual(handled, []);
	assert.equal(
		h.sent.some((frame) => frame.id === "old-approval" || frame.id === "current-approval"),
		false,
	);
	acknowledge();
	await tick();
	assert.deepEqual(handled, ["current-approval"]);
	assert.equal(h.sent.find((frame) => frame.id === "old-approval").result.decision, "cancel");
	assert.equal(h.sent.find((frame) => frame.id === "current-approval").result.decision, "accept");
	complete(h);
	await pending;
});

test("completion buffered before turn/start acknowledgement cancels queued approval", async (t) => {
	let acknowledge;
	const h = harness(t, {
		"turn/start": (request, reply) => {
			acknowledge = () => reply(request, { turn: { id: "turn-1" } });
		},
	});
	await open(h);
	const handled = [];
	h.conn.handleRequest("session/request_permission", () => {
		handled.push("approval");
		return { outcome: { outcome: "selected", optionId: "accept" } };
	});
	const { pending } = await start(h);
	h.send({ id: "approval", method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId: "turn-1", itemId: "cmd" } });
	complete(h);
	acknowledge();
	assert.equal((await pending).stopReason, "end_turn");
	assert.deepEqual(handled, []);
	assert.equal(h.sent.find((frame) => frame.id === "approval").result.decision, "cancel");
});

test("MCP forms with no correlated turn ID are allowed only within the active thread", async (t) => {
	const h = harness(t);
	await open(h);
	const handled = [];
	h.conn.handleRequest("elicitation/create", (_params, id) => {
		handled.push(id);
		return { action: "decline" };
	});
	const { pending } = await start(h);
	for (const [id, threadId, turnId] of [
		["form", "thread-1", null],
		["foreign", "other", null],
		["stale", "thread-1", "old-turn"],
	])
		h.send({ id, method: "mcpServer/elicitation/request", params: { threadId, turnId, mode: "form", message: "Consent", requestedSchema: { type: "object", properties: {} } } });
	await tick();
	assert.deepEqual(handled, ["form"]);
	assert.equal(h.sent.find((frame) => frame.id === "form").result.action, "decline");
	for (const id of ["foreign", "stale"]) assert.equal(h.sent.find((frame) => frame.id === id).result.action, "cancel");
	complete(h);
	await pending;
});

test("failure, connection loss and idle timeout settle the native turn", async (t) => {
	for (const mode of ["failed", "close", "timeout"]) {
		const h = harness(t);
		await open(h);
		const { pending } = await start(h, mode === "timeout" ? 20 : 1000);
		const rejected = assert.rejects(pending, mode === "failed" ? /quota/ : mode === "close" ? /disconnected/ : /timed out/);
		if (mode === "failed") complete(h, "failed", { error: { message: "quota" } });
		if (mode === "close") h.conn.close(new Error("disconnected"));
		await rejected;
		if (mode === "timeout") assert.equal(h.sent.filter((frame) => frame.method === "turn/interrupt").length, 1);
	}
});

test("configuration choices come from model/list and only explicit permission changes override CLI defaults", async (t) => {
	const h = harness(t);
	await open(h);
	await assert.rejects(h.conn.request("session/set_config_option", { configId: "model", value: "invented-model" }), /Unknown Codex model/);
	await h.conn.request("session/set_config_option", { configId: "reasoning", value: "high" });
	await h.conn.request("session/set_config_option", { configId: "mode", value: "read-only" });
	const { pending } = await start(h);
	const turn = h.sent.find((frame) => frame.method === "turn/start");
	assert.equal(turn.params.effort, "high");
	assert.equal(turn.params.approvalPolicy, "on-request");
	assert.equal(turn.params.sandboxPolicy.type, "readOnly");
	assert.equal("model" in turn.params, false);
	complete(h);
	await pending;
});

test("native resume replays history once with the original thread identity", async (t) => {
	const h = harness(t, {
		"thread/resume": (request, reply) =>
			reply(request, {
				model: model.model,
				thread: {
					id: request.params.threadId,
					turns: [
						{
							id: "old",
							items: [
								{ id: "u", type: "userMessage", content: [{ type: "text", text: "old user" }] },
								{ id: "a", type: "agentMessage", text: "old assistant" },
							],
						},
					],
				},
			}),
	});
	await h.conn.request("initialize");
	const session = await h.conn.request("session/load", { sessionId: "thread-1", cwd: "/workspace" });
	assert.equal(session.sessionId, "thread-1");
	assert.deepEqual(
		h.updates.map((event) => event.content.text),
		["old user", "old assistant"],
	);
	assert.equal(h.sent.filter((frame) => frame.method === "thread/start").length, 0);
});

test("paginated resume hydrates all items, not just the returned tail", async (t) => {
	const h = harness(t, {
		"thread/resume": (request, reply) => reply(request, { thread: { id: "thread-1", turns: [] }, itemsBackwardsCursor: "tail" }),
		"thread/items/list": (request, reply) => reply(request, { data: [{ turnId: "old", item: { id: request.params.cursor ? "a" : "u", type: request.params.cursor ? "agentMessage" : "userMessage", text: "answer", content: [{ type: "text", text: "question" }] } }], nextCursor: request.params.cursor ? null : "page-2" }),
	});
	await h.conn.request("initialize");
	await h.conn.request("session/load", { sessionId: "thread-1", cwd: "/workspace" });
	assert.deepEqual(
		h.updates.map((event) => event.content.text),
		["question", "answer"],
	);
	assert.equal(h.sent.filter((frame) => frame.method === "thread/items/list").length, 2);
});
