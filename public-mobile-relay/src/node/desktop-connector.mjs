#!/usr/bin/env node
// Node reference desktop connector for the PiDeck public mobile relay.
//
// Forwarding rules:
// - connect only to the relay origin explicitly supplied by the operator
// - forward upstream ONLY to http://127.0.0.1:<explicit port><validated /api/...>
// - never let a relay frame choose the upstream host, never replay POST bodies
// - credentials are supplied by the caller (file-loaded for CLI, memory in tests)

import { createRequire } from "node:module";
import http from "node:http";
import { pathToFileURL } from "node:url";
import {
  CHUNK_SIZE,
  MAX_PAIR_BODY,
  MAX_REQUEST_BODY,
  MAX_RESPONSE_BODY,
  MAX_WS_FRAME_CHARS,
  PDM_BEARER_RE,
  WINDOW_CHUNKS,
  base64ToBytes,
  isAllowedOrigin,
  isPairExchangePath,
  validateApiTarget,
} from "../protocol.js";
import {
  loadHostCredentials,
  normalizeRelayOrigin,
  relayWebSocketUrl,
  validateCredentials,
} from "./credentials.mjs";

function defaultWebSocket() {
  // The desktop app injects Node's global WebSocket. The CLI and relay tests still use ws.
  const spec = ["w", "s"].join("");
  return createRequire(import.meta.url)(spec);
}

const LOCAL_HOST = "127.0.0.1";
const LOCAL_REQUEST_DEADLINE_MS = 180_000;
const ALLOWED_FRAME_HEADERS = new Set(["authorization", "content-type", "accept", "origin"]);
const FORWARDED_RESPONSE_HEADERS = ["content-type", "etag", "x-vercel-ai-ui-message-stream"];

function isJsonContentType(value) {
  const base = String(value).split(";")[0]?.trim().toLowerCase();
  return base === "application/json" || base === "text/json" || base.endsWith("+json");
}

function sanitizeValue(value, maxLength = 1024) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

function validateFrameHeaders(raw, exchange) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const headers = {};
  for (const [rawName, rawValue] of Object.entries(raw)) {
    const name = rawName.toLowerCase();
    if (!ALLOWED_FRAME_HEADERS.has(name)) return null;
    const value = sanitizeValue(rawValue, 512);
    if (!value) return null;
    headers[name] = value;
  }
  if (headers.origin !== undefined && !isAllowedOrigin(headers.origin)) return null;
  if (exchange) {
    if (headers.authorization !== undefined) return null;
    if (!headers["content-type"]) return null;
    if (headers["content-type"].split(";")[0].trim().toLowerCase() !== "application/json") return null;
  } else {
    if (!PDM_BEARER_RE.test(headers.authorization ?? "")) return null;
  }
  return headers;
}

export class DesktopConnector {
  constructor(options) {
    const creds = validateCredentials({ hostId: options.hostId, hostSecret: options.hostSecret });
    this.relayOrigin = normalizeRelayOrigin(options.relayOrigin);
    this.hostId = creds.hostId;
    this.hostSecret = creds.hostSecret;
    if (!Number.isInteger(options.localPort) || options.localPort < 1 || options.localPort > 65535) {
      throw new Error("An explicit local phone API port is required");
    }
    this.localPort = options.localPort;
    this.reconnect = options.reconnect !== false;
    this.reconnectDelayMs = Number.isFinite(options.reconnectDelayMs) ? Math.max(50, options.reconnectDelayMs) : 500;
    this.onStatus = typeof options.onStatus === "function" ? options.onStatus : () => {};
    this.ws = null;
    this.ready = false;
    this.stopped = false;
    this.replaced = false;
    this.generation = 0;
    this.requests = new Map();
    this.reconnectTimer = null;
    this.wsUrl = relayWebSocketUrl(this.relayOrigin, this.hostId);
    this.WebSocketImpl = typeof options.WebSocketImpl === "function" ? options.WebSocketImpl : defaultWebSocket();
  }

