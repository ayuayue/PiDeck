import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 思考强度条（dsh-claude-style effort slider 移植）契约：
 * 纯函数层（强度阶梯 / 轨道几何 / 缓动 / 点阵场）逐值断言，
 * 渲染层走 SSR 断言 DOM 结构、档位分级、最高档点阵与爆发特效层。
 */
const ladder = loadTsCommonJs("src/renderer/src/components/session/thinking-effort/effortLadder.ts");
const track = loadTsCommonJs("src/renderer/src/components/session/thinking-effort/effortTrackMath.ts");
const bezier = loadTsCommonJs("src/renderer/src/components/session/thinking-effort/effortBezier.ts");
const field = loadTsCommonJs("src/renderer/src/components/session/thinking-effort/effortField.ts");
const { EffortSlider } = loadTsCommonJs("src/renderer/src/components/session/thinking-effort/EffortSlider.tsx");
const { EffortTierFx } = loadTsCommonJs("src/renderer/src/components/session/thinking-effort/EffortTierFx.tsx");

const FIVE_STEPS = [
	{ id: "off", name: "Off" },
	{ id: "low", name: "Low" },
	{ id: "medium", name: "Medium" },
	{ id: "high", name: "High" },
	{ id: "max", name: "Max" },
];
const SEVEN_STEPS = [
	{ id: "off", name: "Off" },
	{ id: "minimal", name: "Minimal" },
	{ id: "low", name: "Low" },
	{ id: "medium", name: "Medium" },
	{ id: "high", name: "High" },
	{ id: "xhigh", name: "XHigh" },
	{ id: "max", name: "Max" },
];

const noop = () => {};

function renderSlider(overrides = {}) {
	return renderToStaticMarkup(
		createElement(EffortSlider, {
			steps: FIVE_STEPS,
			index: 2,
			label: "思考强度",
			fasterLabel: "更快",
			smarterLabel: "更强",
			ariaLabel: "思考强度滑条",
			onIndexChange: noop,
			onConfirm: noop,
			...overrides,
		}),
	);
}

test("强度阶梯：认得的 id 按强度升序填回原槽位，认不得的未来 id 留在原位", () => {
	assert.equal(Array.from(ladder.orderEffortIds(["max", "high", "low", "xhigh", "medium", "off"])).join(","), "off,low,medium,high,xhigh,max");
	assert.equal(Array.from(ladder.orderEffortIds(["high", "future-level", "low"])).join(","), "low,future-level,high");
	assert.equal(Array.from(ladder.orderEffortIds(["minimal", "off", "none", "light"])).join(","), "off,none,minimal,light");
	assert.equal(ladder.isRankedEffort("high"), true);
	assert.equal(ladder.isRankedEffort("future-level"), false);
});

test("特效分级：rest→spark→pulse→surge→apex，多档最强档恒为 apex，off/none 保持 rest", () => {
	const steps = SEVEN_STEPS;
	const tiers = Array.from(steps, (_, index) => ladder.effortTier(steps, index));
	assert.equal(tiers.join(","), "rest,spark,spark,pulse,surge,surge,apex");
	// 单档不启用 apex（没有「最高档」的对比对象）
	assert.equal(ladder.effortTier([{ id: "high" }], 0), "surge");
	// 认得的最强档被单列 apex 时，其它档按自身强度分级
	assert.equal(ladder.effortTier([{ id: "low" }, { id: "max" }], 0), "spark");
	assert.equal(ladder.effortTier([{ id: "low" }, { id: "max" }], 1), "apex");
	// 未知 id 按所在位置的比例档位分级
	assert.equal(ladder.effortTier([{ id: "off" }, { id: "custom" }, { id: "max" }], 1), "pulse");
	// 越界回退 rest
	assert.equal(ladder.effortTier(steps, -1), "rest");
	assert.equal(ladder.effortTier(steps, 99), "rest");
});

test("配色位置：off/none 无强度（null），其余按档位比例递增", () => {
	assert.equal(ladder.effortTint(SEVEN_STEPS, 0), null);
	assert.equal(ladder.effortTint(FIVE_STEPS, 1), 0.25);
	assert.equal(ladder.effortTint(FIVE_STEPS, 2), 0.5);
	assert.equal(ladder.effortTint(FIVE_STEPS, 4), 1);
	assert.equal(ladder.effortTint([{ id: "high" }], 0), 1);
	assert.equal(ladder.effortTint(FIVE_STEPS, 99), null);
});

