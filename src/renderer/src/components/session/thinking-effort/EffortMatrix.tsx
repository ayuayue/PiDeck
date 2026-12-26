import { useEffect, useRef } from "react";
import { arrivalGlow, arrivalPhase, arrivalRise, flashAt, flowAt, solveField, type Channels, type FieldGrid } from "./effortField";

/**
 * 最高档的点阵流光画布：五行方块各自按哈希错开的相位闪烁、一束光从右向左穿过
 * 哈希聚成的簇、到达时沿方块落地扫一遍辉光（field 数学全在 effortField.ts）。
 *
 * 只在最高档亮起且卡片打开时跑 rAF；页面隐藏时停帧、回到前台重新起算；
 * 减少动态（prefers-reduced-motion）时只画静帧。宽度变化时按新宽度重解网格。
 * 颜色从 root 上的 `--effort-apex` / `--effort-apex-flash` 经 CSS 引擎求出，
 * 再画进 1px 画布取 RGB 通道——canvas 自己解析不了 color-mix() 表达式。
 */

const DPR_LIMIT = 2;
const FALLBACK_APEX: Channels = [139, 122, 208];
const FALLBACK_FLASH: Channels = [217, 211, 255];

function resolveChannels(root: HTMLElement, token: string, fallback: Channels): Channels {
	const probe = document.createElement("span");
	probe.style.position = "absolute";
	probe.style.visibility = "hidden";
	probe.style.pointerEvents = "none";
	probe.style.color = `var(${token})`;
	root.appendChild(probe);
	const css = getComputedStyle(probe).color;
	probe.remove();
	const probeCanvas = document.createElement("canvas");
	probeCanvas.width = 1;
	probeCanvas.height = 1;
	const probeContext = probeCanvas.getContext("2d", { willReadFrequently: true });
	if (!probeContext) return fallback;
	probeContext.fillStyle = "rgba(0, 0, 0, 0)";
	probeContext.fillStyle = css;
	probeContext.fillRect(0, 0, 1, 1);
	const data = probeContext.getImageData(0, 0, 1, 1).data;
	if (data[3] === 0) return fallback;
	return [data[0], data[1], data[2]];
}

function buildPalette(apex: Channels, flash: Channels): string[] {
	const palette = new Array<string>(256);
	for (let i = 0; i <= 255; i += 1) {
		const share = i / 255;
		const r = Math.round(apex[0] + (flash[0] - apex[0]) * share);
		const g = Math.round(apex[1] + (flash[1] - apex[1]) * share);
		const b = Math.round(apex[2] + (flash[2] - apex[2]) * share);
		palette[i] = `rgb(${r} ${g} ${b})`;
	}
	return palette;
}

function paintBlock(context: CanvasRenderingContext2D, block: { x: number; y: number; size: number }, radius: number) {
	context.beginPath();
	context.roundRect(block.x, block.y, block.size, block.size, radius);
	context.fill();
}

function blockRadius(field: FieldGrid): number {
	const first = field.blocks[0];
	return first === undefined ? 0 : Math.min(Math.max(1, Math.round(field.dpr)), first.size / 2);
}

export function EffortMatrix({ active, reduced }: { active: boolean; reduced: boolean }) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);

	useEffect(() => {
		if (!active) return;
		const host = hostRef.current;
		const canvas = canvasRef.current;
		const root = host?.closest("[data-effort-slider]") as HTMLElement | null;
		const context = canvas?.getContext("2d");
		if (!host || !canvas || !root || !context) return;

		let grid: FieldGrid | null = null;
		let palette: string[] = [];
		let raf = 0;
		let enteredAt = 0;
		let disposed = false;

		const measure = () => {
			const width = host.clientWidth;
			if (width <= 0) {
				grid = null;
				return;
			}
			const dpr = Math.min(window.devicePixelRatio > 0 ? window.devicePixelRatio : 1, DPR_LIMIT);
			grid = solveField(Math.round(width * dpr), dpr);
			canvas.width = grid.widthDev;
			canvas.height = grid.heightDev;
			canvas.style.width = `${grid.widthDev / dpr}px`;
			canvas.style.height = `${grid.heightDev / dpr}px`;
		};

		const paletteStrings = () => {
			if (palette.length === 0) {
				palette = buildPalette(resolveChannels(root, "--effort-apex", FALLBACK_APEX), resolveChannels(root, "--effort-apex-flash", FALLBACK_FLASH));
			}
			return palette;
		};

		const draw = (seconds: number) => {
			if (!grid) return;
			const colors = paletteStrings();
			context.clearRect(0, 0, grid.widthDev, grid.heightDev);
			const radius = blockRadius(grid);
			if (radius === 0) return;
			let lastStyle = "";
			for (const block of grid.blocks) {
				const phase = arrivalPhase(seconds, block.entrance);
				const rise = arrivalRise(phase);
				if (rise === 0) continue;
				const flashShare = flashAt(block, seconds);
				const glow = arrivalGlow(phase);
				const flow = flowAt(block, seconds);
				const over = glow + flow - glow * flow;
				const mix = flashShare + over - flashShare * over;
				const style = colors[Math.round(mix * 255)] ?? colors[0];
				context.globalAlpha = block.fade * rise;
				if (style !== lastStyle) {
					context.fillStyle = style;
					lastStyle = style;
				}
				paintBlock(context, block, radius);
			}
			context.globalAlpha = 1;
		};

		const drawStill = () => {
			if (!grid) return;
			context.clearRect(0, 0, grid.widthDev, grid.heightDev);
			const radius = blockRadius(grid);
			if (radius === 0) return;
			context.fillStyle = paletteStrings()[0] ?? "rgb(139 122 208)";
			for (const block of grid.blocks) {
				if (block.fade === 0) continue;
				context.globalAlpha = block.fade;
				paintBlock(context, block, radius);
			}
			context.globalAlpha = 1;
		};

		const frame = (now: number) => {
			raf = 0;
			if (disposed || !grid || document.hidden) return;
			if (enteredAt === 0) enteredAt = now;
			draw((now - enteredAt) / 1000);
			raf = requestAnimationFrame(frame);
		};

		const start = () => {
			if (disposed || !grid) return;
			if (reduced) {
				drawStill();
				return;
			}
			if (raf === 0) raf = requestAnimationFrame(frame);
		};

		const rebuild = () => {
			measure();
			palette = [];
			enteredAt = 0;
			if (!grid) return;
			context.clearRect(0, 0, grid.widthDev, grid.heightDev);
			start();
		};

		rebuild();

		const observer =
			typeof ResizeObserver === "function"
				? new ResizeObserver(() => {
						if (document.hidden) return;
						if (raf !== 0) {
							cancelAnimationFrame(raf);
							raf = 0;
						}
						rebuild();
					})
				: null;
		observer?.observe(host);

		const onVisibility = () => {
			if (document.hidden) {
				if (raf !== 0) {
					cancelAnimationFrame(raf);
					raf = 0;
				}
				return;
			}
			enteredAt = 0;
			if (!reduced) start();
		};
		document.addEventListener("visibilitychange", onVisibility);

		return () => {
			disposed = true;
			if (raf !== 0) cancelAnimationFrame(raf);
			observer?.disconnect();
			document.removeEventListener("visibilitychange", onVisibility);
			canvas.width = 0;
			canvas.height = 0;
		};
	}, [active, reduced]);

	return (
		<div ref={hostRef} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 -mt-[13px] h-[26px] overflow-hidden rounded-[8px]" style={{ display: active ? "block" : "none" }}>
			<canvas ref={canvasRef} className="block size-full" />
		</div>
	);
}
