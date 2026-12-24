/**
 * 把最大/最小做成一段缩放，结束时仍交给系统 minimize/maximize。
 * 中途取消必须回到动画开始前的矩形和最小尺寸，否则正常尺寸会被中间帧写脏。
 */
import { screen, type BrowserWindow } from "electron";
import { isNativeWaylandBackend } from "../linuxDisplayBackend";
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "../windowState";
import { canAnimateBounds, minimizeTarget, motionFrames, shouldAnimateWindowChrome, WINDOW_CHROME_MOTION_MS, WINDOW_CHROME_MOTION_STEPS, type WindowRect } from "./windowChromeMotion";

const FRAME_MS = Math.round(WINDOW_CHROME_MOTION_MS / WINDOW_CHROME_MOTION_STEPS);
const SHRINK_MIN = { width: 120, height: 72 };

type MotionJob = {
	generation: number;
	timer?: NodeJS.Timeout;
	startedAt?: number;
	restore?: () => void;
};

const jobs = new WeakMap<BrowserWindow, MotionJob>();

function animateEnabled(): boolean {
	return shouldAnimateWindowChrome({ e2e: process.env.PIDECK_E2E === "1", platform: process.platform, nativeWayland: isNativeWaylandBackend() });
}

function safeOpacity(win: BrowserWindow, opacity: number): void {
	if (win.isDestroyed()) return;
	try {
		win.setOpacity(opacity);
	} catch {
		// 不支持窗口透明度的平台跳过，几何动画仍然有效。
	}
}

function applyBounds(win: BrowserWindow, rect: WindowRect): boolean {
	if (win.isDestroyed()) return false;
	try {
		win.setBounds(rect);
		return true;
	} catch {
		return false;
	}
}

function begin(win: BrowserWindow, restore?: () => void): number {
	const prev = jobs.get(win);
	if (prev?.timer) clearTimeout(prev.timer);
	try {
		prev?.restore?.();
	} catch {
		// 窗口可能已销毁。
	}
	const generation = (prev?.generation ?? 0) + 1;
	jobs.set(win, { generation, startedAt: Date.now(), restore });
	return generation;
}

function current(win: BrowserWindow, generation: number): MotionJob | null {
	if (win.isDestroyed()) return null;
	const job = jobs.get(win);
	return job?.generation === generation ? job : null;
}

function freezeRendererLayout(win: BrowserWindow): void {
	if (win.isDestroyed() || win.webContents.isDestroyed()) return;
	void win.webContents
		.executeJavaScript(`(() => {
		const shell = document.querySelector('.wechat-shell');
		if (!shell || shell.dataset.pideckChromeFrozen === '1') return;
		shell.dataset.pideckChromeFrozen = '1';
		shell.dataset.pideckChromeStyle = JSON.stringify({ width: shell.style.width, height: shell.style.height, minWidth: shell.style.minWidth, minHeight: shell.style.minHeight, flex: shell.style.flex, transform: shell.style.transform, transformOrigin: shell.style.transformOrigin, overflow: shell.style.overflow });
		const rect = shell.getBoundingClientRect();
		shell.dataset.pideckChromeWidth = String(rect.width); shell.dataset.pideckChromeHeight = String(rect.height);
		shell.style.width = rect.width + 'px'; shell.style.height = rect.height + 'px';
		shell.style.minWidth = rect.width + 'px'; shell.style.minHeight = rect.height + 'px';
		shell.style.flex = 'none'; shell.style.overflow = 'hidden'; shell.style.transformOrigin = 'top left';
		shell.__pideckMotionResize = () => { shell.style.transform = 'scale(' + (window.innerWidth / rect.width) + ',' + (window.innerHeight / rect.height) + ')'; };
		window.addEventListener('resize', shell.__pideckMotionResize); shell.__pideckMotionResize();
	})()`)
		.catch(() => undefined);
}

function unfreezeRendererLayout(win: BrowserWindow): void {
	if (win.isDestroyed() || win.webContents.isDestroyed()) return;
	void win.webContents
		.executeJavaScript(`(() => {
		const shell = document.querySelector('.wechat-shell');
		if (shell && shell.dataset.pideckChromeFrozen === '1') {
			if (shell.__pideckMotionResize) window.removeEventListener('resize', shell.__pideckMotionResize);
			delete shell.__pideckMotionResize;
			try { const s = JSON.parse(shell.dataset.pideckChromeStyle || '{}'); for (const k of ['width','height','minWidth','minHeight','flex','transform','transformOrigin','overflow']) shell.style[k] = s[k] || ''; } catch {}
			delete shell.dataset.pideckChromeFrozen; delete shell.dataset.pideckChromeStyle; delete shell.dataset.pideckChromeWidth; delete shell.dataset.pideckChromeHeight;
		}
		requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event('pideck-chrome-motion-end'))));
	})()`)
		.catch(() => undefined);
}

