import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 思考强度弹层契约：Popover 壳负责打开/关闭与「关闭时唯一提交」，
 * 视觉与滑条交互在 EffortSlider（真实的 DOM/交互契约见 effortSlider.test.mjs）。
 * 这里把 EffortSlider 换成桩，捕获传入的档位、标签与回调，验证壳的状态机。
 */
const passthrough = ({ children }) => children;

function createHarness() {
	const captured = { sliders: [], buttons: [], tooltipContents: [] };
	const effortSlider = (props) => {
		captured.sliders.push(props);
		return createElement(
			"div",
			{ "data-wheel-owned": "", "data-effort-tier": props.steps[props.index]?.id },
			createElement("div", { role: "slider", "aria-label": props.ariaLabel, "aria-valuenow": props.index, "aria-valuemin": 0, "aria-valuemax": Math.max(0, props.steps.length - 1) }),
			createElement("span", { "data-label": "" }, props.label),
			createElement("span", { "data-faster": "" }, props.fasterLabel),
			createElement("span", { "data-smarter": "" }, props.smarterLabel),
			props.trailing ? createElement("span", { "data-trailing": "" }, props.trailing) : null,
			...props.steps.map((step, index) => createElement("button", { key: step.id, type: "button", "data-tick-value": step.id, title: step.description, onClick: () => props.onIndexChange(index) }, step.name)),
		);
	};
	const button = ({ children, onClick, disabled, ...props }) => {
		captured.buttons.push({ ...props, onClick, disabled, children });
		return createElement("button", { ...props, onClick, disabled }, children);
	};
	// 模型按钮的气泡改用 shadcn Tooltip（Radix）：SSR 需要 TooltipProvider 祖先，真实应用由
	// main.tsx 全局挂载，这里壳透传；气泡文案由 TooltipContent 捕获（原生 title 已退役）。
	const tooltipContent = ({ children }) => {
		captured.tooltipContents.push(children);
		return null;
	};
	// Popover 壳：捕获 onOpenChange（提交时机就在这条回调上，必须可断言）。
	const popover = (props) => {
		captured.popover = props;
		return createElement("div", { "data-slot": "popover" }, props.children);
	};
	// 内容壳：捕获 className（弹层宽度策略决定 7 个档位标签能否装下），children 保留供 SSR 断言。
	const popoverContent = (props) => {
		captured.popoverContent = props;
		return createElement("div", { "data-slot": "popover-content" }, props.children);
	};
	const { ModelThinkingChip, ThinkingLevelDropdown } = loadTsCommonJs("src/renderer/src/components/session/ModelThinkingChip.tsx", {
		stubs: {
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/button": { Button: button },
			"../ui-shadcn/popover": { Popover: popover, PopoverTrigger: passthrough, PopoverContent: popoverContent },
			"../ui-shadcn/tooltip": { Tooltip: passthrough, TooltipTrigger: passthrough, TooltipContent: tooltipContent },
			"../../hooks/useShortcutBindings": { useShortcutBindings: () => ({ bindings: { cycleThinking: "Control+T" }, platform: "win32" }) },
			"./thinking-effort/EffortSlider": { EffortSlider: effortSlider },
		},
	});
	return { captured, ModelThinkingChip, ThinkingLevelDropdown };
}

const noop = () => {};
const BASE = { open: true, onOpenChange: noop, onPick: noop };

