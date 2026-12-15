// Shared protocol constants and pure validation helpers.
// This module is imported by the Cloudflare Worker/DO and by Node tools/tests.
// It must not depend on Node-only or Cloudflare-only globals at import time.

export const SERVICE_NAME = "pideck-mobile-relay";
export const SERVICE_VERSION = "0.1.0";
export const PROTOCOL_VERSION = 1;

/** Exact packaged Capacitor WebView origins. No suffix, port, or arbitrary https origin. */
export const ALLOWED_ORIGINS = Object.freeze([
  "http://localhost",
  "capacitor://localhost",
]);

export const HOST_ID_RE = /^[0-9a-f]{64}$/;
export const HOST_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
export const PDM_BEARER_RE = /^Bearer (pdm_[A-Za-z0-9_-]{43})$/;

export const PAIR_EXCHANGE_PATH = "/api/pair/exchange";
export const MOBILE_POLL_PATH = "/api/mobile/poll";

/** 48 KiB raw chunks become 64 KiB base64, comfortably below the 1 MiB WS message cap. */
export const CHUNK_SIZE = 48 * 1024;
export const MAX_REQUEST_BODY = 8 * 1024 * 1024;
export const MAX_RESPONSE_BODY = 16 * 1024 * 1024;
export const MAX_PAIR_BODY = 4096;
export const MAX_PATH_LENGTH = 2048;
export const MAX_QUERY_LENGTH = 2048;
export const MAX_WS_FRAME_CHARS = 128 * 1024;
export const MAX_PENDING_REQUESTS = 8;
/** Conservative per-request memory budget: request read/copy, pending response stream frames and temp copies. */
export const REQUEST_MEMORY_OVERHEAD_BYTES = 512 * 1024;
export const REQUEST_BODY_MEMORY_FACTOR = 2;
export const MAX_AGGREGATE_MEMORY_BYTES = 48 * 1024 * 1024;
export const WINDOW_CHUNKS = 4;
export const MAX_HEADER_VALUE = 1024;

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_BODY_TIMEOUT_MS = 30_000;
export const DEFAULT_POLL_TIMEOUT_MS = 30_000;
/** Human approval for /api/pair/exchange must be allowed at least 65 s. Default is 90 s. */
export const DEFAULT_PAIR_TIMEOUT_MS = 90_000;
export const MIN_PAIR_TIMEOUT_MS = 65_000;

export const MAX_FRAMES_PER_MINUTE = 12_000;
export const MAX_HTTP_REQUESTS_PER_MINUTE = 600;
export const MAX_PAIR_EXCHANGES_PER_MINUTE = 20;
export const MAX_WS_CONNECTS_PER_MINUTE = 120;
export const ISOLATE_HTTP_LIMIT_PER_MINUTE = 600;
export const ISOLATE_IP_LIMIT_PER_MINUTE = 1200;
export const ISOLATE_CONNECT_IP_LIMIT_PER_MINUTE = 240;

/**
 * Headers that could spoof host/upstream/target selection, proxy credentials,
 * HTTP method overrides, or relay-internal markers. Rejected at the edge for
 * both public API and desktop connect requests.
 *
 * Cloudflare-injected edge metadata (x-forwarded-proto, x-forwarded-for,
 * x-real-ip, cf-connecting-ip, cf-ray, cf-visitor, ...) is intentionally not
 * rejected: real Cloudflare edge requests always carry it, and workerd local
 * does not. It is never trusted for routing/origin decisions and never copied
 * downstream because every forwarded request is rebuilt from an explicit
 * header allowlist. Routing comes only from the exact /h/<hostId>/api/* path,
 * and the desktop connector only dials 127.0.0.1:<explicit port>.
 */
export const FORBIDDEN_FORWARD_HEADERS = Object.freeze([
  "cookie",
  "x-forwarded-host",
  "forwarded",
  "x-original-host",
  "x-original-url",
  "x-rewrite-url",
  "x-host",
  "x-upstream",
  "x-target-host",
  "x-http-method-override",
  "x-method-override",
  "proxy-authorization",
  "proxy-authenticate",
]);

export const FORBIDDEN_QUERY_KEYS = Object.freeze([
  "token",
  "access_token",
  "auth",
  "authorization",
  "url",
  "uri",
  "upstream",
  "upstream_url",
  "target",
  "proxy",
]);

const RAW_DANGER_RE = /%(?:2e|2f|5c|00)|[\u0000-\u001f\u007f\\]/i;
const PATH_CHARS_RE = /^\/api\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/;
const HEX_PERCENT_RE = /^(?:[^%]|%[0-9A-Fa-f]{2})*$/;

