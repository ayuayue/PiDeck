/**
 * 内置浏览器 `file://` 本地文件白名单：只允许主框架加载本地 .html / .htm / .xhtml 文件。
 *
 * 安全约束（与 HTTP(S) 白名单并行，不放开 webview 安全档位）：
 * - 只认标准 file URL，拒绝含用户名/密码、非空远端 host（UNC/SMB）的地址；
 * - 拒绝目录、带编码斜杠/反斜杠或控制字符的路径，以及非 HTML 扩展名（不能借主框架读任意本地文件）；
 * - 仅主框架可导航到本地 HTML（`isAllowedBrowserPanelFrameUrl` 不会把 file:// 放进子 frame）。
 */
const LOCAL_HTML_EXTENSION = /\.(?:html?|xhtml)$/i;
const ENCODED_PATH_SEPARATOR = /%(?:2f|5c)/i;
const UNSAFE_PATH_CHARACTER = /[\u0000-\u001f\u007f]/;

/** 返回规范化后的本地 HTML file URL；不属于允许范围返回 null。 */
export function normalizeAllowedLocalFileHtmlUrl(targetUrl: string): string | null {
	if (typeof targetUrl !== "string") return null;
	const raw = targetUrl.trim();
	if (!raw || !/^file:/i.test(raw)) return null;
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== "file:") return null;
		if (parsed.username || parsed.password) return null;
		if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") return null;
		const rawPath = parsed.pathname;
		if (!rawPath || ENCODED_PATH_SEPARATOR.test(rawPath)) return null;
		let decodedPath: string;
		try {
			decodedPath = decodeURIComponent(rawPath);
		} catch {
			return null;
		}
		if (!decodedPath.startsWith("/") || decodedPath.endsWith("/") || UNSAFE_PATH_CHARACTER.test(decodedPath)) return null;
		if (!LOCAL_HTML_EXTENSION.test(decodedPath)) return null;
		return parsed.href;
	} catch {
		return null;
	}
}

export function isAllowedLocalFileHtmlUrl(targetUrl: string): boolean {
	return normalizeAllowedLocalFileHtmlUrl(targetUrl) !== null;
}

/** 把 Windows 盘符绝对路径（如 C:\a\b.html）转成标准 file:// URL；非盘符路径返回 null。 */
export function windowsPathToFileUrl(rawPath: string): string | null {
	if (typeof rawPath !== "string") return null;
	const trimmed = rawPath.trim();
	const match = /^([a-zA-Z]):([\\/])(.*)$/.exec(trimmed);
	if (!match) return null;
	const drive = match[1].toUpperCase();
	const rest = match[3] ?? "";
	const hashIdx = rest.indexOf("#");
	const queryIdx = rest.indexOf("?");
	let cutIdx = rest.length;
	if (queryIdx >= 0 && queryIdx < cutIdx) cutIdx = queryIdx;
	if (hashIdx >= 0 && hashIdx < cutIdx) cutIdx = hashIdx;
	const pathPart = rest.slice(0, cutIdx);
	const suffix = rest.slice(cutIdx);
	if (!pathPart || UNSAFE_PATH_CHARACTER.test(pathPart)) return null;
	const segments = pathPart.split(/[\\/]+/).filter(Boolean);
	if (segments.length === 0) return null;
	const encoded = segments.map((seg) => encodeURIComponent(seg)).join("/");
	return `file:///${drive}:/${encoded}${suffix}`;
}
