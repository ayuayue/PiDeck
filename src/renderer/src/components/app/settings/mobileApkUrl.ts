import type { RemoteAccessState, WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import { MOBILE_APK_DOWNLOAD_PATH } from "../../../../../shared/types/mobilePairing";
import { appendTokenToUrl, bracketIpv6Host, webAddressesForBinding } from "./webAccessUrl";

function apkUrlFromBase(base?: string): string | null {
	if (!base) return null;
	try {
		const url = new URL(base);
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		url.pathname = MOBILE_APK_DOWNLOAD_PATH;
		url.search = "";
		url.hash = "";
		return url.toString();
	} catch {
		return null;
	}
}

function lanHost(host: string, addresses: WebNetworkAddress[]): string | null {
	const candidates = webAddressesForBinding(addresses, host).filter((item) => item.family === "IPv4" && item.isPrivate && item.address !== "127.0.0.1");
	if (candidates[0]) return candidates[0].address;
	if (host === "0.0.0.0" || host === "::" || host === "127.0.0.1" || host === "localhost" || host === "::1") return null;
	return host;
}

/** 手机扫码安装地址。已打开的手机连接优先；否则复用当前 Web 服务的局域网地址。回环地址不生成码。 */
export function mobileApkDownloadUrl(input: { remoteBaseUrl?: string; web?: WebServiceStatusInfo | null; addresses?: WebNetworkAddress[] }): string | null {
	const remote = apkUrlFromBase(input.remoteBaseUrl);
	if (remote) return remote;
	const web = input.web;
	if (!web?.running || !web.port) return null;
	const host = lanHost(web.host, input.addresses ?? []);
	if (!host) return null;
	return `http://${bracketIpv6Host(host)}:${web.port}${MOBILE_APK_DOWNLOAD_PATH}`;
}

export type BrowserAccessLink = { url: string; via: "cloudflare" | "tailscale" | "easytier" | "lan" };

/**
 * 手机浏览器访问网页端的入口：Web 服务没跑就没有页面可开。
 * 已开启的外网通道优先（手机不在同一局域网也能打开），否则回落到局域网地址。
 */
export function browserAccessLink(input: { web?: WebServiceStatusInfo | null; remote?: RemoteAccessState | null; addresses?: WebNetworkAddress[] }): BrowserAccessLink | null {
	const web = input.web;
	if (!web?.running || !web.port) return null;
	const append = (url: string) => appendTokenToUrl(url, web.token, web.requiresAuth);
	const remote = input.remote;
	const cf = remote?.cloudflare;
	if (cf?.running && cf.publicUrl) return { url: append(cf.publicUrl), via: "cloudflare" };
	const ts = remote?.tailscale;
	const tsUrl = ts?.serveActive && ts.serveUrl ? ts.serveUrl : ts?.loggedIn && ts.ip ? `http://${bracketIpv6Host(ts.ip)}:${web.port}` : "";
	if (tsUrl) return { url: append(tsUrl), via: "tailscale" };
	const et = remote?.easytier;
	if (et?.running && et.ip) return { url: append(`http://${bracketIpv6Host(et.ip)}:${web.port}`), via: "easytier" };
	const host = lanHost(web.host, input.addresses ?? []);
	if (!host) return null;
	return { url: append(`http://${bracketIpv6Host(host)}:${web.port}`), via: "lan" };
}
