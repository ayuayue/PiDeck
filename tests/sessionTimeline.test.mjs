import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { selectAtom } from "jotai/utils";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { sessionTimelineControllerSource as source } from "./helpers/sessionTimelineControllerSources.mjs";

const scrollOwnershipSource = readFileSync("src/renderer/src/hooks/session/timeline/useTimelineScrollOwnership.ts", "utf8");
const paging = readFileSync("src/renderer/src/hooks/session/timeline/useTimelineHistoryPaging.ts", "utf8");

/**
 * 时间线控制器模块图。
 *
 * 用 createTsSandbox（相对 import 以**被加载文件目录**为基准解析）而不是手写
 * require 桥：旧写法未列进 stub 表的本地依赖会以 tests/ 为基准解析，生产代码
 * 一新增 import 就整片 MODULE_NOT_FOUND（本文件曾因此踩坑两次）。现在只有需要
 * 替身/故意打桩的依赖才列在 stubs 里，其余相对依赖（jumpWindowPolicy /
 * 其余依赖按真实路径加载，避免夹具替换共享投影与历史策略。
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

test("remount loads the owning branch snapshot before the shared viewport decides whether to follow", () => {
	const { storedReadingCandidates } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const anchors = [
		{ rowId: "body", offsetPx: 2 },
		{ rowId: "turn", offsetPx: 8 },
	];
	assert.equal(storedReadingCandidates({ anchors, entryId: "pending" }, undefined, false).length, 1);
	assert.equal(storedReadingCandidates({ anchors, entryId: "pending" }, undefined, true).length, 2);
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
	assert.match(source, /readRecordMessagePage\(id, before, resolveHistoryPageSize\(source\), \{ beforeEntryId: entryId, deferPlainToolBodies: true \}\)/);
	assert.match(source, /prependHistoryPage/);
	// 激活分页（2026-08）：runtime 窗口会话的显示总数 = disk 前缀 + 窗口段的组合长度
	assert.match(source, /totalMessageCount: diskPage \? diskPage\.total : combinedMessages\.length/);
	// 共享视口上报跟随状态，控制器只据此更新按钮与翻页状态。
	assert.match(source, /onViewportFollowChange/);
	// 2026-11：100 条分页器已删除，jump 不再扩渲染窗口（数据全量在 atom）
	assert.doesNotMatch(source, /pagination\.loadUntilIncluded\(index\)/);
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
	const { findTimelineRoot } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineTreeNavigation.ts");
	assert.equal(findTimelineRoot("tool", { parentOf: (id) => (id === "tool" ? "turn" : null) }), "turn");
	assert.equal(findTimelineRoot("tool", { parentOf: () => undefined }), undefined);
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

test("paging does not create a second writer or a detached scroll anchor", () => {
	const { buildTimelineRowLayout, findTimelineOverlapAnchor } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const layout = (ids) =>
		buildTimelineRowLayout(
			ids.map((id) => ({ id, estimatedHeight: 40 })),
			() => undefined,
		);
	const from = layout(["old", "kept"]);
	assert.equal(findTimelineOverlapAnchor(from, layout(["kept", "new"]), 12, 60)?.rowId, "kept");
	assert.equal(findTimelineOverlapAnchor(from, layout(["new"]), 12, 60), undefined);
	const viewport = readFileSync("src/renderer/src/components/session/timeline/FlatTimelineViewport.tsx", "utf8");
	assert.match(viewport, /planTimelineLayoutCommit\(layout, anchor/);
	assert.match(viewport, /findTimelineOverlapAnchor\(previous\.layout, layout, physicalTop/);
	assert.match(viewport, /element\.scrollTop = paint\.scrollTop/);
	assert.doesNotMatch(source, /loadMoreAnchorRef|pinViewportAfterPrepend|setScrolledWindowTurns|prepareWindowExpansion/);
	assert.doesNotMatch(scrollOwnershipSource, /captureBrowsePin|pinBrowseRow|\.restoreAt\(/);
});

test("only the shared viewport turns scroll intent into history paging", () => {
	const { readStoredHistoryPageIntent } = loadTsCommonJs("src/renderer/src/components/session/timeline/storedHistoryPageIntent.ts");
	const now = { layout: { count: 10, height: 500 }, range: { start: 0, end: 5 }, scrollTop: 0, viewportHeight: 200 };
	assert.equal(readStoredHistoryPageIntent({ ...now, scrollTop: 80 }, now), "older");
	assert.equal(readStoredHistoryPageIntent({ ...now, layout: { ...now.layout }, scrollTop: 80 }, now), undefined);
	const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	assert.match(viewport, /requestedDirection = movement === "scroll" \? readStoredHistoryPageIntent\(previous, paint\) : undefined/);
	assert.match(viewport, /page\.noteDirection\(direction\)/);
	assert.match(viewport, /distance <= historyPageLead\([^;\n]+\)\) page\.warm\(direction\)/);
	assert.match(paging, /const warmNewerPage = useCallback[\s\S]*?return getNewerPage\(/);
	assert.match(paging, /const warmOlderPage = useCallback[\s\S]*?readOlderPage\(/);
	assert.doesNotMatch(source, /setUserScrollIntent|checkForwardBoundary|forwardIntentRef|timeline\.addEventListener\("scroll", onScroll/);
});

test("翻页过期的重试提示覆盖所有语言", () => {
	for (const lang of ["zh-CN", "en-US", "zh-TW"]) {
		const copy = loadTsCommonJs(`src/renderer/src/i18n/rendererCopy.${lang}.ts`)[lang.replace("-", "")];
		assert.ok(copy["timeline.loadMoreRetryable"]?.trim(), `${lang} 缺 loadMoreRetryable`);
	}
});

test("page completion publishes data while the shared viewport owns geometry", () => {
	const { buildTimelineRowLayout, planTimelineLayoutCommit } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const layout = buildTimelineRowLayout(
		["added", "kept", "end"].map((id) => ({ id, estimatedHeight: 50 })),
		() => undefined,
	);
	const committed = planTimelineLayoutCommit(layout, { rowId: "kept", offsetPx: 4 }, 50);
	assert.equal(committed.kind, "anchored");
	assert.equal(committed.scrollTop, 54);
	assert.match(source, /loadTimelinePage/);
	assert.doesNotMatch(source, /restoreAt\(|prepend-compensation/);
});
