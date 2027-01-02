import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const TURN_PATH = "src/renderer/src/components/session/turn/";
const policy = () => loadTsCommonJs(`${TURN_PATH}processEntryStickyPolicy.ts`);
const normalize = (value) => JSON.parse(JSON.stringify(value));

/** 每例只覆盖一个几何边界，默认视口 200px、展开项 800px。 */
function metrics(overrides = {}) {
	return { expanded: true, viewportTop: 100, viewportHeight: 200, entryTop: 40, entryBottom: 840, entryHeight: 800, headerHeight: 28, ...overrides };
}

for (const [name, changes, expected] of [
	["长展开项跨过组体顶部时吸顶", {}, { sticky: true, pinned: true }],
	["短项不启用吸顶", { entryHeight: 180 }, { sticky: false, pinned: false }],
	["恰好与视口等高不启用吸顶", { entryHeight: 200 }, { sticky: false, pinned: false }],
	["未展开项不启用吸顶", { expanded: false }, { sticky: false, pinned: false }],
	["标题还在原位时不显示回到开头图标", { entryTop: 100 }, { sticky: true, pinned: false }],
	["尚未进入视口的项不显示吸顶操作", { entryTop: 450 }, { sticky: true, pinned: false }],
	["长项末尾仍在视口内时保留回到开头图标（标题不再吸顶占位）", { entryBottom: 128 }, { sticky: true, pinned: true }],
	["离开当前项后旧标题退场", { entryBottom: 100 }, { sticky: true, pinned: false }],
	["滚动的亚像素偏差不触发图标闪烁", { entryTop: 99.5 }, { sticky: true, pinned: false }],
	["隐藏的组体不启用吸顶", { viewportHeight: 0 }, { sticky: false, pinned: false }],
	["非有限几何值不启用吸顶", { entryTop: Number.NaN }, { sticky: false, pinned: false }],
]) {
	test(name, () => assert.deepEqual(normalize(policy().resolveProcessEntryStickyState(metrics(changes))), expected));
}

test("回到本项开头的位置取原始 section，不取已经吸顶的 header", () => {
	assert.equal(policy().processEntryStartOffset({ entryTop: 40, viewportTop: 100, scrollTop: 400 }), 340);
});

test("开头位置不落到负值，非法输入不写入滚动容器", () => {
	assert.equal(policy().processEntryStartOffset({ entryTop: 80, viewportTop: 100, scrollTop: 0 }), 0);
	assert.equal(policy().processEntryStartOffset({ entryTop: Number.NaN, viewportTop: 100, scrollTop: 0 }), null);
});

/** 在现有 React 槽位宿主上补本域所需 hooks，不另造 TS/vm 加载器。 */
function reactHost() {
	const host = quickMessageHookHost();
	return { ...host, react: { ...host.react, useLayoutEffect: host.react.useEffect, useMemo: (factory, deps) => host.react.useCallback(factory(), deps) } };
}

/** 只提供一份共享时间线几何：过程行没有自己的滚动引擎。 */
function entryHarness() {
	const host = reactHost();
	const focusCalls = [];
	const restored = [];
	const subscribers = new Set();
	let insideGroup = true;
	let attached = true;
	const scroll = { clientTop: 0, clientHeight: 200, scrollTop: 400, getBoundingClientRect: () => ({ top: 100 }), contains: () => attached };
	const controls = {
		scrollRef: { current: scroll },
		restoreAt: (offset) => restored.push(offset),
		subscribeGeometry: (listener) => {
			subscribers.add(listener);
			return () => subscribers.delete(listener);
		},
	};
	const load = createTsSandbox({
		stubs: {
			react: { ...host.react, useContext: () => controls },
			"../../agents/timeline-viewport-geometry": { TimelineViewportGeometryContext: {}, usePauseTimelineFollow: () => () => controls.restoreAt(scroll.scrollTop) },
			"./processGroupScrollContext": { useInsideProcessGroupBody: () => insideGroup },
		},
	});
	const { useProcessEntryStickyHeader } = load(`${TURN_PATH}useProcessEntryStickyHeader.ts`);
	const render = (expanded = true) => host.render(() => useProcessEntryStickyHeader(expanded));
	const row = render();
	row.entryRef.current = { offsetHeight: 800, getBoundingClientRect: () => ({ top: 40, bottom: 840 }) };
	row.headerRef.current = { offsetHeight: 28, querySelector: () => ({ focus: (options) => focusCalls.push(options) }) };
	const notify = () => {
		for (const listener of subscribers) listener();
	};
	notify();
	return {
		render,
		notify,
		focusCalls,
		subscribers,
		restored,
		unmount: host.unmount,
		leaveGroup: () => {
			insideGroup = false;
		},
		detachEntry: () => {
			attached = false;
		},
	};
}

