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
	const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	const request = viewport.slice(viewport.indexOf("reveal(address) {"), viewport.indexOf("[branchKey, byEntry"));
	assert.match(request, /timelineRevealAncestors\(row, tree\)/);
	assert.match(request, /scrollToRow\(row, "start", true, opening\)/);
	assert.match(request, /setManual\(/);
	assert.match(request, /setLiveOpen\(/);
	assert.doesNotMatch(request, /querySelector|scrollTop|findVisibleTimelineTarget|revealRequestsAtom/);
});
