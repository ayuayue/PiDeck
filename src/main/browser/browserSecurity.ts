/**
 * 内置浏览器安全策略共享模块：webview 宿主（旧管线）与 WebContentsView
 * 管理器（UI 2.0 / issue #115 U4）必须使用完全一致的 URL 白名单与 partition，
 * 任何一处修改都要同时生效，故收敛到单一事实源。
 */

import { browserHtmlPreviewFileName } from "../../shared/htmlPreview";
import { isAllowedLocalFileHtmlUrl } from "../../shared/browserLocalFile";

export const BROWSER_PANEL_PARTITION = "persist:pideck-browser-panel";

function isAllowedRemoteBrowserUrl(targetUrl: string): boolean {
	if (targetUrl === "about:blank") return true;
	try {
		const protocol = new URL(targetUrl).protocol;
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

/** 通常的浏览器及 Agent 导航仅允许 HTTP(S) 和空白页（不向 Browser Agent MCP 开放本地 file:// 读取）。 */
export function isAllowedBrowserPanelUrl(targetUrl: string): boolean {
	return isAllowedRemoteBrowserUrl(targetUrl);
}

/** 子 frame 只允许 HTTP(S)/空白页；本地 file:// HTML 与 PiDeck HTML 预览只允许内置浏览器主框架加载。 */
export function isAllowedBrowserPanelFrameUrl(url: string, isMainFrame: boolean): boolean {
	if (isAllowedRemoteBrowserUrl(url)) return true;
	if (!isMainFrame) return false;
	return isAllowedLocalFileHtmlUrl(url) || browserHtmlPreviewFileName(url) !== null;
}

/**
 * Guest 页面发起的导航/重定向白名单：
 * - 离线 HTML 预览页禁止发起任何跨文档导航或重定向；
 * - HTTP(S) 与空白页始终允许；
 * - 重定向禁止落到本地 file://（防止远端 3xx 跳转至本地 HTML）；
 * - 主框架 navigate 允许标准本地 HTML file://（子 frame 一律拒绝）。
 */
export function isAllowedBrowserPanelGuestNavigation(currentUrl: string, targetUrl: string, isMainFrame: boolean, phase: "navigate" | "redirect"): boolean {
	if (browserHtmlPreviewFileName(currentUrl)) return false;
	if (isAllowedBrowserPanelUrl(targetUrl)) return true;
	if (phase === "redirect") return false;
	return isMainFrame && isAllowedLocalFileHtmlUrl(targetUrl);
}
