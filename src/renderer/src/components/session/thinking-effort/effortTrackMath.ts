/**
 * 思考强度条的轨道几何：滑块尺寸、指针位移、阻尼吸附、落档判定。
 *
 * 移植自 dsh-claude-style（MIT）的 `features/effort/slider.ts`。
 * 全部是纯函数，脱离 DOM 也能测；单位一律是轨道自身的 CSS 像素。
 */

/** 滑块 16×30，凹槽 26 高：滑块上下各探出 2px。 */
export const EFFORT_KNOB_WIDTH = 16;
export const EFFORT_KNOB_HEIGHT = 30;
export const EFFORT_GROOVE_HEIGHT = 26;

/** 阻尼强度：0 是 1:1 跟手，0.8 时滑块在档位附近只以指针五分之一的速度挪动、段中追上指针。必须 < 1，否则位移不再单调。 */
export const EFFORT_DETENT = 0.8;

/** 按下后指针挪动超过这么多像素才算拖拽，避免点击带来的 1~2px 抖动把过渡关掉。 */
export const EFFORT_DRAG_THRESHOLD_PX = 3;

/** 滑块可移动的距离：轨道宽减去滑块自身宽。 */
export function effortSpan(trackWidth: number): number {
	return Math.max(0, trackWidth - EFFORT_KNOB_WIDTH);
}

/** 某一档的滑块位置（滑块左缘到轨道左缘的距离）；只有一档时停在最右端。 */
export function effortStopTravel(index: number, span: number, steps: number): number {
	if (steps < 2) return span;
	return (index / (steps - 1)) * span;
}

/** 指针在轨道内的横坐标 → 原始位移（未阻尼），按滑块中心对齐并夹在两端之内。 */
export function effortPointerTravel(offsetX: number, span: number): number {
	return Math.max(0, Math.min(span, offsetX - EFFORT_KNOB_WIDTH / 2));
}

/**
 * 阻尼传递：原始位移 → 滑块位移。在一段之内滑块靠近两端时滞后、段中追上指针
 * （`t - D·sin(2πt)/2π`），曲线固定每个档位与中点且单调，所以落档判定仍读原始位置。
 * 只用于指针拖拽路径；落档与外部赋值都直接把滑块放在档位上。
 */
export function dampEffortTravel(x: number, span: number, steps: number): number {
	if (steps < 2 || span === 0) return x;
	const seg = span / (steps - 1);
	const index = Math.floor(x / seg);
	if (index >= steps - 1) return x;
	const t = (x - index * seg) / seg;
	return (index + t - (EFFORT_DETENT * Math.sin(2 * Math.PI * t)) / (2 * Math.PI)) * seg;
}

/** 原始位移最近的档位下标。 */
export function nearestEffortStop(x: number, span: number, steps: number): number {
	if (steps <= 0) return -1;
	if (steps === 1) return 0;
	const ratio = span === 0 ? 0 : x / span;
	return Math.max(0, Math.min(steps - 1, Math.round(ratio * (steps - 1))));
}

/** 填充段长度：从轨道左端到滑块中心（右端被不透明的滑块盖住）。 */
export function effortFillWidth(travel: number): number {
	return travel + EFFORT_KNOB_WIDTH / 2;
}
