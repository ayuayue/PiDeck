/** Native ACP forms must use the shared question UI and settle their deferred RPC exactly once. */
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { harness, sessionUpdate, waitFor } from "./helpers/acpAgentHarness.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { serializeBatchAnswers } = loadTsCommonJs("src/renderer/src/utils/askUi.ts");
const form = (properties = { answer: { type: "string" } }, required = Object.keys(properties)) => ({ sessionId: "session-1", mode: "form", message: "Choose the next step", requestedSchema: { type: "object", properties, required } });
function basicHandler(frame) {
	if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
	if (frame.method === "session/new") return { sessionId: "session-1" };
}
async function setup(t, deps = {}) {
	const h = harness(t, { handler: basicHandler }, deps);
	const tab = await h.createAgent();
	return { ...h, tab };
}
async function request(h, params, rpcId = "form-1") {
	const count = h.events.uiRequests.length;
	h.lastProc().writeFromCli({ jsonrpc: "2.0", id: rpcId, method: "elicitation/create", params });
	await waitFor(() => h.events.uiRequests.length > count || h.lastProc().frames.some((frame) => frame.id === rpcId), "form dispatch");
	const ui = h.events.uiRequests.slice(count).find((event) => !event.completed);
	assert.ok(ui, `native form must reach the UI: ${JSON.stringify(h.lastProc().frames.find((frame) => frame.id === rpcId))}`);
	return ui;
}
async function respond(h, ui, values, meta, options) {
	const answers = Object.fromEntries(ui.batchQuestions.map((question, index) => [question.id, values[index]]));
	return h.manager.sendUIResponse(h.tab.id, ui.requestId, { value: serializeBatchAnswers(ui.batchQuestions, answers, meta, options) });
}
function result(h, rpcId = "form-1") {
	return h.lastProc().frames.find((frame) => frame.id === rpcId)?.result;
}

test("ACP advertises only form elicitation, preserving other client capabilities", async (t) => {
	const h = await setup(t);
	const caps = h.lastProc().methodFrames("initialize")[0].params.clientCapabilities;
	assert.deepEqual(caps.elicitation, { form: {} });
	assert.equal(caps.terminal, false);
	assert.deepEqual(caps.fs, { readTextFile: false, writeTextFile: false });
	assert.equal(caps._meta["codebuddy.ai"].mainAgentSupport, true);
});

test("native forms preserve property names and typed values, not displayed labels", async (t) => {
	const h = await setup(t);
	const properties = JSON.parse(
		'{"__proto__":{"type":"string"},"choice":{"type":"string","oneOf":[{"const":"safe","title":"Same label"},{"const":"fast","title":"Same label"}]},"count":{"type":"integer","minimum":1,"maximum":5},"ratio":{"type":"number"},"enabled":{"type":"boolean"},"features":{"type":"array","items":{"anyOf":[{"const":"a","title":"Feature A"},{"const":"b","title":"Feature B"}]},"minItems":1,"maxItems":2}}',
	);
	const ui = await request(h, form(properties));
	assert.equal(ui.method, "batch_ask");
	assert.equal(ui.title, "Choose the next step");
	assert.equal(ui.batchReview, true);
	assert.deepEqual(
		Array.from(ui.batchQuestions, (question) => question.type),
		["input", "select", "input", "input", "confirm", "multi_select"],
	);
	assert.deepEqual(
		Array.from(ui.batchQuestions[1].options, (option) => option.value),
		["safe", "fast"],
	);
	assert.equal(ui.batchQuestions[1].allowOther, false);
	assert.equal((await respond(h, ui, ["plain text", "fast", "3", "0.75", false, ["b", "a"]])).accepted, true);
	assert.deepEqual(result(h), { action: "accept", content: JSON.parse('{"__proto__":"plain text","choice":"fast","count":3,"ratio":0.75,"enabled":false,"features":["b","a"]}') });
	assert.equal(h.events.uiRequests.filter((event) => event.requestId === ui.requestId && event.completed).length, 1);
	assert.equal((await h.manager.sendUIResponse(h.tab.id, ui.requestId, { value: "late" })).accepted, false);
});

