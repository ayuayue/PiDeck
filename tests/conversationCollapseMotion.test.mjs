import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const COLLAPSE_MOTION_PATH = "src/renderer/src/components/motion/collapse-motion.tsx";
const TAILWIND_CSS_PATH = "src/renderer/src/styles/tailwind.css";

function collapseHarness(globals = {}) {
	const host = quickMessageHookHost();
	const utils = loadTsCommonJs("src/renderer/src/lib/utils.ts");
	const jsx = (type, props) => ({ type, props });
	const load = createTsSandbox({
		globals,
		stubs: {
			react: host.react,
			"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
			"../../lib/utils": utils,
		},
	});
	const mod = load(COLLAPSE_MOTION_PATH);
	return { host, mod };
}

test("CollapseMotion 初始关闭返回 null（零 DOM），初始展开直接稳态且不播入场动画", () => {
	const closed = collapseHarness();
	const closedTree = closed.host.render(() => closed.mod.CollapseMotion({ open: false, children: "body" }));
	assert.equal(closedTree, null, "初始关闭必须返回 null，维持零挂载预算");
	closed.host.unmount();

	const opened = collapseHarness();
	const openTree = opened.host.render(() => opened.mod.CollapseMotion({ open: true, overflowVisibleWhenOpen: true, children: "body" }));
	assert.ok(openTree, "初始展开必须立即渲染");
	assert.equal(openTree.props["data-state"], "open");
	assert.equal(openTree.props["data-animate"], "false", "初始即展开不得重播从 0fr 起步的入场动画");
	assert.match(openTree.props.children.props.className, /\boverflow-visible\b/, "初始稳态展开且 overflowVisibleWhenOpen 时应释放裁切");
	opened.host.unmount();
});

test("CollapseMotion 完整状态机：false→true 启用入场、true→false 保留收起动画并等 grid-template-rows transitionend 卸载", () => {
	const { host, mod } = collapseHarness();
	let open = false;
	const render = () => host.render(() => mod.CollapseMotion({ open, overflowVisibleWhenOpen: true, children: "content" }));

	// 1) 初始关闭：未挂载
	assert.equal(render(), null);

	// 2) false → true：启用 @starting-style 入场，动画期内层 overflow-hidden
	open = true;
	const entering = render();
	assert.ok(entering);
	assert.equal(entering.props["data-state"], "open");
	assert.equal(entering.props["data-animate"], "true");
	assert.match(entering.props.children.props.className, /\boverflow-hidden\b/);

	// 仅 grid-template-rows 且 target===currentTarget 才算入场完成
	const selfTarget = {};
	entering.props.onTransitionEnd({ target: selfTarget, currentTarget: selfTarget, propertyName: "opacity" });
	assert.match(render().props.children.props.className, /\boverflow-hidden\b/, "opacity 结束不应提前解除裁切");

	entering.props.onTransitionEnd({ target: selfTarget, currentTarget: selfTarget, propertyName: "grid-template-rows" });
	const settled = render();
	assert.equal(settled.props["data-animate"], "false");
	assert.match(settled.props.children.props.className, /\boverflow-visible\b/);

	// 3) true → false：保留 DOM 播放收起动画，挂 inert/aria-hidden/pointer-events-none 与 overflow-hidden
	open = false;
	const closing = render();
	assert.ok(closing, "收起期间必须保留 DOM 以播放收缩过渡");
	assert.equal(closing.props["data-state"], "closed");
	assert.equal(closing.props["aria-hidden"], true);
	assert.equal(closing.props.inert, true);
	assert.match(closing.props.className, /\bpointer-events-none\b/);
	assert.match(closing.props.children.props.className, /\boverflow-hidden\b/);

	// 其他属性结束或子元素冒泡事件不得提前卸载
	closing.props.onTransitionEnd({ target: {}, currentTarget: selfTarget, propertyName: "grid-template-rows" });
	assert.ok(render(), "子元素冒泡的 transitionend 不得提前卸载父折叠容器");
	closing.props.onTransitionEnd({ target: selfTarget, currentTarget: selfTarget, propertyName: "opacity" });
	assert.ok(render(), "opacity 结束不得提前卸载（grid-template-rows 尚未结束）");

	// 4) grid-template-rows 结束后真正卸载
	closing.props.onTransitionEnd({ target: selfTarget, currentTarget: selfTarget, propertyName: "grid-template-rows" });
	assert.equal(render(), null);
	host.unmount();
});

