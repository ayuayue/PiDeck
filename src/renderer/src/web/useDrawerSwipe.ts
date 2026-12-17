import { useEffect, useRef, type RefObject } from "react";

/**
 * 窄屏项目抽屉跟手滑动。
 * 关闭时只从左缘 28px 起手右滑拉出；打开时在抽屉内左滑收回。
 * 纵向位移更大时放弃，避免抢走列表滚动。其它覆盖层打开时不抢手势。
 */
export function useDrawerSwipe(open: boolean, setOpen: (open: boolean) => void, isBlocked: () => boolean): RefObject<HTMLDivElement | null> {
	const shellRef = useRef<HTMLDivElement>(null);
	const openRef = useRef(open);
	openRef.current = open;
	const setOpenRef = useRef(setOpen);
	setOpenRef.current = setOpen;
	const blockedRef = useRef(isBlocked);
	blockedRef.current = isBlocked;

	useEffect(() => {
		const pane = shellRef.current?.querySelector<HTMLElement>(":scope > .chat-list-pane");
		pane?.style.removeProperty("--drawer-drag");
		pane?.classList.remove("is-dragging");
	}, [open]);

	useEffect(() => {
		const shell = shellRef.current;
		if (!shell) return;
		const pane = () => shell.querySelector<HTMLElement>(":scope > .chat-list-pane");
		let drag: { x: number; y: number; id: number; mode: "open" | "close"; locked: boolean; width: number; offset: number } | null = null;
		let suppressClick = false;
		const setDrag = (value: string | null) => {
			const el = pane();
			if (!el) return;
			if (value == null) {
				el.style.removeProperty("--drawer-drag");
				el.classList.remove("is-dragging");
				return;
			}
			el.style.setProperty("--drawer-drag", value);
			el.classList.add("is-dragging");
		};
		const onStart = (event: TouchEvent) => {
			if (!window.matchMedia("(max-width: 760px)").matches) return;
			if (blockedRef.current() && !openRef.current) return;
			const touch = event.changedTouches[0];
			if (!touch) return;
			const opened = openRef.current;
			if (!opened && touch.clientX > 28) return;
			if (opened && !pane()?.contains(event.target as Node)) return;
			drag = { x: touch.clientX, y: touch.clientY, id: touch.identifier, mode: opened ? "close" : "open", locked: false, width: window.innerWidth, offset: 0 };
		};
		const onMove = (event: TouchEvent) => {
			if (!drag) return;
			const touch = [...event.touches].find((item) => item.identifier === drag?.id);
			if (!touch || !drag) return;
			const dx = touch.clientX - drag.x;
			const dy = touch.clientY - drag.y;
			if (!drag.locked) {
				if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
				const horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
				const rightWay = drag.mode === "open" ? dx > 0 : dx < 0;
				if (!horizontal || !rightWay) {
					drag = null;
					return;
				}
				drag.locked = true;
			}
			if (event.cancelable) event.preventDefault();
			drag.offset = drag.mode === "open" ? Math.min(drag.width, Math.max(0, dx)) : Math.max(-drag.width, Math.min(0, dx));
			setDrag(drag.mode === "open" ? `calc(-100% + ${drag.offset}px)` : `${drag.offset}px`);
		};
		const onEnd = () => {
			if (!drag) return;
			const current = drag;
			drag = null;
			if (!current.locked) {
				setDrag(null);
				return;
			}
			suppressClick = true;
			const commit = Math.abs(current.offset) > current.width * 0.28;
			const nextOpen = current.mode === "open" ? commit : !commit;
			setOpenRef.current(nextOpen);
			if (nextOpen === openRef.current) setDrag(null);
		};
		const onClick = (event: MouseEvent) => {
			if (!suppressClick) return;
			suppressClick = false;
			event.preventDefault();
			event.stopPropagation();
		};
		shell.addEventListener("touchstart", onStart, { passive: true });
		shell.addEventListener("touchmove", onMove, { passive: false });
		shell.addEventListener("touchend", onEnd);
		shell.addEventListener("touchcancel", onEnd);
		shell.addEventListener("click", onClick, true);
		return () => {
			shell.removeEventListener("touchstart", onStart);
			shell.removeEventListener("touchmove", onMove);
			shell.removeEventListener("touchend", onEnd);
			shell.removeEventListener("touchcancel", onEnd);
			shell.removeEventListener("click", onClick, true);
			setDrag(null);
		};
	}, []);

	return shellRef;
}