export function isAllowedOrigin(origin) {
  return typeof origin === "string" && ALLOWED_ORIGINS.includes(origin);
}

export function isStreamingApiPath(path) {
  return path === "/api/events" || path === "/api/chat" || /^\/api\/sessions\/[^/]+\/stream$/.test(path);
}

export function isPairExchangePath(path) {
  return path === PAIR_EXCHANGE_PATH;
}

export function resolveTimeouts(env) {
  const read = (name, fallback) => {
    if (!env) return fallback;
    const raw = env[name];
    if (raw === undefined || raw === null || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 250) return fallback;
    return Math.floor(value);
  };
  const requestMs = read("RELAY_REQUEST_TIMEOUT_MS", DEFAULT_REQUEST_TIMEOUT_MS);
  const bodyMs = read("RELAY_BODY_TIMEOUT_MS", DEFAULT_BODY_TIMEOUT_MS);
  const pollMs = read("RELAY_POLL_TIMEOUT_MS", DEFAULT_POLL_TIMEOUT_MS);
  const pairMs = Math.max(MIN_PAIR_TIMEOUT_MS, read("RELAY_PAIR_TIMEOUT_MS", DEFAULT_PAIR_TIMEOUT_MS));
  return { requestMs, bodyMs, pollMs, pairMs };
}

/** Extract the raw path/query from an absolute request URL without WHATWG dot-segment normalization. */
export function rawTarget(requestUrl) {
  if (typeof requestUrl !== "string") return null;
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(requestUrl);
  if (!match) return null;
  return {
    path: match[1] || "/",
    query: match[2] ?? "",
    hash: match[3],
  };
}

/**
 * Validate a public API target ("/api/..." plus optional query).
 * Rejects traversal, encoded slashes/dots/NUL, double slashes, forbidden query
 * names, and non-poll transport values. Legitimate query keys such as
 * "transport=poll", "path", "projectId", "q" remain allowed.
 */
export function validateApiTarget(target) {
  if (typeof target !== "string" || target.length < 6 || target.length > MAX_PATH_LENGTH + MAX_QUERY_LENGTH + 2) {
    return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid API target" };
  }
  if (target.includes("#") || /[\u0000-\u0020\u007f]/.test(target)) {
    return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid API target" };
  }
  const qi = target.indexOf("?");
  const path = qi === -1 ? target : target.slice(0, qi);
  const query = qi === -1 ? "" : target.slice(qi + 1);
  if (path.length > MAX_PATH_LENGTH || query.length > MAX_QUERY_LENGTH) {
    return { ok: false, status: 414, code: "relayTargetTooLong", message: "API target is too long" };
  }
  if (RAW_DANGER_RE.test(path) || path.includes("//") || !path.startsWith("/api/") || !PATH_CHARS_RE.test(path)) {
    return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid API path" };
  }
  if (!HEX_PERCENT_RE.test(path)) {
    return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid percent encoding" };
  }
  const segments = path.slice(1).split("/");
  if (segments.length < 2 || segments[0] !== "api") {
    return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid API path" };
  }
  for (const segment of segments) {
    if (!segment) {
      return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid API path segment" };
    }
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid percent encoding" };
    }
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded)) {
      return { ok: false, status: 400, code: "relayInvalidPath", message: "Invalid API path segment" };
    }
  }
  let params;
  try {
    params = new URLSearchParams(query);
  } catch {
    return { ok: false, status: 400, code: "relayInvalidQuery", message: "Invalid query string" };
  }
  for (const key of params.keys()) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_QUERY_KEYS.includes(lower) || /(token|url|uri)$/.test(lower) || lower.includes("upstream")) {
      return { ok: false, status: 400, code: "relayQueryForbidden", message: "Query parameter is not allowed" };
    }
  }
  if (params.has("transport") && (params.getAll("transport").length !== 1 || params.get("transport") !== "poll")) {
    return { ok: false, status: 400, code: "relayPollOnly", message: "Only transport=poll is supported" };
  }
  return { ok: true, path, query, params, target: path + (query !== "" ? `?${query}` : "") };
}

function errorResult(status, code, message, origin, headers) {
  return { kind: "error", status, code, message, origin, headers };
}

function sanitizeHeaderValue(value, maxLength = MAX_HEADER_VALUE) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