test("optional skipped fields are omitted and required skipped fields decline without partial content", async (t) => {
	const h = await setup(t);
	const params = form({ answer: { type: "string" }, optional: { type: "string" } }, ["answer"]);
	const ui = await request(h, params);
	await respond(h, ui, ["yes"], { [ui.batchQuestions[1].id]: { skipped: true } });
	assert.deepEqual(result(h), { action: "accept", content: { answer: "yes" } });
	const second = await request(h, params, "form-2");
	await respond(h, second, [], Object.fromEntries(second.batchQuestions.map((question) => [question.id, { skipped: true }])));
	assert.deepEqual(result(h, "form-2"), { action: "decline" });
});

for (const [label, response] of [
	["cancel", { cancelled: true }],
	["partial card close", { closed: true }],
]) {
	test(`${label} cancels native forms instead of submitting partial answers`, async (t) => {
		const h = await setup(t);
		const ui = await request(h, form({ first: { type: "string" }, second: { type: "string" } }));
		if (response.cancelled) await h.manager.sendUIResponse(h.tab.id, ui.requestId, response);
		else await respond(h, ui, ["partial"], undefined, response);
		assert.deepEqual(result(h), { action: "cancel" });
	});
}

for (const [label, property, answer] of [
	["unknown choice", { type: "string", enum: ["a", "b"] }, "injected"],
	["integer fraction", { type: "integer" }, "1.5"],
	["below minimum", { type: "number", minimum: 1 }, "0"],
	["above maximum", { type: "number", maximum: 2 }, "3"],
	["non-JSON number", { type: "number" }, "0x10"],
	["short string", { type: "string", minLength: 3 }, "a"],
	["long string", { type: "string", maxLength: 2 }, "abc"],
	["string pattern", { type: "string", pattern: "^[A-Z]+$" }, "lower"],
	["email format", { type: "string", format: "email" }, "invalid"],
	["wrong boolean type", { type: "boolean" }, "false"],
	["too many choices", { type: "array", items: { type: "string", enum: ["a", "b"] }, maxItems: 1 }, ["a", "b"]],
	["duplicate choices", { type: "array", items: { type: "string", enum: ["a", "b"] } }, ["a", "a"]],
]) {
	test(`invalid form answers fail closed: ${label}`, async (t) => {
		const h = await setup(t);
		const ui = await request(h, form({ answer: property }));
		await respond(h, ui, [answer]);
		assert.deepEqual(result(h), { action: "cancel" });
	});
}

for (const [label, params] of [
	["foreign session", { ...form(), sessionId: "other" }],
	["request scope", { mode: "form", requestId: 1, message: "Auth", requestedSchema: { type: "object", properties: {} } }],
]) {
	test(`${label} cannot open a question in this session`, async (t) => {
		const h = await setup(t);
		h.lastProc().writeFromCli({ jsonrpc: "2.0", id: "foreign", method: "elicitation/create", params });
		await waitFor(() => h.lastProc().frames.some((frame) => frame.id === "foreign"));
		assert.deepEqual(result(h, "foreign"), { action: "cancel" });
		assert.equal(h.events.uiRequests.length, 0);
	});
}

for (const [label, params] of [
	["URL mode", { sessionId: "session-1", mode: "url", message: "Login", url: "https://example.com", elicitationId: "url-1" }],
	["nested object", form({ answer: { type: "object", properties: {} } })],
	["invalid property", form({ answer: { type: "string", enum: [12] } })],
	["unknown required key", form({ answer: { type: "string" } }, ["missing"])],
	["invalid pattern", form({ answer: { type: "string", pattern: "[" } })],
]) {
	test(`unsupported or malformed forms return invalid params without a UI: ${label}`, async (t) => {
		const h = await setup(t);
		h.lastProc().writeFromCli({ jsonrpc: "2.0", id: "bad", method: "elicitation/create", params });
		await waitFor(() => h.lastProc().frames.some((frame) => frame.id === "bad"));
		assert.equal(h.lastProc().frames.find((frame) => frame.id === "bad").error?.code, -32602);
		assert.equal(h.events.uiRequests.length, 0);
	});
}

