import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const MODULE_PATH = "src/renderer/src/components/session/turn/executionReveal.ts";

/** 极简假块 + globals：只验证是否补 WAAPI 高度动画、参数与取消语义。 */
function harness({ virtual = false, reduced = false, appReduced = false, cssAnimationRunning = false } = {}) {
	const block = {
		scrollHeight: 800,
		closest: (selector) => (virtual && selector === "[data-virtual-run-id]" ? {} : null),
		getAnimations: () => (cssAnimationRunning ? [{ playState: "running" }] : []),
		animate: (keyframes, options) => {
			block.fallback = { keyframes, options, cancelled: 0 };
			return {
				cancel() {
					block.fallback.cancelled += 1;
				},
			};
		},
	};
	const load = createTsSandbox({
		globals: {
			performance: { now: () => 0 },
			window: { matchMedia: () => ({ matches: reduced }) },
			document: { documentElement: { dataset: { motion: appReduced ? "reduced" : "on" } } },
		},
	});
	const mod = load(MODULE_PATH);
	const cancel = mod.animateExecutionReveal({ block });
	return { mod, block, cancel };
}

test("展开恢复跟底的判定：只跟随真跟底的读者；live 最新轮保留；已完成轮只看整块是否放得下；虚拟行不预测", () => {
	const { mod } = harness();
	const { shouldKeepFollowingOnExpand } = mod;
	const base = { following: true, liveLatest: false, virtualRow: false, blockHeightPx: 300, belowBlockPx: 450, clientHeightPx: 800 };
	// 已完成轮：可用高度 = 800 - 48 = 752；300 + 452 = 752 放得下 → 保留跟底，多 1px 放不下 → 旧阅读语义。
	assert.equal(shouldKeepFollowingOnExpand({ ...base, belowBlockPx: 452 }), true);
	assert.equal(shouldKeepFollowingOnExpand({ ...base, belowBlockPx: 453 }), false);
	// 放不下时即使块很小、下面内容很少也不必靠魔法阈值：几何说话。
	assert.equal(shouldKeepFollowingOnExpand({ ...base, blockHeightPx: 1200, belowBlockPx: 60 }), false);
	// live 最新轮（还没最终回答）：无论块多高、下面还有多少流式内容，都保留跟底。
	assert.equal(shouldKeepFollowingOnExpand({ ...base, liveLatest: true, blockHeightPx: 5000, belowBlockPx: 500 }), true);
	assert.equal(shouldKeepFollowingOnExpand({ ...base, liveLatest: true, clientHeightPx: 20 }), true);
	// 不跟底 → 永远不擅自恢复跟底。
	assert.equal(shouldKeepFollowingOnExpand({ ...base, following: false, liveLatest: true }), false);
	assert.equal(shouldKeepFollowingOnExpand({ ...base, following: false, belowBlockPx: 0 }), false);
	// 虚拟区行高度/总高由虚拟器异步实测，不在这里预测——保持旧阅读语义。
	assert.equal(shouldKeepFollowingOnExpand({ ...base, virtualRow: true, belowBlockPx: 0 }), false);
	assert.equal(shouldKeepFollowingOnExpand({ ...base, virtualRow: true, liveLatest: true }), false);
	// 视口小到连留白都不够 / 几何非法：已完成轮不保留跟底。
	assert.equal(shouldKeepFollowingOnExpand({ ...base, clientHeightPx: 40, belowBlockPx: 0 }), false);
	assert.equal(shouldKeepFollowingOnExpand({ ...base, blockHeightPx: Number.NaN }), false);
	assert.equal(shouldKeepFollowingOnExpand({ ...base, belowBlockPx: Number.POSITIVE_INFINITY }), false);
});

test("真实渲染行首次展开（Radix 压制 keyframes）：补 WAAPI 高度动画，曲线/时长与 CSS token 一致，可取消", () => {
	const h = harness({ cssAnimationRunning: false });
	assert.ok(h.block.fallback, "没有跑着的 CSS 展开动画时应补 WAAPI");
	assert.equal(h.block.fallback.options.duration, 360);
	assert.equal(h.block.fallback.options.easing, "cubic-bezier(0.3, 0.85, 0.35, 1)");
	assert.equal(h.block.fallback.keyframes[0].height, "0px");
	assert.equal(h.block.fallback.keyframes[1].height, "800px");
	h.cancel();
	h.cancel();
	assert.equal(h.block.fallback.cancelled, 1, "取消幂等：只 cancel 一次");
});

test("二次展开已有 CSS 动画在播：不叠加 WAAPI；取消是无害 no-op", () => {
	const h = harness({ cssAnimationRunning: true });
	assert.equal(h.block.fallback, undefined);
	assert.doesNotThrow(() => h.cancel());
});

test("虚拟区行：不补高度动画（高度必须瞬时落定，不能逐帧扰动虚拟器实测）", () => {
	const h = harness({ virtual: true });
	assert.equal(h.block.fallback, undefined);
	assert.doesNotThrow(() => h.cancel());
});

test("reduced-motion：系统偏好或应用内 data-motion=reduced 都不补任何高度动画", () => {
	// 系统偏好
	assert.equal(harness({ reduced: true }).block.fallback, undefined);
	// 应用内设置（系统偏好未开，真实渲染行也绝不能补 WAAPI）
	assert.equal(harness({ reduced: false, appReduced: true }).block.fallback, undefined);
});

