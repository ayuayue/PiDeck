import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { materializedTimelinePage } = loadTsCommonJs("src/main/sessions/materializedTimelinePage.ts", {
	stubs: { "../pi/SessionHistoryReader": { SessionHistoryReader: { maxTurnPageSize: () => 200, DEFAULT_TURN_PAGE_SIZE: 3 } } },
});
const { readTimelineJumpPage } = loadTsCommonJs("src/renderer/src/components/session/timeline/useJumpPageFetch.ts");

const user = (id, meta) => ({ id, role: "user", timestamp: 1, text: id, ...(meta ? { meta } : {}) });

test("a historical ACP snapshot without entry metadata can open the exact row through the shared jump contract", async () => {
	const messages = [user("old"), user("target", { unrelated: "preserve" }), user("latest")];
	const writes = [];
	const result = await readTimelineJumpPage({
		sessionId: "acp",
		entryId: "target",
		revision: 4,
		isCurrent: () => true,
		readRecordMessagePage: async (_session, before, size, options) => materializedTimelinePage(messages, before, size, options),
		prependHistoryPage: (input) => writes.push(input) > 0,
	});
	assert.equal(result, "applied");
	assert.equal(writes[0].targetEntryId, "target");
	assert.equal(writes[0].page.messages.find(({ id }) => id === "target").meta.entryId, "target");
	assert.deepEqual(messages[1].meta, { unrelated: "preserve" });
});

test("entry-only reads return the requested tool result, never a nearby row or a cursor", () => {
	const messages = [user("before"), { ...user("tool"), role: "tool", text: "result" }, user("after")];
	const page = materializedTimelinePage(messages, undefined, 1, { beforeEntryId: "tool", entryOnly: true });
	assert.equal(page.messages.length, 1);
	assert.equal(page.messages[0].text, "result");
	assert.equal(page.messages[0].meta.entryId, "tool");
	assert.equal(page.nextBefore, null);
	assert.equal(page.nextAfterEntryId, undefined);
	assert.equal(materializedTimelinePage(messages, undefined, 1, { beforeEntryId: "before", entryOnly: true }).messages.length, 0);
});
test("navigation cursors share the same canonical identity as their returned rows", () => {
	const messages = [user("a", { entryId: "entry-a" }), { ...user("answer-a"), role: "assistant" }, user("b", { entryId: "entry-b" }), { ...user("answer-b"), role: "assistant" }, user("c", { entryId: "entry-c" })];
	const latest = materializedTimelinePage(messages, undefined, 1);
	assert.equal(latest.nextBeforeEntryId, "entry-c");
	const preceding = materializedTimelinePage(messages, latest.nextBefore, 1, { beforeEntryId: latest.nextBeforeEntryId });
	assert.equal(preceding.messages.map(({ id }) => id).join(","), "b,answer-b");
	assert.equal(preceding.nextAfterEntryId, "answer-b");
	const forward = materializedTimelinePage(messages, undefined, 1, { afterEntryId: preceding.nextAfterEntryId });
	assert.equal(forward.messages.map(({ id }) => id).join(","), "c");
});

test("canonical addresses never select a colliding view ID or silently choose duplicate entries", () => {
	const messages = [user("id-a", { entryId: "saved" }), user("saved", { entryId: "other" })];
	assert.equal(materializedTimelinePage(messages, undefined, 1, { beforeEntryId: "saved", includeBeforeEntry: true }).messages[0].id, "id-a");
	assert.equal(materializedTimelinePage(messages, undefined, 1, { beforeEntryId: "id-a", includeBeforeEntry: true }).messages[0].id, "id-a");
	assert.throws(() => materializedTimelinePage([messages[0], user("id-b", { entryId: "saved" })], undefined, 1, { beforeEntryId: "saved" }), /TIMELINE_AMBIGUOUS_MESSAGE_ID/);
	assert.equal(materializedTimelinePage(messages, undefined, 1, { beforeEntryId: "missing", includeBeforeEntry: true }).messages.length, 0);
});
