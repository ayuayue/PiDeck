import { app, nativeImage, nativeTheme, type BrowserWindow, type NativeImage, type Tray } from "electron";
import { getAppLogger } from "./logging/sharedLogger";
import { DEFAULT_LOGO_STYLE, resolveLogoStyle, type LogoStyle } from "../shared/types/settings";
// electron-vite ?asset：构建时复制到输出目录并返回运行时路径（与 index.ts 的 iconPath 同模式）
import pdIconPath from "../../build/icons/512x512.png?asset";
// Windows 任务栏/标题栏从真实文件路径按系统图标尺寸读取多尺寸像素对齐 ICO，避免把 256px PNG 二次缩放发糊。
import pdWindowsIconPath from "../../build/icon-pideck-windows.ico?asset&asarUnpack";
import pdMacIconPath from "../../build/icon-pideck-mac.png?asset";
import pdTrayIconPath from "../../build/icon-pideck-tray.png?asset";
import pdTrayDarkIconPath from "../../build/icon-pideck-tray-dark.png?asset";
// Windows 从真实文件路径按系统小图标尺寸读取 ICO，不能放在 asar 虚拟路径里。
import pdTrayWindowsPath from "../../build/icon-pideck-tray.ico?asset&asarUnpack";
import pdTrayWindowsDarkPath from "../../build/icon-pideck-tray-dark.ico?asset&asarUnpack";
import classicIconPath from "../../build/icon.png?asset";
import classicMacIconPath from "../../build/icon-classic-mac.png?asset";
import classicWindowsIconPath from "../../build/icon-classic-windows.png?asset";
import piTuiIconPath from "../../build/icon-pi-tui.png?asset";
import piTuiMacIconPath from "../../build/icon-pi-tui-mac.png?asset";
import piTuiWindowsIconPath from "../../build/icon-pi-tui-windows.png?asset";
import classicTrayIconPath from "../../build/icon-classic-tray.png?asset";
import classicTrayDarkIconPath from "../../build/icon-classic-tray-dark.png?asset";
import piTuiTrayIconPath from "../../build/icon-pi-tui-tray.png?asset";

// 各平台留白不同：macOS 与 icns 同占比，Windows 与 exe 同占比，其余用 Linux 图标；自定义图片始终保持用户提供的比例。
const windowLogoPaths: Partial<Record<NodeJS.Platform, Record<Exclude<LogoStyle, "custom">, string>>> = {
	darwin: { pideck: pdMacIconPath, classic: classicMacIconPath, "pi-tui": piTuiMacIconPath },
	win32: { pideck: pdWindowsIconPath, classic: classicWindowsIconPath, "pi-tui": piTuiWindowsIconPath },
};
const logoPaths = {
	window: windowLogoPaths[process.platform] ?? { pideck: pdIconPath, classic: classicIconPath, "pi-tui": piTuiIconPath },
	tray: { pideck: process.platform === "win32" ? pdTrayWindowsPath : pdTrayIconPath, classic: classicTrayIconPath, "pi-tui": piTuiTrayIconPath },
};

/** resize 会丢失 ICO 的原生多尺寸信息；其余位图仍需约束尺寸，避免撑高 Linux 面板。 */
export function prepareTrayImage(image: NativeImage, resolved?: LogoStyle): NativeImage {
	if (process.platform === "win32" && resolved === "pideck") return image;
	return image.resize({ width: 16, height: 16 });
}

/**
 * 解析 logo 风格对应的图标位图；资源缺失（打包漏带/清理工具误删）返回 null，由调用方保持当前图标。
 *
 * 窗口与托盘共用风格解析与自定义图片回落；托盘单独取透明底素材，不缩入窗口的圆角底板和阴影。
 * custom 风格读 logoCustomImage（data URL）；图缺失/解不开时回落默认位图，不出现「无图标」。
 */