test("源码契约：TurnRow 决策接线、Tailwind token 动画与虚拟行瞬时规则", () => {
	// 先做一条运行时断言（同时让本块属于行为测试）：策略常数真的导出。
	const load = createTsSandbox();
	const runtime = load("src/renderer/src/components/session/turn/executionReveal.ts");
	assert.equal(runtime.EXECUTION_REVEAL_FIT_INSET_PX, 48);
	assert.equal(runtime.EXECUTION_REVEAL_HEIGHT_MS, 360);
	const turnRow = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
	const summary = readFileSync("src/renderer/src/components/session/turn/ProcessSummaryToggle.tsx", "utf8");
	const collapsible = readFileSync("src/renderer/src/components/ui-shadcn/collapsible.tsx", "utf8");
	const css = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	const stylesEntry = readFileSync("src/renderer/src/styles.css", "utf8");
	const tailwind = readFileSync("src/renderer/src/styles/tailwind.css", "utf8");

	// 外层折叠内容节点挂 ref；专用动画通过 CollapsibleContent 的 motionClassName 覆盖，避免默认/专用类同时存在。
	assert.match(turnRow, /<CollapsibleContent[\s\S]*?ref=\{executionDetailsRef\}[\s\S]*?motionClassName="motion-safe:data-\[state=open\]:animate-pideck-execution-expand motion-safe:data-\[state=closed\]:animate-pideck-execution-collapse"/);
	assert.match(collapsible, /motionClassName\?: string/);
	assert.match(collapsible, /motionClassName \?\? "motion-safe:data-\[state=open\]:animate-pideck-collapsible-down/);
	// 点开时记下 controller 是否真在跟底；用几何可容纳判定而不是魔法阈值；live 最新轮单独识别。
	assert.match(turnRow, /geometry\?\.isFollowing\?\.\(\) === true/);
	assert.match(turnRow, /const liveLatest = props\.isLatestRun === true && !hasFinalAnswer && Boolean\(props\.agentRunning \|\| props\.isStreaming\);/);
	assert.match(turnRow, /keepFollowing = shouldKeepFollowingOnExpand\(\{/);
	assert.match(turnRow, /blockHeightPx,\s*belowBlockPx,\s*clientHeightPx: scroller\.clientHeight,/);
	// 不保留跟底 → 解锁并停在原地，只补高度动画；不再逐帧 restoreAt 抢滚动。
	assert.match(turnRow, /if \(!keepFollowing\) geometry\.restoreAt\(scroller\.scrollTop\);\s*cancelExecutionRevealRef\.current\?\.\(\);\s*cancelExecutionRevealRef\.current = animateExecutionReveal\(\{ block \}\);/);
	// 不再有人工逐帧滚动循环（scroll 落点只由跟底引擎负责）。
	assert.doesNotMatch(turnRow.slice(turnRow.indexOf("const setExecutionOpen"), turnRow.indexOf("// 收集本轮所有 assistant 消息")), /requestAnimationFrame|scrollHeight - scroller\.clientHeight \+ EXECUTION/);
	// 收起路径取消在途 WAAPI。
	assert.match(turnRow, /if \(stepsVisible\) return;\s*pendingExecutionRevealRef\.current = null;\s*cancelExecutionRevealRef\.current\?\.\(\);/);
	// 摘要按钮不再抢先 restoreAt（会把「点开前是否跟底」冲掉），统一交给 TurnRow 决策。
	assert.doesNotMatch(summary, /restoreAt\(/);

	// 专用展开/收起 token 的时长与曲线必须写字面量（引用 @theme inline reference 不输出的 var 会让 animation 失效）。
	const expandToken = tailwind.match(/--animate-pideck-execution-expand:\s*([^;]+);/);
	assert.ok(expandToken, "必须定义外层执行过程展开动画 token");
	assert.match(expandToken[1], /^pideck-collapsible-down 360ms cubic-bezier\(0\.3, 0\.85, 0\.35, 1\)$/);
	assert.doesNotMatch(expandToken[1], /var\(/);
	const collapseToken = tailwind.match(/--animate-pideck-execution-collapse:\s*([^;]+);/);
	assert.ok(collapseToken, "必须定义外层执行过程收起动画 token");
	assert.match(collapseToken[1], /^pideck-collapsible-up 200ms cubic-bezier\(0\.4, 0, 0\.2, 1\) forwards$/);
	assert.doesNotMatch(collapseToken[1], /var\(/);
	// 不再引入未分层样式表（遵守 CSS 双轨层序）。
	assert.doesNotMatch(stylesEntry, /executionReveal\.css/);
	// 虚拟区行仍必须瞬时落定（高度逐帧变化会扰动虚拟器实测缓存）；!important 压过 utilities。
	const virtualRule = css.match(/\.message-list \[data-virtual-run-id\] \[data-slot="collapsible-content"\]\s*\{[^}]*\}/);
	assert.ok(virtualRule, "虚拟行折叠动画压制的规则不能被删");
	assert.match(virtualRule[0], /animation:\s*none\s*!important/);
});
