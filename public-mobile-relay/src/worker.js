// Cloudflare Worker entry.
//
// Security boundary: the Worker validates request shape, Origin, host secret
// proof for desktop connections, and isolate limits before allocating a
// Durable Object. The DO never stores the host secret; it only stores the
// SHA-256-derived hostId and per-connection state.

import {
  PROTOCOL_VERSION,
  SERVICE_VERSION,
  hostIdForSecret,
  parsePublicApiRequest,
  parseConnectRequest,
  rawTarget,
  timingSafeEqualHex,
} from "./protocol.js";
import { errorResponse, jsonResponse, preflightResponse } from "./http.js";
import { RelayHost } from "./relayHost.js";

export { RelayHost };

const ISOLATE_WINDOW_MS = 60_000;

let isolateWindowStart = 0;
let isolateTotal = 0;
const isolateHost = new Map();
const isolateIps = new Map();
const isolateConnectIps = new Map();

function resetIsolateWindow(now) {
  if (now - isolateWindowStart >= ISOLATE_WINDOW_MS) {
    isolateWindowStart = now;
    isolateTotal = 0;
    isolateHost.clear();
    isolateIps.clear();
    isolateConnectIps.clear();
  }
}

/** In-memory, best-effort isolate limiter. It is NOT global or durable abuse control. */
function allowIsolateRequest(kind, hostId, ip) {
  const now = Date.now();
  resetIsolateWindow(now);
  if (isolateTotal >= 1200) return false;
  const hostCount = (isolateHost.get(hostId) ?? 0) + 1;
  if (hostCount > 600) return false;
  const ipCount = (isolateIps.get(ip) ?? 0) + 1;
  if (ipCount > (kind === "connect" ? 300 : 1200)) return false;
  let connectCount = 0;
  if (kind === "connect") {
    connectCount = (isolateConnectIps.get(ip) ?? 0) + 1;
    if (connectCount > 240) return false;
  }
  isolateTotal += 1;
  isolateHost.set(hostId, hostCount);
  isolateIps.set(ip, ipCount);
  if (kind === "connect") isolateConnectIps.set(ip, connectCount);
  return true;
}

function clientIp(request) {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

async function handleConnect(request, env, parsed, raw) {
  if (String(request.headers.get("origin") ?? "") !== "" && request.headers.has("origin")) {
    return errorResponse({ status: 403, code: "relayOriginForbidden", message: "Origin is not allowed" });
  }
  const digest = await hostIdForSecret(parsed.secret);
  if (!timingSafeEqualHex(parsed.hostId, digest)) {
    return errorResponse({ status: 401, code: "relayHostAuthFailed", message: "Host authentication failed" });
  }
  if (!allowIsolateRequest("connect", parsed.hostId, clientIp(request))) {
    return errorResponse({ status: 429, code: "relayRateLimited", message: "Too many requests" });
  }
  const headers = new Headers();
  headers.set("x-pideck-host-id", parsed.hostId);
  headers.set("x-pideck-connect", "1");
  const upgrade = request.headers.get("upgrade");
  if (upgrade) headers.set("upgrade", upgrade);
  headers.set("connection", "Upgrade");
  const cleaned = new Request(request.url, { method: "GET", headers });
  const stub = env.RELAY_HOSTS.get(env.RELAY_HOSTS.idFromName(parsed.hostId));
  return stub.fetch(cleaned);
}

async function handlePublicApi(request, env, parsed) {
  if (parsed.kind === "preflight") return preflightResponse(parsed.origin, { exchange: parsed.exchange });
  if (parsed.kind === "error") return errorResponse(parsed, { origin: parsed.origin });
  if (!allowIsolateRequest("api", parsed.hostId, clientIp(request))) {
    return errorResponse({ status: 429, code: "relayRateLimited", message: "Too many requests" }, { origin: parsed.origin });
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(parsed.headers)) headers.set(name, value);
  headers.set("x-pideck-host-id", parsed.hostId);
  headers.set("x-pideck-edge-api", "1");
  const hasBody = parsed.method !== "GET" && parsed.method !== "HEAD";
  const forward = new Request(request.url, {
    method: parsed.method,
    headers,
    body: hasBody ? request.body : null,
    ...(hasBody ? { duplex: "half" } : {}),
    signal: request.signal,
  });
  const stub = env.RELAY_HOSTS.get(env.RELAY_HOSTS.idFromName(parsed.hostId));
  return stub.fetch(forward);
}

export default {
  async fetch(request, env) {
    const raw = rawTarget(request.url);
    if (!raw) {
      return errorResponse({ status: 400, code: "relayInvalidTarget", message: "Invalid request target" });
    }
    const method = (request.method ?? "GET").toUpperCase();

    if (raw.path === "/health") {
      if (raw.query !== "" || method !== "GET") return errorResponse({ status: 405, code: "relayMethodNotAllowed", message: "Method not allowed" }, { headers: { allow: "GET" } });
      return jsonResponse({ version: SERVICE_VERSION, protocol: PROTOCOL_VERSION }, 200);
    }

    if (raw.path.startsWith("/h/")) {
      const parsed = parsePublicApiRequest(request);
      return handlePublicApi(request, env, parsed);
    }

    if (raw.path.startsWith("/v1/hosts/")) {
      const parsed = parseConnectRequest(request);
      if (parsed.kind === "error") return errorResponse(parsed);
      return handleConnect(request, env, parsed, raw);
    }

    return errorResponse({ status: 404, code: "relayNotFound", message: "Relay route not found" });
  },
};
