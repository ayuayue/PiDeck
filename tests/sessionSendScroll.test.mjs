import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

/** Exercise controller-to-viewport commands. Physical layout is covered by Electron E2E. */
function sendScrollHarness({ height = 2800, viewportHeight = 600, latestTop = height - 140, startLoading = false, startWithOptimistic = false, startWithAnchor = false, viewerProjection = false } = {}) {
	const host = quickMessageHookHost();
	let now = 0;
	let nextFrame = 0;
	let naturalHeight = height;
	let top = Math.max(0, height - viewportHeight);
	let sessionId = "s1";
	let loadStatus = startLoading ? "loading" : "ready";
	let sendStatus = startWithOptimistic ? { status: "activating", requestId: "optimistic-uuid" } : { status: "idle" };
	// controller 通过会话级 atom 标记「发送置顶动画进行中」（TurnRow 据此延后新一轮折叠）。
	let messages = startWithOptimistic
		? [{ id: "optimistic-uuid", role: "user", text: "new question", timestamp: 1, agentId: "" }]
		: startLoading
			? []
			: viewerProjection
				? [{ id: "_viewer-history-9", role: "user", text: "history", timestamp: 1, agentId: "agent", meta: { entryId: "e9" } }]
				: [{ id: "history-user", role: "user", text: "history", timestamp: 1, agentId: "agent" }];
	const rowTops = new Map(startWithOptimistic ? [["optimistic-uuid", latestTop]] : startLoading ? [] : [[viewerProjection ? "_viewer-history-9" : "history-user", latestTop]]);
	const frames = new Map();
	const listeners = new Map();
	const observers = new Set();
	const calls = [];
	const viewport = {
		clientHeight: viewportHeight,
		get scrollHeight() {
			return Math.max(viewportHeight, naturalHeight);
		},
		get scrollTop() {
			return top;
		},
		set scrollTop(value) {
			top = Math.min(this.scrollHeight - viewportHeight, Math.max(0, value));
		},
		getBoundingClientRect: () => ({ top: 0, bottom: viewportHeight }),
		getClientRects: () => [{ top: 0, bottom: viewportHeight }],
		querySelector(selector) {
			if (selector === '[role="log"]') return content;
			const id = selector.match(/data-message-id="([^"]+)"/)?.[1];
			if (!rowTops.has(id)) return null;
			return { getBoundingClientRect: () => ({ top: rowTops.get(id) - top, bottom: rowTops.get(id) - top + 60 }), dataset: { messageId: id } };
		},
		querySelectorAll: () => [],
		addEventListener(name, listener) {
			listeners.set(name, listener);
		},
		removeEventListener(name, listener) {
			if (listeners.get(name) === listener) listeners.delete(name);
		},
		scrollTo({ top: value }) {
			this.scrollTop = value;
		},
	};
	const content = {
		get offsetHeight() {
			return viewport.scrollHeight;
		},
	};
	const api = {
		positionSubmission: (id) => calls.push(["position", id]),
		rebindSubmission: (previous, next) => calls.push(["rebind", previous, next]),
		resetSubmission: (id) => calls.push(["reset", id]),
		followEnd: () => calls.push(["followEnd"]),
		reveal: () => false,
	};
	const atoms = {
		sessionMessagesCacheAtom: "cache",
		sessionMessageCacheBySessionIdAtomFamily: () => "entry",
		sessionRecordByIdAtomFamily: () => "record",
		sessionMessageLoadStateAtom: "load",
		sessionSendStateByIdAtom: "send",
		sessionScrollAnchorByIdAtom: "anchors",
	};
	const store = {
		set() {},
		get(key) {
			if (key === "cache") return { [sessionId]: { messages, source: "runtime" } };
			if (key === "entry") return { messages, source: "runtime" };
			if (key === "load") return { [sessionId]: { status: loadStatus } };
			if (key === "send") return { [sessionId]: sendStatus };
			if (key === "record") return { id: sessionId, projectId: "p1", status: "active", filePath: "/tmp/s1.jsonl", messageCount: messages.length };
			if (key === "anchors") return startWithAnchor && sessionId === "s1" ? { s1: { messageId: "optimistic-uuid", offsetTop: 96, windowTurns: 3 } } : {};
			return {};
		},
	};
	const requestAnimationFrame = (fn) => {
		frames.set(++nextFrame, fn);
		return nextFrame;
	};
	const cancelAnimationFrame = (id) => frames.delete(id);
	const react = {
		...host.react,
		useLayoutEffect: host.react.useEffect,
		useMemo(factory, deps) {
			const ref = host.react.useRef();
			if (!ref.current || deps.some((value, index) => !Object.is(value, ref.current.deps[index]))) ref.current = { deps, value: factory() };
			return ref.current.value;
		},
	};
	const noopAtomSetter = () => {};
	const load = createTsSandbox({
		stubs: {
			react,
			jotai: { atom: (value) => value, useAtomValue: (key) => (typeof key === "function" ? key() : store.get(key)), useStore: () => store, useSetAtom: () => noopAtomSetter },
			"jotai/utils": { selectAtom: (key, select) => () => select(store.get(key)) },
			"../atoms": atoms,
			"../desktopApi": { desktopApi: { sessions: { readRecordMessagePage: () => new Promise(() => {}), startDshHost: async () => false } } },
			"../i18n": { t: (key) => key },
		},
		globals: {
			performance: { now: () => now },
			CSS: { escape: (id) => id },
			requestAnimationFrame,
			cancelAnimationFrame,
			ResizeObserver: class {
				constructor(fn) {
					this.fn = fn;
				}
				observe() {
					observers.add(this);
				}
				disconnect() {
					observers.delete(this);
				}
			},
			window: { requestAnimationFrame, cancelAnimationFrame, matchMedia: () => ({ matches: false }), setTimeout: () => 1, clearTimeout: () => {} },
		},
	});
	const { useSessionTimelineController } = load("src/renderer/src/hooks/useSessionTimelineController.ts");
	let controller;
	const render = () =>
		host.render(() => {
			controller = useSessionTimelineController({ sessionId });
			controller.timelineRef.current = viewport;
			controller.flatTimelineRef.current = api;
			return controller;
		});
	const advance = (ms = 16) => {
		now += ms;
		const pending = [...frames.values()];
		frames.clear();
		for (const fn of pending) fn(now);
		render();
	};
	render();
	advance();
	return {
		viewport,
		calls,
		render,
		advance,
		get controller() {
			return controller;
		},
		browse(value = 160) {
			controller.setAutoScrollFromScroller(false);
			viewport.scrollTop = value;
			render();
		},
		send(id = "d04a3300-3147-42fb-b8bc-9f0a587ece3b", { reply = false, submission = true, pending = false } = {}) {
			sendStatus = submission ? { status: "sending", requestId: id } : { status: "idle" };
			rowTops.set(id, naturalHeight - 20);
			naturalHeight += 100;
			messages = [...messages, { id, role: "user", text: "new question", timestamp: now, agentId: "agent", ...(pending ? { meta: { pendingUserMessage: true, requestId: id } } : {}) }];
			if (reply) messages.push({ id: "assistant-new", role: "assistant", text: "reply", timestamp: now, agentId: "agent" });
			render();
			return id;
		},
		/** 模拟宿主（ACP/Pi/DSH）确认乐观气泡：用后端真实 id 替换乐观 requestId（不带 entryId 也能迁移）。 */
		confirmPending(pendingId, confirmedId, { entryId } = {}) {
			const topPos = rowTops.get(pendingId);
			rowTops.delete(pendingId);
			if (topPos !== undefined) rowTops.set(confirmedId, topPos);
			sendStatus = { status: "idle" };
			messages = messages.map((message) => (message.id === pendingId ? { ...message, id: confirmedId, meta: entryId ? { entryId } : undefined } : message));
			render();
			for (const observer of observers) observer.fn();
		},
		/** 模拟投递被拒/回滚：撤掉乐观气泡，退回上一条已确认消息。 */
		dropPending(pendingId) {
			rowTops.delete(pendingId);
			naturalHeight = Math.max(height, naturalHeight - 100);
			sendStatus = { status: "idle" };
			messages = messages.filter((message) => message.id !== pendingId);
			render();
		},
		stream() {
			naturalHeight += 20;
			messages = [...messages];
			render();
			for (const observer of observers) observer.fn();
		},
		/** 恢复阶段读盘返回：填充历史消息但不代表用户发送。 */
		releaseHistory() {
			messages = [{ id: "history-user", role: "user", text: "history", timestamp: 1, agentId: "agent" }];
			rowTops.set("history-user", latestTop);
			loadStatus = "ready";
			render();
		},
		/** 结束 restorePhase 的 pending 状态。 */
		releaseLoad() {
			loadStatus = "ready";
			render();
			advance();
		},
		switchSession() {
			sessionId = "s2";
			messages = [{ id: "other-user", role: "user", text: "other", timestamp: 2, agentId: "other" }];
			rowTops.set("other-user", 200);
			naturalHeight = 400;
			render();
		},
		/** pi 预热激活后运行时全量 flush：磁盘页投影（_viewer-history-X）换成运行时投影
		 *（<agentId>-history-X），同一 entryId。 */
		reproject() {
			messages = messages.map((m) => ({ ...m, id: m.id.replace(/^_viewer-history-/, "agent-history-") }));
			for (const m of messages) if (!rowTops.has(m.id)) rowTops.set(m.id, rowTops.get(m.id.replace(/^agent-history-/, "_viewer-history-")) ?? latestTop);
			render();
		},
		finish() {
			for (let i = 0; i < 55; i++) advance();
		},
		unmount: host.unmount,
	};
}