test("CollapseMotion 支持收起中途可中断折返，不从 0fr 重头跳回", () => {
	const { host, mod } = collapseHarness();
	let open = true;
	const render = () => host.render(() => mod.CollapseMotion({ open, children: "content" }));

	assert.equal(render().props["data-state"], "open");

	// 开始收起
	open = false;
	const closing = render();
	assert.equal(closing.props["data-state"], "closed");

	// 未等卸载就重新点开：DOM 仍在树里，animateEntry 必须为 false（从当前中间高度平滑反弹）
	open = true;
	const reopened = render();
	assert.equal(reopened.props["data-state"], "open");
	assert.equal(reopened.props["data-animate"], "false", "收起中途折返不得触发 @starting-style 归零重播");
	host.unmount();
});

test("useClampedHeightTransition 在展开与收起过渡期暂卸 line-clamp 并在 transitionend 后无缝归位", () => {
	let queuedRaf = null;
	let currentHeight = 160;
	const { host, mod } = collapseHarness({
		requestAnimationFrame: (fn) => {
			queuedRaf = fn;
			return 1;
		},
		cancelAnimationFrame: () => {
			queuedRaf = null;
		},
		window: {
			getComputedStyle: () => ({ lineHeight: "20px", fontSize: "14px" }),
		},
	});
	const fakeEl = {
		scrollHeight: 480,
		offsetHeight: 160,
		getBoundingClientRect: () => ({ height: currentHeight }),
	};
	let expanded = false;
	const ref = { current: fakeEl };
	const render = () => host.render(() => mod.useClampedHeightTransition({ expanded, lines: 8, elementRef: ref }));

	// 1) 稳态折叠
	let state = render();
	assert.equal(state.clamped, true);
	assert.equal(state.style, undefined);

	// 2) 点击展开：先锁定 160px 并摘掉 line-clamp-8
	state.prepareToggle(true);
	expanded = true;
	state = render();
	assert.equal(state.clamped, false);
	assert.equal(state.style?.maxHeight, "160px");

	// rAF 推进到完整 scrollHeight (480px) 并激活 open 过渡类
	assert.ok(queuedRaf, "应调度下一帧切换到目标高度");
	const runExpand = queuedRaf;
	queuedRaf = null;
	runExpand();
	state = render();
	assert.equal(state.style?.maxHeight, "480px");
	assert.equal(state.className, "clamp-height-motion-open");

	// transitionend 后清除内联 maxHeight 释放自适应高度
	state.onTransitionEnd({ target: fakeEl, currentTarget: fakeEl, propertyName: "max-height" });
	state = render();
	assert.equal(state.clamped, false);
	assert.equal(state.style, undefined);

	// 3) 点击收起：锁定当前高度 480px 且暂不挂回 line-clamp
	currentHeight = 480;
	state.prepareToggle(false);
	expanded = false;
	state = render();
	assert.equal(state.clamped, false, "收起过渡期间不得提前加回 line-clamp-8");
	assert.equal(state.style?.maxHeight, "480px");

	assert.ok(queuedRaf, "收起应调度下一帧过渡到 8 行目标高度");
	const runCollapse = queuedRaf;
	queuedRaf = null;
	runCollapse();
	state = render();
	assert.equal(state.style?.maxHeight, "160px");
	assert.equal(state.className, "clamp-height-motion-close");

	// 收起 transitionend 结束后无缝恢复 line-clamp-8
	state.onTransitionEnd({ target: fakeEl, currentTarget: fakeEl, propertyName: "max-height" });
	state = render();
	assert.equal(state.clamped, true);
	assert.equal(state.style, undefined);
	host.unmount();
});

