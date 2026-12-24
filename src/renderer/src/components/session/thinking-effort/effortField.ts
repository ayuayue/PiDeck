/**
 * 最高档点阵流光的「场」：按设备像素解出方块网格，以及三层效果（各自闪烁、光流、到达辉光）
 * 在某一时刻给每个方块的强度。渲染（EffortMatrix.tsx）只负责照着画。
 *
 * 移植自 dsh-claude-style（MIT）的 `features/effort/matrix-field.ts`；
 * 原本读 CSS 变量的周期与缓动改成了这里的数值常量，缓动由 effortBezier.ts 求值。
 */

import { easeInOutAt, easeStandardAt } from "./effortBezier";

/** 凹槽高度（CSS 像素）与方块行数。 */
export const BAND_H = 26;
export const FIELD_ROWS = 5;
/** 一次闪烁、一次光流、一段到达的时长（秒）。 */
export const FLASH_S = 1.45;
export const FLOW_S = 4;
export const SURFACE_S = 0.15;
/** 光流在轨道上的簇数，以及行 / 方块允许错开的相位（占 FLOW_S 的比例）。 */
const FLOW_CLUSTERS = 9;
const FLOW_ROW_SHIFT = 0.03;
const FLOW_JITTER = 0.05;
/** 闪烁峰值处浅色调的占比（62% → 40% 铺满网格），其余给深色调。 */
const PEAK_APEX_SHARE = 62;
const PEAK_SHARE_SPREAD = 22;
/** 到达辉光的峰值，刻意低于光流的色调，让眼睛跟着光流的方向走。 */
const GLOW_PEAK = 0.9;
/** 光流在其簇门限允许的强度里能到的峰值占比。 */
const FLOW_PEAK = 0.95;

/** 一个方块在整场播放期间不变的常量（全部是设备像素或秒）。 */
export interface FieldBlock {
	x: number;
	y: number;
	size: number;
	/** 闪烁峰值处浅色调的占比（网格内 62% 到 40%）。 */
	peak: number;
	/** 闪烁周期的偏移与长度（秒）。 */
	flashDelay: number;
	flashDur: number;
	/** 到达的偏移（秒）：到达辉光与它同步。 */
	entrance: number;
	/** 光流的相位偏移（秒）与这个方块承载的光量。 */
	flowOffset: number;
	flowStrength: number;
	/** 羽化：轨道裸端一侧的方块溶进轨道。 */
	fade: number;
}

export interface FieldGrid {
	widthDev: number;
	heightDev: number;
	dpr: number;
	blocks: FieldBlock[];
}

/** 颜色三通道（0–255）。 */
export type Channels = [number, number, number];

/**
 * 打散一个格子的相位。线性规则（如 `(7r + 13c) % 29`）会把相邻格子排成肉眼可读的斜纹，
 * 先把两个坐标各自雪崩一遍再取余，分布才散，且连续——同一轮里没有两个格子在同一瞬间翻转。
 */
export function cellUnit(r: number, c: number, seed: number): number {
	let h = Math.imul(r + 1, 0x9e3779b1) ^ Math.imul(c + 1, 0x85ebca6b) ^ Math.imul(seed + 1, 0x27d4eb2f);
	h = Math.imul(h ^ (h >>> 15), 0x2545f491);
	h ^= h >>> 13;
	return (h >>> 0) / 4294967296;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
	const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
}

/**
 * 一个方块承载的光量。只按列点亮会让整列同时亮、读成一条扫过的竖带；
 * 先用粗哈希把相邻格子聚成簇，再用稀疏门限只放一部分通过，光流才像散落的粒子。
 * 下限保证其余方块在光带经过时不会全黑。
 */
export function flowStrength(r: number, c: number, fx: number): number {
	const cluster = Math.min(FLOW_CLUSTERS - 1, Math.floor(fx * FLOW_CLUSTERS));
	const coarse = cellUnit(cluster, r, 6);
	const fine = cellUnit(r, c, 7);
	const gate = coarse * 0.4 + fine * 0.6;
	return 0.04 + smoothstep(0.46, 0.58, gate) * 0.92;
}

/** 场从左到右的遮罩：喷口一端实心，远端溶回裸轨道，整片读作一道渐变。 */
export function cellFade(fx: number): number {
	if (fx <= 0.05) return 0;
	if (fx >= 0.75) return 1;
	const t = (fx - 0.05) / 0.7;
	return t * t * (3 - 2 * t);
}

