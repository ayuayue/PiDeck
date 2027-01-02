import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs as load } from "./helpers/loadTsCommonJs.mjs";
const root = "src/renderer/src/components/session/";
const { groupTurnProcess } = load(root + "timeline/groupTurnProcess.ts");
const { buildProcessSummary } = load(root + "timeline/segmentSummary.ts");
const { chatMessagesToUiMessages } = load("src/renderer/src/web/webApi.ts");
const { webGroupActivity, groupTimelineEntries } = load("src/renderer/src/web/webTimelineGrouping.ts");
const { initialAcpProjection, appendAcpUserPrompt, projectAcpSessionUpdate, settleAcpTurn } = load("src/main/acp/AcpEventProjector.ts");
const stubs = { "../../../i18n": { t: (k, v) => v?.summary ?? k }, "../ShimmerText": { ShimmerText: ({ text }) => text }, "../RowText": { RowText: ({ children }) => children } };
const { ProcessGroupHead } = load(root + "turn/ProcessGroupHead.tsx", { stubs });
const { ProcessSummaryToggle } = load(root + "turn/ProcessSummaryToggle.tsx", { stubs });
const render = (component, props) => renderToStaticMarkup(createElement(component, props)).replace(/<[^>]+>/g, "");
function sample(reason) {
	let state = appendAcpUserPrompt(initialAcpProjection(), "q", null, "sim");
	state = projectAcpSessionUpdate(state, { sessionUpdate: "tool_call", title: "read", toolCallId: "one", status: reason === "failed" ? "failed" : "in_progress" }, "sim");
	return settleAcpTurn(state, reason === "failed" ? "cancelled" : reason).messages.find((m) => m.role === "tool");
}
function display(messages) {
	return [{ kind: "process-entry", entry: { kind: "tool-entry", id: "tools", group: { kind: "tool-group", messages } } }];
}
for (const reason of ["cancelled", "aborted", "error", "failed"])
	test("ACP tool group matches Web and original event: " + reason, () => {
		const messages = [sample(reason)];
		const group = groupTurnProcess(display(messages))[0];
		const turn = groupTimelineEntries(chatMessagesToUiMessages(messages))[0].turn;
		const web = webGroupActivity(turn.segments);
		const expected = reason === "failed" || reason === "error" ? "tool.statusError" : "tool.statusAborted";
		const head = render(ProcessGroupHead, { group, running: false, open: false });
		assert.ok(head.includes(expected), head);
		assert.equal(head, render(ProcessGroupHead, { group: { ...group, members: [], toolActivity: web }, running: false, open: false }));
	});
test("a failed call and an interrupted sibling have separate counts", () => {
	const summary = buildProcessSummary(display([sample("failed"), sample("cancelled")]));
	assert.equal(summary.failedToolCount, 1);
	assert.equal(summary.abortedToolCount, 1);
	const text = render(ProcessSummaryToggle, { summary, expanded: false });
	assert.match(text, /tool.statusAborted/);
	assert.match(text, /tool.failedSuffix/);
});

test("success after interruption cannot erase the earlier outcome", () => {
	const done = { ...sample("aborted"), id: "other", meta: { toolName: "read", status: "completed" } };
	assert.equal(groupTurnProcess(display([done]))[0].toolActivity, undefined);
	const group = groupTurnProcess(display([sample("cancelled"), done]))[0];
	assert.match(render(ProcessGroupHead, { group, running: false }), /tool.statusAborted/);
});

test("pending prose does not settle a parallel tool or reactivate a finished one", () => {
	const { groupToolMessages } = load("src/renderer/src/components/app/appUtils/groupMessages.ts");
	const { projectStoredHistory } = load(root + "timeline/timelineStoredHistoryProjection.ts");
	for (const status of ["running", "completed", "error"]) {
		const call = { id: "call", agentId: "sim", timestamp: 1, role: "tool", text: "read", meta: { toolName: "read", toolCallId: "call", status } };
		const tail = { id: "tail", agentId: "sim", timestamp: 2, role: "assistant", text: "working", stopReason: "pending" };
		const rows = [call, tail];
		const items = groupToolMessages(rows, { agentBusy: true });
		const projection = projectStoredHistory(items, true, items[0].id);
		const group = projection.material.get(projection.autoGroup).group;
		const head = render(ProcessGroupHead, { group, running: projection.material.get(projection.autoGroup).running, open: false });
		const turn = groupTimelineEntries(chatMessagesToUiMessages(rows), { isStreaming: true })[0].turn;
		const activity = webGroupActivity(turn.segments);
		const expected = status === "running" ? "timeline.processGroup.running.read" : status === "completed" ? "timeline.processGroup.done.read" : "tool.statusError";
		assert.ok(head.includes(expected), head);
		assert.equal(head, render(ProcessGroupHead, { group: { ...group, members: [], toolActivity: activity }, running: activity?.status === "running", open: false }));
		assert.equal(projectStoredHistory(items, true).material.get(projection.autoGroup).running, false);
	}
});