test("思考强度弹层直接呈现（Popover 壳 + EffortSlider），无单选菜单项/搜索框/确认按钮", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const html = renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "high" }));
	assert.match(html, /role="slider"/);
	assert.equal(captured.sliders.length, 1);
	const sliderProps = captured.sliders[0];
	assert.equal(Array.from(sliderProps.steps, (step) => step.id).join(","), "off,minimal,low,medium,high,xhigh,max");
	assert.equal(sliderProps.index, 4);
	assert.equal(sliderProps.label, "thinking.pickerIntensityLabel");
	assert.equal(sliderProps.fasterLabel, "thinking.effortFaster");
	assert.equal(sliderProps.smarterLabel, "thinking.effortSmarter");
	assert.equal(sliderProps.ariaLabel, "thinking.pickerIntensityAria");
	assert.equal(html.match(/data-tick-value="/g)?.length, 7);
	assert.ok(html.includes("thinking.levelLabel.high"));
	// 快捷键提示跟随生效绑定（hook 桩返回 Control+T），由滑条头行尾部透传
	assert.ok(html.includes("Ctrl+T"));
	assert.doesNotMatch(html, /role="menuitemradio"|common\.confirm|<input/);
});

test("弹层宽度按内容自适应且不写死 w-72（大字档下首尾标签不再挤出弹层）", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "high" }));
	// 弹层宽度跟随标签内容：固定 w-72 在 fontSize=large（标签 13px）下与标签行零余量
	assert.match(captured.popoverContent.className, /(?:^|\s)w-auto(?:\s|$)/);
	assert.doesNotMatch(captured.popoverContent.className, /(?:^|\s)w-72(?:\s|$)/);
});

test("档位按强度升序排列：认得的 id 填回原槽位，认不得的未来 id 留在原位", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const levels = [
		{ value: "high", label: "High" },
		{ value: "future-level", label: "Future effort" },
		{ value: "low", label: "Low" },
		{ value: "medium", label: "Medium" },
		{ value: "off", label: "Off" },
	];
	renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "high", levels }));
	const sliderProps = captured.sliders[0];
	assert.equal(Array.from(sliderProps.steps, (step) => step.id).join(","), "off,future-level,low,medium,high");
	assert.equal(sliderProps.index, 4);
});

test("仅展示当前模型档位，保留未知未来 id、标签与说明", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const levels = [
		{ value: "low", labelKey: "thinking.levelLabel.low" },
		{ value: "future-level", label: "Future effort", description: "Provider-defined effort" },
	];
	const html = renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "future-level", levels }));
	const steps = captured.sliders[0].steps;
	assert.equal(Array.from(steps, (step) => step.id).join(","), "low,future-level");
	assert.equal(captured.sliders[0].index, 1);
	assert.equal(steps[1].name, "Future effort");
	assert.equal(steps[1].description, "Provider-defined effort");
	assert.ok(html.includes("Future effort"));
	assert.ok(html.includes('title="Provider-defined effort"'));
	assert.ok(!Array.from(steps).some((step) => step.id === "off" || step.id === "max"));
});

test("当传入超出模型支持档位（如 max）时，滑条 clamp 到支持档位（如 high）而不泄露", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const levels = [{ value: "low" }, { value: "medium" }, { value: "high" }];
	const html = renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "max", levels }));
	assert.equal(captured.sliders[0].index, 2);
	assert.equal(Array.from(captured.sliders[0].steps, (step) => step.id).join(","), "low,medium,high");
	assert.ok(!html.includes('data-tick-value="max"'));
});

test("选择期间只预览：改档/确认都不提交，确认（Enter/空格）或关闭弹层才发一次 onPick", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const picked = [];
	const levels = [{ value: "low" }, { value: "medium" }, { value: "high" }];
	renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "low", levels, onPick: (value) => picked.push(value) }));
	// 拖拽/方向键（onIndexChange 逐档触发）：不得提交，也不得提前关闭
	captured.sliders[0].onIndexChange(1);
	captured.sliders[0].onIndexChange(2);
	assert.deepEqual(picked, []);
	// 点刻度：同样只改预览
	captured.sliders[0].onIndexChange(1);
	assert.deepEqual(picked, []);
	// Enter/空格 = 确认并关闭：提交当时预览的档位（一次）
	captured.sliders[0].onConfirm();
	assert.deepEqual(picked, ["medium"]);
	// 已应用后重复确认 / 关闭：跳过无意义 RPC
	captured.sliders[0].onConfirm();
	captured.popover.onOpenChange(false);
	assert.deepEqual(picked, ["medium"]);
});

