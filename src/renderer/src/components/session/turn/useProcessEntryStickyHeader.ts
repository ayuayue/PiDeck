import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { TimelineViewportGeometryContext, usePauseTimelineFollow } from "../../agents/timeline-viewport-geometry";
import { useInsideProcessGroupBody } from "./processGroupScrollContext";
import { processEntryStartOffset, resolveProcessEntryStickyState, type ProcessEntryStickyState } from "./processEntryStickyPolicy";
export function usePauseProcessFollow() {
	const pause = usePauseTimelineFollow();
	return useCallback(() => pause(), [pause]);
}

/**
 * 思考标题随正文滚动。沿用原有长项几何判据，决定是否在正文末尾提供回到开头入口。
 * 组内以共享时间线视口为准，折叠或卸载时解除几何订阅。
 */
export function useProcessEntryStickyHeader(expanded: boolean) {
	const geometry = useContext(TimelineViewportGeometryContext);
	const insideProcessGroup = useInsideProcessGroupBody();
	const controls = insideProcessGroup ? geometry : null;
	const entryRef = useRef<HTMLElement | null>(null);
	const headerRef = useRef<HTMLDivElement | null>(null);
	const [state, setState] = useState<ProcessEntryStickyState>({ sticky: false, pinned: false });

	useLayoutEffect(() => {
		const measure = () => {
			const scroll = controls?.scrollRef.current;
			const entry = entryRef.current;
			const header = headerRef.current;
			let next: ProcessEntryStickyState = { sticky: false, pinned: false };
			if (expanded && scroll && entry && header && scroll.contains(entry)) {
				const bounds = entry.getBoundingClientRect();
				next = resolveProcessEntryStickyState({ expanded, viewportTop: scroll.getBoundingClientRect().top + scroll.clientTop, viewportHeight: scroll.clientHeight, entryTop: bounds.top, entryBottom: bounds.bottom, entryHeight: entry.offsetHeight, headerHeight: header.offsetHeight });
			}
			// 仅当长项资格或回到开头入口的可见性变化时更新。
			setState((previous) => (previous.sticky === next.sticky && previous.pinned === next.pinned ? previous : next));
		};
		measure();
		if (expanded && controls) return controls.subscribeGeometry(measure);
	}, [expanded, controls]);

	const returnToStart = useCallback(() => {
		const scroll = controls?.scrollRef.current;
		const entry = entryRef.current;
		if (!controls || !scroll || !entry || !scroll.contains(entry)) return;
		const offset = processEntryStartOffset({ entryTop: entry.getBoundingClientRect().top, viewportTop: scroll.getBoundingClientRect().top + scroll.clientTop, scrollTop: scroll.scrollTop });
		if (offset === null) return;
		// 复用跟底引擎：同时解锁锁底、取消在途动画，不让下一帧又把阅读者拽回底部。
		controls.restoreAt(offset);
		headerRef.current?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus({ preventScroll: true });
	}, [controls]);

	const prepareCollapse = useCallback(() => {
		const scroll = controls?.scrollRef.current;
		const entry = entryRef.current;
		if (expanded && scroll && entry && entry.getBoundingClientRect().top < scroll.getBoundingClientRect().top + scroll.clientTop) returnToStart();
	}, [expanded, controls, returnToStart]);

	const pauseFollowForGrowth = usePauseProcessFollow();

	/** 开合成员前的统一入口：变大才停跟底，标题已滚走则先回本项开头。 */
	const prepareToggle = useCallback(
		(expanding: boolean) => {
			if (expanding && insideProcessGroup) pauseFollowForGrowth();
			prepareCollapse();
		},
		[insideProcessGroup, pauseFollowForGrowth, prepareCollapse],
	);

	return { ...state, entryRef, headerRef, returnToStart, prepareCollapse, prepareToggle, insideProcessGroup };
}