test("展开的过程行只订阅共享视口，脱离过程后解除订阅", () => {
	const h = entryHarness();
	assert.equal(h.subscribers.size, 1);
	assert.equal(h.render().pinned, true);
	h.leaveGroup();
	h.render();
	assert.equal(h.subscribers.size, 0);
	assert.equal(h.render().sticky, false);
	h.render().prepareToggle(true);
	assert.deepEqual(h.restored, []);
	h.unmount();
});

test("回到开头经共享 restoreAt 解锁跟底，并把键盘焦点留在原标题", () => {
	const h = entryHarness();
	h.render().returnToStart();
	assert.deepEqual(h.restored, [340]);
	assert.deepEqual(normalize(h.focusCalls), [{ preventScroll: true }]);
	h.unmount();
});

test("标题滚出视口时收起，先恢复本项锚点", () => {
	const h = entryHarness();
	h.render().prepareCollapse();
	assert.deepEqual(h.restored, [340]);
	h.unmount();
});

test("未展开时不订阅共享几何，也不改变滚动位置", () => {
	const h = entryHarness();
	h.render(false).prepareCollapse();
	assert.equal(h.subscribers.size, 0);
	assert.deepEqual(h.restored, []);
	assert.equal(h.render(false).sticky, false);
	h.unmount();
});

test("只有展开增高时暂停共享跟底；标题仍在视口下方不复位", () => {
	const h = entryHarness();
	const row = h.render();
	row.entryRef.current.getBoundingClientRect = () => ({ top: 120, bottom: 920 });
	row.prepareToggle(true);
	row.prepareToggle(false);
	assert.deepEqual(h.restored, [400]);
	h.unmount();
});

test("迟到的几何通知不能让已经脱离视口的行定位", () => {
	const h = entryHarness();
	h.detachEntry();
	h.notify();
	assert.equal(h.render().pinned, false);
	h.render().returnToStart();
	assert.deepEqual(h.restored, []);
	h.unmount();
});

/** 一个会话只有一组监听和 ResizeObserver；多个组的行共享一帧通知。 */
function geometryHarness() {
	const host = reactHost();
	const frames = new Map();
	const listeners = new Map();
	const observers = [];
	let nextFrame = 0;
	const scrollRef = {
		current: {
			addEventListener: (event, listener) => listeners.set(event, listener),
			removeEventListener: (event, listener) => {
				if (listeners.get(event) === listener) listeners.delete(event);
			},
		},
	};
	const contentRef = { current: {} };
	const load = createTsSandbox({
		stubs: { react: host.react },
		globals: {
			requestAnimationFrame: (callback) => {
				const id = ++nextFrame;
				frames.set(id, callback);
				return id;
			},
			cancelAnimationFrame: (id) => frames.delete(id),
			ResizeObserver: class {
				constructor(callback) {
					this.callback = callback;
					this.targets = [];
					this.disconnected = false;
					observers.push(this);
				}
				observe(target) {
					this.targets.push(target);
				}
				disconnect() {
					this.disconnected = true;
				}
			},
		},
	});
	const { useTimelineViewportGeometry } = load("src/renderer/src/components/agents/timeline-viewport-geometry.ts");
	const restoreAt = () => {};
	const render = () => host.render(() => useTimelineViewportGeometry(scrollRef, contentRef, restoreAt));
	const controls = render();
	return {
		render,
		controls,
		frames,
		listeners,
		observers,
		unmount: host.unmount,
		flush: () => {
			const callbacks = [...frames.values()];
			frames.clear();
			for (const callback of callbacks) callback();
		},
	};
}

test("多个项和密集滚动/尺寸变化共用一帧通知", () => {
	const h = geometryHarness();
	let first = 0;
	let second = 0;
	h.controls.subscribeGeometry(() => first++);
	h.controls.subscribeGeometry(() => second++);
	h.listeners.get("scroll")();
	h.listeners.get("scroll")();
	h.observers[0].callback();
	assert.equal(h.frames.size, 1);
	h.flush();
	assert.deepEqual([first, second], [1, 1]);
	assert.equal(h.listeners.size, 1);
	assert.equal(h.observers[0].targets.length, 2);
});

