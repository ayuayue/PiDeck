import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createTimelineTurnBranch } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineTurnBranch.ts");
const { projectTimelineRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");

const message = (id) => ({ id, role: "assistant", text: id, timestamp: 1 });
const tool = (id) => ({ kind: "tool-entry", id, group: { kind: "tool-group", id, messages: [] } });
const group = (...members) => ({ kind: "group", id: "history-group:g", members, counts: [], toolCount: 0, hasThinking: false, extensionCount: 0 });
const visibleIds = (tree, expanded) => Array.from(projectTimelineRows(tree, expanded), (row) => row.id);

test("a turn exposes group and member metadata only through each open ancestor", () => {
	let projections = 0;
	const tree = createTimelineTurnBranch({
		turnId: "turn-1",
		answers: [message("answer")],
		hasExecution: true,
		process() {
			projections++;
			return [group(tool("a"), tool("b"))];
		},
	});
	const [author, execution, answer] = visibleIds(tree, new Set());
	assert.equal(projections, 0);
	const [, , processGroup] = visibleIds(tree, new Set([execution]));
	assert.equal(projections, 1);
	assert.equal(tree.parentOf(processGroup), execution);
	const [, , , a, b] = visibleIds(tree, new Set([execution, processGroup]));
	const allOpen = new Set([execution, processGroup, a]);
	const [, , , , details] = visibleIds(tree, allOpen);
	assert.equal(tree.content(details).kind, "process-body");
	assert.equal(tree.parentOf(details), a);
	assert.deepEqual(Array.from(tree.row(details).scope), ["turn-1", execution, processGroup, a, details]);
	assert.deepEqual(visibleIds(tree, new Set([processGroup, a])), [author, execution, answer]);
	assert.deepEqual(visibleIds(tree, allOpen), [author, execution, processGroup, a, details, b, answer]);
	assert.equal(projections, 1);
});

test("a streamed interim answer promoted to final retains its row identity", () => {
	const reply = message("durable-reply");
	const current = createTimelineTurnBranch({ turnId: "t", hasExecution: true, answers: [], process: () => [{ kind: "interim", id: reply.id, message: reply }] });
	const [, execution] = visibleIds(current, new Set());
	const [, , interim] = visibleIds(current, new Set([execution]));
	const settled = createTimelineTurnBranch({ turnId: "t", hasExecution: false, answers: [reply], process: () => [] });
	const [, final] = visibleIds(settled, new Set());
	assert.equal(final, interim);
	assert.equal(current.parentOf(interim), execution);
	assert.equal(settled.parentOf(final), null);
});

test("a partial page does not re-key the indexed process group or surviving members", () => {
	const first = createTimelineTurnBranch({ turnId: "t", hasExecution: true, answers: [], process: () => [group(tool("a"), tool("b"))] });
	const next = createTimelineTurnBranch({ turnId: "t", hasExecution: true, answers: [], process: () => [group(tool("b"), tool("c"))] });
	const [, execution] = visibleIds(first, new Set());
	const [, , groupId] = visibleIds(first, new Set([execution]));
	const expanded = new Set([execution, groupId]);
	const before = visibleIds(first, expanded);
	const after = visibleIds(next, expanded);
	assert.equal(before[2], after[2]);
	assert.equal(before[4], after[3]);
	assert.equal(next.content(after[3]).entry.id, "b");
});
