import { normalizeMobileServer } from "../../../shared/publicMobileRelay";
import type { WebPendingUiRequest, WebState } from "../web/webTypes";

export { isLanDirectBase, joinLanApi } from "../../../shared/lanDirect";
export { isPublicRelayBase, joinMobileApi, normalizeMobileServer, publicRelayBase } from "../../../shared/publicMobileRelay";

export type MobilePairingInput = { method: "qr"; payload: string } | { method: "manual"; code: string };

/** Cloudflare channels buffer streaming responses, so those clients must poll. */
export type MobileTransport = "sse" | "poll";

export type MobileDeviceCredential = {
	serverOrigin: string;
	deviceId: string;
	deviceToken: string;
	expiresAt: number | null;
	transport?: MobileTransport;
};

export interface MobileSecureStorage {
	read(): Promise<MobileDeviceCredential | null>;
	write(credential: MobileDeviceCredential): Promise<void>;
	remove(): Promise<void>;
}

/** Implemented by the desktop one-time pairing route; there is no fallback exchange. */
export interface MobilePairingExchange {
	exchange(input: MobilePairingInput): Promise<MobileDeviceCredential>;
}

export type MobileRouteSnapshot = Pick<WebState, "projects" | "sessions" | "runtimes" | "pendingUiRequests">;
export type MobileApproval = WebPendingUiRequest;
export type MobileDesktopRoutes = Pick<typeof import("../web/webApi"), "fetchState" | "fetchModels" | "fetchAgents" | "createSession" | "fetchMessagePage" | "respondToUi" | "setRuntimeModel" | "setRuntimeThinking" | "setRuntimePermission" | "setSessionSecurityLevel" | "activateRuntime">;

export function normalizeSecureOrigin(input: string): string {
	const url = new URL(input);
	if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
		throw new Error("Mobile pairing requires a clean HTTPS server origin");
	}
	return url.origin;
}

export function isInvitationCode(value: string) {
	return /^(?:[0-9]{8}|[A-Za-z0-9_-]{43})$/.test(value);
}

function decodeInvitationQueryPart(value: string): string {
	try {
		return decodeURIComponent(value.replace(/\+/g, " "));
	} catch {
		throw new Error("Invalid mobile invitation");
	}
}

export function parseMobileInvitation(input: string) {
	// Some Android WebViews parse non-special schemes (`pideck:`) inconsistently (empty host,
	// pathname "//pair", or throw on `new URL`), so parse the fixed deep-link shell with strings only.
	const match = /^pideck:\/\/pair\?([^#\u0000-\u0020]+)$/i.exec(input.trim());
	if (!match) throw new Error("Invalid mobile invitation: expected pideck://pair? query");
	let url: string | undefined;
	let code: string | undefined;
	for (const entry of match[1].split("&")) {
		const eq = entry.indexOf("=");
		if (eq <= 0) throw new Error("Invalid mobile invitation: malformed query entry");
		const key = decodeInvitationQueryPart(entry.slice(0, eq));
		const value = decodeInvitationQueryPart(entry.slice(eq + 1));
		if (key === "url" && url === undefined) url = value;
		else if (key === "code" && code === undefined) code = value;
		else throw new Error("Invalid mobile invitation: unexpected or duplicate parameter " + key.slice(0, 16));
	}
	if (!url) throw new Error("Invalid mobile invitation: missing url parameter");
	if (code === undefined || !isInvitationCode(code)) throw new Error("Invalid mobile invitation: code length " + (code?.length ?? 0));
	return { origin: normalizeMobileServer(url), code };
}

export function validateMobileCredential(input: MobileDeviceCredential): MobileDeviceCredential {
	const serverOrigin = normalizeMobileServer(input.serverOrigin);
	if (!input.deviceId.trim() || !input.deviceToken.trim()) throw new Error("Pairing response is missing a device identity or token");
	if (input.expiresAt !== null && (!Number.isFinite(input.expiresAt) || input.expiresAt <= Date.now())) {
		throw new Error("Pairing response contains an expired device token");
	}
	if (input.transport !== undefined && input.transport !== "sse" && input.transport !== "poll") throw new Error("Pairing response contains an unknown transport");
	return { ...input, serverOrigin };
}

/** Persist only a successful server-issued, device-scoped credential in platform secure storage. */
export async function pairMobileDevice(input: MobilePairingInput, exchange: MobilePairingExchange, storage: MobileSecureStorage): Promise<MobileDeviceCredential> {
	const credential = validateMobileCredential(await exchange.exchange(input));
	await storage.write(credential);
	return credential;
}

export async function loadMobileCredential(storage: MobileSecureStorage): Promise<MobileDeviceCredential | null> {
	const credential = await storage.read();
	return credential ? validateMobileCredential(credential) : null;
}

export async function forgetMobileDevice(storage: MobileSecureStorage): Promise<void> {
	await storage.remove();
}

export function createMobileReactBridge(dependencies: { routes: MobileDesktopRoutes; pairing: MobilePairingExchange; storage: MobileSecureStorage }) {
	return {
		routes: dependencies.routes,
		pair: (input: MobilePairingInput) => pairMobileDevice(input, dependencies.pairing, dependencies.storage),
		credential: () => loadMobileCredential(dependencies.storage),
		disconnect: () => forgetMobileDevice(dependencies.storage),
	};
}
