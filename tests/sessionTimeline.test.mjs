import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { selectAtom } from "jotai/utils";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { sessionTimelineControllerSource as source } from "./helpers/sessionTimelineControllerSources.mjs";

const visibleRowsSource = readFileSync("src/renderer/src/hooks/timeline/useVisibleTimelineRows.ts", "utf8");
const scrollOwnershipSource = readFileSync("src/renderer/src/hooks/session/timeline/useTimelineScrollOwnership.ts", "utf8");
const paging = readFileSync("src/renderer/src/hooks/session/timeline/useTimelineHistoryPaging.ts", "utf8");

/**
 * 时间线控制器模块图。
 *
 * 用 createTsSandbox（相对 import 以**被加载文件目录**为基准解析）而不是手写
 * require 桥：旧写法未列进 stub 表的本地依赖会以 tests/ 为基准解析，生产代码
 * 一新增 import 就整片 MODULE_NOT_FOUND（本文件曾因此踩坑两次）。现在只有需要
 * 替身/故意打桩的依赖才列在 stubs 里，其余相对依赖（jumpWindowPolicy /
 * browsePin / turnRenderWindow 等策略模块）按真实路径加载——跳转策略必须真实
 * 求值才能测行为，桩掉等于测了个假的。
 */
function loadTimelineHelpers() {
	return createTsSandbox({
		stubs: {
			react: {},
			jotai: { atom: (value) => ({ _mockInit: value }) },
			"jotai/utils": {},
			"../atoms": {},
			"../lib/pinTurnScroll": { animateScrollTop: () => () => undefined, pinScrollDurationMs: () => 320 },
			"../desktopApi": {},
			// i18n 只用到 t()：测试不校验文案，桩成直返 key（避免加载真实词典）。
			"../i18n": { t: (key) => key },
			"./timeline/autoExpandThreshold": { TURN_WINDOW_AUTO_EXPAND_THRESHOLD: 120, resolveAutoExpandThreshold: (h) => Math.max(120, Math.round(h * 0.4)) },
			"./timeline/scrollHistoryPolicy": {},
			"../components/session/timeline/turnRenderWindow": {
				TIMELINE_MOUNTED_TURN_LIMIT: 3,
				TIMELINE_SCROLLED_TURN_LIMIT: 3,
				TIMELINE_WINDOW_EXPAND_STEP: 3,
			},
		},
		globals: { Date },
	})("src/renderer/src/hooks/useSessionTimelineController.ts");
}

/**
 * session-atoms 模块图：依赖都是真实相对路径，直接交给 createTsSandbox 按源文件
 * 目录解析（旧写法逐个 stub 真实文件，只是为了绕开手写 loader 的解析基准）。
 */
function loadSessionAtoms() {
	return createTsSandbox()("src/renderer/src/atoms/session-atoms.ts");
}

test("timeline pagination restores the load-more anchor instead of jumping the viewport", () => {
	const { restoreTimelineAnchor } = loadTimelineHelpers();
	assert.equal(restoreTimelineAnchor(240, 600), 840);
	assert.equal(restoreTimelineAnchor(0, 0), 0);
});

test("remount loads the owning branch snapshot before the shared viewport decides whether to follow", () => {
	const view = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	const surface = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
	assert.match(surface, /<SessionTimelineViewport\s+[^>]*key=\{branchKey\}/);
	assert.match(view, /useRef\(readingStore\.get\(timelineReadingByBranchAtom\)\.get\(branchKey\)\?\.snapshot\)/);
	assert.match(view, /Boolean\(openAtEnd && !initialReading\)/);
	assert.doesNotMatch(source, /resolveSessionTimelineRestoreState|sessionScrollAnchorByIdAtom/);
});

test("timeline auto-scroll only sticks while the reader remains near the bottom", () => {
	const { isTimelineAtBottom } = loadTimelineHelpers();
	assert.equal(isTimelineAtBottom(980, 1100, 120), true);
	assert.equal(isTimelineAtBottom(700, 1100, 120), false);
});

