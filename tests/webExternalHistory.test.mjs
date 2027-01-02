import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");
const turn = (name, timestamp) => [
	{ id: `${name}-user`, role: "user", text: `${name}?`, timestamp },
	{ id: `${name}-assistant`, role: "assistant", text: `${name}!`, timestamp: timestamp + 1 },
];
const old = turn("phone", 1);
const desktop = turn("desktop", 3);
const page = (messages, nextBefore = null) => ({ messages, nextBefore, total: (nextBefore ?? 0) + messages.length });
const ids = (messages) => Array.from(messages, (message) => message.id);

async function mount(context, initial = page(old)) {
	const host = quickMessageHookHost();
	// 原生壳键盘适配会读 documentElement（浏览器里恒存在）；最小根节点：hasAttribute 返回 false，
	// 即 Web 分支早退，不写 --native-viewport-height / --native-keyboard-inset。
	const documentElement = { hasAttribute: () => false, toggleAttribute() {}, removeAttribute() {}, style: { setProperty() {}, removeProperty() {} } };
	const document = Object.assign(new EventTarget(), { visibilityState: "visible", hidden: false, documentElement });
	const window = Object.assign(new EventTarget(), { location: { pathname: "/" }, history: { pushState() {}, replaceState() {} }, matchMedia: () => new EventTarget() });
	const streams = [];
	class EventSource {
		constructor() {
			streams.push(this);
		}
		close() {
			this.closed = true;
		}
		emit(frame) {
			this.onmessage?.({ data: typeof frame === "string" ? frame : JSON.stringify(frame) });
		}
	}
	let currentId;
	let messages;
	const setMessages = (next) => {
		app.writes.push(ids(next));
		messages = next;
	};
	const view = {};
	const capture = (type, props) => {
		if (typeof type === "string") view[type] = props;
		else if (type?.__captureInline) type(props);
	};
	const app = {
		writes: [],
		page: initial,
		state: { projects: [], sessions: ["one", "two"].map((id) => ({ id, backend: "pi" })), runtimes: [] },
		view,
		window,
		document,
		get stream() {
			return streams.at(-1);
		},
		start(text = "desktop!", messageId = "live", timestamp = 4) {
			app.stream.emit({ type: "start", messageId, messageMetadata: { timestamp } });
			app.stream.emit({ type: "text-delta", delta: text });
		},
		finish() {
			app.stream.emit({ type: "finish" });
			app.stream.emit("[DONE]");
		},
		async render() {
			await setImmediate();
			host.render(() => WebChatApp({ management: {} }));
			return ids(view.WebTimeline.messages);
		},
		unmount: host.unmount,
	};
	const stubs = {
		react: host.react,
		"react/jsx-runtime": { jsx: capture, jsxs: capture },
		"@ai-sdk/react": {
			useChat({ id }) {
				if (id !== currentId) messages = [];
				currentId = id;
				return { messages, setMessages, status: "ready", clearError() {} };
			},
		},
		ai: { DefaultChatTransport: class {} },
		"@/i18n": { t: (key) => key },
		"./webApi": { getWebToken: () => "", getWebAuthHeaders: () => ({}), fetchModels: async () => [], fetchState: async () => app.state, fetchMessagePage: async (id, before) => (before ? app.older : app.page), chatMessagesToUiMessages },
		"./webStateEvents": { useWebStateEvents: () => true, fingerprintOf: JSON.stringify },
		"./useWebHeaderAutoHide": { useWebHeaderAutoHide: () => ({ reveal() {} }) },
		"./useIsMobileViewport": { useIsMobileViewport: () => true },
		"./webPwa": { registerWebServiceWorker() {}, usePwaInstall: () => ({}) },
		"./useWebAgents": { useWebAgents: () => ({ agents: [] }) },
		"./useWebSlashItems": { useWebSlashItems: () => [] },
		"./webTheme": { readStoredWebTheme: () => "light", systemPrefersDark: () => false, resolveWebTheme: () => "light", applyWebTheme() {} },
		"../mobile/MobileArchivesDialog": { MobileArchivesDialog: "Archives" },
	};
	for (const name of ["Sidebar", "Header", "Composer", "Timeline", "AgentBar", "DshToolsPanel", "BranchBar", "WorkspaceDrawer", "SessionStrips", "FilePreview", "SearchDialog", "SkillsExtensionsDialog", "AgentsDialog"]) stubs[`./Web${name}`] = { [`Web${name}`]: `Web${name}` };
	for (const name of ["alert-dialog", "dialog", "button", "input"]) stubs[`@/components/ui-shadcn/${name}`] = {};
	// WebChatDialogs 是拆分出的纯组装组件（无 hooks）：让它在 capture 中原样执行一次，内部真实弹窗 props 才能被捕获。
	const { WebChatDialogs } = loadTsCommonJs("src/renderer/src/web/WebChatDialogs.tsx", { stubs, globals: { window, document, navigator: { onLine: true }, EventSource } });
	const inlineDialogs = (props) => WebChatDialogs(props);
	inlineDialogs.__captureInline = true;
	stubs["./WebChatDialogs"] = { WebChatDialogs: inlineDialogs };
	const { WebChatApp } = loadTsCommonJs("src/renderer/src/web/WebChatApp.tsx", { stubs, globals: { window, document, navigator: { onLine: true }, EventSource } });
	context.after(host.unmount);
	await app.render();
	await app.render();
	view.WebSidebar.onSelectSession("one");
	await app.render();
	app.stream.onopen();
	assert.deepEqual(await app.render(), ids(initial.messages));
	return app;
}

