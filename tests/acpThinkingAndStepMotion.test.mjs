import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const { buildTurnDisplay } = loadTsCommonJs("src/renderer/src/components/session/timeline/buildTurnDisplay.ts");
const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/appUtils/groupMessages.ts");
const { sameAgentRunForRender, sameChatMessageForRender } = loadTsCommonJs("src/renderer/src/components/app/appUtils/renderEquality.ts");
const { computeSmoothStreamStep, SMOOTH_STREAM_CATCHUP_HARD, SMOOTH_STREAM_CATCHUP_SOFT } = loadTsCommonJs("src/renderer/src/utils/smoothStreamContent.ts");
const { createInlineFadeTracker, INLINE_FADE_BUCKET_MS, INLINE_FADE_DURATION_MS } = loadTsCommonJs("src/renderer/src/utils/inlineStreamFade.ts");

function makeJsxRuntime() {
	const jsx = (type, props, key) => ({ type, props, key });
	return { jsx, jsxs: jsx, Fragment: "fragment" };
}

function plain(value) {
	return JSON.parse(JSON.stringify(value));
}

test("ACP 思考进行中（thinking-only 与图文混合 pending）保持 endedAt=0，封口或完成后冻结真实耗时", () => {
	// 1. 纯思考阶段（无正文）：经 groupToolMessages → thinking-group → buildTurnDisplay
	const pendingThought = {
		id: "acp-1",
		role: "assistant",
		text: "",
		thinking: "**分析问题**\n\n正在检查关键路径",
		thinkingStartedAt: 10_000,
		thinkingEndedAt: undefined,
		timestamp: 10_000,
		stopReason: "pending",
	};
	const [runningRun] = groupToolMessages([pendingThought]);
	assert.equal(runningRun.kind, "agent-run");

	const liveItems = buildTurnDisplay(runningRun, { showThinking: true, isComplete: false });
	assert.equal(liveItems.length, 1);
	assert.equal(liveItems[0].kind, "process-entry");
	assert.equal(liveItems[0].entry.kind, "thinking-entry");
	assert.equal(liveItems[0].entry.group.startedAt, 10_000);
	assert.equal(liveItems[0].entry.group.endedAt, 0, "ACP 进行中思考不得回退为 timestamp，必须保持 0 以驱动实时秒表与单行滚动");

	// 2. 工具卡到达调用 closeThinking 写入 thinkingEndedAt（即使整轮仍未完成）
	const closedThought = { ...pendingThought, thinkingEndedAt: 14_200 };
	const [closedRun] = groupToolMessages([closedThought]);
	const closedItems = buildTurnDisplay(closedRun, { showThinking: true, isComplete: false });
	assert.equal(closedItems[0].entry.group.endedAt, 14_200, "思考封口后应立即冻结为真实结束时间戳");

	// 3. 混合消息（正文+思考均在 pending）同样保持 endedAt=0，回合结束后收敛
	const mixedPending = {
		id: "acp-2",
		role: "assistant",
		text: "阶段进展",
		thinking: "继续排查",
		thinkingStartedAt: 20_000,
		thinkingEndedAt: undefined,
		timestamp: 20_000,
		stopReason: "pending",
	};
	const [mixedRun] = groupToolMessages([mixedPending]);
	const mixedLive = buildTurnDisplay(mixedRun, { showThinking: true, isComplete: false });
	const liveThinkingEntry = mixedLive.find((item) => item.kind === "process-entry" && item.entry.kind === "thinking-entry");
	assert.ok(liveThinkingEntry);
	assert.equal(liveThinkingEntry.entry.group.endedAt, 0);

	const mixedSettled = buildTurnDisplay(mixedRun, { showThinking: true, isComplete: true });
	const settledThinkingEntry = mixedSettled.find((item) => item.kind === "process-entry" && item.entry.kind === "thinking-entry");
	assert.ok(settledThinkingEntry);
	assert.equal(settledThinkingEntry.entry.group.endedAt, 20_000, "回合已结束时不再伪装为流式");
});

