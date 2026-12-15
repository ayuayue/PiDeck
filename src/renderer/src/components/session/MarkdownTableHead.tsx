import { useContext, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { MessageScrollerGeometryContext } from "../agents/message-scroller-context";

/** Keep the real header in its table so column widths and horizontal scrolling stay aligned. */
export function MarkdownTableHead(props: ComponentPropsWithoutRef<"thead">) {
	const geometry = useContext(MessageScrollerGeometryContext);
	const ref = useRef<HTMLTableSectionElement>(null);
	useLayoutEffect(() => {
		const header = ref.current;
		const table = header?.closest("table");
		const viewport = geometry?.scrollRef.current;
		if (!header || !table || !viewport?.contains(table) || !geometry) return;
		let previous = 0;
		const measure = () => {
			const { top, height } = header.getBoundingClientRect();
			const bottom = table.getBoundingClientRect().bottom;
			const naturalTop = top - previous;
			const edge = viewport.getBoundingClientRect().top + viewport.clientTop;
			const next = Math.max(0, Math.min(edge - naturalTop, bottom - naturalTop - height));
			if (next === previous) return;
			previous = next;
			header.style.setProperty("--markdown-head-offset", next + "px");
		};
		const unsubscribe = geometry.subscribeGeometry(measure);
		const resize = new ResizeObserver(measure);
		resize.observe(table);
		resize.observe(header);
		measure();
		return () => {
			unsubscribe();
			resize.disconnect();
			header.style.removeProperty("--markdown-head-offset");
		};
	}, [geometry]);
	return <thead {...props} ref={ref} data-scroll-table-head="" />;
}
