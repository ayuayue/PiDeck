import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { bindUserEvent } = loadTsCommonJs("src/main/pi/remoteMessageTimestamp.ts");
const { mergeOutlineRailItems, sessionTurnCountOf } = loadTsCommonJs("src/renderer/src/components/session/timeline/outlineRailTicks.ts");
const live = (id) => ({ role: "user", text: "same", id, timestamp: 1, meta: { requestId: id } });
const event = (timestamp) => ({ ...live("event"), timestamp });
const dir = [{ entryId: "A", persistedTimestamp: 1000, title: "same", time: "22:17" }];
const outline = (messages) => messages.map((m) => ({ id: m.id, role: "user", title: m.text, time: "22:17", ...m.meta }));
for (const start of [undefined, 1010, 1000]) {
	test("final acknowledgement identifies the same submission after start " + start, () => {
		const runtime = {},
			messages = [live("first")];
		bindUserEvent(runtime, messages, "message_start", event(start), start);
		bindUserEvent(runtime, messages, "message_end", event(1000), 1000);
		const first = outline(messages);
		assert.deepEqual(
			Array.from(mergeOutlineRailItems(first, dir)).map((x) => x.id),
			["first"],
		);
		assert.equal(sessionTurnCountOf(first, dir), 1);
		messages.push(live("second"));
		const other = [...dir, { ...dir[0], entryId: "B", persistedTimestamp: 1010 }];
		bindUserEvent(runtime, messages, "message_start", event(1010), 1010);
		bindUserEvent(runtime, messages, "message_end", event(1010), 1010);
		assert.deepEqual(
			Array.from(mergeOutlineRailItems(outline(messages), other)).map((x) => [x.id, x.entryId]),
			[
				["first", "A"],
				["second", "B"],
			],
		);
		assert.equal(sessionTurnCountOf(outline(messages), other), 2);
	});
}
test("late user identity takes precedence over a stale receipt without swallowing its sender", () => {
	const a = outline([live("a")])[0],
		b = { ...a, id: "b", persistedTimestamp: 1000 };
	const stale = [{ ...dir[0], liveMessageId: "a" }];
	for (const items of [
		[a, b],
		[b, a],
	]) {
		assert.deepEqual(
			Array.from(mergeOutlineRailItems(items, stale), (r) => [r.id, r.entryId]),
			[
				["b", "A"],
				["a", undefined],
			],
		);
		assert.equal(sessionTurnCountOf(items, stale), 2);
	}
});
test("a resident history overlap cannot append acknowledged user rows a second time", () => {
	const directory = [
		{ entryId: "a", title: "one", time: "16:30", persistedTimestamp: 1798878615321 },
		{ entryId: "b", title: "two", time: "16:33", persistedTimestamp: 1798878815287 },
	];
	const disk = directory.map((row) => ({ ...row, role: "user", id: "disk-" + row.entryId, searchText: row.title }));
	const sent = directory.map((row) => ({ id: "live-" + row.entryId, role: "user", title: row.title, searchText: row.title, time: row.time, persistedTimestamp: row.persistedTimestamp }));
	for (const overlap of [0, 1, 2]) {
		const rows = [...disk.slice(0, overlap), ...sent];
		assert.deepEqual(
			Array.from(mergeOutlineRailItems(rows, directory), (m) => m.time),
			["16:30", "16:33"],
		);
		assert.equal(sessionTurnCountOf(rows, directory), 2);
	}
	const another = { ...sent[1], id: "third", persistedTimestamp: undefined };
	assert.equal(sessionTurnCountOf([...disk, ...sent, another], directory), 3);
	assert.equal(sessionTurnCountOf([...disk, { ...sent[1], searchText: "different body" }], directory), 3);
	assert.equal(sessionTurnCountOf([...disk, sent[1], { ...sent[1], id: "tie" }], directory), 4);
});
test("no evidence cannot identify equal text and equal minute", () => {
	assert.equal(mergeOutlineRailItems(outline([live("unconfirmed")]), dir).length, 2);
});
test("a delayed end cannot retarget a replacement or a different runtime", () => {
	const a = {},
		b = {},
		messages = [live("one")];
	bindUserEvent(a, messages, "message_start", event(1010), 1010);
	messages.push(live("two"));
	bindUserEvent(b, messages, "message_end", event(1000), 1000);
	assert.equal(messages[0].meta.persistedTimestamp, 1010);
	assert.equal(messages[1].meta.persistedTimestamp, undefined);
	messages.shift();
	bindUserEvent(a, messages, "message_end", event(1000), 1000);
	assert.equal(messages[0].meta.persistedTimestamp, undefined);
});

test("repeated identities cannot change a binding, and equal timestamps are independent of delivery order", () => {
	const a = { id: "one", role: "user", title: "same", time: "", persistedTimestamp: 1000 },
		b = { ...a, id: "two", title: "different" };
	for (const rows of [
		[a, b],
		[b, a],
		[a, b, a],
	]) {
		const directory = [...dir, { ...dir[0] }];
		const result = mergeOutlineRailItems(rows, directory);
		assert.deepEqual(
			Array.from(result, (x) => [x.id, x.entryId]),
			[
				["one", "A"],
				["two", undefined],
			],
		);
		assert.equal(sessionTurnCountOf(rows, directory), 2);
	}
	const ambiguous = mergeOutlineRailItems([a, { ...a, id: "second" }], dir);
	assert.deepEqual(
		Array.from(
			ambiguous.filter((x) => !x.pending),
			(x) => [x.id, x.entryId],
		),
		[
			["one", undefined],
			["second", undefined],
		],
	);
});
