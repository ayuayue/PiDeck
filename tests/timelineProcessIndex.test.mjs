import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createTimelineProcessIndex } = loadTsCommonJs("src/main/sessions/timelineProcessIndex.ts");

const group = (groupId, revision, tools) => ({ groupId, replyId: "reply", order: 6, revision, tools });
const tool = (entryId, order) => ({ entryId, order, toolName: "read" });

test("the shared process index exposes counts and bounded child addresses rather than tool bodies", () => {
	const tools = Array.from({ length: 140 }, (_, i) => ({ ...tool("e" + i, i * 2), message: { text: "body-" + i } }));
	const index = createTimelineProcessIndex([group("group", "rev", tools)]);
	const [head] = index.groupsForReply("reply");
	assert.equal(head.childCount, 140);
	assert.equal(head.revision, "rev");
	assert.equal("tools" in head, false);
	const page = index.children(head, 5, 500);
	assert.equal(page.status, "ok");
	assert.equal(page.value.slots.length, 128);
	assert.deepEqual({ ...page.value.slots[0] }, { entryId: "e5", order: 10 });
	assert.equal(page.value.before, 0);
	assert.equal(page.value.after, 133);
	assert.equal(index.children(head, 140, 1).status, "not-found");
});

test("revisions and group addresses isolate stale, missing and ambiguous nodes", () => {
	const index = createTimelineProcessIndex([group("one", "r1", [tool("e", 1)]), group("two", "r2", [tool("e", 7)])]);
	assert.equal(index.children({ groupId: "one", revision: "other" }, 0, 1).status, "stale");
	assert.equal(index.toolHead({ groupId: "one", revision: "r2", entryId: "e" }).status, "stale");
	assert.equal(index.toolHead({ groupId: "two", revision: "r2", entryId: "e" }).value.order, 7);
	assert.equal(index.toolHead({ groupId: "two", revision: "r2", entryId: "missing" }).status, "not-found");
	assert.throws(() => createTimelineProcessIndex([group("one", "r", [tool("e", 1), tool("e", 2)])]), /TIMELINE_DUPLICATE_TOOL_ADDRESS/);
});
