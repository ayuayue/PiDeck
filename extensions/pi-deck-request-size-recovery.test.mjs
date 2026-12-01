import { test } from "node:test";
import assert from "node:assert/strict";
import register, { isRequestSizeLimitError } from "./pi-deck-request-size-recovery.ts";

const SIZE_ERROR = "413 Payload Too Large: request body exceeds gateway limit";
const TURN_ERROR = "400 Bad Request: session_turn_limit_exceeded. Run /compact to continue.";
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness({ confirmed = true, choice = "recovery/summary", hasUI = true } = {}) {
	const handlers = new Map();
	const sent = [];
	const switches = [];
	const original = { provider: "original", id: "chat" };
	const temporary = { provider: "recovery", id: "summary" };
	let current = original;
	let compactOptions;
	let compactCalls = 0;
	let abortCalls = 0;
	let confirmCalls = 0;
	let selectCalls = 0;
	const pi = {
		on(event, handler) {
			const listeners = handlers.get(event) ?? [];
			listeners.push(handler);
			handlers.set(event, listeners);
		},
		sendMessage(message, options) { sent.push({ message, options }); },
		sendUserMessage(message) { sent.push({ userMessage: message }); },
		async setModel(model) { switches.push(model); current = model; return true; },
	};
	register(pi);
	const context = {
		hasUI,
		get model() { return current; },
		modelRegistry: {
			getAvailable: () => [original, temporary],
			hasConfiguredAuth: () => true,
			find: (provider, id) => [original, temporary].find((model) => model.provider === provider && model.id === id),
		},
		ui: {
			async confirm() { confirmCalls += 1; return confirmed; },
			async select() { selectCalls += 1; return choice; },
		},
		abort() { abortCalls += 1; },
		compact(options) { compactCalls += 1; compactOptions = options; },
	};
	return {
		dispatch(event, payload) {
			for (const handler of handlers.get(event) ?? []) handler(payload, context);
		},
		async error(errorMessage, message = {}) {
			this.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage, ...message } });
			await flush();
		},
		sent,
		switches,
		original,
		temporary,
		selectModel(model) { current = model; },
		get currentModel() { return current; },
		get compactOptions() { return compactOptions; },
		get compactCalls() { return compactCalls; },
		get abortCalls() { return abortCalls; },
		get confirmCalls() { return confirmCalls; },
		get selectCalls() { return selectCalls; },
	};
}

test("recognizes explicit HTTP 413 response formats", () => {
	for (const message of [
		SIZE_ERROR,
		"413",
		"413 Request Entity Too Large",
		"HTTP/1.1 413 Content Too Large",
		"HTTP status: 413",
		"status code 413: gateway rejected request",
		"Error (413): Payload Too Large",
	]) assert.equal(isRequestSizeLimitError(message), true, message);
});

test("ignores non-413 size errors, turn limits, token limits and bodyless responses", () => {
	for (const message of [
		"",
		TURN_ERROR,
		"400 Bad Request: request body too large",
		"400 Bad Request: payload too large",
		"client intended to send too large body",
		"client_max_body_size exceeded",
		"maximum request body size exceeded",
		"request size exceeds limit of 10 MB",
		"413 status code (no body)",
		"413: empty response body",
		"400: maximum context length exceeded",
		"413: context window exceeded",
		"request used 413 bytes",
		"error code 4130",
	]) assert.equal(isRequestSizeLimitError(message), false, message);
});

test("turn limits and other errors never abort, compact or continue the run", async () => {
	const h = harness();
	for (const message of [TURN_ERROR, "400 Bad Request: request body too large", "500 Internal Server Error"]) {
		await h.error(message);
		h.dispatch("agent_settled", { aborted: true });
		h.dispatch("before_agent_start", { messageType: "user", prompt: "continue" });
	}
	assert.equal(h.confirmCalls, 0);
	assert.equal(h.abortCalls, 0);
	assert.equal(h.compactCalls, 0);
	assert.deepEqual(h.switches, []);
	assert.deepEqual(h.sent, []);
});

test("413 recovery asks first, compacts with the selected model, then restores the original", async () => {
	const h = harness();
	await h.error(SIZE_ERROR);
	assert.equal(h.confirmCalls, 1);
	assert.equal(h.selectCalls, 1);
	assert.equal(h.compactCalls, 1);
	assert.deepEqual(h.switches, [h.temporary]);
	assert.equal(h.currentModel, h.temporary);

	// A repeated error while recovery is active must not offer another recovery.
	await h.error(SIZE_ERROR);
	assert.equal(h.confirmCalls, 1);
	h.compactOptions.onComplete({});
	await flush();
	assert.deepEqual(h.switches, [h.temporary, h.original]);
	assert.equal(h.currentModel, h.original);
	assert.match(h.sent.at(-1).message.content, /压缩完成.*已切回原模型/);
	assert.equal(h.sent.at(-1).options.triggerTurn, false);
	assert.equal(h.sent.some((item) => item.userMessage), false);
	assert.equal(h.abortCalls, 0);
});

test("declining or cancelling selection leaves the model alone and cools down further offers", async () => {
	for (const options of [{ confirmed: false }, { choice: null }]) {
		const h = harness(options);
		await h.error(SIZE_ERROR);
		await h.error(SIZE_ERROR);
		assert.equal(h.confirmCalls, 1);
		assert.equal(h.compactCalls, 0);
		assert.deepEqual(h.switches, []);
		assert.deepEqual(h.sent, []);
	}
});

test("a failed compaction restores the original model without continuing", async () => {
	const h = harness();
	await h.error(SIZE_ERROR);
	h.compactOptions.onError(new Error("summary request rejected"));
	await flush();
	assert.equal(h.currentModel, h.original);
	assert.match(h.sent.at(-1).message.content, /压缩失败.*summary request rejected.*已切回原模型/);
	assert.equal(h.sent.some((item) => item.userMessage), false);
});

test("recovery respects a model manually selected while compaction was running", async () => {
	const h = harness();
	await h.error(SIZE_ERROR);
	const manual = { provider: "manual", id: "chosen" };
	h.selectModel(manual);
	h.compactOptions.onComplete({});
	await flush();
	assert.equal(h.currentModel, manual);
	assert.deepEqual(h.switches, [h.temporary]);
});

test("ignores errors without UI and messages other than assistant failures", async () => {
	const headless = harness({ hasUI: false });
	await headless.error(SIZE_ERROR);
	assert.equal(headless.confirmCalls, 0);
	assert.equal(headless.compactCalls, 0);

	const h = harness();
	await h.error(SIZE_ERROR, { role: "toolResult" });
	await h.error(SIZE_ERROR, { stopReason: "stop" });
	assert.equal(h.confirmCalls, 0);
	assert.equal(h.compactCalls, 0);
});
