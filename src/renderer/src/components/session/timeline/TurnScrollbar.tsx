import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createOutlineItemIndex } from "./outlineRailActive";
import "./turnScrollbar.css";

/** 原生滚动范围只包含内存窗口。用完整目录定位，拖动期间只预览，松手才读盘。 */
export function TurnScrollbar({ items, activeId, label, onJump, onWheel }: { items: readonly { id: string }[]; activeId?: string; label: string; onJump: (id: string) => void; onWheel?: (delta: number) => void }) {
	const input = useRef<HTMLInputElement>(null);
	const positions = useMemo(() => createOutlineItemIndex(items), [items]);
	const [drag, setDrag] = useState<number>();
	const index = activeId ? positions.get(activeId) : undefined;
	const [last, setLast] = useState(index ?? items.length - 1);
	useLayoutEffect(() => {
		if (index !== undefined) setLast(index);
	}, [index]);
	useLayoutEffect(() => {
		const node = input.current;
		if (!node || !onWheel) return;
		const forward = (event: WheelEvent) => {
			event.preventDefault();
			onWheel(event.deltaY);
		};
		node.addEventListener("wheel", forward, { passive: false });
		return () => node.removeEventListener("wheel", forward);
	}, [onWheel]);
	const current = Math.min(items.length - 1, drag ?? index ?? last);
	const jump = (rank: number) => {
		const item = items[rank];
		if (item) onJump(item.id);
	};
	return (
		<input
			ref={input}
			type="range"
			className="turn-scrollbar"
			aria-label={label}
			aria-orientation="vertical"
			aria-valuetext={[current + 1, items.length].join(" / ")}
			min={1}
			max={items.length}
			value={current + 1}
			onPointerDown={(event) => {
				event.currentTarget.setPointerCapture(event.pointerId);
				setDrag(current);
			}}
			onChange={(event) => {
				const rank = event.currentTarget.valueAsNumber - 1;
				if (drag === undefined) jump(rank);
				else setDrag(rank);
			}}
			onPointerUp={(event) => {
				setDrag(undefined);
				jump(event.currentTarget.valueAsNumber - 1);
			}}
			onPointerCancel={() => setDrag(undefined)}
		/>
	);
}
