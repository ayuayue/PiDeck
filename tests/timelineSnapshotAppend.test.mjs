import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const paging = loadTsCommonJs("src/main/pi/sessionReader/sessionDisplayPaging.ts");

test("append generations preserve closed spans, reopen only the unfinished reply, and agree with a cold projection", () => {
	const branch = [];
	let seed = 17;
	const make = (role, processBoundary) => ({ id: String(branch.length), type: "message", hasMessage: true, role, processBoundary, plainToolCallId: "call", assistantTopology: { text: true } });
	const meta = (index) =>
		paging.identifyReplies(
			index,
			index.activeMessageEntries.map((entry) => ({ role: entry.role === "toolResult" ? "tool" : entry.role, meta: { entryId: entry.id } })),
		);
	let index = paging.indexActiveMessages([]);
	const frozen = [];
	for (let i = 0; i < 140; i++) {
		seed = (1664525 * seed + 1013904223) >>> 0;
		const role = ["assistant", "user", "toolResult", "assistant", "toolResult"][seed % 5];
		const entry = make(role, role === "assistant" ? ["stop", "text", undefined][(seed >>> 8) % 3] : undefined);
		branch.push(entry);
		const before = JSON.stringify(meta(index));
		const next = paging.appendActiveMessages(index, [entry]);
		const reference = paging.indexActiveMessages([...branch]);
		assert.deepEqual(meta(next), meta(reference));
		assert.deepEqual(paging.indexHistoryProcessNodeHeaders(next), paging.indexHistoryProcessNodeHeaders(reference));
		assert.equal(JSON.stringify(meta(index)), before);
		assert.equal(index.activeMessagePositionById.has(entry.id), false);
		assert.equal(next.activeMessagePositionById.get(entry.id), i);
		if (i % 13 === 0) frozen.push(index);
		index = next;
	}
	for (const prev of frozen) assert.deepEqual(meta(prev), meta(paging.indexActiveMessages(branch.slice(0, prev.activeMessageEntries.length))));
});

test("a published entry generation never enumerates or mutates the base on ordinary append", () => {
	const { appendSnapshot } = loadTsCommonJs("src/main/pi/sessionReader/appendSnapshot.ts");
	const base = new Map([["old", 1]]);
	let reads = 0;
	const original = base.entries.bind(base);
	base[Symbol.iterator] = () => {
		reads++;
		return original();
	};
	const next = appendSnapshot(base, new Map([["new", 2]]));
	assert.equal(next.get("old"), 1);
	assert.equal(next.size, 2);
	assert.equal(base.has("new"), false);
	assert.equal(reads, 0);
	assert.deepEqual(Array.from(next.values()), [1, 2]);
	let current = next;
	for (let i = 0; i < 1025; i++) current = appendSnapshot(current, new Map([[String(i), i]]));
	assert.equal(next.size, 2);
	assert.equal(current.size, 1027);
	assert.deepEqual(Array.from(current.values()).slice(-2), [1023, 1024]);
});

test("a user interruption doesn't turn a partial tool page into a finished answer or hide the indexed total", () => {
	const entries = Array.from({ length: 535 }, (_, i) => ({ type: "message", role: "toolResult", hasMessage: true, plainToolCallId: "t" + i, id: "r" + i }));
	const active = paging.indexActiveMessages(entries);
	const interrupted = paging.appendActiveMessages(active, [{ id: "next", type: "message", hasMessage: true, role: "user" }]);
	for (const snapshot of [active, interrupted])
		for (const id of ["r0", "r268", "r534"]) {
			const [tool] = paging.identifyReplies(snapshot, [{ role: "tool", meta: { entryId: id } }]);
			assert.equal(tool.meta.historyReplyId, "r0");
			assert.equal(tool.meta.historyReplyFinished, false);
			assert.equal(tool.meta.historyReplyToolCount, 535);
		}
});
