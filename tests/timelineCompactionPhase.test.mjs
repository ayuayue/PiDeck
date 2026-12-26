import { agentManagerSource } from "./helpers/agentManagerSources.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deriveRespondingKind } from "../src/renderer/src/components/session/timeline/respondingKind.ts";
import { buildTurnDisplay } from "../src/renderer/src/components/session/timeline/buildTurnDisplay.ts";
import { deriveTimelineRunActivity } from "../src/renderer/src/components/session/timeline/timelineRunActivity.ts";

test("context compaction keeps the runtime busy but closes the preceding model turn", () => {
	const activity = deriveTimelineRunActivity({
		isRuntimeBusy: true,
		isCompacting: true,
	});

	assert.equal(activity.isCompacting, true);
	assert.equal(activity.isTurnRunning, false);
	const displayItems = buildTurnDisplay(
		{
			kind: "agent-run",
			id: "run-1",
			startedAt: 1,
			endedAt: 2,
			items: [
				{
					kind: "message",
					message: {
						id: "assistant-1",
						agentId: "agent-1",
						role: "assistant",
						text: "The completed answer",
						stopReason: "stop",
						timestamp: 2,
					},
				},
			],
		},
		{ isComplete: !activity.isTurnRunning },
	);
	assert.equal(displayItems[0]?.kind, "final-answer");
	assert.equal(
		deriveRespondingKind({
			isCompacting: true,
			isExecutingTool: true,
			liveTextStreaming: true,
		}),
		"compacting",
	);
});

test("timeline folds completed turns and composer owns the compression indicator", async () => {
	const { resolveActivityIndicatorPlacement } = await import("../src/renderer/src/components/session/timeline/activityIndicatorPlacement.ts");
	// 手动压缩先于 running 到达时，仍应显示在输入区，结束后立即撤下。
	for (const isCompacting of [true, false]) {
		const activity = deriveTimelineRunActivity({ isRuntimeBusy: false, isCompacting });
		assert.equal(activity.isTurnRunning, false);
		assert.equal(resolveActivityIndicatorPlacement({ hasActiveConversation: true, cancelling: false, isRuntimeBusy: activity.isRuntimeBusy }), isCompacting ? "composer" : undefined);
	}
	const timeline = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
	const responding = readFileSync("src/renderer/src/components/session/SessionRespondingIndicator.tsx", "utf8");
	const sessionView = readFileSync("src/renderer/src/components/session/SessionView.tsx", "utf8");
	const startSurface = readFileSync("src/renderer/src/components/session/SessionStartSurface.tsx", "utf8");
	const cards = readFileSync("src/renderer/src/components/session/TimelineEventCards.tsx", "utf8");
	const turnRow = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
	const agentManager = agentManagerSource;

	assert.match(timeline, /deriveTimelineRunActivity/);
	// 2026-08 perf：接线改身份判定，语义保留——isTurnRunning 参与 isRunStreaming
	// 判定，compaction 阶段（isTurnRunning=false）不把已完成的回答当 live。
	// 等待条可在正文出现前显示，但只有最后一条实际运行的回复算作流式正文。
	assert.match(timeline, /isRunStreaming = isTurnRunning && item\.id === lastDisplayedItemId;/);
	assert.match(timeline, /isStreaming=\{isRunStreaming\}/);
	assert.match(timeline, /agentRunning=\{isPendingAssistant \|\| isRunStreaming\}/);
	assert.match(timeline, /isRuntimeBusy=\{isRuntimeBusy\}/);
	// 压缩状态条已迁到 composer 固定首项；标志从 runtime 派生并交给真正的响应条，
	// 消息流只保留轮次折叠状态，不能把已完成的回答当作正在输出。
	assert.match(responding, /isCompacting: runtime\?\.state\?\.isCompacting/);
	assert.match(responding, /<RespondingIndicator[\s\S]*?isCompacting=\{isCompacting\}/);
	assert.match(sessionView, /widgets=\{[\s\S]*?<SessionRespondingIndicator sessionId=\{sessionId\} controller=\{sessionTimeline\}/);
	assert.match(startSurface, /widgets=\{[\s\S]*?<SessionRespondingIndicator sessionId=\{props\.sessionId\} controller=\{props\.sessionTimeline\}/);
	assert.doesNotMatch(timeline, /<RespondingIndicator/);
	assert.match(cards, /agent\.loading\.compacting/);
	assert.match(turnRow, /isRuntimeBusy\?: boolean/);
	assert.match(turnRow, /!props\.isRuntimeBusy/);
	assert.match(agentManager, /private readonly agentTurnActiveById = new Map<string, boolean>\(\)/);
	assert.match(agentManager, /if \(typed\.type === "agent_start" && runtime\) \{[\s\S]*?setAgentTurnActive\(agentId, true\)/);
	assert.match(agentManager, /if \(typed\.type === "agent_end"\) \{[\s\S]*?setAgentTurnActive\(agentId, false\)/);
});

test("an active model turn remains active outside the compaction phase", () => {
	assert.equal(deriveTimelineRunActivity({ isRuntimeBusy: true, isCompacting: false }).isTurnRunning, true);
	assert.equal(
		deriveTimelineRunActivity({
			isRuntimeBusy: true,
			isCompacting: false,
			isTurnActive: false,
		}).isTurnRunning,
		false,
	);
	assert.equal(deriveTimelineRunActivity({ isRuntimeBusy: false, isCompacting: false }).isTurnRunning, false);
});
