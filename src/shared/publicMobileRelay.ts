import type { MobileChannel } from "./types/mobilePairing";

/** Official PiDeck relay. Not a user-configured Named Tunnel. */
export const PUBLIC_MOBILE_RELAY_ORIGIN = "https://pideck-relay.caoayu.eu.org";

const HOST_ID_RE = /^[0-9a-f]{64}$/;
const HOST_PATH_RE = /^\/h\/([0-9a-f]{64})$/;

export function publicRelayBase(hostId: string): string {
	if (!HOST_ID_RE.test(hostId)) throw new Error("Invalid hostId");
	return `${PUBLIC_MOBILE_RELAY_ORIGIN}/h/${hostId}`;
}

export function isPublicRelayBase(input: string): boolean {
	try {
		const url = new URL(input);
		return url.origin === PUBLIC_MOBILE_RELAY_ORIGIN && HOST_PATH_RE.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash;
	} catch {
		return false;
	}
}

/** Clean HTTPS origin, or the official relay base with its host path. Anything else is rejected. */
export function normalizeMobileServer(input: string): string {
	const url = new URL(input);
	if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
		throw new Error("Mobile pairing requires a clean HTTPS server");
	}
	if (url.origin === PUBLIC_MOBILE_RELAY_ORIGIN) {
		const match = HOST_PATH_RE.exec(url.pathname);
		if (!match) throw new Error("Official relay address must include a host id");
		return `${url.origin}/h/${match[1]}`;
	}
	if (url.pathname !== "/") throw new Error("Mobile pairing requires a clean HTTPS server origin");
	return url.origin;
}

export function mobileChannelForOrigin(origin: string | undefined, temporary: boolean): MobileChannel {
	if (origin && isPublicRelayBase(origin)) return "publicRelay";
	if (origin) return "cloudflareRelay";
	return temporary ? "cloudflare" : "tailscale";
}

/** Join an API path onto a clean origin or an official relay base without letting `/api` replace the host path. */
export function joinMobileApi(server: string, path: string): URL {
	const base = normalizeMobileServer(server);
	if (!path.startsWith("/api/") || path.includes("#") || path.includes("\\") || path.includes("//") || path.includes("..") || /[\u0000-\u0020\u007f]/.test(path)) {
		throw new Error("Invalid mobile API URL");
	}
	const url = new URL(base + path);
	const prefix = new URL(base).pathname === "/" ? "" : new URL(base).pathname;
	if (url.origin !== new URL(base).origin || url.username || url.password || url.hash || !url.pathname.startsWith(`${prefix}/api/`) || url.searchParams.has("token")) {
		throw new Error("Invalid mobile API URL");
	}
	return url;
}
