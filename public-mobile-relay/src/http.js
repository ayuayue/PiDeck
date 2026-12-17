// HTTP response helpers shared by the Worker and the Durable Object.
// Public API responses are JSON-only: no HTML/JS content is ever served or
// relayed, and every response is marked no-store.

const FORWARDED_RESPONSE_HEADERS = new Set(["content-type", "etag", "x-vercel-ai-ui-message-stream"]);

export function isRelayJsonContentType(value) {
  if (typeof value !== "string") return true;
  const base = value.split(";")[0]?.trim().toLowerCase();
  return base === "application/json" || base === "text/json" || base.endsWith("+json");
}

export function sanitizeForwardedResponseHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object") return out;
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (!FORWARDED_RESPONSE_HEADERS.has(name)) continue;
    if (typeof rawValue !== "string" || rawValue.length === 0 || rawValue.length > 1024 || /[\u0000-\u001f\u007f]/.test(rawValue)) continue;
    out[name] = rawValue;
  }
  if (out["content-type"] && !isRelayJsonContentType(out["content-type"])) delete out["content-type"];
  if (!out["content-type"]) out["content-type"] = "application/json; charset=utf-8";
  return out;
}

export function applyCors(headers, origin) {
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers.vary = "Origin";
  }
  return headers;
}

export function jsonResponse(payload, status, options = {}) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(options.headers ?? {}),
  };
  applyCors(headers, options.origin);
  return new Response(JSON.stringify(payload), { status, headers });
}

export function errorResponse(error, options = {}) {
  const status = Number.isInteger(error.status) ? error.status : 500;
  const code = typeof error.code === "string" ? error.code : "relayError";
  const message = typeof error.message === "string" ? error.message : "Relay error";
  const headers = { ...(error.headers ?? {}), ...(options.headers ?? {}) };
  return jsonResponse({ error: { code, message } }, status, { ...options, headers });
}

export function preflightResponse(origin, options = {}) {
  const exchange = options.exchange === true;
  const headers = {
    "cache-control": "no-store",
    "access-control-allow-methods": exchange ? "POST" : "GET, POST",
    "access-control-allow-headers": exchange ? "Content-Type" : "Authorization, Content-Type",
  };
  return new Response(null, {
    status: 204,
    headers: applyCors(headers, origin),
  });
}

export function withNoStore(response, origin) {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("vary", "Origin");
  } else {
    headers.delete("access-control-allow-origin");
  }
  return new Response(response.body, { status: response.status, headers });
}
