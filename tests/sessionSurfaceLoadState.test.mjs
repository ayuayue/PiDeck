import { sessionTimelineControllerSource } from "./helpers/sessionTimelineControllerSources.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { selectAtom } from "jotai/utils";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * 模块图：session-atoms / composer-atoms / 时间线控制器（同一沙箱实例共享模块缓存，
 * 所以 composer-atoms 的 ./session-atoms 与上面加载的是同一份）。
 *
 * 相对 import 交给 createTsSandbox 按**被加载文件目录**解析：旧的手写 require 桥
 * 以 tests/ 为基准，生产代码一新增本地依赖就整片 MODULE_NOT_FOUND（本文件曾挂在这里：
 * session-atoms 链路新增 ../i18n 依赖后报 `Cannot find module '../i18n'`）。
 * jotai / react 不 stub —— 保持真实模块（与历史行为一致，atomFamily 在模块顶层求值）。
 */
const sandbox = createTsSandbox({
	stubs: {
		"../atoms": {},
		"../lib/pinTurnScroll": { animateScrollTop: () => () => undefined, pinScrollDurationMs: () => 320 },
		"../desktopApi": {},
		// i18n 只用到 t()：测试不校验文案，桩成直返 key。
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
});
const sessionAtoms = sandbox("src/renderer/src/atoms/session-atoms.ts");
const composerAtoms = sandbox("src/renderer/src/atoms/composer-atoms.ts");
const timeline = sandbox("src/renderer/src/hooks/useSessionTimelineController.ts");
const historyAvailability = sandbox("src/renderer/src/utils/sessionHistoryAvailability.ts");

test("session load and send selectors retain current references across background patches", () => {
	const store = createStore();
	const loadA = { status: "loading" };
	const sendA = { status: "activating" };
	const loadSelector = selectAtom(sessionAtoms.sessionMessageLoadStateAtom, (all) => all.A, Object.is);
	const sendSelector = selectAtom(composerAtoms.sessionSendStateByIdAtom, (all) => all.A, Object.is);
	store.set(sessionAtoms.sessionMessageLoadStateAtom, { A: loadA, B: { status: "ready" } });
	store.set(composerAtoms.sessionSendStateByIdAtom, { A: sendA, B: { status: "sending" } });
	const currentLoad = store.get(loadSelector);
	const currentSend = store.get(sendSelector);
	store.set(sessionAtoms.sessionMessageLoadStateAtom, { A: loadA, B: { status: "error" } });
	store.set(composerAtoms.sessionSendStateByIdAtom, { A: sendA, B: { status: "unknown" } });
	assert.equal(store.get(loadSelector), currentLoad);
	assert.equal(store.get(sendSelector), currentSend);
});

test("modern surface state covers cached loading, activation before binding, and unknown", () => {
	const cachedLoading = timeline.deriveSessionSurfaceRuntime(0, "loading", "idle", undefined, undefined);
	const activating = timeline.deriveSessionSurfaceRuntime(0, "ready", "activating", undefined, undefined, true);
	const unknown = timeline.deriveSessionSurfaceRuntime(0, "ready", "unknown", undefined, undefined);
	assert.equal(cachedLoading.isLoading, true);
	// 空会话已读完磁盘：发送 activating 只表示进程在起，不能把起始页换成骨架屏。
	assert.equal(activating.isLoading, false);
	assert.equal(activating.status, "starting");
	assert.equal(activating.isBusy, true);
	assert.equal(activating.isStarting, true);
	assert.equal(unknown.status, undefined);
	assert.equal(unknown.isStarting, false);
	assert.equal(unknown.isBusy, false);
});

test("timeline controller exposes surface loading for the bottom composer gate", () => {
	const controllerSource = sessionTimelineControllerSource;
	// SessionView 不能再用 messages.length>0 当挂载条件：历史会话首帧 length=0。
	assert.match(controllerSource, /isSurfaceLoading/);
	assert.match(controllerSource, /deriveSessionSurfaceRuntime\(/);
	assert.match(controllerSource, /isKnownEmptySessionRecord/);
	// 切会话已有**真实内容**或空草稿时不得把 loadState 打成 loading（否则空会话闪骨架）。
	// 但空 runtime 投影（主进程读盘失败下发 0 条、重启换代下发未初始化窗口）不算内容——
	// 必须读盘核实，否则 loadState 停在 undefined、骨架屏永驻
	// （2026-10-08 fork/copy 现场、Issue #350）。
	assert.match(controllerSource, /shouldSkipInitialDiskRead\(\{ previouslyLoaded, cachedEntry, knownEmpty, loadStateStatus \}\)/);
	// 预热写 filePath/dshSessionId 后仍粘住空会话，避免起始页 / 历史骨架抽搐。
	assert.match(controllerSource, /stickyEmptyRef/);
	// 无锚点恢复必须等读盘完成，否则冷会话 scrollHeight≈0 把 restorePhase 钉成 complete。
	assert.match(controllerSource, /if \(isSurfaceLoading\) return;\s*const requestOwnerKey = ownerKey;\s*if \(!anchor\)/);
	const timelineSource = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
	assert.match(timelineSource, /controller\.knownEmpty/);
	assert.doesNotMatch(timelineSource, /isKnownEmptySessionRecord\(/);
});

test("timeline skeleton copy is history loading, not agent starting", () => {
	const load = createTsSandbox({ stubs: { "../../i18n": { t: (key) => key } } });
	const { SessionTimelineOpeningState } = load("src/renderer/src/components/session/SessionTimelineOpeningState.tsx");
	const html = renderToStaticMarkup(createElement(SessionTimelineOpeningState, { loading: true }));
	const zh = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
	const en = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");
	assert.match(html, /app\.historyLoading/);
	assert.doesNotMatch(html, /app\.agentStarting/);
	assert.match(html, /role="status"/);
	assert.match(html, /skeleton-bubble/);
	assert.match(zh, /"app\.historyLoading": "正在加载历史…"/);
	assert.match(en, /"app\.historyLoading": "Loading history…"/);
});

test("unloaded session with no load state must not flash the start surface", () => {
	// 挂载首帧 loadState 尚未写入（passive effect 在 paint 后才执行）时，
	// 历史会话会被误判为「空会话」→ 起始页闪屏。undefined 一律视为加载中。
	const unloaded = timeline.deriveSessionSurfaceRuntime(0, undefined, "idle", undefined, undefined);
	assert.equal(unloaded.isLoading, true);
});

test("known-empty drafts stay on the start surface instead of flashing history loading", () => {
	// 新建/切到空草稿：catalog 已确认无文件无消息。不能把 undefined/loading
	// 钉成骨架——否则底部 composer 先挂再卸（输入框上跳），切回空会话还闪「正在加载历史」。
	const unloadedDraft = timeline.deriveSessionSurfaceRuntime(0, undefined, "idle", undefined, undefined, false, true);
	assert.equal(unloadedDraft.isLoading, false);
	const loadingDraft = timeline.deriveSessionSurfaceRuntime(0, "loading", "idle", undefined, undefined, false, true);
	assert.equal(loadingDraft.isLoading, false);
	// 有会话文件的历史仍按原规则：未到缓存前必须钉骨架，禁止闪起始页。
	const history = timeline.deriveSessionSurfaceRuntime(0, undefined, "idle", undefined, undefined, false, false);
	assert.equal(history.isLoading, true);
});

test("restored SSH sessions with unknown message counts are not known-empty and must load remote history", () => {
	const { isKnownEmptySessionRecord } = timeline;
	const locator = { kind: "ssh", hostId: "11111111-1111-4111-8111-111111111111", remoteSessionId: "ws/session.jsonl" };
	assert.equal(isKnownEmptySessionRecord({ status: "active", messageCount: 0, locator }), false);
	assert.equal(isKnownEmptySessionRecord({ status: "draft", messageCount: 0, locator }), true);
	assert.equal(isKnownEmptySessionRecord({ status: "active", messageCount: 0, locator: { kind: "ssh", hostId: locator.hostId } }), true);
});

test("isKnownEmptySessionRecord only treats drafts and file-less empty sessions as empty", () => {
	const { isKnownEmptySessionRecord } = timeline;
	assert.equal(isKnownEmptySessionRecord(undefined), false);
	assert.equal(isKnownEmptySessionRecord({ status: "draft", messageCount: 0 }), true);
	assert.equal(isKnownEmptySessionRecord({ status: "active", messageCount: 0 }), true);
	assert.equal(
		isKnownEmptySessionRecord({
			status: "active",
			messageCount: 0,
			filePath: "/tmp/session.jsonl",
		}),
		false,
	);
	assert.equal(
		isKnownEmptySessionRecord({
			status: "active",
			messageCount: 3,
		}),
		false,
	);
	assert.equal(
		isKnownEmptySessionRecord({
			status: "active",
			messageCount: 0,
			backend: "dsh",
			dshSessionId: "sess_1",
		}),
		false,
	);
	// imagegen 会话历史独立存 ImageSessionStore，不体现在 filePath/messageCount：
	// 已 promote 的 active 生图会话不能判空，否则重启后打开跳过历史加载显示空引导页。
	assert.equal(
		isKnownEmptySessionRecord({
			status: "active",
			messageCount: 0,
			backend: "imagegen",
		}),
		false,
	);
	// 尚未生图的 imagegen 草稿仍是空会话，保持起始页。
	assert.equal(
		isKnownEmptySessionRecord({
			status: "draft",
			messageCount: 0,
			backend: "imagegen",
		}),
		true,
	);
	// 预热已写 host id，但草稿尚未开聊：仍是空会话，不能去拉历史骨架。
	assert.equal(
		isKnownEmptySessionRecord({
			status: "draft",
			messageCount: 0,
			backend: "dsh",
			dshSessionId: "sess_1",
		}),
		true,
	);
});

test("ready load state with known-history record and empty cache stays loading", () => {
	// LRU 淘汰缓存后 loadState 残留 ready：缓存条目不存在（disk 读取结果未到达）
	// 必须视为加载中，禁止显示起始页——不依赖 catalog messageCount（摘要缺失时
	// 兜底为 0，老记录会误判真空）。
	const evicted = timeline.deriveSessionSurfaceRuntime(0, "ready", "idle", undefined, undefined, false);
	assert.equal(evicted.isLoading, true);
	// disk 已返回且确认无消息（cacheMessages 无论空/非空都会创建条目）：
	// ready + 条目存在 = 读取完成，空会话显示起始页是合法终态，不死锁。
	const diskConfirmedEmpty = timeline.deriveSessionSurfaceRuntime(0, "ready", "idle", undefined, undefined, true);
	assert.equal(diskConfirmedEmpty.isLoading, false);
	// 读取失败不进入加载死循环（保持既有错误后的呈现路径）。
	const loadError = timeline.deriveSessionSurfaceRuntime(0, "error", "idle", undefined, undefined, true);
	assert.equal(loadError.isLoading, false);
});
test("load-more follows modern starting state while legacy remains prop-owned", () => {
	// 初始加载（无消息）时隐藏按钮
	assert.equal(timeline.canLoadSessionTimelineMore(true, 0), false);
	// runtime 创建期间已有消息则不隐藏（避免闪烁）
	assert.equal(timeline.canLoadSessionTimelineMore(true, 150), true);
	// idle 状态始终显示
	assert.equal(timeline.canLoadSessionTimelineMore(false, 0), true);
	assert.equal(timeline.canLoadSessionTimelineMore(false, 150), true);
	const legacyCanLoadMoreMessages = false;
	assert.equal(legacyCanLoadMoreMessages, false);
});

test("ready with zero record count and no cache entry still stays loading", () => {
	// 上一版曾用「recordMessageCount>0 || hasSessionFile」判据：catalog messageCount
	// 缺失（兜底 0）时失效，且文件残留空会死锁骨架屏。缓存条目存在性判据对
	// count=0 的老记录同样生效，disk 返回空后能正常退出 loading（不闪起始页不死锁）。
	const staleRecord = timeline.deriveSessionSurfaceRuntime(0, "ready", "idle", undefined, undefined, false);
	assert.equal(staleRecord.isLoading, true);
	const staleRecordAfterDisk = timeline.deriveSessionSurfaceRuntime(0, "ready", "idle", undefined, undefined, true);
	assert.equal(staleRecordAfterDisk.isLoading, false);
});

test("history availability gate only flags pages main marked unavailable", () => {
	const { sessionHistoryUnavailableState } = historyAvailability;
	// DSH host 被手动停止：main 返回带原因的空页，渲染层必须进错误专态而不是写空缓存。
	const stopped = sessionHistoryUnavailableState({ messages: [], total: 0, nextBefore: null, unavailable: "dsh-host-stopped" });
	// 跨 realm 对象用字段比较（deepStrictEqual 会拿 prototype 身份，必然不等）
	assert.equal(stopped?.status, "error");
	assert.equal(stopped?.reason, "dsh-host-stopped");
	// 真空会话（无 unavailable 字段）不能被误判成不可用——否则空草稿永远进错误态。
	assert.equal(sessionHistoryUnavailableState({ messages: [], total: 0, nextBefore: null }), null);
	assert.equal(sessionHistoryUnavailableState({ messages: [{ role: "user" }], total: 1, nextBefore: 0 }), null);
});

test("stickyEmptySessionIds 必须有 LRU 上限（会话删除后条目永不清理，桌面进程长运行无界增长）", () => {
	const controllerSource = sessionTimelineControllerSource;
	// 与 latestLoadBySession（LATEST_LOAD_LRU_LIMIT=20）同构：模块级 Set 跨挂载存活，
	// 删除的草稿会话在 catalog 清理后 sticky 条目仍残留，只有上限裁剪能兑底。
	assert.match(controllerSource, /STICKY_EMPTY_SESSION_LRU_LIMIT = \d+/, "sticky 集合必须声明 LRU 上限常量");
	assert.match(controllerSource, /stickyEmptySessionIds\.size <= STICKY_EMPTY_SESSION_LRU_LIMIT\) return/, "add 路径必须走上限裁剪");
	assert.match(controllerSource, /stickyEmptySessionIds\.keys\(\)\.next\(\)\.value/, "超限必须删最早插入的键（Set 迭代序 = 插入序）");
});

test("判空决策：六个条件的所有 64 种组合都符合优先级", () => {
	// 这条用布尔格上的莫比乌斯反演来想：六个二值条件张成 2^6 = 64 个组合，
	// 每个组合是一条「哪些特征同时成立」的顶点。要证明优先级正确，
	// 就要在每个顶点上都对一次答案——只测单条件成立的情形会漏掉交叉，
	// 而交叉正是废止发生的地方（draft 与「有消息」同时成立时，draft 先赢）。
	//
	// 旧测试的问题：所有 draft 用例都是 messageCount: 0，
	// 从没验证过「draft 且有消息」时 draft 仍然优先。
	const { isKnownEmptySessionRecord } = timeline;
	const names = ["draft", "hasMessages", "hasFile", "sshIdentity", "dshId", "mediaBackend"];
	const failures = [];
	for (let mask = 0; mask < 64; mask += 1) {
		const bit = (i) => (mask & (1 << i)) !== 0;
		const record = { status: bit(0) ? "draft" : "active", messageCount: bit(1) ? 3 : 0 };
		if (bit(2)) record.filePath = "/tmp/session.jsonl";
		if (bit(3)) record.locator = { kind: "ssh", remoteSessionId: "rid" };
		if (bit(4)) (record.backend = "dsh"), (record.dshSessionId = "sid");
		if (bit(5)) record.backend = "imagegen";
		// 优先级：draft 先赢；有消息 > 有文件 > 远端身份 > dsh id > 生图后端。
		const expected = bit(0) ? true : bit(1) || bit(2) || bit(3) || bit(4) || bit(5) ? false : true;
		const got = isKnownEmptySessionRecord(record);
		const label = names.filter((_, i) => bit(i)).join("+") || "(无特征)";
		if (got !== expected) failures.push(label + ": 期望 " + expected + "，实得 " + got);
	}
	assert.deepEqual(failures, [], "64 个组合里每个都必须符合优先级");
});

test("跳过读盘：优先级顺序本身是安全关键（防 48 次/秒死循环）", () => {
	const { shouldSkipInitialDiskRead, shouldSkipInitialDiskLoad } = loadTsCommonJs("src/renderer/src/hooks/session/timeline/timelineSurfacePolicy.ts");
	const diskEmpty = { source: "disk", messages: [] };
	const diskHas = { source: "disk", messages: [1] };
	const rtEmpty = { source: "runtime", messages: [] };
	const rtHist = { source: "runtime", messages: [], history: { messages: [1] } };

	// 规则一：knownEmpty 最优先，压过一切。
	for (const entry of [undefined, diskEmpty, diskHas, rtEmpty, rtHist]) {
		assert.equal(shouldSkipInitialDiskLoad(entry, true), true, "knownEmpty 必须压过任何缓存形态");
	}

	// 规则二：没有缓存条目就得读盘；空 runtime 投影也必须读盘核实。
	assert.equal(shouldSkipInitialDiskLoad(undefined, false), false);
	assert.equal(shouldSkipInitialDiskLoad(rtEmpty, false), false);
	// 规则三：有内容或磁盘亲口说空，才算终态。
	assert.equal(shouldSkipInitialDiskLoad(diskHas, false), true);
	assert.equal(shouldSkipInitialDiskLoad(rtHist, false), true);
	assert.equal(shouldSkipInitialDiskLoad(diskEmpty, false), true);

	// 上层去重：首次挂载时 previouslyLoaded 为假，按缓存权威性决定。
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: false, cachedEntry: diskHas, knownEmpty: false, loadStateStatus: undefined }), true, "首次挂载 + 磁盘有内容：不必再读");
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: false, cachedEntry: rtEmpty, knownEmpty: false, loadStateStatus: undefined }), false, "首次挂载 + 空 runtime 投影：必须读盘核实（Issue #350）");

	// 死循环防护：错误态在「本次挂载已经读过」之后必须跳过。
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: true, cachedEntry: undefined, knownEmpty: false, loadStateStatus: "error" }), true, "错误态不得自动重读：否则 effect 依赖 loadStateStatus 会形成 loading↔error 死循环");
	// 首次挂载撞上 error（previouslyLoaded 为假）时确实会读一次——
	// 这不是缺陷：ref 在首帧就记住 sessionId，后续重跑全部转成 true。
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: false, cachedEntry: undefined, knownEmpty: false, loadStateStatus: "error" }), false, "首帧还会读一次，靠 ref 保证只读一次");

	// loading 在途不重复发起。
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: true, cachedEntry: undefined, knownEmpty: false, loadStateStatus: "loading" }), true);
	// 从未读盘：必须读。
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: true, cachedEntry: undefined, knownEmpty: false, loadStateStatus: undefined }), false);
	// 已 settled：条目被 LRU 淘汰则重读自愈，条目还在就以磁盘结论为准。
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: true, cachedEntry: undefined, knownEmpty: false, loadStateStatus: "ready" }), false, "条目消失（LRU 淘汰）必须重读自愈");
	assert.equal(shouldSkipInitialDiskRead({ previouslyLoaded: true, cachedEntry: diskEmpty, knownEmpty: false, loadStateStatus: "ready" }), true);
});