test("会话视口卸载时取消监听、尺寸观察和未结算帧", () => {
	const h = geometryHarness();
	h.controls.subscribeGeometry(() => {});
	assert.equal(h.frames.size, 1);
	h.unmount();
	assert.equal(h.frames.size, 0);
	assert.equal(h.listeners.size, 0);
	assert.equal(h.observers[0].disconnected, true);
});

test("订阅解除后不再通知已卸载行，会话卸载释放资源", () => {
	const h = geometryHarness();
	let notifications = 0;
	const unsubscribe = h.controls.subscribeGeometry(() => notifications++);
	unsubscribe();
	h.flush();
	assert.equal(notifications, 0);
	h.unmount();
	assert.equal(h.listeners.size, 0);
	assert.equal(h.frames.size, 0);
	assert.equal(h.observers[0].disconnected, true);
});

test("思考项保留回到开头入口", () => {
	const h = entryHarness();
	assert.equal(h.render().pinned, true);
	const { ProcessEntryReturnToStart } = loadTsCommonJs(TURN_PATH + "ProcessEntryReturnToStart.tsx", { stubs: { "../../../i18n": { t: () => "回到开头" }, "../../ui-shadcn/tooltip": { Tooltip: "section", TooltipTrigger: "div", TooltipContent: "aside" }, "../../ui-shadcn/button": { Button: "button" } } });
	const [trigger, tooltip] = ProcessEntryReturnToStart({ onClick: h.render().returnToStart }).props.children;
	const button = trigger.props.children;
	assert.equal(button.props["aria-label"], tooltip.props.children);
	button.props.onClick();
	assert.deepEqual(h.restored, [340]);
	h.unmount();
	const thinking = readFileSync("src/renderer/src/components/session/TimelineEventCards.tsx", "utf8");
	assert.match(thinking, /useProcessEntryStickyHeader[(]expanded[)]/);
	assert.match(thinking, /data-process-entry-header/);
	assert.match(thinking, /<ProcessEntryReturnToStart onClick=[{]sticky[.]returnToStart[}]/);
	assert.doesNotMatch(thinking, /sticky top-0|data-process-entry-pinned/);
	assert.ok(thinking.indexOf("<ProcessEntryReturnToStart") > thinking.indexOf("<MarkdownStream text={props.text}"));
	const source = readFileSync(`${TURN_PATH}ProcessEntryReturnToStart.tsx`, "utf8");
	assert.match(source, /<TooltipTrigger\s+asChild>/);
	assert.match(source, /aria-label=\{label\}/);
	assert.match(source, /<TooltipContent[\s\S]*?\{label\}/);
	assert.match(source, /<ArrowUpToLine\b/);
	assert.doesNotMatch(source, /\bPin\b|ChevronUp|collapse|<span/);
});

test("父级先关闭后，子项退订不得重新排入未清理的动画帧", () => {
	const h = geometryHarness();
	const first = h.controls.subscribeGeometry(() => {});
	const second = h.controls.subscribeGeometry(() => {});
	h.unmount();
	first();
	second();
	assert.equal(h.frames.size, 0);
	assert.equal(h.listeners.size, 0);
});

test("展开工具只暂停共享跟底，不订阅标题定位", () => {
	const host = reactHost();
	const events = [];
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			"../../agents/timeline-viewport-geometry": { usePauseTimelineFollow: () => () => events.push("pause") },
		},
	});
	const { usePauseProcessFollow } = load(TURN_PATH + "useProcessEntryStickyHeader.ts");
	const pause = host.render(() => usePauseProcessFollow());
	assert.deepEqual(events, []);
	pause();
	assert.deepEqual(events, ["pause"]);
	host.unmount();
});

test("Tooltip 的字号覆盖不得被 class 合并器误判为颜色并删掉正文色", () => {
	const source = readFileSync(`${TURN_PATH}ProcessEntryReturnToStart.tsx`, "utf8");
	const fontClass = source.match(/<TooltipContent\b[^>]*?className="([^"]+)"/)?.[1];
	assert.ok(fontClass);
	const { cn } = loadTsCommonJs("src/renderer/src/lib/utils.ts");
	const merged = cn("bg-foreground text-background text-xs", fontClass);
	assert.ok(merged.split(/\s+/).includes("text-background"), "字号覆盖必须保留 Tooltip 面上的对比文字色");
});
