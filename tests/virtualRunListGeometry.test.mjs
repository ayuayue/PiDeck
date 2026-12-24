import assert from "node:assert/strict";
import test from "node:test";
import { Virtualizer, defaultRangeExtractor } from "@tanstack/virtual-core";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function listHarness(isScrolling = true) {
	const host = quickMessageHookHost();
	const frames = new Map();
	const timers = new Map();
	const observers = new Set();
	const measured = [];
	let nextId = 0;
	let rectShift = 0;
	const run = {
		dataset: { virtualRunId: "run-0", index: "0" },
		clientWidth: 800,
		getBoundingClientRect: () => ({ top: 400 + rectShift - viewport.scrollTop, bottom: 1600 + rectShift - viewport.scrollTop, height: 1200 }),
	};
	const nested = { dataset: { index: "0" }, getBoundingClientRect: () => ({ height: 40 }) };
	const viewport = {
		clientWidth: 800,
		clientHeight: 300,
		scrollHeight: 20_000,
		scrollTop: 500,
		getBoundingClientRect: () => ({ top: 0 }),
		getClientRects: () => [viewport.getBoundingClientRect()],
		querySelector: () => run,
		querySelectorAll: (selector) => (selector === "[data-index]" ? [run, nested] : selector.includes("data-virtual-run-id") ? [run] : []),
	};
	const scrollRef = { current: viewport };
	let options;
	const instance = new Virtualizer({
		count: 0,
		getScrollElement: () => null,
		estimateSize: () => 900,
		scrollToFn() {},
		observeElementRect() {},
		observeElementOffset() {},
		initialRect: { width: 800, height: 300 },
		initialOffset: 0,
	});
	const jsx = (type, props) => ({ type, props });
	class Component {
		constructor(props) {
			this.props = props;
		}
	}
	const elements = new Map();
	let resize = () => {};
	const load = createTsSandbox({
		stubs: {
			react: { ...host.react, Component, useInsertionEffect: host.react.useLayoutEffect },
			"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
			"@tanstack/react-virtual": {
				defaultRangeExtractor,
				useVirtualizer: (next) => {
					options = next;
					instance.setOptions({ ...instance.options, ...next, getScrollElement: () => null, initialRect: { width: 800, height: 300 } });
					return {
						getVirtualItems: () => [],
						getTotalSize: () => 900,
						isScrolling,
						elementsCache: elements,
						resizeItem: (index, height) => resize(index, height),
						measureElement: (node) => measured.push(node),
						measure() {},
						itemSizeCache: new Map(),
					};
				},
			},
		},
		globals: {
			requestAnimationFrame: (callback) => {
				frames.set(++nextId, callback);
				return nextId;
			},
			cancelAnimationFrame: (id) => frames.delete(id),
			setTimeout: (callback) => {
				timers.set(++nextId, callback);
				return nextId;
			},
			clearTimeout: (id) => timers.delete(id),
			ResizeObserver: class {
				constructor(callback) {
					this.callback = callback;
					observers.add(this);
				}
				observe(node) {
					this.node = node;
				}
				disconnect() {
					observers.delete(this);
				}
			},
		},
	});
	const { VirtualRunList } = load("src/renderer/src/components/session/timeline/VirtualRunList.tsx");
	const runs = Array.from({ length: 14 }, (_, index) => ({ id: `run-${index}` }));
	const props = { runs, scrollRef, renderRun: () => null, getRunId: (item) => item.id, isAgentRun: () => true, isRenderable: () => true };
	let tree;
	function render(extra = {}, beforeCommit = () => {}) {
		host.render(() => {
			tree = VirtualRunList({ ...props, ...extra });
			beforeCommit(tree);
		});
		return tree;
	}
	const flush = (queue) => {
		const callbacks = [...queue.values()];
		queue.clear();
		for (const callback of callbacks) callback();
	};
	return {
		render,
		viewport,
		run,
		nested,
		measured,
		frames,
		elements,
		onResize(callback) {
			resize = callback;
		},
		get options() {
			return options;
		},
		get keys() {
			return instance.getVirtualItems().map((item) => item.key);
		},
		get indexes() {
			return instance.getVirtualIndexes();
		},
		resize(width) {
			viewport.clientWidth = width;
			for (const observer of [...observers]) observer.callback([]);
			flush(timers);
		},
		shift(value) {
			rectShift = value;
		},
		flushFrames() {
			flush(frames);
		},
		unmount() {
			host.unmount();
		},
	};
}