test("名称两层配对：向右拖旧名=当前档/新名=下一档，向左拖相反，段中进度半程", () => {
	const span = 200;
	const right = ladder.effortNamePair(150, 1, span, 2, 1);
	assert.equal(right.base, 1);
	assert.equal(right.target, 2);
	assert.ok(Math.abs(right.progress - 0.5) < 1e-9);
	const left = ladder.effortNamePair(150, -1, span, 2, 1);
	assert.equal(left.base, 2);
	assert.equal(left.target, 1);
	assert.ok(Math.abs(left.progress - 0.5) < 1e-9);
	const idle = ladder.effortNamePair(100, 0, span, 2, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(idle)), { base: 1, target: 1, progress: 0 });
	// 两端封顶：拖到底后不再配对下一档
	const capped = ladder.effortNamePair(span, 1, span, 2, 2);
	assert.equal(capped.base, 2);
	assert.equal(capped.target, 2);
	assert.equal(capped.progress, 0);
	// 单档：恒为 0
	const single = ladder.effortNamePair(10, 1, span, 0, 0);
	assert.equal(single.base, 0);
	assert.equal(single.target, 0);
});

test("轨道几何：滑块可移动距离、档位位置、指针对齐与落档边界", () => {
	assert.equal(track.EFFORT_KNOB_WIDTH, 16);
	assert.equal(track.EFFORT_KNOB_HEIGHT, 30);
	assert.equal(track.EFFORT_GROOVE_HEIGHT, 26);
	assert.equal(track.EFFORT_DRAG_THRESHOLD_PX, 3);
	assert.equal(track.effortSpan(216), 200);
	assert.equal(track.effortSpan(8), 0);
	assert.equal(track.effortStopTravel(0, 200, 5), 0);
	assert.equal(track.effortStopTravel(2, 200, 5), 100);
	assert.equal(track.effortStopTravel(4, 200, 5), 200);
	// 只有一档时停在最右端
	assert.equal(track.effortStopTravel(0, 200, 1), 200);
	assert.equal(track.effortPointerTravel(-40, 200), 0);
	assert.equal(track.effortPointerTravel(8, 200), 0);
	assert.equal(track.effortPointerTravel(16, 200), 8);
	assert.equal(track.effortPointerTravel(999, 200), 200);
	assert.equal(track.effortFillWidth(0), 8);
	assert.equal(track.effortFillWidth(200), 208);
	// 原始位移最近的档位下标
	assert.equal(track.nearestEffortStop(0, 200, 5), 0);
	assert.equal(track.nearestEffortStop(24, 200, 5), 0);
	assert.equal(track.nearestEffortStop(25, 200, 5), 1);
	assert.equal(track.nearestEffortStop(100, 200, 5), 2);
	assert.equal(track.nearestEffortStop(199, 200, 5), 4);
	assert.equal(track.nearestEffortStop(10, 200, 1), 0);
	assert.equal(track.nearestEffortStop(10, 200, 0), -1);
});

test("阻尼吸附：每个档位与段中不变，靠近档位滞后、段中追上，整段单调", () => {
	const span = 200;
	const steps = 5;
	const seg = span / (steps - 1);
	// 档位处严格落在档位上（落档判定读原始位置，滑块也得对齐）
	for (const index of [0, 1, 2, 3, 4]) {
		const stop = index * seg;
		assert.ok(Math.abs(track.dampEffortTravel(stop, span, steps) - stop) < 1e-9, `stop ${index} 应固定在档位`);
	}
	// 段中（t=0.5）：sin(π)=0，阻尼项归零，滑块正好追到指针
	assert.ok(Math.abs(track.dampEffortTravel(seg * 1.5, span, steps) - seg * 1.5) < 1e-9);
	// 段首四分之一：滞后于指针（sin(π/2)>0 → 位移更小）
	const quarter = track.dampEffortTravel(seg * 0.25, span, steps);
	assert.ok(quarter < seg * 0.25);
	assert.ok(quarter > 0);
	// 整段单调不回头
	let previous = -1;
	for (let x = 0; x <= span; x += 0.5) {
		const y = track.dampEffortTravel(x, span, steps);
		assert.ok(y >= previous - 1e-9, `x=${x} 处阻尼位移回退`);
		assert.ok(y >= 0 && y <= span + 1e-9);
		previous = y;
	}
	// 单档 / 零宽：原样返回
	assert.equal(track.dampEffortTravel(42, 200, 1), 42);
	assert.equal(track.dampEffortTravel(0, 0, 5), 0);
});