test("parallel ACP calls separated by prose keep independent headers and one auto-open target", () => {
	const { groupToolMessages } = load("src/renderer/src/components/app/appUtils/groupMessages.ts");
	const { projectStoredHistory, createHistoryProjector } = load(root + "timeline/timelineStoredHistoryProjection.ts");
	const { groupWebProcessSegments } = load("src/renderer/src/web/webTimelineGrouping.ts");
	const cached = createHistoryProjector();
	let state = appendAcpUserPrompt(initialAcpProjection(), "q", null, "sim");
	const push = (u) => (state = projectAcpSessionUpdate(state, u, "sim"));
	for (const [id, title] of [
		["one", "read"],
		["two", "bash"],
	]) {
		push({ sessionUpdate: "tool_call", title, toolCallId: id, status: "in_progress" });
		push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "after " + id } });
	}
	function check(expected) {
		const rows = state.messages;
		const items = groupToolMessages(rows, { agentBusy: true });
		const turn = groupTimelineEntries(chatMessagesToUiMessages(rows), { isStreaming: true }).at(-1).turn;
		const steps = groupWebProcessSegments(turn.segments).filter((g) => g.kind === "group");
		assert.deepEqual(
			Array.from(steps, (g) => webGroupActivity(g.steps)?.status === "running"),
			expected,
		);
		for (const project of [projectStoredHistory, cached]) {
			const p = project(items, true, items.at(-1).id);
			const groups = rows
				.filter((m) => m.role === "tool")
				.map((m) => {
					const key = p.tree.parentOf(p.byMessage.get(m.id));
					return [key, p.material.get(key)];
				});
			assert.equal(groups.length, 2);
			assert.equal(p.autoGroup, groups[1][0]);
			const heads = groups.map(([, row]) => render(ProcessGroupHead, { group: row.group, running: row.running, open: false }));
			assert.deepEqual(
				Array.from(heads, (h) => h.includes(".running.")),
				expected,
				heads.join(","),
			);
			const idle = project(items, true);
			for (const [key] of groups) assert.equal(idle.material.get(key).running, false);
		}
	}
	check([true, true]);
	push({ sessionUpdate: "tool_call_update", toolCallId: "two", status: "completed" });
	check([true, false]);
	push({ sessionUpdate: "tool_call_update", toolCallId: "one", status: "failed" });
	check([false, false]);
});

test("thinking changes focus without settling a tool or revealing old arguments", () => {
	const { groupToolMessages } = load("src/renderer/src/components/app/appUtils/groupMessages.ts");
	const { projectStoredHistory } = load(root + "timeline/timelineStoredHistoryProjection.ts");
	const { groupWebProcessSegments, webToolActivity } = load("src/renderer/src/web/webTimelineGrouping.ts");
	for (const [sequence, expected] of [
		["RT", "analyzing"],
		["RTM", "running.read"],
		["RTB", "running.commands"],
		["RTBT", "analyzing"],
		["RTBC", "running.read"],
		["RTBF", "running.read"],
		["RTBTF", "statusError"],
		["RTA", "statusAborted"],
		["RTE", "statusError"],
	]) {
		let state = appendAcpUserPrompt(initialAcpProjection(), "q", null, "sim");
		const push = (u) => (state = projectAcpSessionUpdate(state, u, "sim"));
		for (const c of sequence) {
			if (c === "R" || c === "B") push({ sessionUpdate: "tool_call", title: c === "R" ? "read" : "bash", toolCallId: c, status: "in_progress", rawInput: c === "R" ? { path: "old-detail.txt" } : {} });
			else if (c === "T" || c === "M") push({ sessionUpdate: c === "T" ? "agent_thought_chunk" : "agent_message_chunk", content: { type: "text", text: c } });
			else if (c === "A" || c === "E") state = settleAcpTurn(state, c === "A" ? "cancelled" : "error");
			else push({ sessionUpdate: "tool_call_update", toolCallId: "B", status: c === "F" ? "failed" : "completed" });
		}
		const live = !/[AE]/.test(sequence);
		const rows = state.messages,
			items = groupToolMessages(rows, { agentBusy: live });
		const p = projectStoredHistory(items, true, live ? items.at(-1).id : undefined);
		const desktop = Array.from(p.material.values()).find((v) => v.kind === "runtime-group");
		const web = groupTimelineEntries(chatMessagesToUiMessages(rows), { isStreaming: live }).at(-1).turn;
		const groups = groupWebProcessSegments(web.segments),
			g = groups[0];
		const tail = live && g === groups.at(-1);
		const activity = webGroupActivity(g.steps, tail);
		const labels = [render(ProcessGroupHead, { group: desktop.group, running: desktop.running, open: false }), render(ProcessGroupHead, { group: { ...desktop.group, members: [], toolActivity: activity }, running: activity ? activity.status === "running" : tail, open: false })];
		for (const label of labels) {
			assert.ok(label.includes(expected), sequence + " " + label);
			assert.doesNotMatch(label, /old-detail/);
		}
		const read = g.steps.find((s) => s.kind === "tool" && s.part.toolCallId === "R");
		assert.equal(webToolActivity(read.part).status, live ? "running" : sequence === "RTA" ? "aborted" : "error");
		const card = p.material.get(p.byMessage.get(rows.find((r) => r.meta?.toolCallId === "R").id));
		assert.equal(card.message.meta.turnStopReason ?? card.message.meta.status, webToolActivity(read.part).status);
	}
});