function exercise(options, assertions) {
	const h = sendScrollHarness(options);
	try {
		assertions(h);
	} finally {
		h.unmount();
	}
}

test("a new submission positions through the shared viewport once even when a reply arrives with it", () => {
	exercise({}, (h) => {
		h.browse();
		const id = h.send(undefined, { reply: true });
		h.stream();
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position"),
			[["position", id]],
		);
	});
});

test("confirming an optimistic message rebinds without replaying placement", () => {
	exercise({}, (h) => {
		const id = h.send("pending-1", { pending: true });
		h.confirmPending(id, "confirmed-1");
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position" || kind === "rebind"),
			[
				["position", id],
				["rebind", id, "confirmed-1"],
			],
		);
	});
});

test("rejecting an optimistic message resets its reservation without placing the previous message", () => {
	exercise({}, (h) => {
		const id = h.send("rejected-1", { pending: true });
		h.dropPending(id);
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position" || kind === "reset"),
			[
				["position", id],
				["reset", id],
			],
		);
	});
});

test("opening history, changing pages and switching sessions do not impersonate a send", () => {
	exercise({ startLoading: true }, (h) => {
		h.releaseHistory();
		h.send("other-history-row", { submission: false });
		h.switchSession();
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position"),
			[],
		);
	});
});

test("history-to-runtime reprojection of the same entry does not place it again", () => {
	exercise({ viewerProjection: true }, (h) => {
		h.browse();
		h.reproject();
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position"),
			[],
		);
	});
});

test("an already in-flight first submission is positioned on mount, but a restored reading anchor wins", () => {
	exercise({ startWithOptimistic: true }, (h) => {
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position"),
			[["position", "optimistic-uuid"]],
		);
	});
	exercise({ startWithOptimistic: true, startWithAnchor: true }, (h) => {
		h.finish();
		assert.deepEqual(
			h.calls.filter(([kind]) => kind === "position"),
			[],
		);
	});
});
