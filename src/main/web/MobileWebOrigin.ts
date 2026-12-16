import type { IncomingMessage, ServerResponse } from "node:http";

/** Exact packaged WebView origins, not arbitrary localhost ports or suffixes. */
export function isMobileWebOrigin(origin: string | undefined): origin is "capacitor://localhost" | "http://localhost" {
	return origin === "capacitor://localhost" || origin === "http://localhost";
}

/** CORS is opt-in: unsupported origins receive no allow-origin header. */
export function mobileWebCorsHeaders(response: Pick<ServerResponse, "req">): Record<string, string> | undefined {
	const origin = response.req?.headers.origin;
	if (!isMobileWebOrigin(origin)) return undefined;
	return {
		"access-control-allow-origin": origin,
		"access-control-expose-headers": "x-vercel-ai-ui-message-stream, etag",
		vary: "Origin",
	};
}

function reject(response: ServerResponse, statusCode: number, error: string): void {
	response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", vary: "Origin", ...(mobileWebCorsHeaders(response) ?? {}) });
	response.end(JSON.stringify({ code: "webError.unauthorized", error }));
}

function acceptPreflight(response: ServerResponse, origin: string): void {
	response.writeHead(204, {
		"access-control-allow-origin": origin,
		"access-control-allow-methods": "GET,POST,OPTIONS",
		"access-control-allow-headers": "authorization, content-type",
		"access-control-max-age": "300",
		vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
	});
	response.end();
}

/** Reject unsupported browser device calls before legacy Web-token fallback or public health. */
export function handleMobileWebGate(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
	const origin = request.headers.origin;
	const mobile = isMobileWebOrigin(origin);
	const exchange = url.pathname === "/api/pair/exchange";
	const bearer = request.headers.authorization;
	if (origin !== undefined && !mobile && (url.pathname.startsWith("/api/pair/") || bearer?.startsWith("Bearer pdm_"))) {
		reject(response, 403, "Mobile origin is not allowed");
		return true;
	}
	if (!mobile) return false;
	if (!url.pathname.startsWith("/api/") || url.searchParams.has("token") || request.headers.cookie) {
		reject(response, 403, "Mobile requests require device Bearer authentication");
		return true;
	}
	if (request.method === "OPTIONS") {
		if (validMobilePreflight(request, exchange)) acceptPreflight(response, origin);
		else reject(response, 403, "Mobile preflight is not allowed");
		return true;
	}
	if (exchange && request.method === "POST") {
		if (!bearer && request.headers["content-type"]?.split(";")[0].trim().toLowerCase() === "application/json") return false;
		reject(response, 403, "Mobile exchange requires JSON without credentials");
		return true;
	}
	if (!/^Bearer pdm_[\w-]{43}$/.test(bearer ?? "")) {
		reject(response, 401, "A mobile device token is required");
		return true;
	}
	return false;
}

/** Preflight grants only the two shell origins and their minimal transport contract. */
export function validMobilePreflight(request: IncomingMessage, pairing: boolean): boolean {
	const method = request.headers["access-control-request-method"];
	const rawHeaders = request.headers["access-control-request-headers"];
	if (typeof method !== "string" || !["GET", "POST"].includes(method) || (pairing && method !== "POST") || typeof rawHeaders !== "string") return false;
	const headers = rawHeaders
		.toLowerCase()
		.split(",")
		.map((name) => name.trim());
	if (pairing) return headers.length === 1 && headers[0] === "content-type";
	return headers.every((name) => name === "authorization" || name === "content-type") && headers.includes("authorization");
}
