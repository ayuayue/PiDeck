import { useEffect, useRef, useState } from "react";
import { EFFORT_MOVE_MS } from "./effortVisual";

/**
 * 名称两层切换的状态机：旧名占布局、新名覆盖其上，用 progress 0→1 完成换字。
 *
 * 换档（点刻度 / 键盘 / 滚轮 / 关闭后外部同步）时先把 progress 归零并关掉过渡，
 * 下一帧再放到 1，让 CSS 过渡从 0 播到 1；播完后归一成静止态（两层都是新档）。
 * 拖拽期间由滑条直接用滑块位移算配对进度，不走这里的过渡（传 pressedRef 跳过）。
 */
export interface EffortSwapState {
	base: number;
	target: number;
	progress: number;
	dir: number;
	reset: boolean;
}

const NORMALISE_MS = EFFORT_MOVE_MS + 16;

export function useEffortNameSwap(index: number, pressedRef: { current: boolean }) {
	const [swap, setSwap] = useState<EffortSwapState>({ base: index, target: index, progress: 0, dir: 1, reset: true });
	const rafRef = useRef<number | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const previousRef = useRef(index);

	const clearPending = () => {
		if (rafRef.current !== null) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	};

	const normalise = (at: number) => {
		clearPending();
		// 静止态关掉过渡：换字播完后两层都是新名，不能再从 progress=1 倒放回 0（会闪一下淡出淡入）。
		setSwap({ base: at, target: at, progress: 0, dir: 1, reset: true });
	};

	const start = (from: number, to: number) => {
		clearPending();
		if (from === to) {
			normalise(to);
			return;
		}
		const dir = to > from ? 1 : -1;
		setSwap({ base: from, target: to, progress: 0, dir, reset: true });
		rafRef.current = requestAnimationFrame(() => {
			rafRef.current = null;
			setSwap({ base: from, target: to, progress: 1, dir, reset: false });
			timerRef.current = setTimeout(() => {
				timerRef.current = null;
				setSwap({ base: to, target: to, progress: 0, dir: 1, reset: true });
			}, NORMALISE_MS);
		});
	};

	useEffect(() => {
		const previous = previousRef.current;
		previousRef.current = index;
		// 拖拽中由滑条决定配对与落定后的过渡，这里不插手。
		if (previous === index || pressedRef.current) return;
		start(previous, index);
		// 只跟随下标变化；start 只依赖 refs 与 setState。
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [index]);

	useEffect(() => {
		return () => clearPending();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return { swap, start, normalise, clearPending };
}
