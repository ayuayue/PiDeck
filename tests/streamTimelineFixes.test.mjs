import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const turnRow = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
const stick = readFileSync("src/renderer/src/lib/stick-to-bottom/useStickToBottom.ts", "utf8");

test("ThinkingStep only types an open live entry or a pending unstopped projection", () => {
	let live;
	const { ThinkingStep } = loadTsCommonJs("src/renderer/src/components/session/turn/ThinkingStep.tsx", {
		stubs: {
			react: { memo: (component) => component, useMemo: (fn) => fn() },
			"../../../atoms/session-atoms": { streamingThinkingEntryByIdAtomFamily: (id) => id },
			"../TimelineEventCards": { ThinkingBlock: () => null },
			"../sessionPaneActive": { useSessionPaneRenderMode: () => "active", usePacedAtomValue: () => live },
		},
	});
	const streaming = (endedAt, stopped = false) => ThinkingStep({ group: { id: "step", messages: [], text: "content", startedAt: 1, endedAt }, hidden: false, isStreaming: true, stopped, showThinking: true }).props.children.props.isStreaming;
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

test("execution Collapsible onOpenChange sets open state instead of toggling", () => {
	assert.match(turnRow, /onOpenChange=\{setExecutionOpen\}/);
	assert.match(turnRow, /const setExecutionOpen = \(open: boolean\) => \{[\s\S]*?setStepsVisibleFromUser\(open\);\s*\};/);
	assert.doesNotMatch(turnRow, /onOpenChange=\{toggleSteps\}/);
});

test("stick-to-bottom follow flag is strict isAtBottom (not near-bottom OR)", () => {
	assert.match(stick, /对外「是否锁底跟随」只用严格 isAtBottom/);
	assert.doesNotMatch(stick, /isAtBottom:\s*isAtBottom\s*\|\|\s*isNearBottom/);
});
