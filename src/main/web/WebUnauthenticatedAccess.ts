/**
 * 关闭 Web 令牌鉴权（`webServiceRequiresAuth = false`）时 /api/* 的最低防线。
 *
 * 关掉鉴权后，「能把请求送到端口」就等于能驱动 Agent（/api/chat、/api/ui-response 等）。传统路由的
 * CORS 是 `*`（有鉴权时没问题：跨域客户端也得带令牌），这时会额外放进来两类攻击者：
 *
 * 1. **用户浏览器里打开的任意网页**：跨域 fetch 带 JSON 也能过预检并读回响应。
 *    → 浏览器发起的请求必须同源：`Sec-Fetch-Site` 只认 same-origin / none；`Origin` 若在，必须与 Host 一致。
 *    非浏览器客户端（curl、脚本、PiDeck Lite 的 Go 客户端）不带这两个头，不受影响。
 * 2. **DNS rebinding**：攻击者域名先解析到自己、再解析到 127.0.0.1 / 局域网 IP，浏览器眼里就是「同源」。
 *    → Host 只接受 IP 字面量、localhost、单标签主机名与 mDNS（.local）；这些名字都没法由公网 DNS 操控。
 *    域名访问（隧道、反代、自有域名）请开启鉴权。
 *
 * 只在鉴权关闭时生效；鉴权开启时令牌本身就是这道门，行为不变。
 */
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

function singleHeader(request: IncomingMessage, name: string): string | undefined {
	const value = request.headers[name];
	return Array.isArray(value) ? value[0] : value;
}

/** 浏览器请求是否来自本服务自己的页面；不带 Fetch Metadata / Origin 的非浏览器请求视为可信来源。 */
export function isSameOriginOrNonBrowser(request: IncomingMessage): boolean {
	const site = singleHeader(request, "sec-fetch-site");
	if (site !== undefined && site !== "same-origin" && site !== "none") return false;
	const origin = singleHeader(request, "origin");
	if (origin === undefined) return true;
	const host = singleHeader(request, "host");
	if (!host) return false;
	try {
		return new URL(origin).host.toLowerCase() === host.toLowerCase();
	} catch {
		// `Origin: null`（sandbox iframe、file://）及其它无法解析的值一律拒绝
		return false;
	}
}

/** Host 是否为公网 DNS 无法操控的名字（防 DNS rebinding）。 */
export function isRebindingSafeHost(hostHeader: string | undefined): boolean {
	if (!hostHeader) return false;
	let hostname: string;
	try {
		hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
	} catch {
		return false;
	}
	if (hostname.startsWith("[") || isIP(hostname) !== 0) return true;
	return hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || !hostname.includes(".");
}

/** 鉴权关闭时，一个 /api 请求能否放行。 */
export function isTrustedUnauthenticatedRequest(request: IncomingMessage): boolean {
	return isRebindingSafeHost(singleHeader(request, "host")) && isSameOriginOrNonBrowser(request);
}
