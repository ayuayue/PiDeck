import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { firstEventDifference, historyEventOracle } from "./helpers/historyEventOracle.mjs";
import { createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const raw = [
	{ type: "message", id: "u", parentId: null, message: { role: "user", content: "ask" } },
	{ type: "message", id: "abandoned", parentId: "u", message: { role: "assistant", content: "other branch" } },
	{ type: "message", id: "start", parentId: "u", message: { role: "assistant", content: [{ type: "toolCall", id: "read" }] } },
	{ type: "message", id: "t", parentId: "start", message: { role: "toolResult", toolCallId: "read", content: "result" } },
	{ type: "message", id: "a", parentId: "t", message: { role: "assistant", content: "answer" } },
];
const reference = [
	{ id: "u", turn: "u", role: "user" },
	{ id: "t", turn: "u", role: "tool", call: "read" },
	{ id: "a", turn: "u", role: "assistant" },
];

test("the raw reference rejects a shared omission, duplicate, inversion or wrong turn", () => {
	const expected = historyEventOracle(raw, "a");
	const [user, tool, answer] = reference;
	assert.equal(firstEventDifference(expected, reference), null);
	for (const corrupt of [
		[user, answer],
		[user, tool, tool, answer],
		[user, answer, tool],
		[user, { ...tool, turn: "other" }, answer],
	]) {
		assert.ok(firstEventDifference(expected, corrupt));
	}
	assert.throws(() => historyEventOracle(raw.slice(1), "a"), /broken source chain/);
});

test("edits affect only their parent chain and a removal does not hide an adjacent tool", () => {
	const removed = { type: "context_edit", id: "remove", parentId: "a", targetId: "a", replacement: null };
	const branch = [...raw, removed];
	assert.equal(firstEventDifference(reference.slice(0, 2), historyEventOracle(branch, "remove")), null);
	assert.equal(firstEventDifference(reference, historyEventOracle(branch, "a")), null);
	assert.throws(() => historyEventOracle([...raw, { ...removed, parentId: "remove" }], "remove"), /broken source chain/);
});
test("a legal late prefix retains its source position even after a newer page", () => {
	const expected = historyEventOracle(raw, "a");
	const load = createTsSandbox({ stubs: { "../utils/perfProbe": { perfSpan: () => () => undefined } } });
	const atoms = load("src/renderer/src/atoms/session-atoms.ts");
	const store = createStore();
	const sessionId = "late";
	const current = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const message = (item) => ({ ...item, text: "test", timestamp: 1, meta: { entryId: item.id } });
	const [user, tool, answer] = reference.map(message);
	const newer = { messages: [tool, answer], nextBefore: 1, nextBeforeEntryId: "t", total: 3 };
	store.set(atoms.cacheSessionMessagesAtom, { sessionId, source: "disk", page: newer, messages: newer.messages });
	const request = { sessionId, before: 1, expectedRevision: current().revision, page: { messages: [user, tool], nextBefore: null, total: 3 } };
	assert.equal(store.set(atoms.prependSessionMessagePageAtom, request), true);
	assert.equal(store.set(atoms.prependSessionMessagePageAtom, request), false);
	assert.equal(firstEventDifference(expected, current().messages), null);
});

const source = process.env.PIDECK_REAL_HISTORY_SOURCE_DIR;
if (source) {
	const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");
	const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
	const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
	const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	for (const fixture of ["world", "math"]) {
		test("independent parent-chain comparison on " + fixture, async () => {
			const path = join(source, fixture + ".jsonl");
			const records = readFileSync(path, "utf8")
				.trimEnd()
				.split("\n")
				.map((line) => JSON.parse(line));
			const expected = historyEventOracle(records, records.at(-1).id);
			const projector = new AgentMessageProjector({ translate: (key) => key });
			const reader = new SessionHistoryReader({
				toHostPath: (file) => file,
				convertMessages: (agent, messages, ids) => projector.convert(agent, messages, ids),
				trimMessages: (messages) => messages,
				translate: (key) => key,
			});
			const read = (offset, address) => reader.readSessionDisplayTurnPage(path, "_viewer", offset, 100, address, { deferPlainToolBodies: true });
			const pages = [await read(undefined, undefined)];
			const addressed = [pages[0]];
			while (pages[0].nextBefore !== null) {
				const { nextBefore, nextBeforeEntryId, indexVersion } = pages[0];
				assert.ok(nextBeforeEntryId && indexVersion);
				const older = await read(nextBefore, undefined);
				const byId = await read(undefined, nextBeforeEntryId);
				assert.ok(older.indexVersion === indexVersion && byId.indexVersion === indexVersion);
				assert.ok(older.nextBefore === null || older.nextBefore < nextBefore);
				assert.equal(older.nextBefore, byId.nextBefore);
				pages.unshift(older);
				addressed.unshift(byId);
			}
			const failures = [];
			for (const [mode, windows] of [
				["cursor", pages],
				["entry", addressed],
			]) {
				let turn;
				const actual = [];
				for (const page of windows) {
					for (const message of page.messages) {
						if (!["user", "tool", "assistant"].includes(message.role)) continue;
						const id = message.meta?.entryId;
						if (message.role === "user") turn = id;
						actual.push({ id, role: message.role, turn, call: message.role === "tool" ? message.meta?.toolCallId : undefined });
					}
				}
				const mismatch = firstEventDifference(expected, actual);
				console.log("HISTORY_ORACLE", JSON.stringify({ fixture, mode, windows: windows.length, expected: expected.length, actual: actual.length, mismatch }));
				failures.push(mismatch);
			}
			assert.deepEqual(failures, [null, null]);
			const material = pages.flatMap((page) => page.messages);
			const projection = projectStoredHistory(groupToolMessages(material), true);
			const firstUnmapped = expected.findIndex(({ id }) => !projection.byEntry.has(id));
			console.log("HISTORY_TREE", JSON.stringify({ fixture, firstUnmapped, mapped: projection.byEntry.size }));
			assert.equal(firstUnmapped, -1);
		});
	}
}
