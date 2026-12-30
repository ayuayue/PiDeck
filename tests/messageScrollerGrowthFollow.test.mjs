import { sessionTimelineControllerSource } from "./helpers/sessionTimelineControllerSources.mjs";
import { agentManagerSource } from "./helpers/agentManagerSources.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { sessionAtomsSource } from "./helpers/sessionAtomsSources.mjs";
import test from "node:test";
import { createStore } from "jotai";

// 工具卡入场仅淡入（可有 opacity animation），禁止位移。
test("tool enter animation has no translateY", () => {
	const cssSource = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	assert.match(cssSource, /@keyframes timeline-step-enter \{[\s\S]*?from \{\s*opacity: 0;\s*\}/);
	// 去掉注释后再断言，避免注释里的 translateY 字样误伤
	const enterBlock = cssSource.match(/@keyframes timeline-step-enter \{[\s\S]*?\n\}/);
	assert.ok(enterBlock, "expected timeline-step-enter keyframes");
	const withoutComments = enterBlock[0].replace(/\/\*[\s\S]*?\*\//g, "");
	assert.doesNotMatch(withoutComments, /transform\s*:/);
	assert.doesNotMatch(withoutComments, /translateY\s*\(/);
	assert.doesNotMatch(cssSource, /\.tool-group-card:has\(\.tool-card--running\)\s*\{/);
});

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
	const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	const projection = readFileSync("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts", "utf8");
	assert.match(viewport, /liveTextActiveBySessionAtom\(sessionId\)/);
	assert.match(viewport, /project\(items, showThinking, liveRunId, liveTextActive\)/);
	assert.match(projection, /const streaming = live && liveTextActive;/);
	// 只有能渲染出正文的 streaming 或 held 槽才能接手。
	const atomsSource = sessionAtomsSource;
	assert.match(atomsSource, /liveTextStreamingBySessionAtom = atomFamily/);
	assert.match(atomsSource, /liveTextActiveBySessionAtom = atomFamily/);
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
	// 会话移除时成对清理 family（防 atomFamily Map 泄漏）
	assert.match(atomsSource, /liveTextStreamingBySessionAtom\.remove\(sessionId\)/);
	assert.match(atomsSource, /liveTextActiveBySessionAtom\.remove\(sessionId\)/);
});

// stopReason 协议信号：主进程两处提取（live upsert + 历史回放），渲染层按
// stop/toolUse 精确区分中间回复与最终回复（message_end 即确定，永不反复）。
test("stopReason flows from RPC message_end into ChatMessage", () => {
	const agentSource = agentManagerSource;
	// live 路径：message_end 更新真实 stopReason，骨架阶段不覆盖旧值；
	// pending 是骨架占位值，必须被排除（否则 message_end 缺字段时消息永远停 in pending，
	// 渲染层回退启发式失效——reviewer 指出删掉该守卫测试照样绿的漏洞，故显式断言）。
	assert.match(agentSource, /extractedStopReason/);
	// 入参收窄后不再有 as any：stopReason 经 nonEmptyString(asRecord(partialMessage)) 提取
	assert.match(agentSource, /nonEmptyString\(asRecord\(partialMessage\)\?\.stopReason\)/);
	assert.match(agentSource, /existing\.stopReason = finalStopReason/);
	assert.match(agentSource, /extractedStopReason && extractedStopReason !== "pending"/);
	// 历史回放路径：JSONL 持久化的 stopReason 透传
	const projectorSource = readFileSync("src/main/pi/AgentMessageProjector.ts", "utf8");
	assert.match(projectorSource, /typeof typed\.stopReason === "string"/);
	assert.match(projectorSource, /stopReason \? \{ stopReason \} : \{\}\)/);
	// 渲染层判定行为（stop=final / toolUse 永不提升 / 无字段与 pending 回退）由
	// tests/turnSegments.test.mjs 行为测试覆盖（20 用例），此处不再重复源码断言。
});

// ── 冷会话 entryId 导航（#401 复审 P0）──
// 判据真值在 timelineRevealChannel（无依赖纯模块），宿主插件与时间线两端共用同一份：
// 消息还没上屏时 targetIndex < 0 不能当成「目标不存在」，否则插件导航静默丢失。
const revealChannel = loadTsCommonJs("src/renderer/src/hooks/timeline/timelineRevealChannel.ts");

test("冷会话：目标不在已加载数据时必须挂起等待而不是放弃", () => {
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
	const plan = (input) => ({ ...revealChannel.planRevealAttempt(input) });
	// 首次派发后仍没命中、未到重派间隔：先等
	assert.deepEqual(plan({ found: false, eventDispatched: true, elapsedMs: 400, sinceDispatchMs: 300 }), { action: "wait", keepPolling: true });
	// 超过重派间隔：再发一次（监听方此时可能才挂上）
	assert.deepEqual(plan({ found: false, eventDispatched: true, elapsedMs: 1200, sinceDispatchMs: 1100 }), { action: "dispatch", keepPolling: true });
	// 超时优先于重派
	assert.deepEqual(plan({ found: false, eventDispatched: true, elapsedMs: 4000, sinceDispatchMs: 900 }), { action: "give-up", keepPolling: false });
});
