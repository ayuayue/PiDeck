import type { CSSProperties } from "react";
import { EASE_OUT_CUBIC_CSS, EASE_OUT_QUINT_CSS } from "../../../lib/motionTokens";
import type { EffortTier } from "./effortLadder";

/**
 * 档位切换时的一次性爆发特效层：整条凹槽闪色（wash）、斜切光带扫过（beam）、
 * 滑块中心扩散圆环（halo）与 8 颗放射火花（spark），按档位逐级加料：
 * rest 内收环；spark 单光带 + 单环 + 4 火花；pulse 双环 + 6 火花；surge 双光带双环 + 8 火花；
 * apex 只放双环与 8 火花（配对点阵，不遮轨道）。所有层都由 CSS keyframes 播放，
 * 时长/延迟按档位写内联，一次爆发结束由父级在 CLEAR 后卸载本层。
 */

export interface EffortBurst {
	id: number;
	tier: EffortTier;
}

const SPARK_ANGLES = [-145, -108, -72, -35, 35, 72, 108, 145] as const;
const SPARKS = SPARK_ANGLES.map((deg, index) => {
	const rad = (deg * Math.PI) / 180;
	const dist = 24 + (index % 3) * 10;
	return { dx: Math.round(Math.cos(rad) * dist), dy: Math.round(Math.sin(rad) * dist) };
});

const SETTLE = EASE_OUT_QUINT_CSS;
const GLIDE = EASE_OUT_CUBIC_CSS;
const FLIGHT = "400ms";
const STEP = "500ms";
const FADE = "300ms";
const SWAP_GAP = "50ms";
const INSTANT = "80ms";

const mix = (token: string, pct: number) => `color-mix(in srgb, var(${token}) ${pct}%, transparent)`;
const over = (token: string, pct: number) => `color-mix(in srgb, var(${token}) ${pct}%, var(--color-bg-panel))`;
const beamGradient = (core: string) => `linear-gradient(90deg, transparent 0%, ${core} 50%, transparent 100%)`;

interface FxWash {
	background: string;
	className: string;
	duration: string;
	easing: string;
}

interface FxBeam {
	className: string;
	background: string;
	duration: string;
	easing: string;
	delay?: string;
	widthClass: string;
}

interface FxHalo {
	className: string;
	border: string;
	boxShadow?: string;
	duration: string;
	easing: string;
	delay?: string;
}

interface FxSparks {
	count: number;
	background: string;
	boxShadow?: string;
	duration: string;
	easing: string;
	delay?: string;
}

interface FxFrame {
	groove: boolean;
	wash?: FxWash;
	beams: FxBeam[];
	halos: FxHalo[];
	sparks?: FxSparks;
}

function frameFor(tier: EffortTier): FxFrame {
	switch (tier) {
		case "rest":
			return {
				groove: true,
				wash: { background: mix("--color-foreground", 18), className: "animate-thinking-fx-flash", duration: FADE, easing: "ease-out" },
				beams: [],
				halos: [{ className: "animate-thinking-fx-rest-in", border: `2px solid ${mix("--color-foreground", 68)}`, duration: FLIGHT, easing: SETTLE }],
			};
		case "spark":
			return {
				groove: true,
				beams: [{ className: "animate-thinking-fx-beam", background: beamGradient(over("--effort-low", 60)), duration: FLIGHT, easing: GLIDE, widthClass: "w-[58%]" }],
				halos: [{ className: "animate-thinking-fx-ring-sm", border: "2px solid var(--effort-low)", boxShadow: `0 0 10px ${mix("--effort-low", 55)}`, duration: STEP, easing: SETTLE }],
				sparks: { count: 4, background: "var(--effort-low)", duration: STEP, easing: SETTLE },
			};
		case "pulse":
			return {
				groove: true,
				wash: { background: `linear-gradient(90deg, ${mix("--effort-low", 36)}, ${mix("--effort-high", 48)})`, className: "animate-thinking-fx-flash", duration: STEP, easing: "ease-out" },
				beams: [{ className: "animate-thinking-fx-beam", background: beamGradient(over("--effort-high", 70)), duration: STEP, easing: GLIDE, widthClass: "w-[58%]" }],
				halos: [
					{ className: "animate-thinking-fx-ring-md", border: "2.5px solid var(--effort-high)", boxShadow: `0 0 12px ${mix("--effort-low", 65)}`, duration: STEP, easing: SETTLE },
					{ className: "animate-thinking-fx-ring-lg", border: "2px solid var(--effort-low)", duration: STEP, easing: SETTLE, delay: SWAP_GAP },
				],
				sparks: { count: 6, background: "var(--effort-high)", duration: STEP, easing: SETTLE, delay: INSTANT },
			};
		case "surge":
			return {
				groove: true,
				wash: { background: `linear-gradient(90deg, ${mix("--effort-low", 46)}, ${mix("--effort-apex-flash", 62)})`, className: "animate-thinking-fx-flash", duration: STEP, easing: "ease-out" },
				beams: [
					{ className: "animate-thinking-fx-beam", background: beamGradient(over("--effort-apex-flash", 85)), duration: STEP, easing: SETTLE, widthClass: "w-[58%]" },
					{ className: "animate-thinking-fx-beam", background: beamGradient(mix("--effort-apex", 78)), duration: STEP, easing: SETTLE, delay: SWAP_GAP, widthClass: "w-[44%]" },
				],
				halos: [
					{ className: "animate-thinking-fx-ring-lg", border: "2.5px solid var(--effort-apex-flash)", boxShadow: "0 0 16px var(--effort-apex)", duration: STEP, easing: SETTLE },
					{ className: "animate-thinking-fx-ring-lg", border: "2px solid var(--effort-apex)", duration: STEP, easing: SETTLE, delay: INSTANT },
				],
				sparks: { count: 8, background: "var(--effort-apex-flash)", boxShadow: "0 0 8px var(--effort-apex)", duration: STEP, easing: SETTLE },
			};
		case "apex":
			return {
				groove: false,
				beams: [],
				halos: [
					{ className: "animate-thinking-fx-ring-lg", border: "2.5px solid var(--effort-apex)", boxShadow: `0 0 18px ${mix("--effort-apex", 78)}, 0 0 6px var(--effort-apex-flash)`, duration: STEP, easing: SETTLE },
					{ className: "animate-thinking-fx-ring-lg", border: "2px solid var(--effort-apex-flash)", boxShadow: `0 0 12px ${mix("--effort-apex", 52)}`, duration: STEP, easing: SETTLE, delay: SWAP_GAP },
				],
				sparks: { count: 8, background: "var(--effort-apex-flash)", boxShadow: "0 0 9px var(--effort-apex)", duration: STEP, easing: SETTLE },
			};
	}
}

