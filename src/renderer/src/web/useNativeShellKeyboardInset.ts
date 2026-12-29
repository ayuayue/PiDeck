import { useEffect } from "react";

/**
 * 原生壳键盘适配：WKWebView 弹出键盘时 100dvh 不变，只有 visualViewport 会收缩。
 * 这里把可视高度与键盘遮挡高度写进 CSS 变量，chat.css 用 --native-viewport-height
 * 顶掉外壳的 100dvh——外壳跟着可视区缩，输入卡才不会沉到键盘底下。
 * 只在 html[data-native-shell]（mobile-capacitor/src/index.html 设置）存在时接管，
 * 浏览器 Web 不写任何变量、不加任何属性。
 */
export function useNativeShellKeyboardInset() {
	useEffect(() => {
		const root = document.documentElement;
		if (!root.hasAttribute("data-native-shell")) return;
		const sync = () => {
			const viewport = window.visualViewport;
			const height = viewport?.height ?? window.innerHeight;
			// 被键盘盖住的高度：布局视口底边 - 可视区底边（offsetTop 计入内滚）。
			const covered = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
			root.style.setProperty("--native-viewport-height", `${Math.round(height)}px`);
			root.style.setProperty("--native-keyboard-inset", `${Math.round(covered)}px`);
			// 判定阈值 80px：iOS 键盘最小也在 200px 以上，横屏小键盘也不低于 100px，
			// URL 栏/工具栏引起的几十 pixel 抖动不会被误判成键盘。
			root.toggleAttribute("data-keyboard-open", covered > 80);
		};
		sync();
		const viewport = window.visualViewport;
		viewport?.addEventListener("resize", sync);
		viewport?.addEventListener("scroll", sync);
		window.addEventListener("orientationchange", sync);
		return () => {
			viewport?.removeEventListener("resize", sync);
			viewport?.removeEventListener("scroll", sync);
			window.removeEventListener("orientationchange", sync);
			root.style.removeProperty("--native-viewport-height");
			root.style.removeProperty("--native-keyboard-inset");
			root.removeAttribute("data-keyboard-open");
		};
	}, []);
}
