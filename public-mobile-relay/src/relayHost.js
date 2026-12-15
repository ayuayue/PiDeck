// Durable Object RelayHost: one active desktop WebSocket per host, finite
// request/response forwarding with bounded queues, generation isolation and
// persisted generation counter in SQLite. The host secret is never stored.

import {
  CHUNK_SIZE,
  MAX_AGGREGATE_MEMORY_BYTES,
  MAX_PAIR_BODY,
  MAX_PENDING_REQUESTS,
  MAX_REQUEST_BODY,
  MAX_RESPONSE_BODY,
  MAX_WS_FRAME_CHARS,
  REQUEST_BODY_MEMORY_FACTOR,
  REQUEST_MEMORY_OVERHEAD_BYTES,
  WINDOW_CHUNKS,
  base64ToBytes,
  bytesToBase64,
  isAllowedOrigin,
  isPairExchangePath,
  rawTarget,
  resolveTimeouts,
  validateApiTarget,
} from "./protocol.js";
import { errorResponse, sanitizeForwardedResponseHeaders } from "./http.js";

const WINDOW_MS = 60_000;
const MAX_WS_BUFFERED = 2 * 1024 * 1024;
const LIMITS = { http: 600, pair: 20, connect: 120, frames: 12_000 };

function jsonError(status, code, message, origin) {
  return errorResponse({ status, code, message }, { origin });
}

function safeSend(ws, frame) {
  if (!ws) return false;
  if (ws.readyState !== 1) return false;
  if (ws.bufferedAmount > MAX_WS_BUFFERED) return false;
  ws.send(JSON.stringify(frame));
  return true;
}

function cancelRequestBody(request, reason) {
  const body = request.body;
  if (!body) return;
  try {
    const pending = body.cancel(reason);
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {}
}

async function readBodyBounded(request, { limit, expectedLength, signal, desktopSignal, deadline }) {
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  let stopReason = null;
  let stopResolve;
  const stopPromise = new Promise((resolve) => {
    stopResolve = resolve;
  });
  const stop = (reason) => {
    if (stopReason) return;
    stopReason = reason;
    try {
      const pending = reader.cancel(reason);
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch {}
    stopResolve();
  };
  const onRequestAbort = () => stop("aborted");
  if (signal) {
    if (signal.aborted) stop("aborted");
    else signal.addEventListener("abort", onRequestAbort, { once: true });
  }
  const onDesktopAbort = () => stop("desktop-disconnected");
  if (desktopSignal) {
    if (desktopSignal.aborted) stop("desktop-disconnected");
    else desktopSignal.addEventListener("abort", onDesktopAbort, { once: true });
  }
  let timer = null;
  const remaining = deadline - Date.now();
  if (remaining <= 0) stop("timeout");
  else timer = setTimeout(() => stop("timeout"), remaining);

  const preallocated = Number.isInteger(expectedLength) && expectedLength >= 0;
  const out = preallocated ? new Uint8Array(expectedLength) : null;
  let offset = 0;
  const chunks = [];
  let total = 0;

  try {
    for (;;) {
      if (stopReason) return { ok: false, reason: stopReason };
      let readPromise;
      try {
        readPromise = reader.read();
      } catch {
        return { ok: false, reason: "aborted" };
      }
      const outcome = await Promise.race([
        readPromise.then((result) => ({ read: result }), () => ({ error: true })),
        stopPromise.then(() => ({ stopped: true })),
      ]);
      if (outcome.stopped || stopReason) return { ok: false, reason: stopReason ?? "aborted" };
      if (outcome.error) return { ok: false, reason: "aborted" };
      const { done, value } = outcome.read;
      if (done) {
        if (stopReason) return { ok: false, reason: stopReason };
        break;
      }
      if (!value || value.byteLength === 0) continue;
      const length = value.byteLength;
      total += length;
      if (total > limit) {
        stop("too-large");
        return { ok: false, reason: "too-large" };
      }
      if (preallocated) {
        if (offset + length > expectedLength) {
          stop("invalid");
          return { ok: false, reason: "invalid" };
        }
        out.set(value, offset);
        offset += length;
      } else {
        chunks.push(value);
      }
    }
    if (preallocated) {
      if (offset !== expectedLength) {
        return { ok: false, reason: "invalid" };
      }
      return { ok: true, bytes: out };
    }
    const bytes = new Uint8Array(total);
    let position = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, position);
      position += chunk.byteLength;
    }
    return { ok: true, bytes };
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onRequestAbort);
    if (desktopSignal) desktopSignal.removeEventListener("abort", onDesktopAbort);
    try {
      reader.releaseLock();
    } catch {}
  }
}

