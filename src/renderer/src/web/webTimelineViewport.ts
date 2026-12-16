import { useEffect, type MutableRefObject } from "react";

/** Keep a timeline pinned while the visual viewport changes, without disturbing history reading. */
export function useWebTimelineViewport(timelineRef: MutableRefObject<HTMLDivElement | null>, stickToBottomRef: MutableRefObject<boolean>, programmaticScrollRef: MutableRefObject<boolean>): void {
	useEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;
		const repin = () => {
			const el = timelineRef.current;
			if (!el || !stickToBottomRef.current) return;
			programmaticScrollRef.current = true;
			el.scrollTo({ top: el.scrollHeight });
		};
		viewport.addEventListener("resize", repin);
		return () => viewport.removeEventListener("resize", repin);
	}, []);
}
