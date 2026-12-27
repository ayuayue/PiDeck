/**
 * 系统桌面通知统一出口：
 * - Windows（Electron）：进程外 WinRT toast 宿主（`windowsToastHost.ts`）
 * - Linux（Electron）：进程外 D-Bus 通知宿主（`linuxToastHost.ts`），绕开主线程 libnotify 同步阻塞
 * - macOS / Node 单测：保持原样调用方传入的 `fallbackShow`
 */
import { Notification, app } from "electron";
import { configureWindowsToastHost, deliverSystemToast as deliverWindowsSystemToast, getWindowsToastHostIdlePid, stopWindowsToastHost } from "./windowsToastHost";
import { configureLinuxToastHostPaths, deliverLinuxToast, stopLinuxToastHost, shouldUseLinuxToastHost } from "./linuxToastHost";

export { configureWindowsToastHost };

export type ToastRequest = {
	xml: string;
	onClick: () => void;
	onFailed?: (error: string) => void;
	fallbackShow: () => void;
	title?: string;
	body?: string;
	actionLabel?: string;
};

/**
 * 系统通知是否可用。
 * Linux 下不绑定 `Notification.isSupported()`（它要求 libnotify.so 成功 dlopen + notify_init，
 * 最小化桌面/Wayland 环境可能没装 libnotify，但 freedesktop 通知总线本身可用）；
 * 无总线或无守护进程时由 `linuxToastHost` 快速失败与熔断兜底。
 */
export function isSystemToastSupported(env: { platform?: string; electronSupported?: () => boolean } = {}): boolean {
	const platform = env.platform ?? process.platform;
	if (platform === "linux") return true;
	return (env.electronSupported ?? (() => Notification.isSupported()))();
}

export function deliverSystemToast(input: ToastRequest): void {
	if (shouldUseLinuxToastHost()) {
		configureLinuxToastHostPaths(() => ({
			isPackaged: Boolean(app?.isPackaged),
			resourcesPath: process.resourcesPath,
			appPath: app?.getAppPath?.() ?? process.cwd(),
		}));
		deliverLinuxToast({
			title: input.title ?? "",
			body: input.body ?? "",
			...(input.actionLabel ? { actionLabel: input.actionLabel } : {}),
			onClick: input.onClick,
			...(input.onFailed ? { onFailed: input.onFailed } : {}),
		});
		return;
	}
	deliverWindowsSystemToast(input);
}

export function stopSystemToastHost(): void {
	stopWindowsToastHost();
	stopLinuxToastHost();
}

/** 仅 Windows 返回空闲常驻通知宿主 PID，供工作集回收压缩驻留内存而不丢失通知中心点击。 */
export function getSystemToastHostIdlePid(): number | undefined {
	return process.platform === "win32" ? getWindowsToastHostIdlePid() : undefined;
}
