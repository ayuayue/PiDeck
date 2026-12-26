import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function setup(runtime = false, { reject = false, empty = false, revision = 4, expandable = true, following = true, beforeRead } = {}) {
	const updates = [],
		expansions = [];
	const writes = [],
		reads = [],
		timers = [];
	const generation = { current: 0 };
	const page = { nextBefore: 40, nextBeforeEntryId: "older", nextAfterEntryId: "newer", messages: [] };
	const { useTimelineHistoryPaging } = loadTsCommonJs("src/renderer/src/hooks/session/timeline/useTimelineHistoryPaging.ts", {
		stubs: { "react-dom": { flushSync: (fn) => fn() }, react: { useMemo: (fn) => fn(), useState: (x) => [x, (value) => updates.push(value)], useEffect: (fn) => fn(), useCallback: (fn) => fn, useRef: (current) => ({ current }) } },
		globals: { window: { setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} } },
	});
	let seq = 0;
	const messages = [{ id: "tail" }];
	const timeline = { scrollTop: 0, clientHeight: 100, scrollHeight: 300, clientTop: 0, getBoundingClientRect: () => ({ top: 0 }), querySelectorAll: () => [] };
	const write = (input) => {
		writes.push(input);
		return !reject;
	};
	const view = useTimelineHistoryPaging({
		sessionId: "s",
		ownerKey: "s",
		ownerKeyRef: { current: "s" },
		controllerEnabled: true,
		cachedEntry: { revision: 4, source: runtime ? "runtime" : "disk", page },
		runtimeHistory: runtime ? { ...page, nextAfterEntryId: undefined } : undefined,
		messages,
		combinedMessages: messages,
		timelineRef: { current: timeline },
		autoScroll: following,
		autoScrollRef: { current: following },
		historyBrowseGenerationRef: generation,
		forwardIntentRef: { current: null },
		loadMoreAnchorRef: {},
		windowExpandableRef: { current: expandable },
		escapeAutoScroll() {},
		captureBrowsePin() {},
		expandWindowBatched: (amount) => expansions.push(amount),
		allocateLoadSequence: () => ++seq,
		trackLatestLoad() {},
		getLatestLoad: () => seq,
		isTimelineAtBottom: (top, height, viewport) => top + viewport >= height,
		ports: {
			getRevision: () => revision,
			readRecordMessagePage: async (...args) => {
				reads.push(args);
				if (beforeRead) await beforeRead(args);
				return { messages: empty ? [] : messages, total: 42, nextBefore: 41 };
			},
			prependHistoryPage: write,
			prependMessagePage: write,
			appendMessagePage: write,
			clearHistory: write,
			translate: (key) => key,
		},
	});
	return { view, generation, writes, reads, timeline, timers, updates, expansions };
}
test("快页只在成功提交后消费一次剩余滚动，拒绝或取消不能补滚", async () => {
	for (const newer of [true, false])
		for (const mode of ["ok", "reject", "cancel"]) {
			const { view, writes, updates } = setup(false, { reject: mode === "reject" });
			const applied = [];
			const record = () => applied.push(writes.length);
			if (newer) view.loadNewerMessages(true, undefined, record);
			else view.loadMoreMessages("scroll", true, undefined, record);
			if (mode === "cancel") view.notePilotScrollDirection(newer ? "older" : "newer");
			await flush();
			assert.deepEqual(applied, mode === "ok" ? [1] : []);
			assert.equal(updates.includes(true), false);
		}
});
test("试点反向时让已发出的旧页失效，晚到结果不能覆盖新页", async () => {
	const { promise: held, resolve: release } = Promise.withResolvers();
	const { view, reads, writes, updates } = setup(false, { beforeRead: (args) => (args[3]?.beforeEntryId === "older" ? held : undefined) });
	view.loadMoreMessages("scroll", true);
	view.notePilotScrollDirection("older");
	assert.equal(reads.length, 1);
	view.notePilotScrollDirection("newer");
	view.loadNewerMessages(true);
	await flush();
	assert.equal(reads.length, 2);
	assert.equal(writes.length, 1);
	assert.equal(writes[0].afterEntryId, "newer");
	release();
	await flush();
	assert.equal(writes.length, 1);
	assert.equal(
		updates.some((value) => value?.reason),
		false,
	);
});

test("磁盘提交保留试点响应到达时仍在绘制的来源，而非请求时的画面", async () => {
	const { promise: held, resolve: release } = Promise.withResolvers();
	const { view, writes } = setup(false, { beforeRead: () => held });
	let currentPins = ["old-viewport"];
	view.loadMoreMessages("scroll", true, () => currentPins);
	currentPins = ["painted-message", "history-reply:indexed-reply"];
	release();
	await flush();
	assert.equal(writes.length, 1);
	assert.deepEqual(writes[0].visibleMessageIds, currentPins);
});

test("试点反向取消新页；离开试点也取消仍未提交的旧页", async () => {
	const { promise: held, resolve: release } = Promise.withResolvers();
	const { view, reads, writes, timers, updates } = setup(false, { beforeRead: () => held });
	view.loadNewerMessages(true);
	view.notePilotScrollDirection("older");
	view.loadMoreMessages("scroll", true);
	assert.equal(reads.length, 2);
	view.notePilotScrollDirection();
	for (const timer of timers) timer();
	release();
	await flush();
	assert.equal(writes.length, 0);
	assert.equal(updates.includes(true), false);
});

