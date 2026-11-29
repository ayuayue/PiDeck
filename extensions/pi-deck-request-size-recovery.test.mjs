import { test } from "node:test";
import assert from "node:assert/strict";
import register, { isSessionTurnLimitError } from "./pi-deck-request-size-recovery.ts";

const LIMIT_ERROR = "400 Bad Request: session_turn_limit_exceeded. Run /compact to continue.";

function harness() {
	const handlers = new Map();
	const sent = [];
	let compactOptions;
	let compactCalls = 0;
	const pi = {
		on(event, handler) {
			const listeners = handlers.get(event) ?? [];
			listeners.push(handler);
			handlers.set(event, listeners);
		},
		sendMessage(message, options) { sent.push({ message, options }); },
		sendUserMessage(message) { sent.push({ userMessage: message }); },
	};
	register(pi);
	return {
		dispatch(event, ...args) {
			for (const handler of handlers.get(event) ?? []) handler(...args);
		},
		sent,
		get compactOptions() { return compactOptions; },
		get compactCalls() { return compactCalls; },
		context: {
			compact(options) { compactCalls += 1; compactOptions = options; },
		},
	};
}

test("recognizes the provider's explicit session turn limit without matching ordinary errors", () => {
	assert.equal(isSessionTurnLimitError(LIMIT_ERROR), true);
	assert.equal(isSessionTurnLimitError("400 Bad Request: invalid request"), false);
	assert.equal(isSessionTurnLimitError("session_turn_limit_exceeded_extra"), false);
});

test("compacts once after settlement, then sends one continuation", () => {
	const h = harness();
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("agent_settled", { aborted: false }, h.context);

	assert.equal(h.compactCalls, 1);
	assert.match(h.compactOptions.customInstructions, /已完成操作/);
	assert.equal(h.sent.filter((item) => item.userMessage).length, 0);

	h.compactOptions.onComplete({});
	assert.equal(h.sent.filter((item) => item.userMessage).length, 1);

	// The continuation itself fails with the same vendor error: never enter a compaction loop.
	const continuation = h.sent.find((item) => item.userMessage).userMessage;
	h.dispatch("before_agent_start", { messageType: "user", prompt: continuation });
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("agent_settled", { aborted: false }, h.context);
	assert.equal(h.compactCalls, 1);
	assert.equal(h.sent.filter((item) => item.userMessage).length, 1);
});

test("does not continue when compaction fails or the original run was aborted", () => {
	const h = harness();
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("agent_settled", { aborted: false }, h.context);
	h.compactOptions.onError(new Error("summary request rejected"));
	assert.equal(h.sent.filter((item) => item.userMessage).length, 0);

	const aborted = harness();
	aborted.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	aborted.dispatch("agent_settled", { aborted: true }, aborted.context);
	assert.equal(aborted.compactCalls, 0);
});

test("a new user request can start a fresh recovery attempt", () => {
	const h = harness();
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("agent_settled", { aborted: false }, h.context);
	h.compactOptions.onError(new Error("summary request rejected"));
	h.dispatch("before_agent_start", { messageType: "user", prompt: "a new request" });
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("agent_settled", { aborted: false }, h.context);
	assert.equal(h.compactCalls, 2);
	assert.equal(h.sent.filter((item) => item.userMessage).length, 0);
});

test("a successful Pi retry cancels the pending recovery", () => {
	const h = harness();
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "stop", content: [] } });
	h.dispatch("agent_settled", { aborted: false }, h.context);
	assert.equal(h.compactCalls, 0);
});

test("ignores unrelated and non-assistant messages", () => {
	const h = harness();
	h.dispatch("message_end", { message: { role: "toolResult", stopReason: "error", errorMessage: LIMIT_ERROR } });
	h.dispatch("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: "400 invalid request" } });
	h.dispatch("agent_settled", { aborted: false }, h.context);
	assert.equal(h.compactCalls, 0);
});