export class RelayHost {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.desktop = null;
    this.pending = new Map();
    this.activeRequests = 0;
    this.activeMemoryBytes = 0;
    this.schemaReady = false;
    this.rateWindowStart = 0;
    this.rateCounters = { http: 0, pair: 0, connect: 0, frames: 0 };
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    this.schemaReady = true;
  }

  allow(kind) {
    const now = Date.now();
    if (now - this.rateWindowStart >= WINDOW_MS) {
      this.rateWindowStart = now;
      this.rateCounters = { http: 0, pair: 0, connect: 0, frames: 0 };
    }
    this.rateCounters[kind] += 1;
    return this.rateCounters[kind] <= LIMITS[kind];
  }

  nextGeneration() {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec("SELECT value FROM meta WHERE key = 'generation'")
      .toArray();
    const current = rows.length > 0 ? Number(rows[0].value) : 0;
    const next = (Number.isFinite(current) ? current : 0) + 1;
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('generation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(next),
    );
    return next;
  }

  async fetch(request) {
    const raw = rawTarget(request.url);
    if (!raw) return jsonError(400, "relayInvalidTarget", "Invalid request target");

    const internalHostId = request.headers.get("x-pideck-host-id") ?? "";
    if (!/^[0-9a-f]{64}$/.test(internalHostId)) {
      return jsonError(400, "relayInvalidHost", "Invalid host");
    }
    const apiRoute = /^\/h\/([0-9a-f]{64})(\/api\/.*)$/.exec(raw.path);
    const connectPath = `/v1/hosts/${internalHostId}/connect`;

    if (request.headers.get("x-pideck-connect") === "1" && raw.path === connectPath) {
      return this.handleConnect(request, internalHostId);
    }
    if (request.headers.get("x-pideck-edge-api") === "1" && apiRoute && apiRoute[1] === internalHostId) {
      return this.handleApi(request, internalHostId, apiRoute[2], raw.query);
    }
    return jsonError(404, "relayNotFound", "Relay route not found");
  }

  handleConnect(request, hostId) {
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return jsonError(426, "relayWebSocketRequired", "WebSocket upgrade required");
    }
    if (!this.allow("connect")) {
      return jsonError(429, "relayRateLimited", "Too many connections");
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const abortController = new AbortController();

    this.ensureSchema();
    const generation = this.nextGeneration();
    const previous = this.desktop;
    if (previous) {
      this.desktop = null;
      try {
        previous.abortController.abort();
      } catch {}
      this.failAllPending({ status: 502, code: "relayHostReplaced", message: "Desktop connection was replaced" });
      try {
        previous.ws.close(4001, "replaced");
      } catch {}
    }

    const connection = { ws: server, gen: generation, hostId, abortController };
    this.desktop = connection;

    server.accept();
    server.addEventListener("message", (event) => {
      if (this.desktop !== connection) return;
      this.onDesktopMessage(connection, event.data);
    });
    const drop = () => {
      if (this.desktop !== connection) return;
      this.desktop = null;
      try {
        abortController.abort();
      } catch {}
      this.failAllPending({ status: 502, code: "relayDesktopDisconnected", message: "Desktop disconnected" });
      try {
        server.close(1001, "desktop disconnected");
      } catch {}
    };
    server.addEventListener("close", drop);
    server.addEventListener("error", drop);

    safeSend(server, { type: "ready", protocol: 1, generation });
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleApi(request, hostId, apiPathWithQuery, query) {
    const origin = this.originOf(request);
    const rejectBeforeBody = (status, code, message) => {
      cancelRequestBody(request, code);
      return jsonError(status, code, message, origin);
    };
    if (!this.allow("http")) {
      return rejectBeforeBody(429, "relayRateLimited", "Too many requests");
    }
    const target = validateApiTarget(apiPathWithQuery + (query !== "" ? `?${query}` : ""));
    if (!target.ok) {
      return rejectBeforeBody(target.status, target.code, target.message);
    }
    if (request.headers.get("origin") !== null && !origin) {
      return rejectBeforeBody(403, "relayOriginForbidden", "Origin is not allowed");
    }
    if (request.headers.has("cookie")) {
      return rejectBeforeBody(403, "relayCookieForbidden", "Cookies are not accepted");
    }
    const method = (request.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "POST") {
      return rejectBeforeBody(405, "relayMethodNotAllowed", "Method not allowed");
    }
    const exchange = isPairExchangePath(target.path);
    if (exchange) {
      if (!this.allow("pair")) return rejectBeforeBody(429, "relayRateLimited", "Too many pair exchanges");
      if (method !== "POST") return rejectBeforeBody(405, "relayMethodNotAllowed", "Pair exchange requires POST");
    }
    const bodyLimit = exchange ? MAX_PAIR_BODY : MAX_REQUEST_BODY;
    const contentLengthRaw = request.headers.get("content-length");
    let contentLength;
    if (contentLengthRaw !== null) {
      if (!/^(0|[1-9][0-9]{0,9})$/.test(contentLengthRaw)) {
        return rejectBeforeBody(400, "relayInvalidHeader", "Invalid Content-Length");
      }
      contentLength = Number(contentLengthRaw);
      if (contentLength > bodyLimit) {
        return rejectBeforeBody(413, "relayBodyTooLarge", "Request body is too large");
      }
    }

    const desktop = this.desktop;
    if (!desktop) {
      return rejectBeforeBody(502, "relayDesktopOffline", "Desktop is not connected");
    }
    // Reserve a bounded request slot and aggregate memory budget before any body read.
    if (this.activeRequests >= MAX_PENDING_REQUESTS) {
      return rejectBeforeBody(503, "relayBusy", "Too many concurrent requests");
    }
    const bodyReservation = method === "POST"
      ? (contentLength !== undefined ? contentLength : bodyLimit) * REQUEST_BODY_MEMORY_FACTOR
      : 0;
    const memoryReservation = REQUEST_MEMORY_OVERHEAD_BYTES + bodyReservation;
    if (this.activeMemoryBytes + memoryReservation > MAX_AGGREGATE_MEMORY_BYTES) {
      return rejectBeforeBody(503, "relayBusy", "Relay memory budget is exhausted");
    }
    this.activeRequests += 1;
    this.activeMemoryBytes += memoryReservation;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeRequests = Math.max(0, this.activeRequests - 1);
      this.activeMemoryBytes = Math.max(0, this.activeMemoryBytes - memoryReservation);
    };

    const timeouts = resolveTimeouts(this.env);
    const timeoutKind = exchange ? "pair" : target.path === "/api/mobile/poll" ? "poll" : "request";
    const timeoutMs = timeoutKind === "pair" ? timeouts.pairMs : timeoutKind === "poll" ? timeouts.pollMs : timeouts.requestMs;
    const bodyDeadline = Date.now() + timeouts.bodyMs;

    try {
      let bytes;
      if (method === "POST") {
        const body = await readBodyBounded(request, {
          limit: bodyLimit,
          expectedLength: contentLength,
          signal: request.signal,
          desktopSignal: desktop.abortController.signal,
          deadline: bodyDeadline,
        });
        if (!body.ok) {
          release();
          if (body.reason === "too-large") return jsonError(413, "relayBodyTooLarge", "Request body is too large", origin);
          if (body.reason === "timeout") return jsonError(504, "relayTimeout", "Request body timed out", origin);
          if (body.reason === "desktop-disconnected") return jsonError(502, "relayDesktopDisconnected", "Desktop disconnected", origin);
          if (body.reason === "invalid") return jsonError(400, "relayInvalidBody", "Request body does not match Content-Length", origin);
          return jsonError(499, "relayRequestCancelled", "Client cancelled the request", origin);
        }
        bytes = body.bytes;
      } else {
        bytes = new Uint8Array(0);
      }

      if (this.desktop !== desktop) {
        release();
        return jsonError(502, "relayDesktopDisconnected", "Desktop disconnected", origin);
      }
      const headers = {};
      const contentType = request.headers.get("content-type");
      const accept = request.headers.get("accept");
      if (!exchange) {
        const auth = request.headers.get("authorization");
        if (typeof auth === "string" && auth.length <= 512) headers.authorization = auth;
      }
      if (contentType && contentType.length <= 256) headers["content-type"] = contentType;
      if (accept && accept.length <= 256) headers.accept = accept;
      if (origin) headers.origin = origin;

      const result = await this.dispatch({
        hostId,
        method,
        target: target.target,
        path: target.path,
        query: target.query,
        headers,
        body: bytes,
        origin,
        exchange,
        timeoutMs,
        deadline: Date.now() + timeoutMs,
        signal: request.signal,
        release,
      });
      if (result.kind === "error") {
        release();
        return jsonError(result.status, result.code, result.message, origin);
      }
      return new Response(result.stream, { status: result.status, headers: result.headers });
    } catch {
      release();
      return jsonError(500, "relayError", "Relay error", origin);
    }
  }

  originOf(request) {
    const value = request.headers.get("origin");
    return isAllowedOrigin(value) ? value : undefined;
  }

  dispatch({ hostId, method, target, headers, body, origin, exchange, timeoutMs, deadline, signal, release }) {
    const desktop = this.desktop;
    const id = crypto.randomUUID().replace(/-/g, "");
    let resolveHead;
    const headPromise = new Promise((resolve) => {
      resolveHead = resolve;
    });
    const pending = {
      id,
      generation: desktop.gen,
      hostId,
      exchange,
      origin,
      method,
      target,
      requestHeaders: headers,
      bodyLength: body.byteLength,
      timeoutMs,
      timer: null,
      finished: false,
      headSent: false,
      reqEnded: false,
      stream: null,
      controller: null,
      status: 0,
      responseHeaders: null,
      receivedChunks: 0,
      receivedBytes: 0,
      ackedChunks: 0,
      pullCredit: 0,
      resolveHead,
      signal,
      onAbort: null,
      release,
    };
    pending.timer = setTimeout(() => {
      this.failPending(pending, { status: 504, code: "relayTimeout", message: "Upstream request timed out" }, true);
    }, Math.max(0, (deadline ?? Date.now() + timeoutMs) - Date.now()));
    if (signal) {
      pending.onAbort = () => {
        this.failPending(pending, { status: 499, code: "relayRequestCancelled", message: "Client cancelled the request" }, true);
      };
      if (signal.aborted) {
        pending.onAbort();
        return headPromise;
      }
      signal.addEventListener("abort", pending.onAbort, { once: true });
    }
    this.pending.set(id, pending);

    this.sendReq(desktop, pending, body)
      .then((ok) => {
        if (!ok) {
          this.failPending(pending, { status: 502, code: "relayDesktopDisconnected", message: "Desktop disconnected" }, false);
        }
      })
      .catch(() => {
        this.failPending(pending, { status: 502, code: "relayDesktopDisconnected", message: "Desktop disconnected" }, false);
      });
    return headPromise;
  }

  async sendReq(desktop, pending, body) {
    const ws = desktop.ws;
    if (!safeSend(ws, { type: "req-start", id: pending.id, method: pending.method, target: pending.target, headers: pending.requestHeaders })) {
      return false;
    }
    let seq = 0;
    let offset = 0;
    while (offset < body.byteLength) {
      if (pending.finished || this.desktop !== desktop) return false;
      if (ws.readyState !== 1) return false;
      if (ws.bufferedAmount > MAX_WS_BUFFERED) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        continue;
      }
      const slice = body.subarray(offset, Math.min(body.byteLength, offset + CHUNK_SIZE));
      if (!safeSend(ws, { type: "req-chunk", id: pending.id, seq, data: bytesToBase64(slice) })) return false;
      seq += 1;
      offset += CHUNK_SIZE;
    }
    if (pending.finished || this.desktop !== desktop) return false;
    if (!safeSend(ws, { type: "req-end", id: pending.id })) return false;
    pending.reqEnded = true;
    return true;
  }

  onDesktopMessage(connection, data) {
    if (this.desktop !== connection) return;
    if (!this.allow("frames")) {
      try {
        connection.ws.close(1008, "rate limit");
      } catch {}
      this.desktop = null;
      try {
        connection.abortController.abort();
      } catch {}
      this.failAllPending({ status: 429, code: "relayRateLimited", message: "Too many frames" });
      return;
    }
    if (typeof data !== "string" || data.length > MAX_WS_FRAME_CHARS) {
      this.protocolViolation(connection);
      return;
    }
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      this.protocolViolation(connection);
      return;
    }
    if (!frame || typeof frame !== "object" || typeof frame.type !== "string") {
      this.protocolViolation(connection);
      return;
    }
    if (frame.type === "ping") {
      safeSend(connection.ws, { type: "pong" });
      return;
    }
    const pending = typeof frame.id === "string" ? this.pending.get(frame.id) : undefined;
    if (!pending) return;
    if (pending.generation !== connection.gen) return;

    if (frame.type === "res-start") this.onResStart(connection, pending, frame);
    else if (frame.type === "res-chunk") this.onResChunk(connection, pending, frame);
    else if (frame.type === "res-end") this.onResEnd(connection, pending);
    else if (frame.type === "res-error") this.onResError(pending, frame);
    else this.protocolViolation(connection);
  }

  protocolViolation(connection) {
    if (this.desktop !== connection) return;
    this.desktop = null;
    try {
      connection.abortController.abort();
    } catch {}
    this.failAllPending({ status: 502, code: "relayProtocolError", message: "Invalid desktop protocol frame" });
    try {
      connection.ws.close(1008, "protocol error");
    } catch {}
  }

  onResStart(connection, pending, frame) {
    if (pending.headSent || pending.finished) return this.protocolViolation(connection);
    const status = frame.status;
    if (!Number.isInteger(status) || status < 200 || status > 599) return this.protocolViolation(connection);
    if (status >= 300 && status < 400) {
      this.failPending(pending, { status: 502, code: "relayRedirectForbidden", message: "Redirects are not allowed" }, true);
      return;
    }
    const rawHeaders = frame.headers && typeof frame.headers === "object" ? frame.headers : {};
    for (const [name, value] of Object.entries(rawHeaders)) {
      if (name.toLowerCase() === "content-type" && typeof value === "string") {
        const base = value.split(";")[0].trim().toLowerCase();
        if (!(base === "application/json" || base === "text/json" || base.endsWith("+json"))) {
          this.failPending(pending, { status: 502, code: "relayContentTypeForbidden", message: "Only JSON API responses are allowed" }, true);
          return;
        }
      }
    }
    const headers = sanitizeForwardedResponseHeaders(rawHeaders);
    headers["cache-control"] = "no-store";
    if (pending.origin) {
      headers["access-control-allow-origin"] = pending.origin;
      headers.vary = "Origin";
    }
    pending.status = status;
    pending.responseHeaders = headers;
    pending.headSent = true;
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    const stream = new ReadableStream({
      start: (controller) => {
        pending.controller = controller;
      },
      pull: () => {
        if (pending.finished) return;
        pending.pullCredit += 1;
        this.flushAck(connection, pending);
      },
      cancel: () => {
        this.failPending(pending, { status: 499, code: "relayRequestCancelled", message: "Client cancelled the response" }, true);
      },
    });
    pending.stream = stream;
    pending.resolveHead({ kind: "stream", stream, status, headers });
  }

  flushAck(connection, pending) {
    if (pending.finished || !pending.headSent) return;
    if (pending.pullCredit <= 0) return;
    if (pending.receivedChunks <= pending.ackedChunks) return;
    pending.pullCredit -= 1;
    pending.ackedChunks = pending.receivedChunks;
    safeSend(connection.ws, { type: "res-ack", id: pending.id, count: pending.ackedChunks });
  }

  onResChunk(connection, pending, frame) {
    if (!pending.headSent || pending.finished || !pending.controller) return this.protocolViolation(connection);
    if (connection.ws.bufferedAmount > MAX_WS_BUFFERED) {
      this.failPending(pending, { status: 503, code: "relayBusy", message: "Relay is congested" }, true);
      return;
    }
    if (frame.seq !== pending.receivedChunks) return this.protocolViolation(connection);
    let bytes;
    try {
      bytes = base64ToBytes(frame.data, CHUNK_SIZE);
    } catch {
      return this.protocolViolation(connection);
    }
    if (pending.receivedBytes + bytes.byteLength > MAX_RESPONSE_BODY) {
      this.failPending(pending, { status: 502, code: "relayResponseTooLarge", message: "Response body is too large" }, true);
      return;
    }
    pending.receivedBytes += bytes.byteLength;
    pending.receivedChunks += 1;
    try {
      pending.controller.enqueue(bytes);
    } catch {
      this.failPending(pending, { status: 499, code: "relayRequestCancelled", message: "Response stream is closed" }, true);
      return;
    }
    this.flushAck(connection, pending);
  }

  onResEnd(connection, pending) {
    if (!pending.headSent || pending.finished || !pending.controller) return this.protocolViolation(connection);
    try {
      pending.controller.close();
    } catch {}
    this.finishPending(pending);
  }

  onResError(pending, frame) {
    let status = Number.isInteger(frame.status) && frame.status >= 400 && frame.status <= 599 ? frame.status : 502;
    if (status === 401) status = 401;
    const code = typeof frame.code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(frame.code) ? frame.code : "relayUpstreamError";
    const message = typeof frame.message === "string" && frame.message.length > 0 && frame.message.length <= 256 ? frame.message : "Upstream error";
    this.failPending(pending, { status, code, message }, false);
  }

  failPending(pending, error, notifyDesktop) {
    if (pending.finished) return;
    if (notifyDesktop) {
      const desktop = this.desktop;
      if (desktop && desktop.gen === pending.generation) {
        safeSend(desktop.ws, { type: "req-cancel", id: pending.id });
      }
    }
    const hadHead = pending.headSent;
    pending.finished = true;
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener("abort", pending.onAbort);
    this.pending.delete(pending.id);
    pending.release?.();
    if (!hadHead) {
      pending.resolveHead({ kind: "error", status: error.status, code: error.code, message: error.message });
    } else if (pending.controller) {
      try {
        pending.controller.error(new Error(error.code));
      } catch {}
    }
  }

  finishPending(pending) {
    if (pending.finished) return;
    pending.finished = true;
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener("abort", pending.onAbort);
    this.pending.delete(pending.id);
    pending.release?.();
  }

  failAllPending(error) {
    for (const pending of Array.from(this.pending.values())) {
      this.failPending(pending, error, false);
    }
  }
}