test("timeline owns paging, delegated scroll follow, and outline jump lifecycle", () => {
	assert.match(source, /selectAtom\([\s\S]*sessionMessagesCacheAtom/);
	assert.match(source, /readRecordMessagePage\(sessionId/);
	assert.match(source, /prependHistoryPage/);
	// 激活分页（2026-08）：runtime 窗口会话的显示总数 = disk 前缀 + 窗口段的组合长度
	assert.match(source, /totalMessageCount: diskPage \? diskPage\.total : combinedMessages\.length/);
	// 流式跟随由 beUI MessageScroller 负责；controller 只接收跟随状态，避免重复写 scrollTop。
	assert.match(source, /setAutoScrollFromScroller/);
	// 2026-11：100 条分页器已删除，jump 不再扩渲染窗口（数据全量在 atom）
	assert.doesNotMatch(source, /pagination\.loadUntilIncluded\(index\)/);
	assert.match(source, /restoreTimelineAnchor\(/);
});

test("reading restoration waits for the exact entry and only falls back after it is unavailable", () => {
	const { storedReadingCandidates } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const anchors = [
		{ rowId: "old-row", offsetPx: 14 },
		{ rowId: "stable-root", offsetPx: 0 },
	];
	const snapshot = { anchors, entryId: "file-entry", entryOffsetPx: 14 };
	assert.equal(storedReadingCandidates(undefined, undefined, false), undefined);
	assert.deepEqual(
		Array.from(storedReadingCandidates(snapshot, undefined, false), (anchor) => anchor.rowId),
		["old-row"],
	);
	assert.equal(storedReadingCandidates(snapshot, undefined, true), anchors);
	const retargeted = storedReadingCandidates(snapshot, "projected-row", false);
	assert.deepEqual(
		Array.from(retargeted, ({ rowId, offsetPx }) => [rowId, offsetPx]),
		[
			["old-row", 14],
			["projected-row", 14],
			["stable-root", 0],
		],
	);
	assert.equal(storedReadingCandidates(snapshot, "old-row", false), anchors);
});

test("viewport records the visible anchor and a stable ancestor before a branch switch", () => {
	const view = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	assert.match(view, /const anchor = selection \?\? readTimelineLayoutAnchor\(paint\.layout, paint\.scrollTop\)/);
	assert.match(view, /findTimelineRoot\(anchor\.rowId, locator\)/);
	assert.match(view, /if \(!following\.current && !restoreRequest\.current && !waitingForSavedPage\) readingStore\.set\(rememberTimelineReadingAtom/);
	assert.match(view, /entryOffsetPx: entryAnchor\?\.offsetPx/);
	assert.match(view, /if \(next\) readingStore\.set\(rememberTimelineReadingAtom, \{ sessionId, branchKey, snapshot: null \}\)/);
});

test("background Session cache changes retain the selected timeline slice", () => {
	const { sessionMessagesCacheAtom } = loadSessionAtoms();
	const store = createStore();
	const currentMessages = [{ id: "current" }];
	const selectedMessages = selectAtom(sessionMessagesCacheAtom, (cache) => cache.current?.messages, Object.is);
	store.set(sessionMessagesCacheAtom, {
		current: { messages: currentMessages },
		background: { messages: [{ id: "old" }] },
	});
	const before = store.get(selectedMessages);
	store.set(sessionMessagesCacheAtom, {
		current: { messages: currentMessages },
		background: { messages: [{ id: "new" }] },
	});
	assert.equal(store.get(selectedMessages), before);
});

test("bottom-settle history clear invalidates in-flight runtime history pages", () => {
	// 清理成功后必须推进 load 序号并复位加载标志：迟到页响应被 latestLoadBySession 丢弃，
	// isLoadingMessagePage 也不会卡死后续加载（修复前只有 clearHistory 调用）。
	assert.match(source, /clearHistory\(sessionId\)/);
	assert.match(source, /const sequence = \+\+nextLoadSequence;/);
	assert.match(source, /setIsLoadingMessagePage\(false\)/);
	assert.match(source, /trackLatestLoad\(sessionId, sequence\)/);
	// 逻辑跟底不等于物理到底：平滑回底途中不会立刻清历史。
	assert.match(source, /isTimelineAtBottom\(timeline\.scrollTop/);
});

test("prepend scroll compensation is skipped while following bottom and pins the visible row", () => {
	// 跟底中/浏览代数过期（autoScrollRef=true 或 generation 不匹配）不恢复旧锚点：
	// 贴底引擎负责生长补偿，迟到分页也不得把刚回底的视口重新插页；
	// 滚动翻页钉正在看的那一轮（pinBrowseRow），禁止按整页 scrollHeight 差写原生 scrollTop。
	// 过期页可以写入缓存，但不得恢复上一会话的视口。
	assert.match(source, /loadMoreAnchorRef\.current = undefined;\n\s*if \(autoScrollRef\.current \|\| anchor\.value\.generation !== historyBrowseGenerationRef\.current\) return;/);
	assert.doesNotMatch(source, /endPrependSolid/);
	assert.match(source, /if \("direction" in anchor.value\) \{\n\s*pinBrowseRow\(anchor.value.direction\);/);
	assert.doesNotMatch(source, /timeline\.scrollTop = nextScrollTop/);
	// 顶部不补偿路径仍需抑制本帧 scroll；守卫由代数化 rAF 清理，不能再用会
	// 被定时窗口永久锁住的独立 boolean。
	assert.match(source, /if \(nextScrollTop === null\) \{[\s\S]{0,600}?markProgrammaticScroll\(\);/);
	assert.match(source, /finishProgrammaticScrollFrame\(guard, generation\)/);
	assert.doesNotMatch(source, /programmaticScrollRef/);
});

test("escaping follow mode and expanding the window unlock the stick-to-bottom engine", () => {
	assert.match(source, /const escapeAutoScroll = useCallback\(\(\) => \{[\s\S]*?autoScrollRef\.current = false;/);
	assert.doesNotMatch(source, /scrollerScrollApiRef/);
	assert.match(source, /const expandWindow = useCallback\([\s\S]*?prepareWindowExpansion\(\);[\s\S]*?setScrolledWindowTurns/);
	assert.match(source, /const prepareWindowExpansion = useCallback\(\(\) => \{[\s\S]*?escapeAutoScroll\(\);/);
});

test("prepend pin uses restoreAt so ResizeObserver cannot re-lock to the bottom", () => {
	assert.match(source, /const pinViewportAfterPrepend = useCallback\(\s*\(nextTop: number\) => \{/);
	assert.match(scrollOwnershipSource, /flatTimelineRef\.current\?\.restoreAt\(nextTop\)/);
});

test("history expand pins the visible turn row instead of container height delta", () => {
	// 上滑跳到更早 1~2 轮的根因：整页 scrollHeight 差把后排版也算进去，且只补一次。
	assert.match(scrollOwnershipSource, /browsePinScrollTop\(scrollTop, currentTop, expectedViewportTop\)/);
	assert.match(scrollOwnershipSource, /const pinBrowseRow = useCallback\(\s*\(direction\?: "older" \| "newer"\) =>/);
	assert.match(source, /new ResizeObserver\(\(\) => \{/);
	assert.match(source, /browsePinFrozenRef/);
	assert.doesNotMatch(source, /restoreTimelineAnchor\(timeline\.scrollTop, heightDelta\)/);
});

test("load-more compensation is skipped at the very top so prepended content stays visible", () => {
	// 2026-02 回归：视口在顶部（≤8px 阈值）时 prepend/展开不补偿 scrollTop——
	// 容器 overflow-anchor:none，插入内容不会自动调整滚动位置，补偿会把新内容推出视口上方，
	// 表现为「点击加载更多/显示更早无反馈」。中部才按高度差补偿保持视口内容不动。
	const { resolveTimelineTopCompensation } = loadTimelineHelpers();
	assert.equal(resolveTimelineTopCompensation(0, 600), null);
	assert.equal(resolveTimelineTopCompensation(8, 600), null);
	assert.equal(resolveTimelineTopCompensation(240, 600), 840);
	assert.equal(resolveTimelineTopCompensation(9, -100), -91);
	assert.equal(resolveTimelineTopCompensation(240, 0), 240);
});

test("auto history load consumes engine intent without a competing scroll listener", () => {
	// stick 引擎逐次上报真实用户输入；controller 下一帧读取最终位置后直接决策。
	// 普通 scroll 仅保存锚点，resize/clamp/动画不能凭 scrollTop 变化取得扩窗权限。
	assert.match(source, /const setUserScrollIntent = useCallback/);
	assert.match(source, /if \(intent !== "up"\) return checkForwardBoundary\(true\)/);
	assert.match(paging, /!newerEntryId \|\| loadMoreError/);
	assert.match(paging, /if \(distance <= historyPageLead\(clientHeight, scrollHeight, "newer"\)\)[\s\S]*warmNewerPage\(\)/);
	assert.match(paging, /if \(distance <= \(early && !diskPage \? Math.max\(240, clientHeight \/ 2\) : 3\)\) \{\s*loadNewerMessages\("scroll"\);/);
	assert.match(source, /if \(!isEarlierHistoryCommitEdge\(timeline\.scrollTop, expandThreshold, Boolean\(diskPage\)\)\) \{/);
	const { isEarlierHistoryCommitEdge } = loadTsCommonJs("src/renderer/src/hooks/timeline/autoExpandThreshold.ts");
	assert.equal(isEarlierHistoryCommitEdge(381, 384, true), false);
	assert.equal(isEarlierHistoryCommitEdge(1, 384, true), true);
	assert.equal(isEarlierHistoryCommitEdge(381, 384, false), true);
	assert.match(source, /userScrollIntentFrameRef\.current = window\.requestAnimationFrame/);
	assert.match(source, /if \(isProgrammaticScrollActive\(programmaticScrollGuardRef\.current, performance\.now\(\)\)\) return;/);
	assert.match(source, /HISTORY_AUTO_LOAD_THRESHOLD/);
	assert.doesNotMatch(source, /timeline\.addEventListener\("scroll", onScroll/);
});

test("翻页过期的重试提示覆盖所有语言", () => {
	for (const lang of ["zh-CN", "en-US", "zh-TW"]) {
		const copy = loadTsCommonJs(`src/renderer/src/i18n/rendererCopy.${lang}.ts`)[lang.replace("-", "")];
		assert.ok(copy["timeline.loadMoreRetryable"]?.trim(), `${lang} 缺 loadMoreRetryable`);
	}
});

test("top-pinned history insert keeps the current browse row stable", () => {
	const branch = source.match(/if \("direction" in anchor.value\) \{[\s\S]*?\n\t\t\}/);
	assert.ok(branch, "missing directional page pin branch");
	assert.match(branch[0], /pinBrowseRow\(anchor.value.direction\)/);
	assert.doesNotMatch(branch[0], /scrollTop\s*=/);
});