function forbiddenClientHeader(headers) {
  for (const name of FORBIDDEN_FORWARD_HEADERS) {
    if (headers.has(name)) return name;
  }
  for (const name of headers.keys()) {
    if (name.toLowerCase().startsWith("x-pideck-")) return name;
  }
  return undefined;
}


function validPreflight(request, exchange) {
  const method = request.headers.get("access-control-request-method");
  const rawHeaders = request.headers.get("access-control-request-headers");
  if (typeof method !== "string" || !["GET", "POST"].includes(method) || (exchange && method !== "POST") || typeof rawHeaders !== "string") {
    return false;
  }
  const headers = rawHeaders
    .toLowerCase()
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (exchange) return headers.length === 1 && headers[0] === "content-type";
  return headers.length > 0 && headers.every((name) => name === "authorization" || name === "content-type") && headers.includes("authorization");
}

/**
 * Parse and authorize a public API request at the edge before any DO allocation.
 * options.trustedInternal is only set by the Durable Object after the Worker
 * has validated the public request and added x-pideck-* internal headers.
 */
export function parsePublicApiRequest(request, options = {}) {
  const trustedInternal = options.trustedInternal === true;
  const originHeader = request.headers.get("origin");
  let origin;
  if (originHeader !== null) {
    if (!isAllowedOrigin(originHeader)) {
      return errorResult(403, "relayOriginForbidden", "Origin is not allowed", undefined);
    }
    origin = originHeader;
  }

  const raw = rawTarget(request.url);
  if (!raw || raw.hash !== undefined) {
    return errorResult(400, "relayInvalidTarget", "Invalid request target", origin);
  }
  if (raw.path.length > MAX_PATH_LENGTH + 80 || RAW_DANGER_RE.test(raw.path) || raw.path.includes("//")) {
    return errorResult(400, "relayInvalidPath", "Invalid API path", origin);
  }
  const route = /^\/h\/([0-9a-f]{64})(\/api\/.*)$/.exec(raw.path);
  if (!route) {
    return errorResult(404, "relayNotFound", "Relay route not found", origin);
  }
  const hostId = route[1];
  const targetWithQuery = route[2] + (raw.query !== "" ? `?${raw.query}` : "");
  const target = validateApiTarget(targetWithQuery);
  if (!target.ok) {
    return errorResult(target.status, target.code, target.message, origin);
  }

  if (!trustedInternal) {
    if (request.headers.has("cookie")) {
      return errorResult(403, "relayCookieForbidden", "Cookies are not accepted", origin);
    }
    const forbidden = forbiddenClientHeader(request.headers);
    if (forbidden) {
      return errorResult(400, "relayHeaderForbidden", "Request header is not allowed", origin);
    }
    if (request.headers.has("content-encoding")) {
      return errorResult(400, "relayEncodingForbidden", "Content encoding is not supported", origin);
    }
  }

  const method = (request.method || "GET").toUpperCase();
  const exchange = isPairExchangePath(target.path);

  if (method === "OPTIONS") {
    if (!origin) return errorResult(403, "relayOriginRequired", "Origin is required for preflight", undefined);
    if (!validPreflight(request, exchange)) {
      return errorResult(403, "relayPreflightForbidden", "Mobile preflight is not allowed", origin);
    }
    return { kind: "preflight", origin, exchange, hostId };
  }

  if (method !== "GET" && method !== "POST") {
    return errorResult(405, "relayMethodNotAllowed", "Method not allowed", origin, { allow: "GET, POST" });
  }

  const contentTypeRaw = request.headers.get("content-type");
  let contentType;
  if (contentTypeRaw !== null) {
    contentType = sanitizeHeaderValue(contentTypeRaw, 256);
    if (!contentType) return errorResult(400, "relayInvalidHeader", "Invalid Content-Type", origin);
  }
  const acceptRaw = request.headers.get("accept");
  let accept;
  if (acceptRaw !== null) {
    accept = sanitizeHeaderValue(acceptRaw, 256);
    if (!accept) return errorResult(400, "relayInvalidHeader", "Invalid Accept", origin);
  }

  const authorization = request.headers.get("authorization");
  if (exchange) {
    if (method !== "POST") {
      return errorResult(405, "relayMethodNotAllowed", "Pair exchange requires POST", origin, { allow: "POST" });
    }
    if (authorization !== null) {
      return errorResult(403, "relayExchangeCredentialsForbidden", "Pair exchange must not include credentials", origin);
    }
    const baseType = contentType?.split(";")[0]?.trim().toLowerCase();
    if (baseType !== "application/json") {
      return errorResult(403, "relayExchangeJsonRequired", "Pair exchange requires JSON without credentials", origin);
    }
  } else if (!PDM_BEARER_RE.test(authorization ?? "")) {
    return errorResult(401, "relayDeviceTokenRequired", "A mobile device token is required", origin);
  }

  if (isStreamingApiPath(target.path) && target.params.get("transport") !== "poll") {
    return errorResult(400, "relayPollOnly", "Streaming endpoints require transport=poll", origin);
  }

  const bodyLimit = exchange ? MAX_PAIR_BODY : MAX_REQUEST_BODY;
  if (method === "GET" && request.body !== null) {
    return errorResult(400, "relayBodyNotAllowed", "GET requests must not include a body", origin);
  }
  const contentLengthRaw = request.headers.get("content-length");
  let contentLength;
  if (contentLengthRaw !== null) {
    if (!/^(0|[1-9][0-9]{0,9})$/.test(contentLengthRaw)) {
      return errorResult(400, "relayInvalidHeader", "Invalid Content-Length", origin);
    }
    contentLength = Number(contentLengthRaw);
    if (contentLength > bodyLimit) {
      return errorResult(413, "relayBodyTooLarge", "Request body is too large", origin);
    }
  }

  const headers = {};
  if (!exchange && authorization) headers.authorization = authorization;
  if (contentType) headers["content-type"] = contentType;
  if (accept) headers.accept = accept;
  if (origin) headers.origin = origin;

  return {
    kind: "api",
    hostId,
    path: target.path,
    query: target.query,
    target: target.target,
    method,
    origin,
    headers,
    exchange,
    bodyLimit,
    contentLength,
    timeoutKind: exchange ? "pair" : target.path === MOBILE_POLL_PATH ? "poll" : "request",
  };
}

