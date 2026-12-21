import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { openRemoteComputerStream } = loadTsCommonJs("src/main/remote/RemoteComputerStream.ts");
const { applyRemoteStreamFrame } = loadTsCommonJs("src/renderer/src/components/session/remoteStreamParts.ts");

function streamOf(chunks) {
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
			controller.close();
		},
	});
}

test("remote stream emits reasoning, tool and text frames then done", async () => {
	const events = [];
	await openRemoteComputerStream({
		computerId: "computer",
		sessionId: "session",
		origin: "https://example.test",
		token: "a".repeat(32),
		signal: new AbortController().signal,
		fetchImpl: async (url, init) => {
			assert.equal(String(url), "https://example.test/api/sessions/session/stream");
			assert.equal(init.headers.authorization, `Bearer ${"a".repeat(32)}`);
			return {
				ok: true,
				status: 200,
				body: streamOf(['data: {"type":"reasoning-delta","delta":"plan"}\n\n', 'data: {"type":"tool-input-available","toolCallId":"t1","toolName":"read"}\n\n', "data: [DONE]\n\n"]),
			};
		},
		onEvent: (event) => events.push(event),
	});
	assert.deepEqual(
		events.map((event) => event.kind),
		["frame", "frame", "done"],
	);
	assert.equal(events[1].frame.toolName, "read");
});

test("remote stream keeps a frame split across chunks", async () => {
	const events = [];
	await openRemoteComputerStream({
		computerId: "computer",
		sessionId: "session",
		origin: "https://example.test",
		token: "a".repeat(32),
		signal: new AbortController().signal,
		fetchImpl: async () => ({
			ok: true,
			status: 200,
			body: streamOf(['data: {"type":"text-delta","delta":"hel', 'lo"}\n\n']),
		}),
		onEvent: (event) => events.push(event),
	});
	assert.equal(events[0].frame.delta, "hello");
});

test("live parts show thinking and tool calls as frames arrive", () => {
	let parts = [];
	parts = applyRemoteStreamFrame(parts, { type: "reasoning-delta", delta: "look" });
	parts = applyRemoteStreamFrame(parts, { type: "tool-input-available", toolCallId: "t1", toolName: "bash" });
	parts = applyRemoteStreamFrame(parts, { type: "tool-output-available", toolCallId: "t1", toolName: "bash" });
	parts = applyRemoteStreamFrame(parts, { type: "text-delta", delta: "done" });
	assert.equal(parts[0].text, "look");
	assert.equal(parts[1].state, "done");
	assert.equal(parts[2].text, "done");
});