test("external finish accepts a moving latest window instead of treating it as manual paging", async (context) => {
	const app = await mount(context, page(old, 6));
	app.start();
	assert.equal((await app.render()).at(-1), "live");
	app.page = page(desktop, 8);
	app.finish();
	assert.deepEqual(await app.render(), ids(desktop));
});

test("live overlay preserves the previous completed answer until the desktop prompt arrives", async (context) => {
	const app = await mount(context);
	app.start();
	assert.deepEqual(await app.render(), [...ids(old), "live"]);
});

test("finish overtakes a slow pre-turn refresh, whose late result cannot roll back history", async (context) => {
	const app = await mount(context);
	const slow = Promise.withResolvers();
	app.page = slow.promise;
	app.view.WebHeader.actions.onRefreshMessages();
	app.start();
	app.page = page([...old, ...desktop]);
	app.finish();
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
	slow.resolve(page(old));
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
});

test("idle foreground and reconnect catch up even if the whole desktop turn was missed", async (context) => {
	const app = await mount(context);
	const original = app.stream;
	app.document.visibilityState = "hidden";
	app.document.hidden = true;
	app.document.dispatchEvent(new Event("visibilitychange"));
	await app.render();
	assert.ok(original.closed);
	assert.equal(app.stream, original);
	app.page = page([...old, ...desktop]);
	app.document.visibilityState = "visible";
	app.document.hidden = false;
	app.document.dispatchEvent(new Event("visibilitychange"));
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
	assert.notEqual(app.stream, original);
	app.stream.onopen();
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
	const next = turn("another", 5);
	app.page = page([...old, ...desktop, ...next]);
	app.stream.onopen();
	assert.deepEqual(await app.render(), ids([...old, ...desktop, ...next]));
});

test("delayed persistence keeps the final frame and retries until the user and assistant are both present", async (context) => {
	context.mock.timers.enable({ apis: ["setTimeout"] });
	const app = await mount(context);
	app.start();
	app.page = page([...old, desktop[0]]);
	app.finish();
	assert.deepEqual(await app.render(), [...ids(old), desktop[0].id, "live"]);
	app.page = page([...old, ...desktop]);
	context.mock.timers.tick(300);
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
	app.stream.onopen();
	app.start();
	app.finish();
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
});

test("a reconnect reuses the persisted turn boundary only for the same stream id", async (context) => {
	const app = await mount(context);
	app.start();
	app.page = page([...old, ...desktop]);
	app.finish();
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
	app.stream.onopen();
	app.start();
	app.finish();
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
	app.start("desktop!", "distinct", 6);
	assert.deepEqual(await app.render(), [...ids(old), ...ids(desktop), "distinct"]);
});