for (const confirmed of [true, false]) {
	test(`an empty native form asks for consent: ${confirmed}`, async (t) => {
		const h = await setup(t);
		const ui = await request(h, form({}));
		assert.equal(ui.method, "confirm");
		await h.manager.sendUIResponse(h.tab.id, ui.requestId, { confirmed });
		assert.deepEqual(result(h), confirmed ? { action: "accept", content: {} } : { action: "decline" });
	});
}

test("native form expiry withdraws the question once and rejects late answers", async (t) => {
	const h = await setup(t, { permissionTimeoutMs: 50 });
	const ui = await request(h, form());
	await waitFor(() => result(h)?.action === "cancel");
	assert.equal(h.events.uiRequests.filter((event) => event.completed && event.requestId === ui.requestId).length, 1);
	assert.equal((await h.manager.sendUIResponse(h.tab.id, ui.requestId, { value: "late" })).accepted, false);
});

for (const terminal of ["abort", "stop", "reject", "exit"]) {
	test(`${terminal} cleans up native forms and pending approvals together`, async (t) => {
		const h = await setup(t);
		const sending = h.manager.sendPrompt({ agentId: h.tab.id, message: "Task" });
		await waitFor(() => h.lastProc().methodFrames("session/prompt").length === 1);
		const cli = h.lastProc();
		const ui = await request(h, form());
		cli.writeFromCli({ jsonrpc: "2.0", id: "approval", method: "session/request_permission", params: { sessionId: "session-1", toolCall: { toolCallId: "call" }, options: [{ optionId: "once", name: "Allow", kind: "allow_once" }] } });
		await waitFor(() => h.events.uiRequests.filter((event) => !event.completed).length === 2);
		const promptId = cli.methodFrames("session/prompt")[0].id;
		if (terminal === "abort") {
			await h.manager.abort(h.tab.id);
			cli.writeFromCli({ jsonrpc: "2.0", id: promptId, result: { stopReason: "cancelled" } });
		} else if (terminal === "stop") await h.manager.stop(h.tab.id);
		else if (terminal === "reject") cli.writeFromCli({ jsonrpc: "2.0", id: promptId, error: { code: -32603, message: "turn failed" } });
		else {
			cli.proc.exitCode = 1;
			cli.proc.emit("exit", 1, null);
			cli.proc.stdout.end();
		}
		await sending;
		await waitFor(() => h.events.uiRequests.some((event) => event.completed && event.requestId === ui.requestId));
		assert.equal(h.events.uiRequests.filter((event) => event.completed).length, 2);
		assert.equal((await h.manager.sendUIResponse(h.tab.id, ui.requestId, { value: "late" })).accepted, false);
		if (terminal !== "exit") {
			assert.deepEqual(cli.frames.find((frame) => frame.id === "form-1")?.result, { action: "cancel" });
			assert.deepEqual(cli.frames.find((frame) => frame.id === "approval")?.result, { outcome: { outcome: "cancelled" } });
		}
		assert.equal(h.procs.length, 1, "a question is activity; the failed turn must not be replayed");
	});
}

test("waiting for a native form outlives turn and stall deadlines, then continues normally", async (t) => {
	const h = await setup(t, { promptTurnTimeoutMs: 1_200, promptStallTimeoutMs: 600 });
	const sending = h.manager.sendPrompt({ agentId: h.tab.id, message: "Task" });
	await waitFor(() => h.lastProc().methodFrames("session/prompt").length === 1);
	const ui = await request(h, form());
	await sleep(1_500);
	assert.equal((await h.manager.getRuntimeState(h.tab.id)).isTurnActive, true);
	assert.equal(h.lastProc().methodFrames("session/cancel").length, 0);
	await respond(h, ui, ["continue"]);
	sessionUpdate(h.lastProc().writeFromCli, "session-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Continuing" } });
	h.lastProc().writeFromCli({ jsonrpc: "2.0", id: h.lastProc().methodFrames("session/prompt")[0].id, result: { stopReason: "end_turn" } });
	assert.equal((await sending).accepted, true);
});