test("idle prepends use normal ref measurement and unchanged renders preserve the range", () => {
	const h = listHarness(false);
	try {
		const old = Array.from({ length: 14 }, (_, i) => ({ id: "old-" + i }));
		const props = { cacheKey: "one", pinnedRunKeys: ["old-0"] };
		h.render({ ...props, runs: old });
		const extractor = h.options.rangeExtractor;
		h.render({ ...props, runs: old });
		assert.equal(h.options.rangeExtractor, extractor);
		const runs = [{ id: "new" }, ...old];
		h.render({ ...props, runs }, () => {
			h.elements.set(h.options.getItemKey(0), { isConnected: true, getAttribute: () => "0", getBoundingClientRect: () => assert.fail("idle rows are already measured by TanStack") });
		});
		assert.equal(h.options.anchorTo, "start");
	} finally {
		h.unmount();
	}
});
test("short prepends measure every inserted run before settling the pinned row", () => {
	const h = listHarness();
	try {
		const old = Array.from({ length: 14 }, (_, i) => ({ id: "old-" + i }));
		const page = Array.from({ length: 6 }, (_, i) => ({ id: "new-" + i }));
		const range = { startIndex: 5, endIndex: 6, overscan: 1, count: 14 };
		const heights = [136, 499, 140, 188, 1018, 140];
		const events = [];
		const props = { cacheKey: "session", runs: [...page, ...old.slice(0, 8)], pinnedRunKeys: ["old-0"] };
		h.render({ runs: old, cacheKey: "session" });
		h.render({ ...props, onLayout: () => events.push("settle") }, () => {
			for (const [index, height] of heights.entries()) {
				h.elements.set(h.options.getItemKey(index), {
					isConnected: true,
					getAttribute: () => String(index),
					getBoundingClientRect: () => {
						events.push("read");
						return { height };
					},
				});
			}
			h.onResize((i, height) => events.push([i, height]));
		});
		assert.deepEqual([...h.options.rangeExtractor(range)], [0, 1, 2, 3, 4, 5, 6, 7]);
		assert.equal(h.options.anchorTo, "start");
		assert.deepEqual(events, [...heights.map(() => "read"), ...heights.entries(), "settle"]);
		h.render(props);
		assert.deepEqual([...h.options.rangeExtractor(range)], [4, 5, 6, 7]);
		assert.equal(h.options.anchorTo, "start");
	} finally {
		h.unmount();
	}
});

test("cross-session replacements and bulk history do not expand the mounted range", () => {
	const h = listHarness();
	try {
		const runs = Array.from({ length: 14 }, (_, i) => ({ id: "old-" + i }));
		for (const [key, count] of [
			["other", 6],
			["same", 100],
		]) {
			h.render({ cacheKey: "same", runs });
			const prefix = Array.from({ length: count }, (_, i) => ({ id: "new-" + i }));
			h.render({ cacheKey: key, runs: [...prefix, ...runs], pinnedRunKeys: ["old-0"] });
			assert.equal(h.options.anchorTo, "start");
			assert.ok(h.options.rangeExtractor({ startIndex: 5, endIndex: 6, overscan: 1, count: count + 12 }).length <= 5);
		}
	} finally {
		h.unmount();
	}
});
test("changing only a pinned run invalidates the virtualizer range memo", () => {
	const h = listHarness();
	try {
		h.render();
		assert.ok(!h.indexes.includes(10));
		h.render({ pinnedRunKeys: ["run-10"] });
		assert.ok(h.indexes.includes(10), "offscreen pin must be included without count or scroll changes");
		const extractor = h.options.rangeExtractor;
		h.render({ pinnedRunKeys: ["run-10"] });
		assert.equal(h.options.rangeExtractor, extractor, "unchanged pin values must not invalidate every streamed render");
	} finally {
		h.unmount();
	}
});

