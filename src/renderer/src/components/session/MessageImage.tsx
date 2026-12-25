import { useEffect, useMemo, useRef, useState } from "react";

/**
 * 消息图片按需解码：base64 data URL 的字符串已在消息对象中（无法省字符串），
 * 但解码出的位图是内存大头（一张截图 1~5MB）——视口外不设 src 不解码，
 * 进入视口（含 200px 提前量）才挂载 src；未加载时占位高度避免滚动跳动。
 * decoding="async" 保证解码不阻塞渲染主线程。
 *
 * 未挂载 src / 加载失败时 alt 必须留空（aria-label 保留可访问性）：带文字的 alt
 * 在 Chromium 会画出「破图图标 + 文字」的残骸（ACP 图片缩略图踩过，点开预览反而正常）。
 * 不再叠原生 loading="lazy"：IO 已经负责按需挂载，叠一层在虚拟行/自定义协议
 * （pideck-img://）下可能让请求一直不发出。IO 不可用或迟迟不回调时用视口几何兜底。
 */
export function MessageImage(props: {
	src: string;
	alt: string;
	className: string;
	onClick?: () => void;
	/** 未加载时的占位高度类（无固定尺寸的图片防滚动跳动；固定尺寸缩略图无需传） */
	placeholderClass?: string;
}) {
	const ref = useRef<HTMLImageElement>(null);
	const [inView, setInView] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		if (typeof IntersectionObserver === "undefined") {
			setInView(true);
			return;
		}
		let revealed = false;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries[0]?.isIntersecting || revealed) return;
				revealed = true;
				setInView(true);
				observer.disconnect();
			},
			{ rootMargin: "200px" },
		);
		observer.observe(el);
		// 兜底：隐藏面板/虚拟行/自定义协议等场景下 IO 可能迟迟不回调；元素确实已在
		// 视口附近就直接加载，避免缩略图永远停在占位态。
		const fallback = window.setTimeout(() => {
			if (revealed) return;
			const rect = el.getBoundingClientRect();
			const nearViewport = rect.width > 0 && rect.height > 0 && rect.bottom >= -200 && rect.top <= window.innerHeight + 200 && rect.right >= -200 && rect.left <= window.innerWidth + 200;
			if (!nearViewport) return;
			revealed = true;
			setInView(true);
			observer.disconnect();
		}, 600);
		return () => {
			window.clearTimeout(fallback);
			observer.disconnect();
		};
	}, []);
	const src = useMemo(() => {
		if (!inView || failed) return undefined;
		if (attempt === 0 || props.src.startsWith("data:")) return props.src;
		return `${props.src}${props.src.includes("?") ? "&" : "?"}retry=${attempt}`;
	}, [inView, failed, attempt, props.src]);
	const showAlt = inView && !failed;
	return (
		<img
			ref={ref}
			src={src}
			alt={showAlt ? props.alt : ""}
			role="img"
			aria-label={props.alt}
			className={`${props.className}${!inView && props.placeholderClass ? ` ${props.placeholderClass}` : ""}`}
			decoding="async"
			onClick={props.onClick}
			onError={() => {
				if (props.src.startsWith("data:")) {
					setFailed(true);
					return;
				}
				if (attempt < 1) setAttempt((n) => n + 1);
				else setFailed(true);
			}}
		/>
	);
}
