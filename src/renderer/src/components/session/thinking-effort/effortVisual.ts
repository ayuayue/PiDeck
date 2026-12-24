import type { CSSProperties } from "react";
import type { EffortTier } from "./effortLadder";

/**
 * 思考强度条的视觉词典：档位色板、填充/滑块/刻度的分级配色与动效时长。
 *
 * 色板全部由主题语义 token 派生（自动适配明暗与配色），色相取自思考身份色
 * `--color-thinking`；apex 档向 `--color-chip-skill` 偏一档紫，和点阵流光的
 * 浅色高光（apex-flash）拉开层次。这里只产出 CSS 值，不碰 DOM。
 */

export const EFFORT_GLIDE = "cubic-bezier(0.22, 0.61, 0.36, 1)";
/** 滑块 glide 移动 / 名称换字的过渡时长（与插件 move token 一致）。 */
export const EFFORT_MOVE_MS = 200;
export const EFFORT_FEEDBACK_MS = 120;
export const EFFORT_FADE_MS = 300;
/** 一次爆发特效播完的清理时间（clear token）。 */
export const EFFORT_CLEAR_MS = 1000;

/** 挂在滑条根节点的 CSS 变量：子层（凹槽、滑块、爆发层、canvas）统一读这四个色。 */
export const EFFORT_TONE_VARS = {
	"--effort-low": "color-mix(in oklch, var(--color-thinking) 62%, var(--color-bg-panel))",
	"--effort-high": "color-mix(in oklch, var(--color-thinking) 78%, var(--color-foreground))",
	"--effort-apex": "color-mix(in oklch, var(--color-thinking) 72%, var(--color-chip-skill))",
	"--effort-apex-flash": "color-mix(in srgb, var(--color-thinking) 52%, #ffffff)",
} as CSSProperties;

/** 填充段背景：rest 中性前景色，spark 冷起步，pulse 双色，surge 三色流动渐变。 */
export function effortFillBackground(tier: EffortTier): string {
	switch (tier) {
		case "spark":
			return `linear-gradient(90deg, color-mix(in srgb, var(--color-foreground) 18%, transparent), color-mix(in srgb, var(--effort-low) 34%, transparent))`;
		case "pulse":
			return `linear-gradient(90deg, color-mix(in srgb, var(--effort-low) 34%, transparent), color-mix(in srgb, var(--effort-high) 46%, transparent))`;
		case "surge":
			return `linear-gradient(110deg, color-mix(in srgb, var(--effort-high) 44%, transparent) 0%, color-mix(in srgb, var(--effort-apex) 62%, transparent) 50%, color-mix(in srgb, var(--effort-high) 44%, transparent) 100%)`;
		default:
			return "color-mix(in srgb, var(--color-foreground) 26%, transparent)";
	}
}

/** 胶囊滑块底色：常态纯白（明暗两种外观都成立），apex 档偏主题紫。 */
export function effortKnobBackground(tier: EffortTier): string {
	return tier === "apex" ? "color-mix(in srgb, var(--effort-apex) 22%, #ffffff)" : "#ffffff";
}

/** 滑块投影与描边：档位越高光晕越宽、色越亮。 */
export function effortKnobShadow(tier: EffortTier): string {
	switch (tier) {
		case "spark":
			return "0 1px 4px rgba(0, 0, 0, 0.26), 0 0 0 1px color-mix(in srgb, var(--effort-low) 36%, transparent)";
		case "pulse":
			return "0 1px 4px rgba(0, 0, 0, 0.28), 0 0 8px color-mix(in srgb, var(--effort-low) 48%, transparent), 0 0 0 1px color-mix(in srgb, var(--effort-high) 32%, transparent)";
		case "surge":
			return "0 1px 6px rgba(0, 0, 0, 0.3), 0 0 12px color-mix(in srgb, var(--effort-high) 64%, transparent), 0 0 0 1px color-mix(in srgb, var(--effort-apex) 45%, transparent)";
		case "apex":
			return "0 0 10px color-mix(in srgb, var(--effort-apex) 80%, transparent), 0 0 0 1px color-mix(in srgb, var(--effort-apex) 35%, transparent)";
		default:
			return "0 1px 3px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(0, 0, 0, 0.06)";
	}
}

/** 刻度点颜色：surge 档换成高亮档色，其余跟随前景中性色。 */
export function effortTickColor(tier: EffortTier): string {
	return tier === "surge" ? "color-mix(in srgb, var(--effort-high) 55%, transparent)" : "color-mix(in srgb, var(--color-foreground) 26%, transparent)";
}