test("hidden viewport does not invalidate measured rows before the next visible resize", () => {
	const h = listHarness();
	try {
		h.render();
		h.viewport.getClientRects = () => [];
		h.resize(0);
		assert.equal(h.measured.length, 0);
		h.viewport.getClientRects = () => [h.viewport.getBoundingClientRect()];
		h.resize(400);
		assert.ok(h.measured.includes(h.run));
	} finally {
		h.unmount();
	}
});

test("width settle never measures an inner VirtualStack row as an outer run", () => {
	const h = listHarness();
	try {
		h.render();
		h.resize(400);
		assert.ok(h.measured.includes(h.run));
		assert.ok(!h.measured.includes(h.nested), "data-index alone does not establish row ownership");
	} finally {
		h.unmount();
	}
});

test("unmounted text rows get taller estimates when their width narrows", () => {
	const h = listHarness();
	try {
		let reads = 0;
		h.render({ solid: true }, (first) => {
			const rows = first.props.children?.props?.children ?? first.props.children;
			rows[0].props.ref({ clientWidth: 800, hasAttribute: () => false, getBoundingClientRect: () => ({ height: ++reads * 1000 }) });
			assert.equal(reads, 0, "attaching one ref must not force layout between row writes");
		});
		assert.equal(reads, 1, "the layout effect measures before paint");
		h.render();
		h.viewport.querySelectorAll = () => [];
		h.resize(400);
		assert.equal(h.options.estimateSize(0), 2000);
		h.resize(800);
		assert.equal(h.options.estimateSize(0), 1000, "an exact width bucket remains authoritative");
	} finally {
		h.unmount();
	}
});

test("layout switching restores the pre-mutation anchor, not the replacement geometry", () => {
	const h = listHarness();
	let boundary;
	try {
		const first = h.render({ solid: true });
		assert.equal(typeof first.type, "function", "layout switches need a pre-mutation snapshot boundary");
		boundary = new first.type(first.props);
		const previous = boundary.props;
		h.render({ solid: false }, (next) => {
			boundary.props = next.props;
			const snapshot = boundary.getSnapshotBeforeUpdate(previous);
			h.shift(240);
			boundary.componentDidUpdate(previous, {}, snapshot);
		});
		h.flushFrames();
		assert.equal(h.viewport.scrollTop, 740);
	} finally {
		boundary?.componentWillUnmount?.();
		h.unmount();
	}
});

test("same-count page replacement invalidates TanStack's keyed measurements", () => {
	const h = listHarness();
	try {
		h.render();
		assert.ok(h.keys.includes(":run-0"));
		const previousKey = h.options.getItemKey;
		h.render({ runs: Array.from({ length: 14 }, (_, index) => ({ id: "other-" + index })) });
		assert.ok(h.keys.includes(":other-0"), "new data must not retain old measurements by index");
		assert.notEqual(h.options.getItemKey, previousKey);
		const nextKey = h.options.getItemKey;
		h.render({ runs: Array.from({ length: 14 }, (_, index) => ({ id: "other-" + index })) });
		assert.equal(h.options.getItemKey, nextKey, "unchanged identities during streaming preserve memoization");
	} finally {
		h.unmount();
	}
});

test("TanStack resize reports feed the same identity cache as estimateSize", () => {
	const h = listHarness();
	try {
		h.render({ cacheKey: "session" });
		const key = h.options.getItemKey(0);
		h.options.onChange({ getVirtualItems: () => [{ key, index: 0, size: 1234 }], itemSizeCache: new Map([[key, 1234]]) });
		assert.equal(h.options.estimateSize(0), 1234);
	} finally {
		h.unmount();
	}
});
