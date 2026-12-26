import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { TimelineNodeDemand } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineNodeDemand.ts");
const body = (entryId, revision = "r1") => ({ kind: "tool-body", groupId: "g", revision, entryId });
const value = (text) => ({ kind: "tool-body", value: { status: "ok", value: { text } } });
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture() {
	const issued = [];
	const received = [];
	const queue = new TimelineNodeDemand(
		(request) => new Promise((resolve, reject) => issued.push({ request, resolve, reject })),
		(result) => received.push(result),
	);
	return { queue, issued, received };
}

test("fold or switch before dispatch does not start a descendant request", async () => {
	const { queue, issued, received } = fixture();
	queue.sync([body("hidden")]);
	queue.sync([]);
	await tick();
	assert.equal(issued.length, 0);
	assert.equal(received.length, 0);
});

test("rapid reversals do not deliver old responses into the current window", async () => {
	const { queue, issued, received } = fixture();
	queue.sync([body("old"), body("old")]);
	queue.sync([body("old")]);
	await tick();
	assert.equal(issued.length, 1);
	queue.sync([body("new")]);
	await tick();
	queue.sync([body("old")]);
	await tick();
	assert.equal(issued.length, 3);
	issued[1].resolve(value("not visible"));
	issued[0].resolve(value("retired subscription"));
	issued[2].resolve(value("current subscription"));
	await tick();
	assert.deepEqual(
		received.map((result) => result.value.value.value.text),
		["current subscription"],
	);
});

test("a new revision and a switched session both retire in-flight results", async () => {
	const { queue, issued, received } = fixture();
	queue.sync([body("x", "r1")]);
	await tick();
	queue.sync([body("x", "r2")]);
	await tick();
	issued[0].resolve(value("old index"));
	queue.reset();
	issued[1].reject(new Error("old session closed"));
	await tick();
	assert.equal(received.length, 0);
});

test("rapid reversals bound outstanding reads, discard obsolete backlog and release failed slots", async () => {
	const { queue, issued, received } = fixture();
	queue.sync(Array.from({ length: 96 }, (_, i) => body(String(i))));
	await tick();
	assert.equal(issued.length, 8);
	for (let i = 0; i < 100; i++) {
		queue.sync([body("expired-" + i)]);
		await tick();
	}
	queue.reset();
	queue.sync([body("current"), body("current"), body("last")]);
	await tick();
	assert.equal(issued.length, 8);
	issued[0].reject(new Error("retired"));
	await tick();
	assert.equal(issued.length, 9);
	assert.equal(issued[8].request.entryId, "current");
	issued[8].resolve(value("visible"));
	await tick();
	assert.equal(issued[9].request.entryId, "last");
	issued[9].resolve(value("tail"));
	for (const item of issued.slice(1, 8)) item.resolve(value("stale"));
	await tick();
	assert.equal(issued.length, 10);
	assert.deepEqual(
		received.map((x) => x.request.entryId),
		["current", "last"],
	);
});

test("body reads share the limit, abandon queued work and never release a retired IPC early", async () => {
	const { queue, issued } = fixture();
	queue.sync([body("first"), body("second"), body("speculative")], 2);
	await tick();
	const abort = new AbortController();
	const dead = queue.readBody({ kind: "assistant-body", entryId: "obsolete", part: "text" }, abort.signal);
	abort.abort();
	assert.equal(await dead, undefined);
	const live = new AbortController();
	const read = queue.readBody({ kind: "tool-result", entryId: "visible" }, live.signal);
	queue.sync([body("speculative")], 1);
	issued[0].resolve(value("first"));
	await tick();
	assert.equal(issued.length, 2);
	issued[1].resolve(value("second"));
	await tick();
	assert.equal(issued[2].request.entryId, "visible");
	live.abort();
	assert.equal(await read, undefined);
	await tick();
	assert.equal(issued.length, 3);
	issued[2].resolve(value("retired"));
	await tick();
	assert.equal(issued[3].request.entryId, "speculative");
	issued[3].resolve(value("ok"));
	await tick();
});

test("reset detaches queued and issued body readers from a surviving signal without freeing the IPC slot", async () => {
	const { queue, issued, received } = fixture();
	queue.sync([], 1);
	const { signal } = new AbortController();
	const request = (entryId) => queue.readBody({ kind: "tool-result", entryId }, signal);
	const active = request("active");
	const waiting = request("waiting");
	await tick();
	assert.equal(issued.length, 1);
	queue.reset();
	assert.deepEqual(await Promise.all([active, waiting]), [undefined, undefined]);
	assert.equal(getEventListeners(signal, "abort").length, 0);
	queue.sync([body("replacement")], 1);
	await tick();
	assert.equal(issued.length, 1);
	issued[0].resolve(value("obsolete"));
	await tick();
	assert.equal(issued[1].request.entryId, "replacement");
	issued[1].resolve(value("new"));
	await tick();
	assert.deepEqual(
		received.map((item) => item.request.entryId),
		["replacement"],
	);
});