test("an identical answer from a previous turn is not proof that the new turn has persisted", async (context) => {
	context.mock.timers.enable({ apis: ["setTimeout"] });
	const repeated = { ...desktop[1], text: old[1].text };
	const app = await mount(context);
	app.start(repeated.text);
	app.finish();
	assert.deepEqual(await app.render(), [...ids(old), "live"]);
	app.page = page([...old, desktop[0], repeated]);
	context.mock.timers.tick(300);
	assert.deepEqual(await app.render(), ids([...old, ...desktop]));
});

test("a delayed settle cannot erase the next live turn on the same connection", async (context) => {
	const app = await mount(context);
	const original = app.stream;
	const slow = Promise.withResolvers();
	app.page = slow.promise;
	app.start();
	app.finish();
	assert.deepEqual(await app.render(), [...ids(old), "live"]);
	assert.equal(app.stream, original);
	assert.ok(!original.closed);
	original.emit({ type: "text-delta", delta: "late" });
	app.start("next!", "live-next", 6);
	slow.resolve(page([...old, ...desktop]));
	assert.deepEqual(await app.render(), [...ids(old), ...ids(desktop), "live-next"]);
	const next = turn("next", 5);
	app.page = page([...old, ...desktop, ...next]);
	app.finish();
	assert.deepEqual(await app.render(), ids([...old, ...desktop, ...next]));
	assert.equal(app.stream, original);
	assert.ok(!original.closed);
});

test("a pending settle cannot replace the new session's live reply or restart the old stream", async (context) => {
	const app = await mount(context);
	const slow = Promise.withResolvers();
	const first = app.stream;
	app.page = slow.promise;
	app.start();
	app.finish();
	assert.deepEqual(await app.render(), [...ids(old), "live"]);
	const other = turn("other", 5);
	app.page = page(other);
	app.view.WebSidebar.onSelectSession("two");
	assert.deepEqual(await app.render(), []);
	assert.ok(first.closed);
	const second = app.stream;
	second.onopen();
	assert.deepEqual(await app.render(), ids(other));
	app.start("new!", "new-live", 8);
	const writes = app.writes.length;
	slow.resolve(page([...old, ...desktop]));
	first.onopen();
	first.emit("[DONE]");
	assert.deepEqual(await app.render(), [...ids(other), "new-live"]);
	assert.equal(app.writes.length, writes);
	assert.equal(app.stream, second);
	assert.ok(!second.closed);
});

test("manual older pages survive overlapping latest windows, including the first page", async (context) => {
	const earlier = turn("earlier", 0);
	const app = await mount(context, page(old, 2));
	app.older = page(earlier);
	app.view.WebTimeline.onLoadMore();
	assert.deepEqual(await app.render(), ids([...earlier, ...old]));
	app.start();
	app.page = page([...old, ...desktop], 2);
	app.finish();
	assert.deepEqual(await app.render(), ids([...earlier, ...old, ...desktop]));
	assert.equal(app.view.WebTimeline.hasMoreHistory, false);
});

test("changing sessions hides live content immediately and discards pending older pages and closed SSE frames", async (context) => {
	const app = await mount(context, page(old, 2));
	const slow = Promise.withResolvers();
	app.older = slow.promise;
	app.view.WebTimeline.onLoadMore();
	const first = app.stream;
	app.start();
	await app.render();
	const other = turn("other", 5);
	app.page = page(other);
	app.view.WebSidebar.onSelectSession("two");
	assert.deepEqual(await app.render(), []);
	assert.ok(first.closed);
	first.emit({ type: "text-delta", delta: "late" });
	slow.resolve(page(desktop));
	assert.deepEqual(await app.render(), ids(other));
});

test("archiving evicts the cache and pending history even if the same session id is restored", async (context) => {
	const app = await mount(context);
	const slow = Promise.withResolvers();
	app.page = slow.promise;
	app.start();
	app.finish();
	app.view.WebHeader.onOpenArchives();
	await app.render();
	app.view.Archives.onChanged("one");
	assert.deepEqual(await app.render(), []);
	slow.resolve(page([...old, ...desktop]));
	app.page = page([]);
	app.view.WebSidebar.onSelectSession("one");
	assert.deepEqual(await app.render(), []);
	assert.deepEqual(await app.render(), []);
});

