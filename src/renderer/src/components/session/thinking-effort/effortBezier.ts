/**
 * CSS 缓动曲线求值：给定进度返回曲线上的值。
 *
 * 点阵流光（effortField.ts）需要按 CSS 关键帧的缓动算每帧亮度，而 canvas 不吃 CSS 动画，
 * 所以这里把两条曲线按 CSS 规范展开成三次贝塞尔并求值。
 */

/** 三次贝塞尔在参数 t 处的 x / y 分量。 */
function bezier(p1: number, p2: number, t: number): number {
	return ((1 - 3 * p2 + 3 * p1) * t + (3 * p2 - 6 * p1)) * t * t + 3 * p1 * t;
}

function bezierSlope(p1: number, p2: number, t: number): number {
	return 3 * (1 - 3 * p2 + 3 * p1) * t * t + 2 * (3 * p2 - 6 * p1) * t + 3 * p1;
}

/** CSS `cubic-bezier(x1, y1, x2, y2)` 在横坐标 progress 处的纵坐标。 */
export function cubicBezierAt(x1: number, y1: number, x2: number, y2: number, progress: number): number {
	if (progress <= 0) return 0;
	if (progress >= 1) return 1;
	let t = progress;
	for (let i = 0; i < 8; i += 1) {
		const error = bezier(x1, x2, t) - progress;
		if (Math.abs(error) < 1e-6) return bezier(y1, y2, t);
		const slope = bezierSlope(x1, x2, t);
		if (Math.abs(slope) < 1e-6) break;
		t -= error / slope;
	}
	// 牛顿法跑飞或没收敛时退回二分：曲线单调，二分必然收敛。
	let low = 0;
	let high = 1;
	t = progress;
	for (let i = 0; i < 40; i += 1) {
		const x = bezier(x1, x2, t);
		if (Math.abs(x - progress) < 1e-6) break;
		if (x < progress) low = t;
		else high = t;
		t = (low + high) / 2;
	}
	return bezier(y1, y2, t);
}

/** CSS `ease`：cubic-bezier(0.25, 0.1, 0.25, 1)。 */
export function easeStandardAt(progress: number): number {
	return cubicBezierAt(0.25, 0.1, 0.25, 1, progress);
}

/** CSS `ease-in-out`：cubic-bezier(0.42, 0, 0.58, 1)。 */
export function easeInOutAt(progress: number): number {
	return cubicBezierAt(0.42, 0, 0.58, 1, progress);
}