test("sameChatMessageForRender 与 sameAgentRunForRender 感知 thinkingEndedAt 封口变化（含同毫秒边界）", () => {
	const before = {
		id: "acp-msg",
		role: "assistant",
		text: "",
		thinking: "checking",
		thinkingStartedAt: 5_000,
		thinkingEndedAt: undefined,
		timestamp: 5_000,
		stopReason: "pending",
	};
	const afterSameMs = { ...before, thinkingEndedAt: 5_000 };
	assert.equal(sameChatMessageForRender(before, afterSameMs), false, "thinkingEndedAt 从 undefined 落位后必须判不等");

	const [runBefore] = groupToolMessages([before]);
	const [runAfter] = groupToolMessages([afterSameMs]);
	assert.equal(sameAgentRunForRender(runBefore, runAfter), false, "同毫秒封口的 thinking-group 也不得被 reconcileRuns 误复用");
});

test("ThinkingStep 运行时：未封口且未停止的 ACP 思考开启 isStreaming，封口或 stopped 后停止", () => {
	const host = quickMessageHookHost();
	const captured = [];
	const load = createTsSandbox({
		stubs: {
			react: { ...host.react, memo: (fn) => fn },
			"react/jsx-runtime": makeJsxRuntime(),
			"../../../atoms/session-atoms": {
				streamingThinkingEntryByIdAtomFamily: (id) => ({ id }),
			},
			"../sessionPaneActive": {
				useSessionPaneRenderMode: () => "active",
				usePacedAtomValue: () => undefined,
			},
			"../TimelineEventCards": {
				ThinkingBlock: (props) => {
					captured.push(props);
					return { type: "ThinkingBlock", props };
				},
			},
		},
	});
	const { ThinkingStep } = load("src/renderer/src/components/session/turn/ThinkingStep.tsx");
	const baseGroup = {
		kind: "thinking-group",
		id: "msg-thinking-acp-1",
		messages: [],
		text: "分析中",
		startedAt: 1000,
		endedAt: 0,
	};

	const renderStep = (props) => {
		const tree = host.render(() => ThinkingStep(props));
		return tree.props.children.props;
	};

	const liveProps = renderStep({ group: baseGroup, hidden: false, stopped: false, showThinking: true, onOpenExternal: () => {} });
	assert.equal(liveProps.isStreaming, true, "无 live 通道但 endedAt=0 且未停止时应进入流式态");
	assert.equal(liveProps.endedAt, 0);

	const stoppedProps = renderStep({ group: baseGroup, hidden: false, stopped: true, showThinking: true, onOpenExternal: () => {} });
	assert.equal(stoppedProps.isStreaming, false, "所在过程组已停止时必须退出流式态");

	const endedProps = renderStep({ group: { ...baseGroup, endedAt: 3500 }, hidden: false, stopped: false, showThinking: true, onOpenExternal: () => {} });
	assert.equal(endedProps.isStreaming, false, "已有真实 endedAt 的旧思考绝不误开流式态");
	assert.equal(endedProps.endedAt, 3500);
	assert.equal(captured.length, 0);
	host.unmount();
});

test("computeSmoothStreamStep 队列短时柔和限速、距离过远时分档加速追赶", () => {
	assert.equal(computeSmoothStreamStep(0, 5, 10), 0);
	assert.equal(computeSmoothStreamStep(20, 5, 10), 4, "短队列按 divisor 平滑推进");
	assert.equal(computeSmoothStreamStep(SMOOTH_STREAM_CATCHUP_SOFT, 5, 10), 10, "阈值内保持 maxStep 上限");

	const softStep = computeSmoothStreamStep(240, 5, 10);
	assert.equal(softStep, 24, "中度积压（>120 字）放宽至 ceil(queue/10) 加速追赶");

	const hardStep = computeSmoothStreamStep(SMOOTH_STREAM_CATCHUP_HARD + 200, 5, 10);
	assert.equal(hardStep, 100, "远距积压（>400 字）强力加速至 ceil(queue/6)");
});