test("changing desktop invalidates outstanding requests and callbacks even with the same session id", async (context) => {
	const first = await mount(context);
	const slow = Promise.withResolvers();
	first.page = slow.promise;
	first.start();
	first.finish();
	first.unmount();
	const count = first.writes.length;
	const second = await mount(context, page([]));
	first.stream.onopen();
	first.stream.emit({ type: "text-delta", delta: "late" });
	slow.resolve(page([...old, ...desktop]));
	assert.deepEqual(await second.render(), []);
	assert.equal(first.writes.length, count);
});

test("an authoritative empty reload cancels live handoff, retries and delayed frames", async (context) => {
	context.mock.timers.enable({ apis: ["setTimeout"] });
	const app = await mount(context);
	const slow = Promise.withResolvers();
	app.page = slow.promise;
	app.start();
	app.finish();
	await app.render();
	app.page = page([]);
	app.view.WebTimeline.onRetryHistory();
	assert.deepEqual(await app.render(), []);
	app.page = page([...old, ...desktop]);
	slow.resolve(app.page);
	app.stream.emit({ type: "text-delta", delta: "late" });
	assert.deepEqual(await app.render(), []);
	context.mock.timers.tick(10_000);
	assert.deepEqual(await app.render(), []);
});

test("overlapping older reads advance once, including an all-duplicate page", async (context) => {
	const stored = (id, entryId) => ({ id, role: "user", text: id, meta: { entryId } });
	const app = await mount(context, page([stored("current", "c")], 4));
	app.older = page([stored("first", "a"), stored("other", "a"), stored("disk", "c")], 2);
	app.view.WebTimeline.onLoadMore();
	assert.deepEqual(await app.render(), ["first", "current"]);
	app.older = page([stored("repeat", "a")]);
	app.view.WebTimeline.onLoadMore();
	assert.deepEqual(await app.render(), ["first", "current"]);
	assert.equal(app.view.WebTimeline.hasMoreHistory, false);
});

test("deleting after an exit animation must still address the same session and entry", async () => {
	const writes = [];
	const { useWebMessageActions } = loadTsCommonJs("src/renderer/src/web/useWebMessageActions.ts", {
		stubs: {
			"@/i18n": { t: (key) => key },
			"./WebTimeline": {},
			"./webMarkdown": {},
			"./webApi": { deleteRuntimeMessage: async () => writes.push("remote") },
		},
		globals: { setTimeout: (callback) => queueMicrotask(callback) },
	});
	const message = (entryId) => ({ id: "display", role: "user", metadata: { entryId }, parts: [] });
	for (const scenario of ["replaced", "duplicate", "switched", "unchanged"]) {
		const messages = [message("one")],
			cache = { current: { s: messages } },
			session = { current: "s" };
		const noop = () => {};
		const actions = useWebMessageActions({
			messages,
			messagesBySessionRef: cache,
			activeSessionIdRef: session,
			activeSessionId: "s",
			activeTarget: { sessionId: "s" },
			setExitingMessageIds: noop,
			setPendingMessageAction: noop,
			setCommandError: noop,
			reloadActiveHistory: noop,
			applyLocalMessages: () => writes.push("local"),
		});
		const pending = actions.handleDeleteMessage("display");
		if (scenario === "replaced") cache.current.s = [message("two")];
		if (scenario === "duplicate") cache.current.s = [...messages, message("two")];
		if (scenario === "switched") session.current = "other";
		await pending;
		assert.deepEqual(writes, scenario === "unchanged" ? ["local", "remote"] : [], scenario);
	}
});

for (const outcome of ["error", "abort", "finish"])
	test("external settle exhaustion: " + outcome, async (context) => {
		context.mock.timers.enable({ apis: ["setTimeout"] });
		const app = await mount(context);
		app.start();
		app.stream.emit({ type: outcome, errorText: "interrupted" });
		const overlay = [...ids(old), "live"];
		assert.deepEqual(await app.render(), overlay);
		for (const delay of [300, 600, 1200]) {
			context.mock.timers.tick(delay);
			assert.deepEqual(await app.render(), overlay);
		}
		context.mock.timers.tick(2400);
		assert.deepEqual(await app.render(), outcome === "finish" ? overlay : ids(old));
		app.start("new", "successor", 9);
		context.mock.timers.tick(5000);
		assert.deepEqual(await app.render(), [...ids(old), "successor"]);
	});