/**
 * Validate a desktop connector WebSocket request before DO allocation.
 * Returns the raw host secret only for the Worker to hash and compare; the
 * secret is never passed to or stored by the Durable Object.
 */
export function parseConnectRequest(request) {
  const raw = rawTarget(request.url);
  if (!raw || raw.hash !== undefined) {
    return errorResult(400, "relayInvalidTarget", "Invalid request target", undefined);
  }
  if (raw.path.length > 512 || RAW_DANGER_RE.test(raw.path) || raw.path.includes("//")) {
    return errorResult(400, "relayInvalidPath", "Invalid connect path", undefined);
  }
  const route = /^\/v1\/hosts\/([0-9a-f]{64})\/connect$/.exec(raw.path);
  if (!route) {
    if (raw.path.startsWith("/v1/")) return errorResult(404, "relayNotFound", "Relay route not found", undefined);
    return errorResult(404, "relayNotFound", "Relay route not found", undefined);
  }
  if (raw.query !== "") {
    return errorResult(400, "relayQueryForbidden", "Connect query parameters are not allowed", undefined);
  }
  if (request.headers.get("origin") !== null) {
    return errorResult(403, "relayOriginForbidden", "Origin is not allowed", undefined);
  }
  if (request.headers.has("cookie")) {
    return errorResult(403, "relayCookieForbidden", "Cookies are not accepted", undefined);
  }
  const forbidden = forbiddenClientHeader(request.headers);
  if (forbidden) {
    return errorResult(400, "relayHeaderForbidden", "Request header is not allowed", undefined);
  }
  if ((request.method || "GET").toUpperCase() !== "GET") {
    return errorResult(405, "relayMethodNotAllowed", "Connect requires GET", undefined, { allow: "GET" });
  }
  if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
    return errorResult(426, "relayWebSocketRequired", "WebSocket upgrade required", undefined);
  }
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  if (!match) {
    return errorResult(401, "relayHostAuthFailed", "Host authentication failed", undefined);
  }
  return { kind: "connect", hostId: route[1], secret: match[1] };
}

export async function hostIdForSecret(secret) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export function isValidHostId(value) {
  return typeof value === "string" && HOST_ID_RE.test(value);
}

export function isValidHostSecret(value) {
  return typeof value === "string" && HOST_SECRET_RE.test(value);
}

export function bytesToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, Math.min(bytes.length, index + step)));
  }
  return btoa(binary);
}

export function base64ToBytes(text, maxBytes) {
  if (typeof text !== "string" || text.length === 0 || text.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    throw new Error("invalid base64 length");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) {
    throw new Error("invalid base64");
  }
  const binary = atob(text);
  if (binary.length > maxBytes) throw new Error("chunk too large");
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}
