import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

/** Render the actual timeline effects with virtual time, without a live pi process. */
function timelineHarness(options = {}) {
	const host = quickMessageHookHost();
	let clock = 0;
	let timerId = 0;
	const timers = new Map();
	const messages = options.messages ?? [
		{ id: "u1", role: "user", text: "question", timestamp: 1, agentId: "agent" },
		{ id: "a1", role: "assistant", text: "answer", timestamp: 2, agentId: "agent" },
	];
	const record = { id: "s1", projectId: "p1", status: "active", ...options.record };
	let runtime = options.runtime ?? { agentId: "agent", runtimeGeneration: 1, status: "running", state: {} };
	const calls = [];
	const react = {
		...host.react,
		useLayoutEffect: host.react.useEffect,
		useMemo: (factory, deps) => host.react.useCallback(factory, deps)(),
		// SingleLinePreview 等新拉入的真实组件用到 memo：转发函数即可满足 harness 语义。
		memo: (fn) => fn,
		// VirtualRunList 现在用 class 组件持有布局快照：沙箱 stub 必须给出可继承的 Component，
		// 否则 `class X extends Component` 在 vm 里抛「Class extends value undefined」。
		Component: class {
			constructor(props) {
				this.props = props;
			}
			setState() {}
			forceUpdate() {}
			render() {
				return null;
			}
		},
	};
	const atomKey = (name) => name;
	const jsx = (type, props) => ({ type, props });
	const controller = {
		messages,
		visibleMessages: messages,
		totalMessageCount: messages.length,
		hasMoreMessages: false,
		isLoadingMoreMessages: false,
		autoScroll: true,
		scrolledWindowTurns: 3,
		timelineRef: { current: null },
		windowExpandableRef: { current: false },
		flatTimelineRef: { current: { positionSubmission: (id) => calls.push(["positionSubmission", id]), followEnd: () => calls.push(["followEnd"]), reveal: (target) => (calls.push(["reveal", target]), false) } },
		markProgrammaticScroll: () => {},
		pinBrowseRow: () => {},
	};
	const load = createTsSandbox({
		stubs: {
			react,
			"react/jsx-runtime": { jsx, jsxs: jsx },
			"./timeline/SessionTimelineViewport": { SessionTimelineViewport: () => null },
			jotai: {
				useAtomValue: (key) => {
					if (key === "record") return record;
					if (key === "runtime") return runtime;
					if (key === "cache") return { messages };
					if (typeof key === "function") return key();
					return false;
				},
			},
			"jotai/utils": { selectAtom: (value, select) => () => select(value) },
			"motion/react": { useReducedMotion: () => false },
			"../../atoms": {
				sessionRecordByIdAtomFamily: () => "record",
				sessionRuntimeBySessionIdAtomFamily: () => "runtime",
				sessionMessageCacheBySessionIdAtomFamily: () => "cache",
				sessionMessageLoadStateAtom: { s1: { status: options.loadStatus ?? "ready", error: options.loadStatus === "error" ? "restore failed" : undefined } },
				sessionSendStateByIdAtom: {},
				liveThinkingIdBySessionIdAtomFamily: atomKey,
				liveTextStreamingBySessionAtom: atomKey,
				liveThinkingStreamingBySessionAtom: atomKey,
			},
			"../../atoms/ask-echo-atoms": { askEchoBySessionIdAtomFamily: atomKey },
			"../../utils/askUi": { injectAskEchoMessage: (items) => items },
			"../../hooks/useTimelineSelection": { useTimelineSelection: () => ({ quote: null, clear: () => {}, toolbarRef: { current: null } }) },
			// 消息右键菜单：时间线新增的两个 import 若不 stub 会去加载真实组件图
			// （hook → SurfaceParts → SurfaceComponents → motion/preview-rail 的 "@/lib/ease"
			// 以及 view → dropdown-menu 的 "@/lib/floatingWheelGuard" 都是沙箱解析不了的 alias）。
			"../../hooks/useMessageContextMenu": { useMessageContextMenu: () => ({ state: null, handleContextMenu: () => {}, close: () => {}, copy: () => {}, selectAll: () => {} }) },
			"./timeline/MessageContextMenu": {},
			"../../hooks/useSessionVisionBridgeExpected": { useSessionVisionBridgeExpected: () => false },
			// ACP 历史恢复窗口期（输入框宿主判定）与滚动重定位无关：恒 false 即保持原语义，
			// 不 stub 会去加载真实 hooks/useAcpRestoreHint → 真实 atoms 图（jotai atomWithStorage）。
			"../../hooks/useAcpRestoreHint": {
				useAcpHistoryRestorePending: () => options.restorePending ?? false,
				useAcpRestoreHint: () => (options.restorePending ? { kind: "restore", toolName: "CodeBuddy", activating: true } : undefined),
			},
			// 收藏入口（useFavorites）会牵进 favorites-atoms → 真实 atoms 图（jotai atom），
			// 与滚动重定位无关，这里只保留时间线读取的两个成员。
			"../../hooks/useFavorites": { useFavorites: () => ({ favoritedMessageKeys: new Set(), toggleMessageFavorite: () => {} }) },
			"../../hooks/useSessionTimelineController": {
				canLoadSessionTimelineMore: () => true,
				deriveSessionSurfaceRuntime: (_count, load, _send, status) => ({ isLoading: load === "loading", isStarting: false, isBusy: status === "running", status }),
			},
			"../app/AppUtils": {
				groupToolMessages: () =>
					messages.length
						? [
								{ kind: "message", message: messages[0] },
								{ kind: "agent-run", id: "a1", steps: [], finalAnswer: messages[1] },
							]
						: [],
				groupToolMessagesCached: () =>
					messages.length
						? [
								{ kind: "message", message: messages[0] },
								{ kind: "agent-run", id: "a1", steps: [], finalAnswer: messages[1] },
							]
						: [],
				reconcileRuns: (_previous, next) => next,
			},
			"./SurfaceParts": { RespondingIndicator: "responding-indicator" },
			"./MarkdownStream": {},
			"./composer/quoteChip": {},
			"./timeline/SelectionToolbar": {},
			"../../utils/clipboard": {},
			"../../utils/notice": {},
			"../../i18n": { t: (key) => key },
			"../../lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
			"@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
			"../ui-shadcn/button": {},
			"lucide-react": {},
			"./timelineFailureNotice": { reduceFailureNoticePass: ({ state }) => ({ state, toasts: [] }) },
			"./SessionStartSurface": { SessionStartSurface: "session-start-surface" },
			"./SessionTimelineOpeningState": {
				SessionTimelineOpeningState: function SessionTimelineOpeningState() {
					return null;
				},
				SessionAcpRestoreLoading: function SessionAcpRestoreLoading() {
					return null;
				},
				SessionReplyLoading: function SessionReplyLoading() {
					return null;
				},
			},
			"./NotifyMessageCard": {},
			"../agents/message-scroller": {},
		},
		globals: {
			window: {
				setTimeout: (fn, delay) => {
					timers.set(++timerId, { fn, at: clock + delay });
					return timerId;
				},
				clearTimeout: (id) => timers.delete(id),
			},
		},
	});
	const { SessionMessageTimeline } = load("src/renderer/src/components/session/SessionMessageTimeline.tsx");
	const render = () => host.render(() => SessionMessageTimeline({ sessionId: "s1", controller }));
	return {
		calls,
		render,
		setRuntime(next) {
			runtime = next;
		},
		idle() {
			runtime = { ...runtime, status: "idle" };
			render();
		},
		advance(ms) {
			const until = clock + ms;
			while (true) {
				const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
				if (!next) break;
				clock = next[1].at;
				timers.delete(next[0]);
				next[1].fn();
			}
			clock = until;
		},
		unmount: host.unmount,
	};
}

