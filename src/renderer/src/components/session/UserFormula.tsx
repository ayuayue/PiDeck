import { useLayoutEffect, useRef } from "react";

/** Render only a complete formula. The source remains available during loading and on errors. */
export function UserFormula({ tex, display, raw }: { tex: string; display: boolean; raw: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		element.textContent = raw;
		let active = true;
		void Promise.all([import("katex"), import("katex/dist/katex.min.css")])
			.then(([{ default: katex }]) => {
				if (active) katex.render(tex, element, { displayMode: display, trust: false, throwOnError: true, maxSize: 20, maxExpand: 1000, strict: "ignore" });
			})
			.catch(() => {
				if (active) element.textContent = raw;
			});
		return () => {
			active = false;
		};
	}, [tex, display, raw]);
	return <span ref={ref} data-user-formula={display ? "display" : "inline"} className={display ? "block max-w-full overflow-x-auto whitespace-normal" : "whitespace-normal"} />;
}