export function resolveLogoImage(style: LogoStyle | string | null | undefined, customLogoDataUrl?: string | null, target: "window" | "tray" = "window"): { resolved: LogoStyle; image: NativeImage } | null {
	let resolved = resolveLogoStyle(style);
	let image: NativeImage | null = null;
	if (resolved === "custom") {
		image = createCustomLogoImage(customLogoDataUrl);
		// 回落档与渲染层 LogoMark 保持一致（都走默认标），否则同一设置下窗口图标与界面会各显一个标
		if (!image) resolved = DEFAULT_LOGO_STYLE;
	}
	if (resolved !== "custom") {
		let iconPath = logoPaths[target][resolved];
		// Windows 的任务栏明暗可以与应用主题不同。
		if (target === "tray" && (process.platform === "linux" ? nativeTheme.shouldUseDarkColors : nativeTheme.shouldUseDarkColorsForSystemIntegratedUI)) {
			if (resolved === "classic") iconPath = classicTrayDarkIconPath;
			if (resolved === "pideck") iconPath = process.platform === "win32" ? pdTrayWindowsDarkPath : pdTrayDarkIconPath;
		}
		image = nativeImage.createFromPath(iconPath);
	}
	if (!image || image.isEmpty()) {
		// 图标资源缺失只影响本风格图标不生效，降级日志不抛
		void getAppLogger()?.warn("app-logo", "Logo style icon image is empty, keeping current icon", { resolved });
		return null;
	}
	return { resolved, image };
}

/** 自定义 logo 位图：只收内联 data:image/*（挡住路径/远程 URL），解不开返回 null 由调用方回落默认位图。 */
function createCustomLogoImage(dataUrl: string | null | undefined): NativeImage | null {
	if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) return null;
	try {
		const image = nativeImage.createFromDataURL(dataUrl);
		return image.isEmpty() ? null : image;
	} catch (error) {
		void getAppLogger()?.warn("app-logo", "Failed to decode custom logo image, falling back to default mark", { error: error instanceof Error ? error.message : String(error) });
		return null;
	}
}

/**
 * 应用窗口/任务栏/Dock 图标的 logo 风格切换。
 *
 * 边界：安装包与 exe 的静态图标（build/icon.ico|icns）在构建期烘进二进制，运行时改不了——
 * 这里只管运行时 setIcon：Windows 任务栏/标题栏、Linux 任务栏走 BrowserWindow.setIcon，
 * macOS 走 app.dock.setIcon（窗口左上角是交通灯，无窗口图标概念）。
 * 托盘不在此函数内：Tray 实例归 index.ts 持有，见下方 applyTrayLogoStyle。
 */
export function applyWindowLogoStyle(style: LogoStyle | string | null | undefined, getMainWindow: () => BrowserWindow | null, customLogoDataUrl?: string | null): void {
	const entry = resolveLogoImage(style, customLogoDataUrl);
	if (!entry) return;
	const { resolved, image } = entry;
	const win = getMainWindow();
	if (win && !win.isDestroyed()) {
		try {
			win.setIcon(image);
		} catch (error) {
			void getAppLogger()?.warn("app-logo", "Failed to set window icon", { resolved, error: error instanceof Error ? error.message : String(error) });
		}
	}
	if (process.platform === "darwin" && app.dock) {
		try {
			app.dock.setIcon(image);
		} catch (error) {
			void getAppLogger()?.warn("app-logo", "Failed to set dock icon", { resolved, error: error instanceof Error ? error.message : String(error) });
		}
	}
}

/**
 * 应用托盘图标的 logo 风格切换；Tray 实例归 index.ts 持有，这里按 getTray 取当前实例。
 *
 * 托盘可能尚未创建（setupTray 在 whenReady 之后）或已被退出清理销毁，两种情况都静默跳过——
 * 下次 setupTray 会按当时的设置值重新建出正确风格。
 */
export function applyTrayLogoStyle(style: LogoStyle | string | null | undefined, getTray: () => Tray | null, customLogoDataUrl?: string | null): void {
	const entry = resolveLogoImage(style, customLogoDataUrl, "tray");
	if (!entry) return;
	const { resolved, image } = entry;
	const tray = getTray();
	if (!tray || tray.isDestroyed()) return;
	try {
		tray.setImage(prepareTrayImage(image, resolved));
	} catch (error) {
		void getAppLogger()?.warn("app-logo", "Failed to set tray icon", { resolved, error: error instanceof Error ? error.message : String(error) });
	}
}
