import { useEffect, useState } from "react";
import { applyWebTheme, nextWebTheme, readStoredWebTheme, resolveWebTheme, storeWebTheme, systemPrefersDark, toggleWebTheme, type ResolvedWebTheme, type WebThemePreference } from "./webTheme";
import { registerWebServiceWorker, usePwaInstall } from "./webPwa";

/**
 * Web 端主题偏好、系统深浅色订阅、PWA 安装/SW 注册，以及令牌失效（401 广播）状态。
 */
export function useWebThemeAndPwa() {
	const [themePreference, setThemePreference] = useState<WebThemePreference>(() => readStoredWebTheme());
	const [systemDark, setSystemDark] = useState(() => systemPrefersDark());
	const resolvedTheme: ResolvedWebTheme = resolveWebTheme(themePreference, systemDark);
	// 令牌失效兑底：服务端轮换 token 后所有请求 401，轮询层只会默默 setConnected(false)，
	// 用户看到的是「一直断线」；这里显式提示需从桌面端重新扫码/打开新链接。
	const [authExpired, setAuthExpired] = useState(false);
	const { canInstall, install } = usePwaInstall();

	useEffect(() => {
		const onAuthFailed = () => setAuthExpired(true);
		window.addEventListener("pideck-web-auth-failed", onAuthFailed);
		return () => window.removeEventListener("pideck-web-auth-failed", onAuthFailed);
	}, []);

	// 主题：应用为与桌面同源的 data-theme 机制；跟随系统变化时重解析
	useEffect(() => {
		applyWebTheme(resolvedTheme);
	}, [resolvedTheme]);
	useEffect(() => {
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, []);
	const cycleTheme = () => {
		// system → 跳到与当前解析结果相反的一档：系统此时是亮色却切到 light，用户看不到任何变化。
		const next: WebThemePreference = nextWebTheme(themePreference, resolvedTheme);
		setThemePreference(next);
		storeWebTheme(next);
	};
	const toggleTheme = () => {
		const next: WebThemePreference = toggleWebTheme(themePreference, resolvedTheme);
		setThemePreference(next);
		storeWebTheme(next);
	};

	// PWA：SW 注册一次（失败静默降级，不影响页面功能）
	useEffect(() => {
		registerWebServiceWorker();
	}, []);

	return {
		themePreference,
		resolvedTheme,
		cycleTheme,
		toggleTheme,
		canInstall,
		install,
		authExpired,
	};
}
