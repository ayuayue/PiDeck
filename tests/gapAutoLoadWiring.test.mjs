import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 缺口自动补页的接线验证：DOM 那层是否真的会在缺口进视口时调用 load。
 *
 * 为什么需要：纯函数判据已经单独测过（shouldAutoLoadGap / gapScrollCompensation）。
 * 但「effect 有没有把它接上」是另一件事——接了没接，界面上都看不出红，
 * 区别只在于用户要不要自己点按钮。这条用假 React 与假 IntersectionObserver，
 * 走一遍真实的 effect 逻辑。
 */

/** 极简 React 替身：effect 立刻执行，依赖变化时按 lastDeps 判断。 */
function fakeReact() {
	const effects = [];
	return {
		useRef: (init) => ({ current: init }),
		useEffect: (fn, deps) => {
			effects.push({ fn, deps });
		},
		__effects: effects,
	};
}

function makeHarness(opts) {
	const react = fakeReact();
	const observers = [];
	const loadCalls = [];

	class FakeIntersectionObserver {
		constructor(cb, options) {
			this.cb = cb;
			this.options = options;
			this.targets = [];
			this.disconnected = false;
			observers.push(this);
		}
		observe(el) {
			this.targets.push(el);
		}
		disconnect() {
			this.disconnected = true;
		}
		trigger(el) {
			this.cb([{ isIntersecting: true, target: el }], this);
		}
	}

	const IntersectionObserverStub = FakeIntersectionObserver;
	const MutationObserverStub = class {
		constructor(cb) {
			this.cb = cb;
		}
		observe() {}
		disconnect() {}
	};

	const { useGapAutoLoad } = loadTsCommonJs("src/renderer/src/hooks/session/timeline/useGapAutoLoad.ts", {
		stubs: { react },
		globals: { IntersectionObserver: IntersectionObserverStub, MutationObserver: MutationObserverStub },
	});

	useGapAutoLoad({
		gapElementRef: { current: opts.gapElement },
		viewportRef: { current: opts.viewport },
		hasNewer: opts.hasNewer ?? true,
		loading: opts.loading ?? false,
		load: () => loadCalls.push(Date.now()),
	});

	// 跑一遍 effect（React 会在提交后执行）。
	for (const e of react.__effects) e.fn();

	return { loadCalls, observers };
}

function makeEl(rect) {
	return {
		getBoundingClientRect: () => rect,
		scrollHeight: 1000,
		scrollTop: 0,
	};
}

test("缺口已经在视口里：不点按钮也会立刻补页", () => {
	const gap = makeEl({ top: 400, bottom: 440 });
	const viewport = makeEl({ top: 100, bottom: 900 });
	const { loadCalls } = makeHarness({ gapElement: gap, viewport });
	assert.equal(loadCalls.length, 1, "缺口在视口内应立刻触发一次补页");
});

test("缺口在视口下方很远：不触发", () => {
	const gap = makeEl({ top: 4000, bottom: 4040 });
	const viewport = makeEl({ top: 100, bottom: 900 });
	const { loadCalls } = makeHarness({ gapElement: gap, viewport });
	assert.equal(loadCalls.length, 0, "离视口很远时不该补页");
});

test("没有下页时不触发", () => {
	const gap = makeEl({ top: 400, bottom: 440 });
	const viewport = makeEl({ top: 100, bottom: 900 });
	const { loadCalls } = makeHarness({ gapElement: gap, viewport, hasNewer: false });
	assert.equal(loadCalls.length, 0);
});

test("正在加载时不重复发", () => {
	const gap = makeEl({ top: 400, bottom: 440 });
	const viewport = makeEl({ top: 100, bottom: 900 });
	const { loadCalls } = makeHarness({ gapElement: gap, viewport, loading: true });
	assert.equal(loadCalls.length, 0);
});
