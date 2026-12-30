import { processDisclosureSample } from "./helpers/processDisclosureSample.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");

test("ThinkingStep only types an open live entry or a pending unstopped projection", () => {
	let live;
	const { ThinkingStep } = loadTsCommonJs("src/renderer/src/components/session/turn/ThinkingStep.tsx", {
		stubs: {
			react: { memo: (component) => component, useMemo: (compute) => compute() },
			"../../../atoms/session-atoms": { streamingThinkingEntryByIdAtomFamily: (id) => id },
			"../TimelineEventCards": { ThinkingBlock: () => null },
			"../sessionPaneActive": { useSessionPaneRenderMode: () => "active", usePacedAtomValue: () => live },
		},
	});
	const streaming = (endedAt, stopped = false) => ThinkingStep({ group: { id: "step", text: "content", startedAt: 1, endedAt }, hidden: false, isStreaming: true, stopped, showThinking: true }).props.children.props.isStreaming;
	assert.equal(streaming(2), false);
	assert.equal(streaming(0), true);
	assert.equal(streaming(0, true), false);
	live = { streaming: true, endedAt: 2 };
	assert.equal(streaming(0), false);
	live = { streaming: true, endedAt: 0 };
	assert.equal(streaming(0), true);
	live = { streaming: false, endedAt: 0 };
	assert.equal(streaming(0), false);
});

test("execution summary consumes the viewport's keyed expansion state", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	const head = model.material.get(executionRow);
	assert.equal(head.summary.toolCount, 1);
	assert.equal(head.id, executionRow);
	assert.match(viewport, /<ProcessSummaryToggle\b[^>]*expanded=\{expanded\.has\(id\)\}[^>]*onToggle=\{onToggle\}/);
	assert.match(viewport, /const opening = !expanded\.has\(id\)/);
});
