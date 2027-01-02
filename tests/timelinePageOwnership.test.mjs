import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function setup(runtime = false, { remote = false, reject = false, empty = false, revision = 4, following = true, pending, owner = { current: "s" } } = {}) {
	const updates = [];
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
		ownerKeyRef: owner,
		controllerEnabled: true,
		cachedEntry: { revision: 4, source: runtime ? "runtime" : remote ? "remote" : "disk", page },
		runtimeHistory: runtime ? { ...page, nextAfterEntryId: undefined } : undefined,
		messages,
		combinedMessages: messages,
		timelineRef: { current: timeline },
		autoScroll: following,
		autoScrollRef: { current: following },
		historyBrowseGenerationRef: generation,
		forwardIntentRef: { current: null },
		escapeAutoScroll() {},
		allocateLoadSequence: () => ++seq,
		trackLatestLoad() {},
		getLatestLoad: () => seq,
		isTimelineAtBottom: (top, height, viewport) => top + viewport >= height,
		ports: {
			getRevision: () => revision,
			observeRead: () => ({ revision, versions: new Set(), finish() {} }),
			readRecordMessagePage: async (...args) => {
				reads.push(args);
				if (pending) {
					const id = "reply-" + reads.length;
					return new Promise((resolve) => pending.push(() => resolve({ messages: [{ id }], total: 42, nextBefore: 41 })));
				}
				return { messages: empty ? [] : messages, total: 42, nextBefore: 41 };
			},
			prependHistoryPage: write,
			prependMessagePage: write,
			appendMessagePage: write,
			clearHistory: write,
			translate: (key) => key,
		},
	});
	return { view, generation, writes, reads, timeline, timers, updates };
}
test("SSH cache can read both directions with the original byte cursor and branch seed", async () => {
	const older = setup(false, { remote: true });
	older.view.loadMoreMessages("button");
	await flush();
	assert.equal(older.reads[0]?.[1], 40);
	assert.equal(older.reads[0]?.[3].beforeEntryId, "older");
	const newer = setup(false, { remote: true });
	newer.view.loadNewerMessages();
	await flush();
	assert.equal(newer.reads[0]?.[3].afterEntryId, "newer");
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

test("older page defers the identity sample to the commit frame", async () => {
	const { view, writes } = setup();
	let visible = ["before"];
	view.loadMoreMessages("scroll", () => visible);
	visible = ["after-reversal"];
	await flush();
	assert.equal(writes.length, 1);
	assert.deepEqual(writes[0].visibleMessageIds, ["after-reversal"]);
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
	test((runtime ? "运行时" : "磁盘") + "翻页拒绝按当前版本提示，空页仍能提交游标", async () => {
		for (const revision of [4, 5]) {
			const { view, updates } = setup(runtime, { reject: true, revision });
			view.loadMoreMessages("button");
			await flush();
			assert.ok(updates.some((error) => error?.direction === "older" && error.reason === (revision === 4 ? "timeline.loadMoreFailed" : "timeline.loadMoreRetryable")));
		}
		const { view, writes } = setup(runtime, { empty: true });
		view.loadMoreMessages("button");
		await flush();
		assert.equal(writes.length, 1);
		assert.equal(writes[0].page.messages.length, 0);
		assert.equal(writes[0].page.nextBefore, 41);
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

test("explicit latest follows the last live navigation intent even while reading history", async () => {
	const run = async (events) => {
		const owner = { current: "s" };
		const { view, reads, writes, generation } = setup(false, { following: false, owner });
		const expected = { owner: "s", branch: 0, serial: 0, pending: null, writes: 0 };
		for (const event of events) {
			switch (event) {
				case "latest":
					view.returnToLatest();
					expected.pending = ++expected.serial;
					break;
				case "scroll":
					view.noteScrollDirection("older");
					expected.pending = null;
					break;
				case "jump":
					generation.current++;
					expected.branch++;
					expected.pending = null;
					break;
				case "switch":
					owner.current = "elsewhere";
					expected.owner = owner.current;
					expected.pending = null;
					break;
				case "layout":
					break;
				case "reply":
					await flush();
					if (expected.pending !== null && expected.owner === "s") expected.writes++;
					expected.pending = null;
					break;
			}
			assert.equal(reads.length, expected.serial, events.join(","));
			assert.equal(writes.length, expected.writes, events.join(","));
		}
	};
	await run(["latest", "reply"]);
	for (const seed of [811, 252, 9413]) {
		let state = seed;
		for (let i = 0; i < 24; i++) {
			const events = ["latest"];
			for (let j = 0; j < 6; j++) {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
				const next = ["scroll", "jump", "latest", "layout", "reply", "switch"][state % 6];
				events.push(next);
				if (next === "switch") break;
			}
			events.push("reply", "reply");
			try {
				await run(events);
			} catch (error) {
				for (let n = events.length - 1; n >= 0; n--) {
					const candidate = events.filter((_, i) => i !== n);
					try {
						await run(candidate);
					} catch {
						events.splice(n, 1);
					}
				}
				throw new Error(JSON.stringify({ seed, events }), { cause: error });
			}
		}
	}
});
test("回底直接取尾页，迟到的向后翻页不能覆盖它", async () => {
	const { view, writes, reads } = setup();
	view.loadNewerMessages();
	view.returnToLatest();
	await flush();
	assert.equal(reads.length, 2);
	assert.equal(reads[0][3].afterEntryId, "newer");
	assert.equal(reads[1][1], undefined);
	assert.deepEqual({ ...reads[1][3] }, { deferPlainToolBodies: true });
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

// Reference state is independent of the cache, projector and page cursor implementation.
const { buildTimelineRowLayout, readTimelineLayoutAnchor, planTimelineLayoutCommit } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
const actions = ["latest", "up", "down", "latest", "branch", "rewrite", "expand", "resize", "append", "oldest", "newest", "duplicate", "jump", "switch"];
async function sequence(events) {
	const pending = [],
		owner = { current: "s" };
	const { view, writes, generation } = setup(false, { following: false, owner, pending });
	const ref = { session: "s", branch: 0, file: 0, serial: 0, latest: 0, intent: "reading", window: [0, 1, 2, 3], anchor: 1, offset: 65, expanded: false, width: 300, height: 100, commits: [] };
	const rows = () => ref.window.map((i) => ({ id: "row-" + i, estimatedHeight: i === 0 ? (ref.expanded ? 220 : 100) + (ref.width === 300 ? 0 : 30) : 160 }));
	const layout = () => buildTimelineRowLayout(rows(), () => undefined);
	let top = 165,
		prior = layout(),
		last;
	const queue = [];
	for (const event of events) {
		const anchor = readTimelineLayoutAnchor(prior, top);
		const invalidate = () => {
			ref.latest = 0;
			ref.intent = "reading";
		};
		if (event === "latest" && ref.session !== "s") continue;
		if (event === "latest") {
			view.returnToLatest();
			ref.latest = ++ref.serial;
			ref.intent = "latest";
			queue.push({ id: ref.serial, session: ref.session, branch: ref.branch, file: ref.file });
		} else if (event === "up" || event === "down") {
			view.noteScrollDirection(event === "up" ? "older" : "newer");
			invalidate();
			const delta = event === "up" ? -2 : 2;
			ref.offset += delta;
			top += delta;
		} else if (event === "switch") {
			invalidate();
			ref.session = ref.session === "s" ? "t" : "s";
			owner.current = ref.session;
			generation.current++;
		} else if (event === "rewrite" || event === "branch" || event === "jump") {
			invalidate();
			generation.current++;
			if (event === "rewrite") ref.file++;
			else if (event === "branch") ref.branch++;
		} else if (event === "expand") ref.expanded = !ref.expanded;
		else if (event === "resize") {
			ref.width = ref.width === 300 ? 210 : 300;
			ref.height = ref.height === 100 ? 125 : 100;
		} else if (event === "append") ref.window.push(ref.window.length);
		else {
			const req = event === "duplicate" ? last : event === "oldest" ? queue.shift() : queue.pop();
			if (req) {
				pending[req.id - 1]();
				last = req;
				if (ref.latest === req.id && req.session === "s" && req.session === ref.session && req.branch === ref.branch && req.file === ref.file) {
					ref.commits.push("reply-" + req.id);
					ref.latest = 0;
				}
				await flush();
			}
		}
		if (["resize", "expand", "append"].includes(event)) {
			const next = layout();
			top = planTimelineLayoutCommit(next, anchor, ref.height).scrollTop;
			prior = next;
		}
		const expected =
			rows()
				.slice(0, ref.anchor)
				.reduce((sum, row) => sum + row.estimatedHeight, 0) + ref.offset;
		assert.equal(top, expected, event);
		assert.equal(pending.length, ref.serial, event);
		assert.deepEqual(
			writes.map((x) => x.page.messages[0].id),
			ref.commits,
			event,
		);
	}
}
test("delayed responses, changing geometry and navigation respect the latest owner", async () => {
	for (const seed of [811, 252, 91763]) {
		let state = seed;
		for (let iteration = 0; iteration < 32; iteration++) {
			const steps = ["latest"];
			for (let n = 0; n < 20; n++) {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
				steps.push(actions[state % actions.length]);
			}
			steps.push("newest", "oldest", "duplicate");
			try {
				await sequence(steps);
			} catch (error) {
				let changed = true;
				while (changed) {
					changed = false;
					for (let n = 0; n < steps.length; n++) {
						const candidate = steps.filter((_, i) => i !== n);
						try {
							await sequence(candidate);
						} catch {
							steps.splice(n, 1);
							changed = true;
							break;
						}
					}
				}
				throw new Error(JSON.stringify({ seed, iteration, steps }), { cause: error });
			}
		}
	}
});