test("createInlineFadeTracker 覆盖增量时间桶淡入、过期折叠、总结换段滑入与结束清零", () => {
	let now = 1000;
	const tracker = createInlineFadeTracker({ now: () => now });

	const first = tracker.update("检查配置", true);
	assert.equal(first.lineKey, 1);
	assert.deepEqual(plain(first.segments), [{ key: "seg-0", text: "检查配置", animated: true }]);

	// 同时间桶内追加并入最后一个活跃段，不拆碎 span
	now += INLINE_FADE_BUCKET_MS - 4;
	const merged = tracker.update("检查配置文件", true);
	assert.equal(merged.lineKey, 1);
	assert.deepEqual(plain(merged.segments), [{ key: "seg-0", text: "检查配置文件", animated: true }]);

	// 跨时间桶追加产出独立稳定 key 片段
	now += INLINE_FADE_BUCKET_MS + 10;
	const appended = tracker.update("检查配置文件结构", true);
	assert.equal(appended.lineKey, 1);
	assert.equal(appended.segments.length, 2);
	assert.equal(appended.segments[1].key, "seg-6");
	assert.equal(appended.segments[1].text, "结构");
	assert.equal(appended.segments[1].animated, true);

	// 超过淡入期 + 余量后整体收敛为单段静态前缀（零额外动画节点）
	now += INLINE_FADE_DURATION_MS + 100;
	const settled = tracker.update("检查配置文件结构", true);
	assert.deepEqual(plain(settled.segments), [{ key: "settled", text: "检查配置文件结构", animated: false }]);

	// 总结式思维链切到新段落：递增 lineKey 触发整行滑入，首段标记已落定避免双层 opacity
	const nextLine = tracker.update("定位根因", true);
	assert.equal(nextLine.lineKey, 2);
	assert.deepEqual(plain(nextLine.segments), [{ key: "settled", text: "定位根因", animated: false }]);

	// 新段落继续追加时再走增量淡入
	now += INLINE_FADE_BUCKET_MS + 5;
	const nextLineAppend = tracker.update("定位根因并验证", true);
	assert.equal(nextLineAppend.lineKey, 2);
	assert.equal(nextLineAppend.segments[0].animated, false);
	assert.equal(nextLineAppend.segments[1].animated, true);
	assert.equal(nextLineAppend.segments[1].text, "并验证");

	// 流式结束立即重置，退回纯静态文本
	const ended = tracker.update("检查配置", false);
	assert.equal(ended.lineKey, 0);
	assert.deepEqual(plain(ended.segments), [{ key: "static", text: "检查配置", animated: false }]);
});

test("SingleLinePreview 运行时：流式增量渲染 data-sd-animate 与换段滑入，结束态回归纯内联省略文本", () => {
	const host = quickMessageHookHost();
	const utils = loadTsCommonJs("src/renderer/src/lib/utils.ts");
	const thinkingSummary = loadTsCommonJs("src/renderer/src/utils/thinkingSummary.ts");
	const inlineFade = loadTsCommonJs("src/renderer/src/utils/inlineStreamFade.ts");
	const load = createTsSandbox({
		globals: {
			ResizeObserver: class {
				observe() {}
				disconnect() {}
			},
		},
		stubs: {
			react: { ...host.react, memo: (fn) => fn },
			"react/jsx-runtime": makeJsxRuntime(),
			"@/lib/utils": utils,
			"../../utils/thinkingSummary": thinkingSummary,
			"../../utils/inlineStreamFade": inlineFade,
		},
	});
	const { SingleLinePreview } = load("src/renderer/src/components/session/SingleLinePreview.tsx");

	// 1. 流式首行渲染 data-sd-animate 增量片段
	const frame1 = host.render(() => SingleLinePreview({ text: "第一步排查", running: true, showSweep: false }));
	const lineSpan1 = frame1.props.children[1];
	assert.equal(lineSpan1.key, "line-active");
	assert.equal(lineSpan1.props.children[0].props["data-sd-animate"], "");

	// 2. 总结式换段（新行）触发 line-2 key + 底部滑入动效
	const frame2 = host.render(() => SingleLinePreview({ text: "第一步排查\n第二步修复", running: true, showSweep: false }));
	const lineSpan2 = frame2.props.children[1];
	assert.equal(lineSpan2.key, "line-2");
	assert.match(lineSpan2.props.className, /animate-pideck-step-in/);

	// 3. 结束态退回纯内联 span 显示第一行，无动画节点以保持父级 text-ellipsis
	const frame3 = host.render(() => SingleLinePreview({ text: "第一步排查\n第二步修复", running: false, showSweep: false }));
	assert.match(frame3.props.className, /\btext-ellipsis\b/);
	const staticSpan = frame3.props.children[1];
	assert.equal(staticSpan.props.children, "第一步排查");
	assert.doesNotMatch(staticSpan.props.className ?? "", /inline-block/);
	host.unmount();
});