test("缓动与点阵场：贝塞尔端点/中点、网格像素对齐、三层包络有界且单调段正确", () => {
	assert.equal(bezier.cubicBezierAt(0.25, 0.1, 0.25, 1, 0), 0);
	assert.equal(bezier.cubicBezierAt(0.25, 0.1, 0.25, 1, 1), 1);
	assert.equal(bezier.easeStandardAt(0), 0);
	assert.equal(bezier.easeStandardAt(1), 1);
	assert.ok(bezier.easeStandardAt(0.5) > 0.5, "CSS ease 前段更快（y(0.5) > 0.5）");
	assert.ok(Math.abs(bezier.easeInOutAt(0.5) - 0.5) < 1e-6);
	// 两条曲线都在 0→1 上单调递增
	let lastStandard = -1;
	let lastInOut = -1;
	for (let progress = 0; progress <= 1; progress += 0.05) {
		const standard = bezier.easeStandardAt(progress);
		const inOut = bezier.easeInOutAt(progress);
		assert.ok(standard >= lastStandard - 1e-9 && inOut >= lastInOut - 1e-9);
		lastStandard = standard;
		lastInOut = inOut;
	}

	const grid = field.solveField(210, 1);
	assert.equal(grid.widthDev, 210);
	assert.equal(grid.heightDev, 26);
	assert.equal(grid.blocks.length % field.FIELD_ROWS, 0);
	const columns = grid.blocks.length / field.FIELD_ROWS;
	assert.ok(columns > 1);
	const size = grid.blocks[0].size;
	assert.ok(size >= 3);
	for (const block of grid.blocks) {
		assert.equal(block.size, size);
		assert.ok(block.x >= 0 && block.x + block.size <= 210);
		assert.ok(block.y >= 0 && block.y + block.size <= 26);
	}
	// DPR=2：网格仍按整数设备像素解，方块是 2 倍设备像素
	const retina = field.solveField(420, 2);
	assert.equal(retina.heightDev, 52);
	assert.equal(retina.blocks[0].size, 8);
	assert.ok(retina.blocks.length > 1);

	assert.equal(field.cellFade(0), 0);
	assert.equal(field.cellFade(1), 1);
	assert.ok(field.cellFade(0.4) > 0 && field.cellFade(0.4) < 1);
	assert.equal(field.arrivalRise(0), 0);
	assert.equal(field.arrivalRise(1), 1);
	assert.ok(field.arrivalRise(0.4) > 0 && field.arrivalRise(0.4) < 1);
	assert.equal(field.arrivalGlow(0), 0);
	assert.equal(field.arrivalGlow(1), 0);
	assert.ok(field.arrivalGlow(0.3) > 0.85);
	assert.equal(field.flashEnvelope(0), 0);
	assert.equal(field.flashEnvelope(0.2), 1);
	assert.equal(field.flashEnvelope(1), 0);
	assert.equal(field.flowEnvelope(0.03, 0.5), 0.5 * 0.95);
	assert.equal(field.flowEnvelope(0.06, 0.5), 0);
	assert.ok(Math.abs(field.overlayShare(0.5, 0.5) - 0.75) < 1e-9);
	for (const block of grid.blocks.slice(0, 25)) {
		const flash = field.flashAt(block, 0.7);
		const flow = field.flowAt(block, 0.7);
		assert.ok(flash >= 0 && flash <= 1);
		assert.ok(flow >= 0 && flow <= 1);
	}
});