/** Inspect rendered children (not source) without mounting unrelated timeline leaves. */
function nodes(tree, predicate) {
	if (!tree || typeof tree !== "object") return [];
	if (Array.isArray(tree)) return tree.flatMap((item) => nodes(item, predicate));
	return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate), ...nodes(tree.props?.emptyContent, predicate)];
}

for (const backend of ["acp", "pi", "dsh"])
	test(`${backend} empty view keeps responding status out of the timeline after terminal runtime`, () => {
		const h = timelineHarness({ messages: [], runtime: { agentId: "", status: "starting" }, restorePending: backend === "acp", record: { backend } });
		try {
			let tree = h.render();
			const opening = nodes(tree, (node) => node.type?.name === "SessionTimelineOpeningState");
			const startSurface = nodes(tree, (node) => node.type === "session-start-surface");
			// ACP 历史重放期间不挂起始页；pi/dsh 正常空态仍有起始页。两处都不自行占有响应状态。
			assert.equal(opening.length, 0);
			assert.equal(startSurface.length, backend === "acp" ? 0 : 1);
			if (backend !== "acp") assert.ok(startSurface[0].props.sessionTimeline);
			assert.equal(nodes(tree, (node) => node.type === "responding-indicator").length, 0, "时间线不能重复渲染响应状态");
			for (const status of ["error", "closed", "detached", "idle"]) {
				h.setRuntime({ agentId: "", status });
				tree = h.render();
				assert.equal(nodes(tree, (node) => node.type?.name === "SessionTimelineOpeningState").length, 0, status);
			}
		} finally {
			h.unmount();
		}
	});

test("loading history has one opening surface, while warm history has no empty opening surface", () => {
	for (const options of [{ messages: [], loadStatus: "loading" }, {}]) {
		const h = timelineHarness({ ...options, runtime: { agentId: "agent", status: "starting", activity: { phase: "initializing", totalStartedAt: 1, phaseStartedAt: 1 } } });
		try {
			const tree = h.render();
			assert.equal(nodes(tree, (node) => node.type === "responding-indicator").length, 0);
			const opening = nodes(tree, (node) => node.type?.name === "SessionTimelineOpeningState");
			assert.equal(opening.length, options.loadStatus ? 1 : 0);
		} finally {
			h.unmount();
		}
	}
});

test("empty loaded sessions and read failures never spin forever", () => {
	for (const loadStatus of ["ready", "error"]) {
		const h = timelineHarness({ messages: [], loadStatus, runtime: { agentId: "agent", status: "idle" } });
		try {
			const tree = h.render();
			assert.equal(nodes(tree, (node) => node.type?.name === "SessionTimelineOpeningState").length, 0);
			if (loadStatus === "ready") assert.equal(nodes(tree, (node) => node.type === "session-start-surface").length, 1);
		} finally {
			h.unmount();
		}
	}
});

test("finishing a reply never schedules a scroll back to its beginning", () => {
	const h = timelineHarness();
	try {
		h.render();
		h.idle();
		h.advance(5000);
		assert.deepEqual(h.calls, [], "reply completion must only collapse process details, never reposition the viewport");
	} finally {
		h.unmount();
	}
});