/**
 * 按整设备像素解出网格：分数间距会栅格化成忽宽忽窄的缝，居中的分数余量会让一侧的缝与另一侧不同。
 * 垂直余量放进上边距，方块在任何像素比下都是正方形且居中于凹槽。
 */
export function solveField(wDev: number, dpr: number): FieldGrid {
	const gap = Math.max(1, Math.round(1 * dpr));
	const margin = Math.max(1, Math.round(0.5 * dpr));
	const heightDev = Math.round(BAND_H * dpr);
	const size = Math.max(3, Math.floor((heightDev - 2 * margin - (FIELD_ROWS - 1) * gap) / FIELD_ROWS));
	const cols = Math.max(1, Math.floor((wDev + gap) / (size + gap)));
	const restX = wDev - (cols * size + (cols - 1) * gap);
	const restY = heightDev - (FIELD_ROWS * size + (FIELD_ROWS - 1) * gap);
	const left = Math.floor(restX / 2);
	const top = Math.floor(restY / 2);
	const blocks: FieldBlock[] = [];
	for (let r = 0; r < FIELD_ROWS; r += 1) {
		for (let c = 0; c < cols; c += 1) {
			const fx = cols > 1 ? c / (cols - 1) : 1;
			blocks.push({
				x: left + c * (size + gap),
				y: top + r * (size + gap),
				size,
				peak: (100 - (PEAK_APEX_SHARE - cellUnit(r, c, 1) * PEAK_SHARE_SPREAD)) / 100,
				flashDelay: cellUnit(r, c, 2) * FLASH_S * 0.95 + FLASH_S * 0.21,
				flashDur: FLASH_S * (0.92 + cellUnit(r, c, 3) * 0.16),
				entrance: (1 - fx) * FLASH_S * 0.31 + cellUnit(r, c, 4) * FLASH_S * 0.055,
				flowOffset: fx * FLOW_S + r * FLOW_S * FLOW_ROW_SHIFT + cellUnit(r, c, 5) * FLOW_S * FLOW_JITTER,
				flowStrength: flowStrength(r, c, fx),
				fade: cellFade(fx),
			});
		}
	}
	return { widthDev: wDev, heightDev, dpr, blocks };
}

/** 闪烁包络：方块先保持主色，在短窗口里跳到峰值，再用周期的剩余部分缓回。 */
export function flashEnvelope(p: number): number {
	if (p < 0.14) return 0;
	if (p < 0.2) return easeInOutAt((p - 0.14) / 0.06);
	if (p <= 0.34) return 1;
	if (p >= 1) return 0;
	return 1 - easeInOutAt((p - 0.34) / 0.66);
}

/** 到达进度：开始前小于 0，落地后为 1。 */
export function arrivalPhase(t: number, entrance: number): number {
	return (t - entrance) / SURFACE_S;
}

/** 方块沿到达的淡入。 */
export function arrivalRise(phase: number): number {
	if (phase <= 0) return 0;
	if (phase >= 1) return 1;
	return easeStandardAt(phase);
}

/** 到达辉光：越过峰值后随方块落地而熄灭。 */
export function arrivalGlow(phase: number): number {
	if (phase <= 0 || phase >= 1) return 0;
	if (phase < 0.3) return GLOW_PEAK * easeStandardAt(phase / 0.3);
	return GLOW_PEAK * (1 - easeStandardAt((phase - 0.3) / 0.7));
}

/** 光流包络：光带经过方块时的一次短促闪亮。 */
export function flowEnvelope(p: number, strength: number): number {
	const peak = strength * FLOW_PEAK;
	if (p < 0.03) return peak * (p / 0.03);
	if (p < 0.06) return peak * (1 - (p - 0.03) / 0.03);
	return 0;
}

/** 某一时刻一个方块的闪烁量：各有各的相位、峰值与周期长度，相邻方块不会齐闪。 */
export function flashAt(block: FieldBlock, t: number): number {
	let p = ((t - block.flashDelay) / block.flashDur) % 1;
	if (p < 0) p += 1;
	return block.peak * flashEnvelope(p);
}

/** 某一时刻一个方块承载的光流：相位偏移让光带从右向左走。 */
export function flowAt(block: FieldBlock, t: number): number {
	let p = ((t + block.flowOffset) / FLOW_S) % 1;
	if (p < 0) p += 1;
	return flowEnvelope(p, block.flowStrength);
}

/** 两层覆盖的合成占比：第二层只需盖住第一层没盖住的部分。 */
export function overlayShare(glow: number, flow: number): number {
	return glow + flow - glow * flow;
}
