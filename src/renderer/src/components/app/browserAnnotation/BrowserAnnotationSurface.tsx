import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { BrowserAnnotationOverlay } from "./BrowserAnnotationOverlay";
import type { UseBrowserAnnotationsReturn } from "./useBrowserAnnotations";

type OverlayBox = { left: number; top: number; width: number; height: number };

/** 批注表面：测量 webview 的真实盒子，把宿主覆盖层精确贴在页面视口上（无底部托盘、无顶部常驻提示条）。 */
export function BrowserAnnotationSurface(props: { annotation: UseBrowserAnnotationsReturn; webviewRef: MutableRefObject<WebviewElement | null>; layoutKey: string }) {
	const { annotation, webviewRef, layoutKey } = props;
	const surfaceRef = useRef<HTMLDivElement | null>(null);
	const [box, setBox] = useState<OverlayBox>({ left: 0, top: 0, width: 0, height: 0 });

	useEffect(() => {
		const surface = surfaceRef.current;
		const webview = webviewRef.current;
		if (!surface || !webview) return;
		const measure = () => {
			const surfaceRect = surface.getBoundingClientRect();
			const webviewRect = webview.getBoundingClientRect();
			if (surfaceRect.width <= 0 || surfaceRect.height <= 0 || webviewRect.width <= 0 || webviewRect.height <= 0) {
				setBox({ left: 0, top: 0, width: 0, height: 0 });
				return;
			}
			setBox({
				left: Math.round((webviewRect.left - surfaceRect.left) * 100) / 100,
				top: Math.round((webviewRect.top - surfaceRect.top) * 100) / 100,
				width: Math.round(webviewRect.width * 100) / 100,
				height: Math.round(webviewRect.height * 100) / 100,
			});
		};
		measure();
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
		observer?.observe(surface);
		observer?.observe(webview);
		window.addEventListener("resize", measure);
		const frame = requestAnimationFrame(measure);
		return () => {
			cancelAnimationFrame(frame);
			observer?.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, [webviewRef, layoutKey, annotation.phase]);

	return (
		<div ref={surfaceRef} className="pointer-events-none absolute inset-0 z-20" data-browser-annotation-host="">
			<BrowserAnnotationOverlay annotation={annotation} box={box} />
		</div>
	);
}
