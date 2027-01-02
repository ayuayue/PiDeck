import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const source = "src/renderer/src/components/session/timeline/";
const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
const { projectStoredHistory } = loadTsCommonJs(source + "timelineStoredHistoryProjection.ts");
const { projectTimelineRows } = loadTsCommonJs(source + "timelineVisibleRows.ts");
const { buildTimelineRowLayout, timelinePaintWindow } = loadTsCommonJs(source + "timelineRowGeometry.ts");

const text = (id, value, stopReason) => ({ id, role: "assistant", text: value, stopReason, timestamp: 1 });
const tool = (id) => ({ id, role: "tool", text: "result", timestamp: 2, meta: { toolName: "read", status: "done" } });
const withUser = (facts) => groupToolMessages([{ id: "question", role: "user", text: "Review", timestamp: 0 }, ...facts]);
const rowFor = (projection, messageId) => projection.material.get(projection.byMessage.get(messageId));

test("the execution disclosure uses the session viewport rather than creating a new conversation engine", () => {
	const session = readFileSync(source + "SessionTimelineViewport.tsx", "utf8");
	const tree = readFileSync(source + "StoredToolTimeline.tsx", "utf8");
	assert.ok((tree.match(/<FlatTimelineTree/g) ?? []).length > 0);
	assert.ok((tree.match(/<FlatTimelineTree/g) ?? []).length > 0);
	assert.doesNotMatch(session, /<VirtualStack\\b/);
});

test("the row tree preserves process order and emits only one live body", () => {
	const facts = withUser([text("interim", "Settled checkpoint", "toolUse"), tool("tool"), text("tail", "", "pending")]);
	const run = facts.find((item) => item.kind === "agent-run");
	assert.ok(run);
	const projection = projectStoredHistory(facts, true, run.id, true);
	const all = Array.from(projection.material.values());
	assert.equal(rowFor(projection, "interim")?.kind, "answer");
	assert.equal(rowFor(projection, "interim")?.process, true);
	assert.equal(rowFor(projection, "tail")?.kind, "live-answer");
	assert.equal(all.filter((row) => row.kind === "live-answer").length, 1);
	assert.ok(all.indexOf(rowFor(projection, "interim")) < all.indexOf(rowFor(projection, "tool")));
	assert.ok(all.indexOf(rowFor(projection, "tool")) < all.indexOf(rowFor(projection, "tail")));
});

test("a dense process projects only open branches and the viewport paints a bounded row window", () => {
	const calls = Array.from({ length: 120 }, (_, i) => tool("tool-" + i));
	const facts = withUser([text("interim", "Reading", "toolUse"), ...calls, text("done", "Finished", "stop")]);
	const projection = projectStoredHistory(facts, true);
	const key = (kind) => [...projection.material].find(([, row]) => row.kind === kind)?.[0];
	const exec = key("execution");
	const group = key("runtime-group");
	assert.ok(exec && group);
	const closed = projectTimelineRows(projection.tree, new Set());
	assert.ok(closed.every((row) => row.id !== group && projection.material.get(row.id)?.kind !== "runtime-tool"));
	const onlyExecution = projectTimelineRows(projection.tree, new Set([exec]));
	assert.ok(
		onlyExecution.some((row) => row.id === group),
		"opening the turn shows the group head",
	);
	assert.ok(
		onlyExecution.every((row) => projection.material.get(row.id)?.kind !== "runtime-tool"),
		"a closed group does not project its members",
	);
	const expanded = projectTimelineRows(projection.tree, new Set([exec, group]));
	const toolRows = expanded.filter((row) => projection.material.get(row.id)?.kind === "runtime-tool");
	assert.equal(toolRows.length, 120);
	const layout = buildTimelineRowLayout(
		expanded.map((row) => ({ id: row.id, estimatedHeight: 30 })),
		() => undefined,
	);
	const first = timelinePaintWindow(layout, 0, 450, 75);
	const middle = timelinePaintWindow(layout, 1500, 450, 75);
	assert.ok(first.range.end - first.range.start < 30);
	assert.ok(middle.range.end - middle.range.start < 30);
	assert.ok(middle.range.start > first.range.end);
	assert.ok(
		expanded.slice(middle.range.start, middle.range.end).some((row) => row.id === toolRows[47].id),
		"older members remain reachable without mounting the whole group",
	);
	assert.equal(rowFor(projection, "done")?.outcome?.run.kind, "agent-run");
});

test("an ACP-style source without live text streams only its pending final process segment", () => {
	const facts = withUser([text("interim", "Settled checkpoint", "toolUse"), tool("tool"), text("tail", "Still writing", "pending")]);
	const run = facts.find((item) => item.kind === "agent-run");
	assert.ok(run);
	const running = projectStoredHistory(facts, true, run.id, false);
	assert.equal(rowFor(running, "interim")?.streaming, false);
	assert.equal(rowFor(running, "tail")?.process, true);
	assert.equal(rowFor(running, "tail")?.streaming, true);
	assert.equal(running.material.get(running.autoGroup).running, false, "the previous tool group is no longer active");
	assert.ok(running.autoGroup, "the latest group remains available for automatic expansion");
	const active = withUser([text("interim", "Settled checkpoint", "toolUse"), tool("tool")]);
	const activeRun = active.find((item) => item.kind === "agent-run");
	const atTool = projectStoredHistory(active, true, activeRun.id, false);
	assert.ok(atTool.autoGroup);
	assert.equal(atTool.material.get(atTool.autoGroup).running, true);
	assert.equal(atTool.autoGroup, running.autoGroup);
	const idle = projectStoredHistory(facts, true);
	assert.equal(rowFor(idle, "tail")?.streaming, false);
});
