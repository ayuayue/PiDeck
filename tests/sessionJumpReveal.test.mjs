// Regression: a search result in a collapsed execution must reveal the exact row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { runContainsMessage } = loadTsCommonJs("src/renderer/src/components/session/timeline/runMessageLookup.ts");
const { timelineRevealAncestors, findVisibleTimelineTarget } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineTreeNavigation.ts");

/** 消息工厂：只填归属判定关心的字段。 */
function message(id, role = "assistant") {
	return { id, agentId: "a1", role, text: id, timestamp: 1 };
}

function run(id, items) {
	return { kind: "agent-run", id, items, startedAt: 1, endedAt: 2, askWaitMs: 0, askPending: false };
}

test("runContainsMessage：普通消息 / 工具组 / 思考组 / 重试与错误 / 扩展输出都算本轮", () => {
	const target = run("run-1", [
		{ kind: "message", message: message("m1") },
		{ kind: "thinking-group", id: "msg-thinking-m2", messages: [message("m2")], text: "t", startedAt: 1, endedAt: 2 },
		{ kind: "tool-group", id: "t1", messages: [message("tool-1", "tool")] },
		{ kind: "retry-group", id: "r1", message: message("retry-1", "system") },
		{ kind: "error-group", id: "e1", message: message("err-1", "error") },
		{ kind: "extension-entries", id: "x1", messages: [message("ext-1", "system")] },
	]);
	for (const id of ["m1", "m2", "tool-1", "retry-1", "err-1", "ext-1"]) {
		assert.equal(runContainsMessage(target, id), true, `${id} 应归属本轮`);
	}
	assert.equal(runContainsMessage(target, "other"), false);
	assert.equal(runContainsMessage(target, ""), false);
});

test("exact search opens only the target's ancestor path; normal reading can still resolve the collapsed row", () => {
	const parents = new Map([
		["tool", "group"],
		["group", "execution"],
		["execution", "turn"],
		["turn", null],
		["other", "turn"],
	]);
	const locator = { parentOf: (row) => parents.get(row) };
	assert.deepEqual([...timelineRevealAncestors("tool", locator)], ["group", "execution", "turn"]);
	assert.deepEqual([...timelineRevealAncestors("turn", locator)], []);
	assert.equal(findVisibleTimelineTarget("tool", locator, new Set(["turn"])), "execution");
	assert.equal(findVisibleTimelineTarget("tool", locator, new Set(["turn", "execution", "group"])), "tool");
	assert.equal(findVisibleTimelineTarget("other", locator, new Set(["turn"])), "other");
});

test("a saved process step retains its logical ancestors before its group page has been read", () => {
	const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
	const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	const withPosition = (id, role, source, fields = {}) => ({
		id,
		role,
		timestamp: 1,
		text: id,
		...fields,
		meta: {
			...fields.meta,
			entryId: id + "-entry",
			historyReplyId: "reply",
			historyReplyFinished: true,
			historyReplyHasTools: true,
			historyGroupId: "group",
			historyOrder: { source, toolsBefore: 0, hasTools: true },
		},
	});
	const facts = groupToolMessages([{ id: "user", role: "user", timestamp: 1, text: "Review" }, withPosition("checkpoint", "assistant", 0, { stopReason: "toolUse" }), withPosition("tool", "tool", 1, { meta: { toolName: "read", status: "done" } }), withPosition("final", "assistant", 2)]);
	const projection = projectStoredHistory(facts, true);
	const prose = projection.byEntry.get("checkpoint-entry");
	assert.ok(prose);
	assert.equal(projection.tree.parentOf(prose), [...projection.replies.keys()][0]);
	const target = projection.byEntry.get("tool-entry");
	assert.equal(target, "tool:tool-entry");
	assert.ok(target, "entry is indexed even without the group payload");
	const execution = [...projection.replies.keys()][0];
	assert.ok(execution, "exercise indexed history, not the in-memory fact projection");
	const group = projection.tree.parentOf(target);
	assert.notEqual(group, execution, "exercise the step nested inside the stored group");
	assert.equal(projection.tree.parentOf(group), execution);
	assert.deepEqual([...timelineRevealAncestors(target, projection.tree)], [group, execution]);

	const { buildTimelineRowLayout, planTimelineRowNavigation } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const parents = timelineRevealAncestors(target, projection.tree);
	const layout = (...ids) =>
		buildTimelineRowLayout(
			ids.map((id) => ({ id, estimatedHeight: 140 })),
			() => undefined,
		);
	const waiting = planTimelineRowNavigation(layout("intro", execution, "groups-loading", "tail"), target, parents, 0, 100, "start");
	assert.deepEqual({ ...waiting }, { top: 140, reached: false }, "position the demand row without presenting success");
	const committed = planTimelineRowNavigation(layout("intro", execution, group, target, "tail"), target, parents, 140, 100, "start");
	assert.deepEqual({ ...committed }, { top: 420, reached: true });
	assert.equal(planTimelineRowNavigation(layout("intro", "unrelated", "tail"), target, parents, 0, 100, "start"), undefined);
});
test("unknown and cyclic paths must not report a successful jump to the wrong row", () => {
	const parents = new Map([
		["missing-child", "unloaded"],
		["a", "b"],
		["b", "a"],
	]);
	const locator = { parentOf: (row) => parents.get(row) };
	assert.equal(timelineRevealAncestors("missing-child", locator), undefined);
	assert.equal(timelineRevealAncestors("a", locator), undefined);
	assert.equal(findVisibleTimelineTarget("a", locator), undefined);
});

test("the shared viewport owns both expanding the target path and positioning the exact row", () => {
	const { timelineRevealAncestors } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineTreeNavigation.ts");
	const parents = new Map([
		["leaf", "group"],
		["group", "execution"],
		["execution", null],
	]);
	const locator = { parentOf: (key) => parents.get(key) };
	assert.deepEqual(Array.from(timelineRevealAncestors("leaf", locator)), ["group", "execution"]);
	parents.set("group", "leaf");
	assert.equal(timelineRevealAncestors("leaf", locator), undefined);
	const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	const request = viewport.slice(viewport.indexOf("reveal(address) {"), viewport.indexOf("[branchKey, byEntry"));
	assert.match(request, /timelineRevealAncestors\(row, tree\)/);
	assert.match(request, /scrollToRow\(group \?\? row, "start", !group, wait\)/);
	assert.match(request, /member: row/);
	assert.match(readFileSync("src/renderer/src/components/session/timeline/TimelineProcessBody.tsx", "utf8"), /scrollToRow\(reveal.member, "start", true\)/);
	assert.match(request, /setManual\(/);
	assert.match(request, /setLiveOpen\(/);
	assert.doesNotMatch(request, /querySelector|scrollTop|findVisibleTimelineTarget|revealRequestsAtom/);
});
