/**
 * 自定义标题栏最大/最小的缩放轨迹。只算矩形，不碰 Electron。
 *
 * 最大化窗口上 setBounds 会拆掉系统最大化态，下次还原掉回正常尺寸。
 * 调用方必须先看 canAnimateBounds：最大化/全屏只允许淡出，不能改几何。
 */

export type WindowRect = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export const WINDOW_CHROME_MOTION_MS = 200;
export const WINDOW_CHROME_MOTION_STEPS = 8;

/**
 * 原生 Wayland 不动画：客户端不能定位窗口，尺寸变更要等合成器异步确认。
 * minimize() 可能抢在「恢复原尺寸」生效之前，窗口就留在动画末帧的位置和最小尺寸（#765）。
 */
export function shouldAnimateWindowChrome(input: { e2e: boolean; platform: string; nativeWayland: boolean }): boolean {
	if (input.e2e || input.nativeWayland) return false;
	return input.platform === "win32" || input.platform === "linux";
}

/** 最大化或全屏时改 bounds 会丢掉系统态。 */
export function canAnimateBounds(state: { maximized: boolean; fullscreen: boolean }): boolean {
	return !state.maximized && !state.fullscreen;
}

export function easeOutCubic(t: number): number {
	const clamped = Math.min(1, Math.max(0, t));
	return 1 - (1 - clamped) ** 3;
}

export function lerpRect(from: WindowRect, to: WindowRect, t: number): WindowRect {
	const eased = easeOutCubic(t);
	return {
		x: Math.round(from.x + (to.x - from.x) * eased),
		y: Math.round(from.y + (to.y - from.y) * eased),
		width: Math.round(from.width + (to.width - from.width) * eased),
		height: Math.round(from.height + (to.height - from.height) * eased),
	};
}

/** 含终点、不含起点。最后一帧是目标矩形。 */
export function motionFrames(from: WindowRect, to: WindowRect, steps = WINDOW_CHROME_MOTION_STEPS): WindowRect[] {
	const frames: WindowRect[] = [];
	for (let i = 1; i <= steps; i++) frames.push(lerpRect(from, to, i / steps));
	return frames;
}

/** 缩向工作区底边中点，大约原尺寸的 18%。 */
export function minimizeTarget(from: WindowRect, workArea: WindowRect): WindowRect {
	const width = Math.max(120, Math.round(from.width * 0.18));
	const height = Math.max(72, Math.round(from.height * 0.18));
	return {
		x: workArea.x + Math.round((workArea.width - width) / 2),
		y: workArea.y + workArea.height - height - 12,
		width,
		height,
	};
}