  connect() {
    if (this.stopped) return Promise.reject(new Error("Connector stopped"));
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      this.ready = false;
      const ws = new this.WebSocketImpl(this.wsUrl, {
        headers: { Authorization: `Bearer ${this.hostSecret}` },
        followRedirects: false,
        perMessageDeflate: false,
        maxPayload: MAX_WS_FRAME_CHARS * 2,
        handshakeTimeout: 15_000,
      });
      this.ws = ws;
      const handshakeTimer = setTimeout(() => {
        try {
          ws.terminate();
        } catch {}
        if (!settled) {
          settled = true;
          reject(new Error("Relay connect handshake timed out"));
        }
      }, 15_000);

      const failConnect = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(handshakeTimer);
        reject(new Error(message));
      };

      ws.on("unexpected-response", (req, res) => {
        const status = res.statusCode;
        let cleanedUp = false;
        const cleanup = () => {
          if (cleanedUp) return;
          cleanedUp = true;
          try {
            res.destroy();
          } catch {}
          try {
            req.destroy();
          } catch {}
          try {
            ws.terminate();
          } catch {}
        };
        res.on("error", cleanup);
        res.on("aborted", cleanup);
        res.once("close", cleanup);
        res.once("end", cleanup);
        res.resume();
        failConnect(`Relay rejected connect with HTTP ${status}`);
      });
      ws.on("error", (error) => {
        failConnect(`Relay connection error: ${error?.code ?? "unknown"}`);
      });
      ws.on("open", () => {});
      ws.on("message", (data, isBinary) => {
        if (this.ws !== ws) return;
        if (isBinary) {
          this.closeSocket(ws, 1008, "protocol error");
          return;
        }
        const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
        if (text.length > MAX_WS_FRAME_CHARS) {
          this.closeSocket(ws, 1008, "protocol error");
          return;
        }
        let frame;
        try {
          frame = JSON.parse(text);
        } catch {
          this.closeSocket(ws, 1008, "protocol error");
          return;
        }
        if (!frame || typeof frame !== "object" || typeof frame.type !== "string") {
          this.closeSocket(ws, 1008, "protocol error");
          return;
        }
        if (frame.type === "ready") {
          if (frame.protocol !== 1 || !Number.isInteger(frame.generation) || frame.generation < 1) {
            this.closeSocket(ws, 1008, "protocol error");
            return;
          }
          this.ready = true;
          this.generation = frame.generation;
          clearTimeout(handshakeTimer);
          if (!settled) {
            settled = true;
            this.onStatus({ type: "ready", generation: frame.generation });
            resolve({ generation: frame.generation });
          }
          return;
        }
        if (!this.ready) return;
        this.handleFrame(ws, frame);
      });
      ws.on("close", (code) => {
        clearTimeout(handshakeTimer);
        if (this.ws === ws) this.ws = null;
        const wasReady = this.ready;
        const wasSettled = settled;
        this.ready = false;
        this.abortAllRequests();
        if (!settled) {
          settled = true;
          reject(new Error(`Relay closed the connection (code ${code})`));
        }
        if (code === 4001) this.replaced = true;
        this.onStatus({ type: "closed", code, replaced: code === 4001, willReconnect: this.shouldReconnect() });
        if (wasReady || !wasSettled) this.scheduleReconnect();
      });
    });
  }

  shouldReconnect() {
    return this.reconnect && !this.stopped && !this.replaced;
  }

  scheduleReconnect() {
    if (!this.shouldReconnect() || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shouldReconnect()) return;
      this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, this.reconnectDelayMs);
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    this.abortAllRequests();
    if (ws) {
      try {
        ws.close(1000, "stopped");
      } catch {}
      try {
        ws.terminate();
      } catch {}
    }
  }

  closeSocket(ws, code, reason) {
    try {
      ws.close(code, reason);
    } catch {}
  }

  sendFrame(state, frame) {
    if (state.done || this.ws !== state.socket || !this.ready) return false;
    if (state.socket.readyState !== WebSocket.OPEN) return false;
    state.socket.send(JSON.stringify(frame));
    return true;
  }

  handleFrame(socket, frame) {
    if (frame.type === "ping") {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (frame.type === "req-start") return this.onReqStart(socket, frame);
    if (frame.type === "req-chunk") return this.onReqChunk(socket, frame);
    if (frame.type === "req-end") return this.onReqEnd(socket, frame);
    if (frame.type === "req-cancel") return this.onReqCancel(frame);
    if (frame.type === "res-ack") return this.onResAck(socket, frame);
    this.protocolViolation(socket);
  }

  protocolViolation(socket) {
    this.closeSocket(socket, 1008, "protocol error");
  }

  onReqStart(socket, frame) {
    if (typeof frame.id !== "string" || !/^[0-9a-f]{32}$/.test(frame.id)) return this.protocolViolation(socket);
    if (this.requests.has(frame.id)) return this.protocolViolation(socket);
    if (frame.method !== "GET" && frame.method !== "POST") return this.protocolViolation(socket);
    if (typeof frame.target !== "string") return this.protocolViolation(socket);
    const target = validateApiTarget(frame.target);
    if (!target.ok) {
      this.sendImmediateError(socket, frame.id, target.status, target.code, target.message);
      return;
    }
    const exchange = isPairExchangePath(target.path);
    if (exchange && frame.method !== "POST") {
      this.sendImmediateError(socket, frame.id, 405, "relayMethodNotAllowed", "Pair exchange requires POST");
      return;
    }
    const headers = validateFrameHeaders(frame.headers, exchange);
    if (!headers) return this.protocolViolation(socket);
    if (this.requests.size >= 64) {
      this.sendImmediateError(socket, frame.id, 503, "relayBusy", "Too many concurrent requests");
      return;
    }
    const state = {
      id: frame.id,
      socket,
      method: frame.method,
      target: target.target,
      path: target.path,
      query: target.query,
      headers,
      exchange,
      bodyLimit: exchange ? MAX_PAIR_BODY : MAX_REQUEST_BODY,
      chunks: [],
      bodyBytes: 0,
      nextSeq: 0,
      bodyTooLarge: false,
      upstreamReq: null,
      upstreamRes: null,
      localTimer: null,
      done: false,
      responseStarted: false,
      sentEnd: false,
      sentChunks: 0,
      ackedChunks: 0,
      buffer: Buffer.alloc(0),
      resEnded: false,
      receivedBytes: 0,
    };
    this.requests.set(frame.id, state);
  }

  sendImmediateError(socket, id, status, code, message) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "res-error", id, status, code, message }));
    }
  }

  onReqChunk(socket, frame) {
    const state = typeof frame.id === "string" ? this.requests.get(frame.id) : undefined;
    if (!state) return;
    if (state.socket !== socket || state.responseStarted || state.done) return this.protocolViolation(socket);
    if (frame.seq !== state.nextSeq) return this.protocolViolation(socket);
    let bytes;
    try {
      bytes = base64ToBytes(frame.data, CHUNK_SIZE);
    } catch {
      return this.protocolViolation(socket);
    }
    state.nextSeq += 1;
    state.bodyBytes += bytes.byteLength;
    if (state.bodyBytes > state.bodyLimit) {
      this.sendImmediateError(socket, state.id, 413, "relayBodyTooLarge", "Request body is too large");
      this.cleanupState(state, true);
      return;
    }
    state.chunks.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }

  onReqEnd(socket, frame) {
    const state = typeof frame.id === "string" ? this.requests.get(frame.id) : undefined;
    if (!state) return;
    if (state.socket !== socket || state.responseStarted || state.done) return this.protocolViolation(socket);
    const body = state.chunks.length === 1 ? state.chunks[0] : Buffer.concat(state.chunks);
    state.chunks = [];
    this.startLocalRequest(state, body);
  }

  onReqCancel(frame) {
    const state = typeof frame.id === "string" ? this.requests.get(frame.id) : undefined;
    if (!state) return;
    this.cleanupState(state, true);
  }

  onResAck(socket, frame) {
    const state = typeof frame.id === "string" ? this.requests.get(frame.id) : undefined;
    if (!state) return;
    if (state.socket !== socket) return;
    if (!Number.isInteger(frame.count) || frame.count < 0 || frame.count > state.sentChunks) return this.protocolViolation(socket);
    if (frame.count < state.ackedChunks) return this.protocolViolation(socket);
    state.ackedChunks = frame.count;
    this.pump(state);
    if (state.upstreamRes && !state.resEnded && !state.done) {
      const outstanding = state.sentChunks - state.ackedChunks;
      if (state.buffer.length < CHUNK_SIZE * 2 && outstanding < WINDOW_CHUNKS) state.upstreamRes.resume();
    }
  }

  startLocalRequest(state, body) {
    if (state.done) return;
    state.upstreamReq = null;
    const headers = { ...state.headers };
    if (state.method === "POST") headers["content-length"] = String(body.byteLength);
    const options = {
      host: LOCAL_HOST,
      port: this.localPort,
      method: state.method,
      path: state.target,
      headers,
      agent: false,
    };
    let req;
    try {
      req = http.request(options, (res) => this.onLocalResponse(state, res));
    } catch {
      this.sendResError(state, 502, "relayUpstreamUnavailable", "Local phone API unavailable");
      this.cleanupState(state, true);
      return;
    }
    state.upstreamReq = req;
    state.localTimer = setTimeout(() => {
      if (state.done) return;
      this.sendResError(state, 504, "relayLocalTimeout", "Local phone API timed out");
      this.cleanupState(state, true);
    }, LOCAL_REQUEST_DEADLINE_MS);
    req.on("error", () => {
      if (state.done) return;
      this.sendResError(state, 502, "relayUpstreamUnavailable", "Local phone API unavailable");
      this.cleanupState(state, true);
    });
    req.end(body);
  }

  onLocalResponse(state, res) {
    if (state.done) {
      res.resume();
      return;
    }
    state.upstreamRes = res;
    const status = res.statusCode ?? 502;
    if (status >= 300 && status < 400) {
      res.resume();
      this.sendResError(state, 502, "relayRedirectForbidden", "Redirects are not allowed");
      this.cleanupState(state, true);
      return;
    }
    if (status < 200 || status > 599) {
      res.resume();
      this.sendResError(state, 502, "relayUpstreamError", "Invalid upstream status");
      this.cleanupState(state, true);
      return;
    }
    const rawContentType = res.headers["content-type"];
    const contentType = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
    if (contentType !== undefined && !isJsonContentType(contentType)) {
      res.resume();
      this.sendResError(state, 502, "relayContentTypeForbidden", "Only JSON API responses are allowed");
      this.cleanupState(state, true);
      return;
    }
    const headers = {};
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const raw = res.headers[name];
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== "string") continue;
      if (name === "content-type" && !isJsonContentType(value)) continue;
      const safe = sanitizeValue(value, 1024);
      if (safe) headers[name] = safe;
    }
    if (!headers["content-type"]) headers["content-type"] = "application/json; charset=utf-8";
    state.responseStarted = true;
    state.buffer = Buffer.alloc(0);
    state.sentChunks = 0;
    state.ackedChunks = 0;
    state.resEnded = false;
    if (!this.sendFrame(state, { type: "res-start", id: state.id, status, headers })) {
      this.cleanupState(state, true);
      return;
    }
    res.on("data", (chunk) => {
      if (state.done) return;
      state.receivedBytes += chunk.byteLength;
      if (state.receivedBytes > MAX_RESPONSE_BODY) {
        this.sendResError(state, 502, "relayResponseTooLarge", "Response body is too large");
        this.cleanupState(state, true);
        return;
      }
      state.buffer = state.buffer.byteLength === 0 ? chunk : Buffer.concat([state.buffer, chunk]);
      this.pump(state);
      if (!state.done && !state.resEnded) {
        const outstanding = state.sentChunks - state.ackedChunks;
        if (state.buffer.byteLength >= CHUNK_SIZE * 2 || outstanding >= WINDOW_CHUNKS) res.pause();
      }
    });
    res.on("end", () => {
      if (state.done) return;
      state.resEnded = true;
      this.pump(state);
    });
    res.on("error", () => {
      if (state.done || state.sentEnd) return;
      this.sendResError(state, 502, "relayUpstreamError", "Local phone API response failed");
      this.cleanupState(state, true);
    });
    res.on("close", () => {
      if (state.done || state.resEnded) return;
      this.sendResError(state, 502, "relayUpstreamError", "Local phone API response closed early");
      this.cleanupState(state, true);
    });
  }

  pump(state) {
    if (state.done || !state.responseStarted) return;
    const socket = state.socket;
    if (socket.readyState !== WebSocket.OPEN) {
      this.cleanupState(state, true);
      return;
    }
    for (;;) {
      const outstanding = state.sentChunks - state.ackedChunks;
      if (state.buffer.byteLength >= CHUNK_SIZE) {
        if (outstanding >= WINDOW_CHUNKS) break;
        const chunk = state.buffer.subarray(0, CHUNK_SIZE);
        state.buffer = state.buffer.subarray(CHUNK_SIZE);
        socket.send(JSON.stringify({
          type: "res-chunk",
          id: state.id,
          seq: state.sentChunks,
          data: Buffer.from(chunk).toString("base64"),
        }));
        state.sentChunks += 1;
        continue;
      }
      if (state.resEnded) {
        if (outstanding >= WINDOW_CHUNKS) break;
        if (state.buffer.byteLength > 0) {
          socket.send(JSON.stringify({
            type: "res-chunk",
            id: state.id,
            seq: state.sentChunks,
            data: Buffer.from(state.buffer).toString("base64"),
          }));
          state.sentChunks += 1;
          state.buffer = Buffer.alloc(0);
        }
        socket.send(JSON.stringify({ type: "res-end", id: state.id }));
        state.sentEnd = true;
        this.cleanupState(state, false);
        break;
      }
      break;
    }
  }

  sendResError(state, status, code, message) {
    if (state.done) return;
    this.sendFrame(state, { type: "res-error", id: state.id, status, code, message });
  }

  cleanupState(state, abort) {
    if (state.done) return;
    state.done = true;
    if (state.localTimer) {
      clearTimeout(state.localTimer);
      state.localTimer = null;
    }
    this.requests.delete(state.id);
    if (abort) {
      try {
        state.upstreamReq?.destroy();
      } catch {}
      try {
        state.upstreamRes?.destroy();
      } catch {}
    }
  }

  abortAllRequests() {
    for (const state of Array.from(this.requests.values())) {
      this.cleanupState(state, true);
    }
  }
}