test("打开弹层不提交；打开又原样关闭也不发 RPC", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const picked = [];
	const levels = [{ value: "low" }, { value: "medium" }, { value: "high" }];
	renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, current: "medium", levels, onPick: (value) => picked.push(value) }));
	captured.popover.onOpenChange(true);
	assert.deepEqual(picked, []);
	captured.popover.onOpenChange(false);
	assert.deepEqual(picked, []);
});

test("重新打开弹层时清掉上次未提交的预览（不把旧预览当新选择发回去）", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const picked = [];
	const levels = [{ value: "low" }, { value: "medium" }, { value: "high" }];
	renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, open: false, current: "low", levels, onPick: (value) => picked.push(value) }));
	// 上一次残留的预览（例如提交失败 / RPC 未落地）
	captured.sliders[0].onIndexChange(2);
	captured.popover.onOpenChange(true);
	captured.popover.onOpenChange(false);
	assert.deepEqual(picked, [], "重新打开后应回到已应用档位，关闭时无变化不发 RPC");
});

test("后端明确返回空档位时展示不可用提示，不渲染滑条与滚轮接管区", () => {
	const { captured, ThinkingLevelDropdown } = createHarness();
	const html = renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, levels: [] }));
	assert.ok(html.includes("app.thinkingPickerUnsupported"));
	assert.equal(captured.sliders.length, 0);
	assert.equal(html.match(/data-tick-value="/g)?.length, undefined);
	assert.doesNotMatch(html, /data-wheel-owned/);
});

test("启动中禁用触发器与滑条；运行中不额外禁用", () => {
	for (const disabled of [true, false]) {
		const { captured, ThinkingLevelDropdown } = createHarness();
		renderToStaticMarkup(createElement(ThinkingLevelDropdown, { ...BASE, disabled, levels: [{ value: "high" }] }));
		const trigger = captured.buttons.find((button) => !("data-tick-value" in button));
		assert.equal(trigger.disabled, disabled);
		assert.equal(captured.sliders[0].disabled, disabled);
	}
});

test("模型按钮独立打开现有模型选择器，并保留待生效标签与思考入口", () => {
	const { captured, ModelThinkingChip } = createHarness();
	let opened = 0;
	const html = renderToStaticMarkup(createElement(ModelThinkingChip, { modelLabel: "Current model", modelPendingTo: "Next model", modelPendingTitle: "Next turn", onPickModel: () => opened++, thinkingControl: createElement("div", { "data-testid": "thinking-control" }, "high") }));
	assert.ok(
		captured.buttons.some((button) => button.title === undefined),
		"悬停文案改走 Tooltip，不应再叠原生 title 气泡",
	);
	assert.ok(captured.tooltipContents.includes("Next turn"), "待生效标题应在悬停气泡文案里");
	assert.equal(opened, 0);
	assert.ok(html.includes("Current model → Next model"));
	assert.ok(html.includes('data-testid="thinking-control"'));
});

test("模型芯片行首显示厂商图标：按模型 id/显示名解析，认不出则不画", () => {
	const { ModelThinkingChip } = createHarness();
	const known = renderToStaticMarkup(createElement(ModelThinkingChip, { modelLabel: "DeepSeek V3", modelId: "deepseek-chat", modelName: "DeepSeek V3", onPickModel: noop, thinkingControl: null }));
	assert.ok(known.includes("<img"), "已知厂商应渲染彩色标");
	assert.ok(known.includes("mask-image"), "深色画布应带单色遮罩层");
	const unknown = renderToStaticMarkup(createElement(ModelThinkingChip, { modelLabel: "Mystery", modelId: "acme-9000", modelName: "Mystery", onPickModel: noop, thinkingControl: null }));
	assert.ok(!unknown.includes("<img"), "认不出厂商时不硬凑图标");
});
