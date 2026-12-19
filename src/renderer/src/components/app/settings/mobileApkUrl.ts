import type { WebNetworkAddress, WebServiceStatusInfo } from "../../../../../shared/types";
import { MOBILE_APK_DOWNLOAD_PATH } from "../../../../../shared/types/mobilePairing";
import { bracketIpv6Host, webAddressesForBinding } from "./webAccessUrl";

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