async function main(argv) {
  const options = { reconnect: true };
  let outputPath = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      index += 1;
      return value;
    };
    if (arg === "--relay-origin") options.relayOrigin = next();
    else if (arg === "--credentials") options.credentialsFile = next();
    else if (arg === "--local-port") options.localPort = Number(next());
    else if (arg === "--reconnect-delay-ms") options.reconnectDelayMs = Number(next());
    else if (arg === "--once") options.reconnect = false;
    else if (arg === "--host-id") options.hostId = next();
    else if (arg === "--host-secret") options.hostSecret = next();
    else if (arg === "--out") outputPath = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.relayOrigin) throw new Error("--relay-origin is required");
  if (options.credentialsFile) {
    const creds = await loadHostCredentials(options.credentialsFile);
    options.hostId = creds.hostId;
    options.hostSecret = creds.hostSecret;
  }
  if (!options.hostId || !options.hostSecret) throw new Error("Host credentials required");
  if (!Number.isInteger(options.localPort)) throw new Error("--local-port is required");
  const connector = new DesktopConnector({
    ...options,
    onStatus: (event) => {
      const line = JSON.stringify({ event: event.type, generation: event.generation, code: event.code, replaced: event.replaced, willReconnect: event.willReconnect });
      if (outputPath) {
        // Caller opted into a log file; status lines contain no credentials.
        process.stdout.write(line + "\n");
      } else {
        console.log(line);
      }
    },
  });
  await connector.connect();
  const shutdown = () => {
    connector.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
