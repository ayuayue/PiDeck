import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
const timelineSource = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
const { buildTurnDisplay } = loadTsCommonJs("src/renderer/src/components/session/timeline/buildTurnDisplay.ts");
const thinkingStepSource = readFileSync("src/renderer/src/components/session/turn/ThinkingStep.tsx", "utf8");

/**
 * Live 思考：与 History 共用 msg-thinking-* 身份，由 buildTurnDisplay + ThinkingStep(atom) 消费。
 */
test("TurnRow mounts thinking via liveThinkingId identity, not a separate live group", () => {
	assert.match(turnRowSource, /liveThinkingId\?: string/);
	assert.match(turnRowSource, /liveThinkingId: props\.liveThinkingId/);
	assert.match(turnRowSource, /buildTurnDisplay\(props\.run/);
	assert.doesNotMatch(turnRowSource, /liveThinkingGroup/);
	assert.doesNotMatch(turnRowSource, /\$\{run\.id\}:live-thinking/);
	assert.doesNotMatch(turnRowSource, /streamingThinking\?:/);
	assert.doesNotMatch(turnRowSource, /effectiveRun/);
});

test("live, deferred and stored thinking share the same message identity", () => {
	const id = "msg-thinking-answer";
	const project = (options, extra = {}) =>
		buildTurnDisplay({ items: [{ kind: "message", message: { id: "answer", role: "assistant", timestamp: 7, text: "body", ...extra } }] }, { showThinking: true, ...options })
			.filter((row) => row.entry?.kind === "thinking-entry")
			.map((row) => row.entry.group);
	const live = project({ liveThinkingId: id });
	assert.equal(live.length, 1);
	assert.equal(live[0].id, id);
	assert.equal(live[0].endedAt, 0);
	const stored = project({}, { thinking: "detail" });
	assert.equal(stored[0].id, id);
	assert.equal(stored[0].text, "detail");
	assert.equal(project({}, { meta: { timelineDeferredThinking: true } })[0].id, id);
	assert.equal(project({ liveThinkingId: "msg-thinking-other" }).length, 0);
	assert.equal(project({ showThinking: false, liveThinkingId: id }, { thinking: "hidden", meta: { timelineDeferredThinking: true } }).length, 0);
});

test("ThinkingStep reads live text from per-id atom family", () => {
	assert.match(thinkingStepSource, /streamingThinkingEntryByIdAtomFamily/);
	assert.match(thinkingStepSource, /live\?\.text \?\? props\.group\.text/);
});

test("streaming thinking flows into the execution area, not the timeline footer", () => {
	assert.doesNotMatch(timelineSource, /thinking-card markdown-body/);
	assert.doesNotMatch(timelineSource, /thinking-card-content/);
	assert.match(timelineSource, /liveThinkingId=\{liveThinkingId\}/);
	assert.doesNotMatch(timelineSource, /liveThinkingId=\{isRunStreaming \? liveThinkingId/);
	assert.match(timelineSource, /liveThinkingIdBySessionIdAtomFamily/);
	assert.doesNotMatch(timelineSource, /streamingThinkingByIdAtom/);
	assert.match(turnRowSource, /isStreaming=\{props\.isStreaming \?\? false\}/);
});