test("CollapsibleContent 与 ProcessSummaryToggle 运行时输出统一的柔和展开/收起过渡与箭头旋转", () => {
	const { mod } = collapseHarness();
	assert.equal(mod.COLLAPSE_OPEN_MS, 280);
	assert.equal(mod.COLLAPSE_CLOSE_MS, 240);

	const source = readFileSync(TAILWIND_CSS_PATH, "utf8");
	const easing = source.match(/--ease-out-quint:\s*([^;]+);/)?.[1];
	assert.ok(easing);
	const css = source.replaceAll("var(--ease-out-quint)", easing);
	assert.match(css, /--animate-pideck-collapsible-down:\s*pideck-collapsible-down 280ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
	assert.match(css, /--animate-pideck-collapsible-up:\s*pideck-collapsible-up 240ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
	assert.match(css, /@keyframes pideck-collapsible-down[\s\S]*?overflow:\s*hidden/);
	assert.match(css, /\.collapse-motion[\s\S]*?grid-template-rows 280ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
	assert.match(css, /\.collapse-motion\[data-state="closed"\][\s\S]*?grid-template-rows 240ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
	assert.match(css, /@starting-style/);

	// 1) 运行时渲染 CollapsibleContent，校验动画类切换为柔和舒展的 pideck-collapsible-down/up
	const utils = loadTsCommonJs("src/renderer/src/lib/utils.ts");
	const jsx = (type, props) => ({ type, props });
	const collapsibleMod = createTsSandbox({
		stubs: {
			"radix-ui": { Collapsible: { Root: "root", CollapsibleTrigger: "trigger", CollapsibleContent: "content" } },
			"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
			"../../lib/utils": utils,
		},
	})("src/renderer/src/components/ui-shadcn/collapsible.tsx");
	const contentEl = collapsibleMod.CollapsibleContent({ children: "inner" });
	assert.match(contentEl.props.className, /animate-pideck-collapsible-down/);
	assert.match(contentEl.props.className, /animate-pideck-collapsible-up/);

	// 2) 运行时渲染 ProcessSummaryToggle，校验展开/折叠时 chevron 平滑旋转 90°
	const toggleHost = quickMessageHookHost();
	const toggleMod = createTsSandbox({
		stubs: {
			react: { ...toggleHost.react, memo: (c) => c },
			"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
			"lucide-react": new Proxy({}, { get: (_target, prop) => String(prop) }),
			"../../../lib/utils": utils,
			"../../../i18n": { t: (k) => k },
			"../../agents/message-scroller-context": { MessageScrollerGeometryContext: { _currentValue: null } },
			"../timeline/segmentSummary": { isEmptySummary: () => false },
		},
	})("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx");

	const walk = (node) => (!node || typeof node !== "object" ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(walk)]);
	const summary = { toolCount: 2, failedToolCount: 0, thinkingCount: 1, interimCount: 0, extensionCount: 0, retryCount: 0, errorCount: 0 };
	const renderSummary = (activity) => walk(toggleHost.render(() => toggleMod.ProcessSummaryToggle({ summary: { ...summary, activity }, expanded: false, onToggle: () => {} })));
	const live = renderSummary({ kind: "tool", count: 2, category: "read" });
	assert.ok(live.some((n) => n.type === "LoaderCircle"));
	assert.ok(live.some((n) => n.props?.children === "sessionStatus.subagentsRunning"));
	assert.ok(!renderSummary(undefined).some((n) => n.type === "LoaderCircle"));

	const collapsedChevron = walk(toggleHost.render(() => toggleMod.ProcessSummaryToggle({ summary, expanded: false, onToggle: () => {} }))).find((n) => n.type === "ChevronRight");
	assert.ok(collapsedChevron, "收起态应渲染 ChevronRight");
	assert.match(collapsedChevron.props.className, /transition-transform/);
	assert.doesNotMatch(collapsedChevron.props.className, /\brotate-90\b/);

	const expandedChevron = walk(toggleHost.render(() => toggleMod.ProcessSummaryToggle({ summary, expanded: true, onToggle: () => {} }))).find((n) => n.type === "ChevronRight");
	assert.ok(expandedChevron, "展开态应复用同一 ChevronRight 并平滑旋转");
	assert.match(expandedChevron.props.className, /\brotate-90\b/);
	toggleHost.unmount();

	// 3) 虚拟行内必须压制折叠高度动画/过渡，避免逐帧改高进入 VirtualRunList measure 回路
	const timelineCss = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	assert.match(timelineCss, /\.message-list \[data-virtual-run-id\] \[data-slot="collapsible-content"\]\s*\{[\s\S]*?animation:\s*none\s*!important;/);
	assert.match(timelineCss, /\.message-list \[data-virtual-run-id\] \.collapse-motion,[\s\S]*?\.clamp-height-motion-close\s*\{[\s\S]*?transition-duration:\s*0\.001ms\s*!important;/);
});
