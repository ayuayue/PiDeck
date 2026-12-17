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

export function parseMobileInvitation(input: string) {
	const invite = new URL(input);
	const params = invite.searchParams;
	const code = params.get("code") ?? "";
	// Older Android WebViews implement keys() but not URLSearchParams.size.
	if (invite.protocol !== "pideck:" || invite.host !== "pair" || invite.username || invite.password || invite.pathname || invite.hash || Array.from(params.keys()).length !== 2 || !params.get("url") || !isInvitationCode(code)) {
		throw new Error("Invalid mobile invitation");
	}
	return { origin: normalizeMobileServer(params.get("url") ?? ""), code };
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