/** 爆发层根节点：`key` 随爆发序号变化，重复触发同一档位也会从头播放动画。 */
export function EffortTierFx({ burst, center }: { burst: EffortBurst | null; center: string }) {
	if (!burst) return null;
	const frame = frameFor(burst.tier);
	return (
		<div key={burst.id} aria-hidden="true" data-effort-fx={burst.tier} className="pointer-events-none absolute inset-0 overflow-visible" style={{ "--bx": center } as CSSProperties}>
			{frame.groove ? (
				<div className="pointer-events-none absolute inset-x-0 top-1/2 -mt-[13px] h-[26px] overflow-hidden rounded-[8px]">
					{frame.wash ? <div className={`absolute inset-0 ${frame.wash.className}`} style={{ background: frame.wash.background, animationDuration: frame.wash.duration, animationTimingFunction: frame.wash.easing, opacity: 0 }} /> : null}
					{frame.beams.map((beam, beamIndex) => (
						<div
							key={beamIndex}
							className={`absolute -left-[40%] -top-[15%] h-[130%] ${beam.widthClass} ${beam.className}`}
							style={{
								background: beam.background,
								animationDuration: beam.duration,
								animationTimingFunction: beam.easing,
								animationDelay: beam.delay,
								opacity: 0,
								transform: "translate3d(-25%, 0, 0) skewX(-18deg)",
							}}
						/>
					))}
				</div>
			) : null}
			{frame.halos.map((halo, haloIndex) => (
				<div
					key={haloIndex}
					className={`absolute left-[var(--bx)] top-1/2 -ml-[15px] -mt-[15px] size-[30px] rounded-full ${halo.className}`}
					style={{
						border: halo.border,
						boxShadow: halo.boxShadow,
						animationDuration: halo.duration,
						animationTimingFunction: halo.easing,
						animationDelay: halo.delay,
						opacity: 0,
						transform: "scale(0.35)",
					}}
				/>
			))}
			{frame.sparks
				? SPARKS.slice(0, frame.sparks.count).map((spark, sparkIndex) => (
						<span
							key={sparkIndex}
							className="absolute left-[var(--bx)] top-1/2 -ml-[2px] -mt-[2px] size-1 animate-thinking-fx-spark rounded-[1px]"
							style={
								{
									background: frame.sparks?.background,
									boxShadow: frame.sparks?.boxShadow,
									animationDuration: frame.sparks?.duration,
									animationTimingFunction: frame.sparks?.easing,
									animationDelay: frame.sparks?.delay,
									opacity: 0,
									transform: "translate3d(0, 0, 0) scale(0.3)",
									"--dx": `${spark.dx}px`,
									"--dy": `${spark.dy}px`,
								} as CSSProperties
							}
						/>
					))
				: null}
		</div>
	);
}
