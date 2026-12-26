import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { accumulateWheelStep, type WheelStepState } from "../thinkingWheelStep";
import { effortNamePair, effortTier, type EffortTier } from "./effortLadder";
import { dampEffortTravel, effortFillWidth, effortPointerTravel, effortSpan, effortStopTravel, nearestEffortStop, EFFORT_DRAG_THRESHOLD_PX, EFFORT_KNOB_WIDTH } from "./effortTrackMath";
import { EFFORT_CLEAR_MS, EFFORT_FADE_MS, EFFORT_FEEDBACK_MS, EFFORT_GLIDE, EFFORT_MOVE_MS, EFFORT_TONE_VARS, effortFillBackground, effortKnobBackground, effortKnobShadow, effortTickColor } from "./effortVisual";
import { EffortMatrix } from "./EffortMatrix";
import { EffortTierFx, type EffortBurst } from "./EffortTierFx";
import { useEffortNameSwap } from "./useEffortNameSwap";

/**
 * 思考强度条（移植自 dsh-claude-style 的 effort slider）：
 * 26px 凹槽里一条 30px 命中区，16×30 胶囊滑块沿档位连续跟手 + 阻尼吸附，
 * 五级配色（rest / spark / pulse / surge / apex），最高档把填充与刻度换成 canvas 点阵流光；
 * 名称两层随滑块进度上下切换（旧名淡出上移、新名从另一侧滑入并去模糊），
 * 档位落定播放一次爆发特效。档位排序、几何、点阵场都在同目录纯函数里。
 */

export interface EffortSliderStep {
	id: string;
	/** 名称层与刻度按钮共用文案。 */
	name: string;
	description?: string;
}

export interface EffortSliderProps {
	steps: EffortSliderStep[];
	index: number;
	disabled?: boolean;
	label: string;
	fasterLabel: string;
	smarterLabel: string;
	ariaLabel: string;
	trailing?: ReactNode;
	onIndexChange: (index: number) => void;
	onConfirm: () => void;
}

const MOVE_MS = EFFORT_MOVE_MS;
const FEEDBACK_MS = EFFORT_FEEDBACK_MS;
const FADE_MS = EFFORT_FADE_MS;
const CLEAR_MS = EFFORT_CLEAR_MS;
const GLIDE = EFFORT_GLIDE;

