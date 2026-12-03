import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { mergeRenderMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts", {
	stubs: { "../../session/composer/chips": { formatFilePathRef: (path) => path } },
});

function message(id, entryId, text = id) {
	return { id, agentId: "agent", role: "assistant", text, timestamp: 1, meta: { entryId } };
}

function run(id, items) {
	return { kind: "agent-run", id, items: items.map((item) => ({ kind: "message", message: item })), startedAt: 1, endedAt: 2, askWaitMs: 0, askPending: false };
}

test("overlapping live run bridges history runs and preserves history-only entries across the next update", () => {
	const history = [run("history-1", [message("a", "a")]), run("history-2", [message("history-only", "history-only"), message("b", "b")])];
	const firstWindow = [run("live-1", [message("a", "a", "updated a"), message("b", "b", "updated b")])];
	const first = mergeRenderMessages(history, firstWindow);

	assert.equal(first.length, 1);
	assert.equal(first[0].id, "history-1");
	assert.deepEqual(
		Array.from(first[0].items, (item) => item.message.meta.entryId),
		["a", "history-only", "b"],
	);
	assert.equal(first[0].items[0].message.text, "updated a");
	assert.equal(first[0].items[2].message.text, "updated b");

	const second = mergeRenderMessages(first, [run("live-2", [message("a", "a", "updated a again"), message("b", "b", "updated b again"), message("c", "c")])]);
	assert.equal(second.length, 1);
	assert.deepEqual(
		Array.from(second[0].items, (item) => item.message.meta.entryId),
		["a", "history-only", "b", "c"],
	);
	assert.equal(second[0].items[0].message.text, "updated a again");
	assert.equal(second[0].items[2].message.text, "updated b again");
});

test("overlapping runs preserve hidden file messages used by the run summary", () => {
	const history = [{ ...run("history", [message("visible", "visible")]), hiddenFileMessages: [message("file-a", "file-a")] }];
	const window = [{ ...run("live", [message("visible", "visible", "updated")]), hiddenFileMessages: [message("file-a", "file-a", "updated file-a"), message("file-b", "file-b")] }];
	const merged = mergeRenderMessages(history, window);

	assert.equal(merged.length, 1);
	assert.deepEqual(
		Array.from(merged[0].hiddenFileMessages, (message) => message.meta.entryId),
		["file-a", "file-b"],
	);
	assert.equal(merged[0].hiddenFileMessages[0].text, "updated file-a");
});

test("non-overlapping historical and live runs retain their original order", () => {
	const history = [run("old", [message("old-message", "old-entry")])];
	const live = run("new", [message("new-message", "new-entry")]);
	assert.deepEqual(
		Array.from(mergeRenderMessages(history, [live]), (item) => item.id),
		["old", "new"],
	);
});