test("useFreshEntryIds 运行时：起步少量条目直接滑入、大历史组静默就位仅播后续新增、停用即清零", () => {
	const host = quickMessageHookHost();
	const load = createTsSandbox({
		stubs: {
			react: host.react,
		},
	});
	const { useFreshEntryIds } = load("src/renderer/src/components/session/turn/useFreshEntryIds.ts");

	// 场景 A：刚起跑（active=true，首批 1 条 → 新增第 2/3 条）
	const fresh1 = host.render(() => Array.from(useFreshEntryIds(["s1"], true)));
	assert.deepEqual(fresh1, ["s1"], "新回合首批 ≤2 条允许直接滑入");
	const fresh2 = host.render(() => Array.from(useFreshEntryIds(["s1", "s2"], true)));
	assert.deepEqual(fresh2, ["s1", "s2"], "后续新增条目加入 fresh 集合");

	// 停用后立即清零，不残留旧记录
	const inactive = host.render(() => Array.from(useFreshEntryIds(["s1", "s2"], false)));
	assert.deepEqual(inactive, [], "非活跃态不触发任何入场动画");

	// 场景 B：中途打开已有多条步骤的运行中过程组（>2 条）→ 已有条目静默就位，仅后续新条目滑入
	const seeded = host.render(() => Array.from(useFreshEntryIds(["a", "b", "c"], true)));
	assert.deepEqual(seeded, [], "已有 >2 条时首批全部静默，避免整屏同时滑入");
	const arrival = host.render(() => Array.from(useFreshEntryIds(["a", "b", "c", "d"], true)));
	assert.deepEqual(arrival, ["d"], "只有新到达的 d 播放底部滑入");
	host.unmount();
});

test("ThinkingStep 运行时：空文本不提前挂出入场动画，首次有文本时走单层纯合成层底部剪裁滑入且 fresh 结束不改层级", () => {
	const host = quickMessageHookHost();
	let liveValue = { text: "", startedAt: 1000, endedAt: 0, streaming: true };
	const load = createTsSandbox({
		stubs: {
			react: { ...host.react, memo: (fn) => fn },
			"react/jsx-runtime": makeJsxRuntime(),
			"../../../atoms/session-atoms": { streamingThinkingEntryByIdAtomFamily: () => "atom" },
			"../TimelineEventCards": { ThinkingBlock: "thinking-block" },
			"../sessionPaneActive": { usePacedAtomValue: () => liveValue, useSessionPaneRenderMode: () => "active" },
		},
	});
	const { ThinkingStep } = load("src/renderer/src/components/session/turn/ThinkingStep.tsx");
	const group = { kind: "thinking-group", id: "t-1", text: "", startedAt: 1000, endedAt: 0 };

	const emptyTree = host.render(() => ThinkingStep({ group, hidden: false, stopped: false, showThinking: true, fresh: true, onOpenExternal: () => {} }));
	assert.equal(emptyTree, null, "空思考文本不得提前挂出动画节点");

	liveValue = { text: "开始分析代码", startedAt: 1000, endedAt: 0, streaming: true };
	const freshTree = host.render(() => ThinkingStep({ group, hidden: false, stopped: false, showThinking: true, fresh: true, onOpenExternal: () => {} }));
	assert.equal(freshTree.type, "div");
	assert.match(freshTree.props.className, /animate-pideck-step-clip-in/);
	assert.equal(freshTree.props.children.type, "thinking-block", "单层包裹，避免改高动画与层级切换重挂");

	const settledTree = host.render(() => ThinkingStep({ group, hidden: false, stopped: true, showThinking: true, fresh: false, onOpenExternal: () => {} }));
	assert.equal(settledTree.type, "div");
	assert.equal(settledTree.props.className, undefined);
	assert.equal(settledTree.props.children.type, "thinking-block", "fresh true→false 必须保持同一 DOM 层级，不卸载 ThinkingBlock");
	host.unmount();
});