function runFrames(win: BrowserWindow, generation: number, frames: WindowRect[], onFrame: (rect: WindowRect, index: number) => void, onDone: () => void): void {
	const step = () => {
		const job = current(win, generation);
		if (!job) return;
		const elapsed = Date.now() - (job.startedAt ?? Date.now());
		const index = Math.min(frames.length, Math.max(0, Math.ceil((elapsed / WINDOW_CHROME_MOTION_MS) * frames.length)));
		const frame = frames[index - 1];
		if (!frame) {
			if (index >= frames.length) {
				job.restore = undefined;
				onDone();
				return;
			}
			job.timer = setTimeout(step, FRAME_MS);
			return;
		}
		if (!applyBounds(win, frame)) return;
		onFrame(frame, index - 1);
		job.startedAt ??= Date.now();
		if (index >= frames.length) {
			job.restore = undefined;
			onDone();
			return;
		}
		job.timer = setTimeout(step, FRAME_MS);
	};
	step();
}

function fadeOut(win: BrowserWindow, generation: number, onDone: () => void): void {
	const steps = 6;
	let index = 0;
	const step = () => {
		const job = current(win, generation);
		if (!job) return;
		index += 1;
		safeOpacity(win, 1 - index / steps);
		if (index >= steps) {
			job.restore = undefined;
			onDone();
			return;
		}
		job.timer = setTimeout(step, 24);
	};
	step();
}

export function animateWindowMinimize(win: BrowserWindow): void {
	if (win.isDestroyed() || win.isMinimized()) return;
	if (!animateEnabled()) {
		win.minimize();
		return;
	}
	const from = win.getBounds();
	const [minWidth, minHeight] = win.getMinimumSize();
	const restoreMinSize = () => {
		if (win.isDestroyed()) return;
		win.setMinimumSize(minWidth || MIN_WINDOW_WIDTH, minHeight || MIN_WINDOW_HEIGHT);
	};
	const restoreVisible = () => {
		restoreMinSize();
		safeOpacity(win, 1);
	};
	if (!canAnimateBounds({ maximized: win.isMaximized(), fullscreen: win.isFullScreen() })) {
		const generation = begin(win, restoreVisible);
		fadeOut(win, generation, () => {
			if (!current(win, generation)) return;
			restoreMinSize();
			win.minimize();
			setTimeout(() => {
				if (current(win, generation)) safeOpacity(win, 1);
			}, 60);
		});
		return;
	}
	const workArea = screen.getDisplayMatching(from).workArea;
	const generation = begin(win, () => {
		restoreVisible();
		unfreezeRendererLayout(win);
		if (!win.isDestroyed() && !win.isMinimized()) applyBounds(win, from);
	});
	freezeRendererLayout(win);
	win.setMinimumSize(SHRINK_MIN.width, SHRINK_MIN.height);
	const frames = motionFrames(from, minimizeTarget(from, workArea));
	runFrames(
		win,
		generation,
		frames,
		(_rect, index) => safeOpacity(win, 1 - ((index + 1) / frames.length) * 0.65),
		() => {
			if (!current(win, generation)) return;
			safeOpacity(win, 0);
			applyBounds(win, from);
			restoreMinSize();
			setTimeout(() => {
				if (!current(win, generation)) return;
				unfreezeRendererLayout(win);
				win.minimize();
				setTimeout(() => {
					if (current(win, generation)) safeOpacity(win, 1);
				}, 60);
			}, 32);
		},
	);
}

export function animateWindowMaximizeToggle(win: BrowserWindow, nextMaximized: boolean): void {
	if (win.isDestroyed()) return;
	if (win.isFullScreen() || !animateEnabled()) {
		if (nextMaximized) win.maximize();
		else win.unmaximize();
		return;
	}
	begin(win);
	safeOpacity(win, 1);
	if (nextMaximized) {
		const from = win.getBounds();
		const workArea = screen.getDisplayMatching(from).workArea;
		const generation = begin(win, () => {
			if (!win.isDestroyed() && !win.isMaximized()) applyBounds(win, from);
			unfreezeRendererLayout(win);
		});
		freezeRendererLayout(win);
		runFrames(
			win,
			generation,
			motionFrames(from, workArea),
			() => undefined,
			() => {
				if (!current(win, generation)) return;
				// 铺满帧不能留在系统里：先藏起来缩回原尺寸，maximize() 才把正确的还原尺寸记下来。
				// 等最大化事件再显示，避免中间那一帧原尺寸露出来。
				safeOpacity(win, 0);
				applyBounds(win, from);
				unfreezeRendererLayout(win);
				const show = () => safeOpacity(win, 1);
				win.once("maximize", show);
				win.maximize();
				setTimeout(show, 80);
			},
		);
		return;
	}
	const normal = win.getNormalBounds();
	const full = win.getBounds();
	const generation = begin(win, () => {
		if (!win.isDestroyed()) applyBounds(win, normal);
		unfreezeRendererLayout(win);
	});
	freezeRendererLayout(win);
	// 先退出系统最大化，再把几何钉回铺满帧，避免还原尺寸闪一帧。
	safeOpacity(win, 0);
	win.unmaximize();
	applyBounds(win, full);
	safeOpacity(win, 1);
	runFrames(
		win,
		generation,
		motionFrames(full, normal),
		() => undefined,
		() => {
			if (!current(win, generation)) return;
			applyBounds(win, normal);
			unfreezeRendererLayout(win);
		},
	);
}
