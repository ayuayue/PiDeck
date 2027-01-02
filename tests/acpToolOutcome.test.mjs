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
const stubs = { "../../../i18n": { t: (k, v) => v?.summary ?? k }, "../ShimmerText": {}, "../RowText": {} };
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