test("滑条 DOM 契约：role=slider、aria 区间/当前档、每档刻度点、名称层、两端轴名、滚轮接管区", () => {
	const html = renderSlider();
	assert.match(html, /role="slider"/);
	assert.ok(html.includes('aria-label="思考强度滑条"'));
	assert.ok(html.includes('aria-valuemin="0"'));
	assert.ok(html.includes('aria-valuemax="4"'));
	assert.ok(html.includes('aria-valuenow="2"'));
	assert.ok(html.includes('aria-valuetext="Medium"'));
	assert.ok(html.includes('data-effort-tier="pulse"'));
	assert.ok(!html.includes("data-apex"));
	assert.ok(html.includes("思考强度"));
	assert.ok(html.includes("更快"));
	assert.ok(html.includes("更强"));
	// 每档一颗刻度点
	assert.equal(html.match(/data-effort-tick="/g)?.length, FIVE_STEPS.length);
	// 滚轮接管区同时包住滑条与刻度标签行
	const wheelAt = html.indexOf("data-wheel-owned");
	const sliderAt = html.indexOf('role="slider"');
	assert.ok(wheelAt >= 0 && sliderAt > wheelAt, "滑条必须位于 data-wheel-owned 容器内");
	const tail = html.slice(wheelAt);
	assert.equal(tail.match(/data-tick-value="/g)?.length, FIVE_STEPS.length);
	assert.match(html, /justify-between gap-1 px-2/);
	// 刻度标签不截断、不写死行高（行高跟随 text-micro）
	const buttons = html.match(/<button[^>]*data-tick-value="[^"]+"[^>]*>/g) ?? [];
	assert.equal(buttons.length, FIVE_STEPS.length);
	for (const button of buttons) {
		assert.match(button, /whitespace-nowrap/);
		assert.doesNotMatch(button, /truncate/);
		assert.doesNotMatch(button, /leading-\d/);
	}
	// 当前档位标签高亮加粗
	assert.ok(buttons[2].includes("font-semibold"));
	assert.ok(!buttons[1].includes("font-semibold"));
	// 非最高档：点阵画布存在但隐藏
	assert.ok(html.includes("<canvas"));
	assert.ok(html.includes("display:none"));
});

test("五级分级：off=rest / low=spark / medium=pulse / high=surge / max=apex", () => {
	const tiers = FIVE_STEPS.map((_, index) => {
		const html = renderSlider({ index });
		return html.match(/data-effort-tier="([a-z]+)"/)?.[1];
	});
	assert.equal(tiers.join(","), "rest,spark,pulse,surge,apex");
});

test("最高档：点阵画布启用、填充与刻度隐去、名称两层并存", () => {
	const html = renderSlider({ index: 4 });
	assert.ok(html.includes('data-effort-tier="apex"'));
	assert.ok(html.includes("data-apex"));
	assert.ok(html.includes("display:block"));
	// 名称层两层（旧名占位 + 新名覆盖）都是当前档文字，加上刻度按钮共 3 处
	assert.equal(html.match(/>Max</g)?.length, 3);
	assert.equal(html.match(/text-control font-semibold text-foreground/g)?.length, 2);
	// 填充段在 apex 档透明（点阵接管凹槽）
	assert.match(html, /opacity:0/);
});

test("单档模型：不启用点阵/apex，滑块与刻度停在唯一档位", () => {
	const html = renderSlider({ steps: [{ id: "high", name: "High" }], index: 0 });
	assert.ok(!html.includes("data-apex"));
	assert.ok(!html.includes('data-effort-tier="apex"'));
	assert.ok(html.includes('aria-valuemax="0"'));
	assert.ok(html.includes("display:none"));
	assert.equal(html.match(/data-effort-tick="/g)?.length, 1);
});

test("禁用态：滑条 aria-disabled + 不可聚焦，刻度按钮全部 disabled", () => {
	const html = renderSlider({ disabled: true });
	assert.ok(html.includes('aria-disabled="true"'));
	assert.ok(html.includes('tabindex="-1"'));
	const buttons = html.match(/<button[^>]*data-tick-value="[^"]+"[^>]*>/g) ?? [];
	assert.equal(buttons.length, FIVE_STEPS.length);
	for (const button of buttons) assert.ok(button.includes("disabled"));
});

test("爆发特效层：档位越高元素越多，apex 不画光带/闪槽", () => {
	const renderFx = (tier) => renderToStaticMarkup(createElement(EffortTierFx, { burst: { id: 1, tier }, center: "calc((100% - 16px) * 0.5 + 8px)" }));
	assert.equal(renderToStaticMarkup(createElement(EffortTierFx, { burst: null, center: "0px" })), "");
	const rest = renderFx("rest");
	assert.ok(rest.includes('data-effort-fx="rest"'));
	assert.ok(rest.includes("animate-thinking-fx-rest-in"));
	assert.ok(rest.includes("animate-thinking-fx-flash"));
	assert.ok(!rest.includes("animate-thinking-fx-spark"));
	const spark = renderFx("spark");
	assert.equal(spark.match(/animate-thinking-fx-spark/g)?.length, 4);
	assert.equal(spark.match(/animate-thinking-fx-beam/g)?.length, 1);
	assert.equal(spark.match(/animate-thinking-fx-ring-sm/g)?.length, 1);
	const pulse = renderFx("pulse");
	assert.equal(pulse.match(/animate-thinking-fx-spark/g)?.length, 6);
	assert.equal(pulse.match(/animate-thinking-fx-ring-md/g)?.length, 1);
	assert.equal(pulse.match(/animate-thinking-fx-ring-lg/g)?.length, 1);
	const surge = renderFx("surge");
	assert.equal(surge.match(/animate-thinking-fx-spark/g)?.length, 8);
	assert.equal(surge.match(/animate-thinking-fx-beam/g)?.length, 2);
	assert.equal(surge.match(/animate-thinking-fx-flash/g)?.length, 1);
	const apex = renderFx("apex");
	assert.equal(apex.match(/animate-thinking-fx-spark/g)?.length, 8);
	assert.equal(apex.match(/animate-thinking-fx-ring-lg/g)?.length, 2);
	assert.ok(!apex.includes("animate-thinking-fx-beam"));
	assert.ok(!apex.includes("animate-thinking-fx-flash"));
	// 火花沿 8 个方向散开，中心由 --bx 变量定位
	assert.ok(surge.includes("--bx:"));
	assert.equal(surge.match(/--dx:/g)?.length, 8);
	assert.equal(surge.match(/--dy:/g)?.length, 8);
});