export function EffortSlider(props: EffortSliderProps) {
	const { steps, disabled } = props;
	const count = steps.length;
	const max = Math.max(0, count - 1);
	const safeIndex = Math.max(0, Math.min(max, props.index));

	const rootRef = useRef<HTMLDivElement | null>(null);
	const trackRef = useRef<HTMLDivElement | null>(null);
	const wheelRef = useRef<HTMLDivElement | null>(null);
	const indexRef = useRef(safeIndex);
	indexRef.current = safeIndex;
	const propsRef = useRef(props);
	propsRef.current = props;

	const [reduced, setReduced] = useState(false);
	const reducedRef = useRef(false);
	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const query = window.matchMedia("(prefers-reduced-motion: reduce)");
		const sync = () => {
			reducedRef.current = query.matches;
			setReduced(query.matches);
		};
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, []);

	// 拖拽状态：refs 给事件与定时器读，state 只驱动渲染。
	const pressedRef = useRef(false);
	const draggingRef = useRef(false);
	const pointerIdRef = useRef<number | null>(null);
	const downXRef = useRef(0);
	const trackLeftRef = useRef(0);
	const trackSpanRef = useRef(0);
	const liveTravelRef = useRef(0);
	const liveIndexRef = useRef(safeIndex);
	const directionRef = useRef(0);
	const pressStartRef = useRef(safeIndex);
	const [pressed, setPressed] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [dragTravel, setDragTravel] = useState<number | null>(null);
	const [liveIndex, setLiveIndex] = useState(safeIndex);

	// 名称切换：base 是占布局的旧名，target 是覆盖其上的新名，progress 0→1 完成换字。
	// 换档过渡由状态机 hook 管；拖拽期间改用滑块位移实时配对（见下方 name 段）。
	const { swap, start: startSwap, normalise: normaliseSwap, clearPending: clearSwapPending } = useEffortNameSwap(safeIndex, pressedRef);

	// 爆发特效：每次落档一个新 id，重复同档也会重新挂载播放。
	const [burst, setBurst] = useState<EffortBurst | null>(null);
	const burstSeqRef = useRef(0);
	const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const playBurst = (tier: EffortTier) => {
		if (reducedRef.current) return;
		if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current);
		burstSeqRef.current += 1;
		setBurst({ id: burstSeqRef.current, tier });
		burstTimerRef.current = setTimeout(() => {
			burstTimerRef.current = null;
			setBurst(null);
		}, CLEAR_MS);
	};

	const applyIndex = (next: number, withBurst: boolean) => {
		const stepsNow = propsRef.current.steps;
		const limit = Math.max(0, stepsNow.length - 1);
		const clamped = Math.max(0, Math.min(limit, next));
		if (clamped === indexRef.current) return;
		indexRef.current = clamped;
		if (withBurst) playBurst(effortTier(stepsNow, clamped));
		propsRef.current.onIndexChange(clamped);
	};

	useEffect(() => {
		const node = wheelRef.current;
		if (!node) return;
		const wheelState: WheelStepState = { accumulated: 0, at: 0 };
		const onWheel = (event: WheelEvent) => {
			// ctrl/meta + 滚轮 = 系统缩放 / 触控板捏合：既不当成调档，也不吞默认动作。
			if (event.ctrlKey || event.metaKey) return;
			// 标记区无条件接管：不禁用默认动作就会漏给 document 级滚轮锁。
			event.preventDefault();
			const current = propsRef.current;
			if (current.disabled || current.steps.length <= 1) return;
			const result = accumulateWheelStep(wheelState, event.deltaY, event.timeStamp, event.deltaMode);
			wheelState.accumulated = result.next.accumulated;
			wheelState.at = result.next.at;
			if (result.step !== 0) applyIndex(indexRef.current + result.step, true);
		};
		node.addEventListener("wheel", onWheel, { passive: false });
		return () => node.removeEventListener("wheel", onWheel);
		// 监听只挂一次，状态一律经 refs 读最新值。
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		return () => {
			if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current);
		};
	}, []);

	const measureTrack = () => {
		const track = trackRef.current;
		if (!track) return { left: 0, span: 0 };
		const rect = track.getBoundingClientRect();
		trackLeftRef.current = rect.left;
		const span = effortSpan(rect.width);
		trackSpanRef.current = span;
		return { left: rect.left, span };
	};

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (disabled || count === 0 || event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const { left, span } = measureTrack();
		pointerIdRef.current = event.pointerId;
		try {
			event.currentTarget.setPointerCapture(event.pointerId);
		} catch {
			// 捕获失败时起止事件仍落在轨道自身，照常工作。
		}
		downXRef.current = event.clientX;
		pressedRef.current = true;
		draggingRef.current = false;
		pressStartRef.current = indexRef.current;
		clearSwapPending();
		const x = effortPointerTravel(event.clientX - left, span);
		const travel = dampEffortTravel(x, span, count);
		liveTravelRef.current = travel;
		const delta = travel - effortStopTravel(indexRef.current, span, count);
		directionRef.current = Math.abs(delta) < 0.5 ? 0 : Math.sign(delta);
		const nearest = nearestEffortStop(x, span, count);
		liveIndexRef.current = nearest;
		setPressed(true);
		setDragging(false);
		setDragTravel(travel);
		setLiveIndex(nearest);
		if (nearest !== indexRef.current) applyIndex(nearest, false);
	};

	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!pressedRef.current || event.pointerId !== pointerIdRef.current) return;
		if (!draggingRef.current && Math.abs(event.clientX - downXRef.current) >= EFFORT_DRAG_THRESHOLD_PX) {
			draggingRef.current = true;
			setDragging(true);
		}
		const span = trackSpanRef.current;
		const x = effortPointerTravel(event.clientX - trackLeftRef.current, span);
		const travel = dampEffortTravel(x, span, count);
		const delta = travel - liveTravelRef.current;
		if (Math.abs(delta) > 0.1) directionRef.current = Math.sign(delta);
		liveTravelRef.current = travel;
		const nearest = nearestEffortStop(x, span, count);
		liveIndexRef.current = nearest;
		setDragTravel(travel);
		if (nearest !== liveIndex) setLiveIndex(nearest);
		if (nearest !== indexRef.current) applyIndex(nearest, false);
	};

	const settle = () => {
		if (!pressedRef.current) return;
		pressedRef.current = false;
		draggingRef.current = false;
		const pointerId = pointerIdRef.current;
		pointerIdRef.current = null;
		const track = trackRef.current;
		if (pointerId !== null && track?.hasPointerCapture(pointerId)) {
			try {
				track.releasePointerCapture(pointerId);
			} catch {
				// 指针已失效时忽略
			}
		}
		const landed = liveIndexRef.current;
		const started = pressStartRef.current;
		setPressed(false);
		setDragging(false);
		setDragTravel(null);
		setLiveIndex(landed);
		if (landed !== indexRef.current) applyIndex(landed, false);
		if (landed !== started) {
			startSwap(started, landed);
			playBurst(effortTier(propsRef.current.steps, landed));
		} else {
			normaliseSwap(landed);
		}
	};

	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (disabled) return;
		const current = indexRef.current;
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			event.stopPropagation();
			propsRef.current.onConfirm();
			return;
		}
		let next = current;
		if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(0, current - 1);
		else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(count - 1, current + 1);
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = count - 1;
		else return;
		event.preventDefault();
		event.stopPropagation();
		applyIndex(next, true);
	};

	const atIndex = pressed ? liveIndex : safeIndex;
	const tier = count > 0 ? effortTier(steps, atIndex) : "rest";
	const apex = count > 1 && atIndex === count - 1;
	const ratio = (i: number) => (count > 1 ? i / (count - 1) : 1);
	const stopCss = (i: number) => `calc((100% - ${EFFORT_KNOB_WIDTH}px) * ${ratio(i)})`;
	const fillCss = (i: number) => `calc((100% - ${EFFORT_KNOB_WIDTH}px) * ${ratio(i)} + ${EFFORT_KNOB_WIDTH / 2}px)`;

	let base = swap.base;
	let target = swap.target;
	let progress = swap.progress;
	let direction = swap.dir;
	if (pressed) {
		if (dragging && dragTravel !== null) {
			const pair = effortNamePair(dragTravel, directionRef.current, trackSpanRef.current, max, atIndex);
			base = pair.base;
			target = pair.target;
			progress = pair.progress;
			direction = target >= base ? 1 : -1;
		} else {
			base = atIndex;
			target = atIndex;
			progress = 0;
			direction = 1;
		}
	}
	const baseText = steps[base]?.name ?? steps[atIndex]?.name ?? "";
	const targetText = steps[target]?.name ?? baseText;
	const nameTransition = dragging || (swap.reset && !pressed) ? "none" : `color ${FEEDBACK_MS}ms ease, opacity ${MOVE_MS}ms ${GLIDE}, transform ${MOVE_MS}ms ${GLIDE}, filter ${MOVE_MS}ms ${GLIDE}`;

	const knobLeft = dragTravel !== null ? `${dragTravel}px` : stopCss(safeIndex);
	const fillWidth = dragTravel !== null ? `${effortFillWidth(dragTravel)}px` : fillCss(safeIndex);
	const knobTransition = dragging ? `scale ${FEEDBACK_MS}ms ease, background-color ${FADE_MS}ms ease, box-shadow ${FADE_MS}ms ease` : `left ${MOVE_MS}ms ${GLIDE}, scale ${FEEDBACK_MS}ms ease, background-color ${FADE_MS}ms ease, box-shadow ${FADE_MS}ms ease`;
	const fillTransition = dragging ? "none" : `width ${MOVE_MS}ms ${GLIDE}, opacity ${MOVE_MS}ms ease`;
	const fillClass = !reduced && tier === "pulse" ? "animate-thinking-effort-pulse" : !reduced && tier === "surge" ? "animate-thinking-effort-surge" : "";

	return (
		<div ref={rootRef} data-effort-slider="" data-effort-tier={tier} data-dragging={dragging ? "" : undefined} data-apex={apex ? "" : undefined} data-reduced={reduced ? "" : undefined} className="flex min-w-0 select-none flex-col gap-[3px] px-[7px] pb-1 pt-[3px]" style={EFFORT_TONE_VARS}>
			<div ref={wheelRef} data-wheel-owned className="flex min-w-0 flex-col gap-2">
				{/* 头行：强度标签 + 两层名称（旧名占位/新名覆盖）+ 全局快捷键提示 */}
				<div className="relative flex min-w-0 items-baseline gap-1.5">
					<span className="shrink-0 text-caption text-muted-foreground">{props.label}</span>
					<span className="relative min-w-0">
						<span
							className="block truncate text-control font-semibold text-foreground"
							style={{
								opacity: 1 - progress,
								transform: `translateY(${-4 * direction * progress}px)`,
								filter: progress > 0 ? `blur(${2 * progress}px)` : undefined,
								transition: nameTransition,
							}}
						>
							{baseText}
						</span>
						<span
							aria-hidden="true"
							className="pointer-events-none absolute left-0 top-0 whitespace-nowrap text-control font-semibold text-foreground"
							style={{
								opacity: progress,
								transform: `translateY(${4 * direction * (1 - progress)}px)`,
								filter: 1 - progress > 0 ? `blur(${2 * (1 - progress)}px)` : undefined,
								transition: nameTransition,
							}}
						>
							{targetText}
						</span>
					</span>
					{props.trailing ? <span className="ml-auto shrink-0">{props.trailing}</span> : null}
				</div>
				{/* 两端轴名：更快 ← → 更强 */}
				<div className="flex items-center justify-between gap-2 text-micro text-text-tertiary">
					<span>{props.fasterLabel}</span>
					<span>{props.smarterLabel}</span>
				</div>
				<div
					ref={trackRef}
					role="slider"
					tabIndex={disabled ? -1 : 0}
					aria-label={props.ariaLabel}
					aria-valuemin={0}
					aria-valuemax={max}
					aria-valuenow={safeIndex}
					aria-valuetext={steps[safeIndex]?.name}
					aria-disabled={disabled || undefined}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={settle}
					onPointerCancel={settle}
					onKeyDown={onKeyDown}
					className={`relative mt-px h-[30px] touch-none select-none rounded-[10px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary ${disabled ? "cursor-default" : "cursor-pointer"}`}
				>
					{/* 凹槽：26px 高、圆角 8px，居中在 30px 命中区里 */}
					<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 -mt-[13px] h-[26px] rounded-[8px]" style={{ backgroundColor: "color-mix(in srgb, var(--color-foreground) 8%, transparent)" }} />
					{/* 填充段：从轨道左端到滑块中心，右端被不透明滑块吞掉（左侧保持凹槽圆角，右侧方切） */}
					<div
						aria-hidden="true"
						className={`pointer-events-none absolute left-0 top-1/2 -mt-[13px] h-[26px] rounded-l-[8px] ${fillClass}`}
						style={{ width: fillWidth, background: effortFillBackground(tier), backgroundSize: tier === "surge" ? "200% 100%" : undefined, opacity: apex ? 0 : 1, transition: fillTransition }}
					/>
					{/* 刻度点：每个档位一颗，填充与滑块自己吞掉已过/当前的点 */}
					<div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ opacity: apex ? 0 : 1, transition: `opacity ${MOVE_MS}ms ease` }}>
						{steps.map((step, i) => (
							<span key={step.id} data-effort-tick={step.id} className="absolute top-1/2 -mt-[2px] size-1 -translate-x-1/2 rounded-full" style={{ left: fillCss(i), backgroundColor: effortTickColor(tier) }} />
						))}
					</div>
					<EffortMatrix active={apex} reduced={reduced} />
					{/* 胶囊滑块：白底在明暗两种外观下都成立；拖拽时抬升 1.1 倍、位移不走过渡 */}
					<div aria-hidden="true" className="pointer-events-none absolute top-1/2 -mt-[15px] h-[30px] w-4 rounded-[5px]" style={{ left: knobLeft, scale: dragging ? 1.1 : 1, backgroundColor: effortKnobBackground(tier), boxShadow: effortKnobShadow(tier), transition: knobTransition }} />
					<EffortTierFx burst={burst} center={fillCss(safeIndex)} />
				</div>
				{/* 档位标签行：兼作点击入口，点击只改预览（与拖拽同一套 draft），关闭时统一提交。
				    px-2 把首尾标签退到端点刻度点之外，不压着卡片边框。 */}
				<div className="flex min-w-0 items-start justify-between gap-1 px-2">
					{steps.map((step, i) => (
						<button
							key={step.id}
							type="button"
							data-tick-value={step.id}
							/* 不用 truncate + leading-4：固定 16px 行盒比标签行高（16/18/19/20px 随界面字号档位）
							   还小，overflow:hidden 会切掉行盒顶部，字头看起来「被盖住」。行高跟随 text-micro。 */
							className={`h-auto min-w-0 whitespace-nowrap rounded-sm px-1 py-0 text-micro font-normal shadow-none transition-colors hover:bg-transparent ${i === safeIndex ? "font-semibold text-foreground" : "text-muted-foreground"}`}
							disabled={props.disabled}
							title={step.description}
							onClick={() => applyIndex(i, true)}
						>
							{step.name}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
