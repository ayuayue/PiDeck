import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import test from "node:test";
import { createStore } from "jotai";

test("shared row layout preserves the signed offset into a partially visible row", () => {
	const { buildTimelineRowLayout, readTimelineLayoutAnchor } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const layout = buildTimelineRowLayout([{ id: "row", estimatedHeight: 100 }], () => undefined);
	const anchor = readTimelineLayoutAnchor(layout, 35);
	assert.equal(anchor.rowId, "row");
	assert.equal(anchor.offsetPx, 35);
});

// 中间回复「消失→回来」循环的根因修复：live 挂载点必须要求「活动正文流」。
// 中间回复 message_end 后槽删（streaming=false）→ 不再挂 live → 落回容器内 settled，
// 消除双失明窗口（live 读空 + 容器内被跳过）；下一条 assistant 出现前不会空白。
test("the shared projection mounts live content only while the source has active text", () => {
	const { streamingTextByIdAtom, liveTextActiveBySessionAtom } = loadTsCommonJs("src/renderer/src/atoms/session-timeline-atoms.ts");
	const store = createStore();
	const active = liveTextActiveBySessionAtom("session");
	const changes = [];
	const unsubscribe = store.sub(active, () => changes.push(store.get(active)));
	const update = (content, streaming, held = false) => store.set(streamingTextByIdAtom, { session: { content, streaming, held } });
	update(" ", true);
	update("<thinking>hidden</thinking>", true);
	assert.equal(store.get(active), false);
	update("first", true);
	update("first chunk", true);
	update("first chunk", false, true);
	assert.equal(store.get(active), true);
	update("first chunk", false);
	unsubscribe();
	assert.deepEqual(changes, [true, false], "首字和移交各通知一次，正文增量和 held 交接不刷新整行");
	const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
	const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	const items = groupToolMessages([
		{ id: "q", role: "user", text: "ask", timestamp: 1 },
		{ id: "a", role: "assistant", text: "first chunk", timestamp: 2, stopReason: "pending" },
	]);
	const run = items.find((item) => item.kind === "agent-run");
	const live = () => [...projectStoredHistory(items, true, run.id, store.get(active)).material.values()].filter((row) => row.kind === "live-answer");
	assert.equal(live().length, 0);
	update("next", true);
	assert.equal(live().length, 1);
	update("next", false, true);
	assert.equal(live().length, 1);
	update("next", false);
	assert.equal(live().length, 0);
});

test("stopReason survives the handoff from live message_end to disk projection", () => {
	const { ToolMessageAssembler } = loadTsCommonJs("src/main/pi/toolMessageAssembler.ts");
	const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
	const projector = new AgentMessageProjector({ translate: (key) => key });
	const list = [];
	const assembler = new ToolMessageAssembler({ messages: new Map([["s", list]]), activeAssistantMessageId: () => "a", findSameMessageIndex: () => -1, messageProjector: projector, markMessagesDirtyFrom() {}, scheduleMessageEmit() {}, runtimeProjectId: () => undefined });
	const final = { role: "assistant", content: [{ type: "text", text: "completed" }], stopReason: "stop" };
	assembler.upsertAssistantMessage("s", final);
	assert.equal(list[0].stopReason, "stop");
	assembler.upsertAssistantMessage("s", { ...final, stopReason: "pending" });
	assert.equal(list[0].stopReason, "stop");
	const restored = projector.convert("s", [final], ["row"]);
	assert.equal(restored[0].stopReason, list[0].stopReason);
});
test("冷会话：目标不在已加载数据时必须挂起等待而不是放弃", () => {
	const revealChannel = loadTsCommonJs("src/renderer/src/hooks/timeline/timelineRevealChannel.ts");
	const defer = (targetIndex, messageCount, surfaceLoading) => revealChannel.shouldDeferJumpUntilLoaded({ targetIndex, messageCount, surfaceLoading });
	// 会话还没有任何消息投影（插件刚 selectSession）：等首批到达
	assert.equal(defer(-1, 0, false), true);
	// 首屏 / 补页在途：等加载完成
	assert.equal(defer(-1, 12, true), true);
	// 数据已就绪且目标确实不在其中：交回补页 / 放弃逻辑，不能无限挂起
	assert.equal(defer(-1, 12, false), false);
	// 命中已加载数据：不需要等
	assert.equal(defer(7, 12, true), false);
});

test("reveal 事件在监听方晚挂载时会重派，超时仍优先", () => {
	const revealChannel = loadTsCommonJs("src/renderer/src/hooks/timeline/timelineRevealChannel.ts");
	const plan = (input) => ({ ...revealChannel.planRevealAttempt(input) });
	// 首次派发后仍没命中、未到重派间隔：先等
	assert.deepEqual(plan({ found: false, eventDispatched: true, elapsedMs: 400, sinceDispatchMs: 300 }), { action: "wait", keepPolling: true });
	// 超过重派间隔：再发一次（监听方此时可能才挂上）
	assert.deepEqual(plan({ found: false, eventDispatched: true, elapsedMs: 1200, sinceDispatchMs: 1100 }), { action: "dispatch", keepPolling: true });
	// 超时优先于重派
	assert.deepEqual(plan({ found: false, eventDispatched: true, elapsedMs: 4000, sinceDispatchMs: 900 }), { action: "give-up", keepPolling: false });
});