test("旧版本滚动意图不读旧游标，也不锁死后续滚动", async () => {
	for (const newer of [false, true]) {
		const stale = setup(false, { revision: 5 });
		const fresh = setup();
		for (const { view } of [stale, fresh]) {
			if (newer) view.loadNewerMessages();
			else view.loadMoreMessages("scroll");
		}
		await flush();
		assert.equal(stale.reads.length, 0);
		assert.equal(fresh.writes.length, 1);
	}
});

test("完整窗口提交滚动页后不再扩窗，裁剪窗口仍按需扩展", async () => {
	for (const expandable of [false, true]) {
		const { view, writes, expansions } = setup(false, { expandable, following: false });
		view.loadMoreMessages("scroll");
		await flush();
		assert.equal(writes.length, 1);
		assert.equal(expansions.length, Number(expandable));
	}
});

test("滚动读页立即去重，快速返回不闪加载条，慢请求仍有反馈", async () => {
	const { view, reads, timers, updates } = setup();
	view.loadMoreMessages("scroll");
	view.loadMoreMessages("scroll");
	assert.equal(reads.length, 1);
	await flush();
	timers.at(-1)();
	assert.ok(!updates.includes(true));
	view.loadNewerMessages();
	timers.at(-1)();
	assert.equal(updates.at(-1), true);
	await flush();
	assert.equal(updates.at(-1), false);
});

test("更新方向失败保留原方向，不能把重试变成向前请求", async () => {
	const { view, updates, reads } = setup(false, { reject: true });
	view.loadNewerMessages();
	await flush();
	assert.equal(reads[0][3].afterEntryId, "newer");
	assert.ok(updates.some((value) => value?.direction === "newer"));
});
for (const runtime of [false, true]) {
	test((runtime ? "运行时" : "磁盘") + "翻页拒绝按当前版本提示，空页仍能扩窗", async () => {
		for (const revision of [4, 5]) {
			const { view, updates } = setup(runtime, { reject: true, revision });
			view.loadMoreMessages("button");
			await flush();
			assert.ok(updates.some((error) => error?.direction === "older" && error.reason === (revision === 4 ? "timeline.loadMoreFailed" : "timeline.loadMoreRetryable")));
		}
		const { view, expansions } = setup(runtime, { empty: true });
		view.loadMoreMessages("button");
		await flush();
		assert.equal(expansions.length, 1);
		assert.ok(expansions[0] > 0);
	});

	test(`新跳转使迟到的${runtime ? "运行时" : "磁盘"}翻页失效`, async () => {
		const { view, reads, generation, writes } = setup(runtime);
		view.loadMoreMessages("scroll");
		generation.current++;
		await flush();
		assert.equal(reads[0][3].beforeEntryId, "older");
		assert.equal(writes.length, 0);
	});
}

test("回底直接取尾页，迟到的向后翻页不能覆盖它", async () => {
	const { view, writes, reads } = setup();
	view.loadNewerMessages();
	view.returnToLatest();
	await flush();
	assert.equal(reads.length, 2);
	assert.equal(reads[0][3].afterEntryId, "newer");
	assert.equal(reads[1][1], undefined);
	assert.equal(reads[1][3], undefined);
	assert.equal(writes.length, 1);
	assert.equal(writes[0].replace, true);
	assert.equal(writes[0].expectedRevision, 4);
});

test("连续两次复查仍未物理贴底时不得清掉历史", () => {
	const { writes, timeline, timers } = setup(true);
	timers.shift()();
	timers.shift()();
	assert.equal(writes.length, 0);
	timeline.scrollTop = 200;
	timers.shift()();
	assert.deepEqual(writes, ["s"]);
});
test("压缩摘要落在窗口边缘时使用相邻正文定位，普通缺失身份仍报错", () => {
	const { boundHistoryWindow } = loadTsCommonJs("src/renderer/src/atoms/session-history-window.ts");
	const card = { role: "system", meta: { type: "compaction" } };
	const messages = Array.from({ length: 512 }, (_, i) => ({ meta: { entryId: String(i) } }));
	assert.equal(boundHistoryWindow([card, ...messages], {}, "older").page.nextAfterEntryId, "510");
	assert.equal(boundHistoryWindow([...messages, card], {}, "newer").page.nextBeforeEntryId, "1");
	assert.throws(() => boundHistoryWindow([{}, ...messages], {}, "older"), /IDENTITY_MISSING/);
});

test("双向滑窗只保留 18 轮，跨页游标连续且定位不丢目标", () => {
	const { boundHistoryWindow } = loadTsCommonJs("src/renderer/src/atoms/session-history-window.ts");
	const messages = Array.from({ length: 1400 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", meta: { entryId: String(i) } }));
	const older = boundHistoryWindow(messages, {}, "older");
	const newer = boundHistoryWindow(messages, {}, "newer");
	assert.equal(older.messages.length, 36);
	assert.equal(older.page.nextAfterEntryId, "35");
	assert.equal(newer.messages.length, 36);
	assert.equal(newer.page.nextBeforeEntryId, "1364");
	assert.equal(boundHistoryWindow(messages, {}, "older", undefined, true).messages.length, 18);
	for (const id of ["0", "99", "700", "1399"]) assert.ok(boundHistoryWindow(messages, {}, "newer", id).messages.includes(messages[Number(id)]));
});
