import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import WebSocket from "ws";
import {
  ALLOWED_ORIGINS,
  CHUNK_SIZE,
  MAX_PENDING_REQUESTS,
  MAX_REQUEST_BODY,
  MAX_RESPONSE_BODY,
  MIN_PAIR_TIMEOUT_MS,
  PDM_BEARER_RE,
  REQUEST_BODY_MEMORY_FACTOR,
  REQUEST_MEMORY_OVERHEAD_BYTES,
  resolveTimeouts,
  validateApiTarget,
} from "../src/protocol.js";
import { RelayHost } from "../src/relayHost.js";
import {
  createHostCredentials,
  loadHostCredentials,
  normalizeRelayOrigin,
  relayWebSocketUrl,
  saveHostCredentials,
  validateCredentials,
} from "../src/node/credentials.mjs";
import { DesktopConnector } from "../src/node/desktop-connector.mjs";
import { projectRoot, rawHttp, startRelay, waitFor } from "./helpers.mjs";

const ORIGIN = ALLOWED_ORIGINS[0];
const ORIGIN2 = ALLOWED_ORIGINS[1];
const BAD_ORIGIN = "https://evil.example";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tokenFor(letter) {
  return `pdm_${letter.repeat(43)}`;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function payloadFor(tenant, paddingBytes) {
  return Buffer.from(`{"tenant":"${tenant}","padding":"${"x".repeat(paddingBytes)}"}`);
}

function sendJson(res, status, payload, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(body);
}

function waitForDrainOrClose(res) {
  return new Promise((resolveDrain) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      resolveDrain();
    };
    res.once("drain", done);
    res.once("close", done);
  });
}

function createMockPhone(label, token) {
  const state = {
    label,
    token,
    aborted: {},
    holds: [],
    postCount: 0,
    pairCount: 0,
    uploadCalls: 0,
    uploadBytes: 0,
    hits: {},
  };
  const recordAbort = (key) => {
    state.aborted[key] = (state.aborted[key] ?? 0) + 1;
  };
  const releaseHolds = () => {
    const held = state.holds.splice(0);
    for (const res of held) sendJson(res, 200, { tenant: label, poll: true });
  };
  state.releaseHolds = releaseHolds;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, "http://127.0.0.1");
      const routeKey = url.pathname;
      state.hits[routeKey] = (state.hits[routeKey] ?? 0) + 1;

      if (routeKey === "/api/pair/exchange") {
        if (req.method !== "POST") {
          sendJson(res, 405, { error: { code: "mockMethod", message: "POST required" } });
          return;
        }
        if (req.headers.authorization !== undefined) {
          sendJson(res, 403, { error: { code: "mockPairAuth", message: "Pair exchange must not include credentials" } });
          return;
        }
        state.pairCount += 1;
        let parsed = null;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {}
        if (typeof parsed?.delayMs === "number" && parsed.delayMs > 0) {
          setTimeout(() => {
            sendJson(res, 200, { tenant: label, pair: true, request: parsed });
          }, parsed.delayMs);
          return;
        }
        sendJson(res, 200, { tenant: label, pair: true, request: parsed });
        return;
      }

      if (req.headers.authorization !== `Bearer ${token}`) {
        sendJson(res, 401, { error: { code: "mockUnauthorized", message: "Synthetic device token rejected" } });
        return;
      }

      if (routeKey === "/api/ping" && req.method === "GET") {
        sendJson(
          res,
          200,
          {
            tenant: label,
            query: url.search,
            received: {
              origin: req.headers.origin ?? null,
              authorizationMatches: req.headers.authorization === `Bearer ${token}`,
              cookie: req.headers.cookie ?? null,
              xForwardedHost: req.headers["x-forwarded-host"] ?? null,
              xForwardedProto: req.headers["x-forwarded-proto"] ?? null,
              xForwardedFor: req.headers["x-forwarded-for"] ?? null,
              xRealIp: req.headers["x-real-ip"] ?? null,
              cfConnectingIp: req.headers["cf-connecting-ip"] ?? null,
              cfRay: req.headers["cf-ray"] ?? null,
              xEvil: req.headers["x-evil"] ?? null,
              host: req.headers.host ?? null,
            },
          },
          {
            etag: '"ping-v1"',
            "set-cookie": "leak=1; Path=/",
            "cache-control": "public, max-age=60",
            "x-custom": "leak",
          },
        );
        return;
      }

      if (routeKey === "/api/echo" && req.method === "POST") {
        let parsed = null;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {}
        sendJson(res, 200, { tenant: label, echo: parsed, bytes: body.length });
        return;
      }

      if (routeKey === "/api/mobile/poll" && req.method === "POST") {
        let parsed = null;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {}
        if (parsed?.hold === true) {
          state.holds.push(res);
          res.on("close", () => {
            const index = state.holds.indexOf(res);
            if (index !== -1) state.holds.splice(index, 1);
          });
          return;
        }
        const delay = Number.isFinite(parsed?.delayMs) ? parsed.delayMs : 0;
        if (delay > 0) {
          setTimeout(() => sendJson(res, 200, { tenant: label, poll: true }), delay);
          return;
        }
        sendJson(res, 200, { tenant: label, poll: true });
        return;
      }

      if (routeKey === "/api/events" && req.method === "GET") {
        if (url.searchParams.get("transport") !== "poll") {
          sendJson(res, 400, { error: { code: "mockTransport", message: "poll required" } });
          return;
        }
        sendJson(res, 200, { tenant: label, stream: { marker: "finite-poll-snapshot" } });
        return;
      }

      if ((routeKey === "/api/slow" || routeKey === "/api/cancel-slow") && req.method === "GET") {
        const ms = Number(url.searchParams.get("ms") ?? 1500);
        let finished = false;
        res.on("close", () => {
          if (!finished) recordAbort(routeKey);
        });
        setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          finished = true;
          sendJson(res, 200, { tenant: label, delayed: ms });
        }, ms);
        return;
      }

      if (routeKey === "/api/redirect" && req.method === "GET") {
        res.writeHead(302, { location: "/api/ping", "content-type": "application/json" });
        res.end(JSON.stringify({ location: "/api/ping" }));
        return;
      }

      if (routeKey === "/api/html" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body><script>alert(1)</script></body></html>");
        return;
      }

      if (routeKey === "/api/sse" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end("data: infinite\n\n");
        return;
      }

      if (routeKey === "/api/large" && req.method === "GET") {
        const bytes = Number(url.searchParams.get("bytes") ?? 1024);
        const delayMs = Number(url.searchParams.get("delayMs") ?? 0);
        const payload = payloadFor(label, bytes);
        let finished = false;
        res.on("close", () => {
          if (!finished) recordAbort(routeKey);
        });
        (async () => {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          for (let offset = 0; offset < payload.length; offset += 64 * 1024) {
            if (res.destroyed) return;
            if (delayMs > 0) await sleep(delayMs);
            if (res.destroyed) return;
            const ok = res.write(payload.subarray(offset, offset + 64 * 1024));
            if (!ok) await waitForDrainOrClose(res);
          }
          if (!res.destroyed) {
            finished = true;
            res.end();
          }
        })();
        return;
      }

      if (routeKey === "/api/oversize" && req.method === "GET") {
        let finished = false;
        res.on("close", () => {
          if (!finished) recordAbort(routeKey);
        });
        (async () => {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          const chunk = Buffer.alloc(64 * 1024, 0x78);
          for (let sent = 0; sent < 17 * 1024 * 1024; sent += chunk.length) {
            if (res.destroyed) return;
            const ok = res.write(chunk);
            if (!ok) await waitForDrainOrClose(res);
          }
          if (!res.destroyed) {
            finished = true;
            res.end();
          }
        })();
        return;
      }

      if (routeKey === "/api/upload" && req.method === "POST") {
        state.uploadCalls += 1;
        state.uploadBytes = body.length;
        sendJson(res, 200, { tenant: label, bytes: body.length, sha256: sha256(body) });
        return;
      }

      if (routeKey === "/api/post-once" && req.method === "POST") {
        state.postCount += 1;
        let parsed = null;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {}
        const delay = parsed?.hold === true ? 2000 : Number.isFinite(parsed?.delayMs) ? parsed.delayMs : 20;
        setTimeout(() => {
          sendJson(res, 200, { tenant: label, postCount: state.postCount });
        }, delay);
        return;
      }

      sendJson(res, 404, { error: { code: "mockNotFound", message: "Synthetic route not found" } });
    });
  });
  return { server, state };
}

function listen(server) {
  return new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolveClose) => {
    try {
      server.close(() => resolveClose());
      server.closeAllConnections?.();
    } catch {
      resolveClose();
    }
  });
}

function startPartialUpload(origin, pathName, headers, totalLength, initialBytes) {
  const url = new URL(origin);
  let req;
  const promise = new Promise((resolve, reject) => {
    req = http.request(
      {
        host: url.hostname,
        port: url.port,
        method: "POST",
        path: pathName,
        headers: { ...headers, "content-length": String(totalLength) },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, text: buffer.toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.write(initialBytes ?? Buffer.alloc(1024, 0x61));
  });
  return { req, promise };
}

function cleanupRejectedUpgrade(ws, req, res) {
  return new Promise((resolveCleanup) => {
    let responseDone = false;
    let socketDone = ws.readyState === WebSocket.CLOSED;
    let finished = false;
    const maybeFinish = () => {
      if (finished || !responseDone || !socketDone) return;
      finished = true;
      resolveCleanup();
    };
    const finishResponse = () => {
      if (!responseDone) {
        responseDone = true;
        try {
          res.destroy();
        } catch {}
        try {
          req.destroy();
        } catch {}
        try {
          ws.terminate();
        } catch {}
      }
      maybeFinish();
    };
    ws.once("close", () => {
      socketDone = true;
      finishResponse();
    });
    res.on("error", finishResponse);
    res.on("aborted", finishResponse);
    res.once("close", finishResponse);
    res.once("end", finishResponse);
    res.resume();
    if (res.destroyed || res.readableEnded) finishResponse();
  });
}

async function wsStatus(url, headers) {
  return new Promise((resolveStatus, rejectStatus) => {
    const ws = new WebSocket(url, { headers, followRedirects: false });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.terminate();
      } catch {}
      rejectStatus(new Error("ws status timeout"));
    }, 5000);
    ws.on("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      resolveStatus({ status: 101, ws: null });
    });
    ws.on("unexpected-response", (req, res) => {
      const status = res.statusCode;
      cleanupRejectedUpgrade(ws, req, res).then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveStatus({ status, ws: null });
      });
    });
    ws.on("error", () => {});
  });
}

async function openReadyWs(url, headers) {
  return new Promise((resolveReady, reject) => {
    const ws = new WebSocket(url, { headers, followRedirects: false });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.terminate();
      } catch {}
      reject(new Error("ws ready timeout"));
    }, 5000);
    const rejectOnce = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    ws.on("unexpected-response", (req, res) => {
      const error = new Error(`ws handshake ${res.statusCode}`);
      clearTimeout(timer);
      if (settled) {
        cleanupRejectedUpgrade(ws, req, res);
        return;
      }
      settled = true;
      cleanupRejectedUpgrade(ws, req, res).then(() => reject(error));
    });
    ws.on("error", (error) => rejectOnce(error));
    ws.on("message", (data) => {
      if (settled) return;
      const frame = JSON.parse(data.toString());
      if (frame.type === "ready") {
        settled = true;
        clearTimeout(timer);
        resolveReady({ ws, frame });
      }
    });
  });
}

async function jsonFetch(origin, pathName, options = {}) {
  const response = await fetch(`${origin}${pathName}`, { redirect: "manual", ...options });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, headers: response.headers, text, json };
}

let tempRoot;
let relay;
let credsA;
let credsB;
let credsC;
let credsD;
let credsP;
let tokenA;
let tokenB;
let tokenC;
let tokenD;
let tokenP;
let phoneA;
let phoneB;
let phoneC;
let phoneD;
let phoneP;
let portA;
let portB;
let portC;
let portD;
let portP;
let connA;
let connB;
let connC;
let connD;
let connP;

before(async () => {
  tokenA = tokenFor("a");
  tokenB = tokenFor("b");
  tokenC = tokenFor("c");
  tokenD = tokenFor("d");
  tokenP = tokenFor("p");
  phoneA = createMockPhone("A", tokenA);
  phoneB = createMockPhone("B", tokenB);
  phoneC = createMockPhone("C", tokenC);
  phoneD = createMockPhone("D", tokenD);
  phoneP = createMockPhone("P", tokenP);
  [portA, portB, portC, portD, portP] = await Promise.all([
    listen(phoneA.server),
    listen(phoneB.server),
    listen(phoneC.server),
    listen(phoneD.server),
    listen(phoneP.server),
  ]);
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "pideck-mobile-relay-test-"));
  const persistDir = path.join(tempRoot, "state");
  relay = await startRelay({
    persistDir,
    vars: {
      RELAY_REQUEST_TIMEOUT_MS: "700",
      RELAY_BODY_TIMEOUT_MS: "3000",
      RELAY_POLL_TIMEOUT_MS: "60000",
      RELAY_PAIR_TIMEOUT_MS: "1000",
    },
  });
  relay.persistDir = persistDir;
  credsA = createHostCredentials();
  credsB = createHostCredentials();
  credsC = createHostCredentials();
  credsD = createHostCredentials();
  credsP = createHostCredentials();
  connA = new DesktopConnector({ relayOrigin: relay.origin, ...credsA, localPort: portA, reconnect: false });
  connB = new DesktopConnector({ relayOrigin: relay.origin, ...credsB, localPort: portB, reconnect: false });
  connC = new DesktopConnector({ relayOrigin: relay.origin, ...credsC, localPort: portC, reconnect: false });
  connD = new DesktopConnector({ relayOrigin: relay.origin, ...credsD, localPort: portD, reconnect: false });
  connP = new DesktopConnector({ relayOrigin: relay.origin, ...credsP, localPort: portP, reconnect: false });
  await Promise.all([connA.connect(), connB.connect(), connC.connect(), connD.connect(), connP.connect()]);
});

after(async () => {
  for (const connector of [connA, connB, connC, connD, connP]) connector?.stop();
  for (const phone of [phoneA, phoneB, phoneC, phoneD, phoneP]) {
    if (phone) await closeServer(phone.server);
  }
  if (relay) await relay.stop();
  if (tempRoot) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rm(tempRoot, { recursive: true, force: true });
        break;
      } catch {
        await sleep(200);
      }
    }
  }
});

test("health exposes only version/protocol and unknown/non-API routes are JSON 404s", { timeout: 30_000 }, async () => {
  const health = await rawHttp(relay.origin, { path: "/health" });
  assert.equal(health.status, 200);
  assert.equal(health.headers["cache-control"], "no-store");
  assert.equal(health.headers["access-control-allow-origin"], undefined);
  assert.equal(health.headers["content-type"], "application/json; charset=utf-8");
  const body = JSON.parse(health.text);
  assert.deepEqual(Object.keys(body).sort(), ["protocol", "version"]);
  assert.equal(body.protocol, 1);
  assert.equal(typeof body.version, "string");
  assert.ok(!health.text.includes("secret"));

  const healthQuery = await rawHttp(relay.origin, { path: "/health?x=1" });
  assert.equal(healthQuery.status, 405);
  const healthPost = await rawHttp(relay.origin, { method: "POST", path: "/health" });
  assert.equal(healthPost.status, 405);

  for (const route of ["/", "/index.html", "/foo.js", "/h/not-a-host/api/ping"]) {
    const response = await rawHttp(relay.origin, { path: route });
    assert.equal(response.status, 404, route);
    assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["access-control-allow-origin"], undefined);
    const parsed = JSON.parse(response.text);
    assert.equal(parsed.error.code, "relayNotFound");
  }
});

test("connect rejects wrong host secret, query token, origin, cookie and forged headers before DO", { timeout: 30_000 }, async () => {
  const hostZ = createHostCredentials();
  const connect = (headers, hostId = hostZ.hostId, query = "") =>
    wsStatus(`${relay.origin.replace(/^http/, "ws")}/v1/hosts/${hostId}/connect${query}`, headers);

  const noUpgrade = await rawHttp(relay.origin, { path: `/v1/hosts/${hostZ.hostId}/connect` });
  assert.equal(noUpgrade.status, 426);
  assert.equal(noUpgrade.headers["cache-control"], "no-store");

  assert.equal((await connect({ Authorization: `Bearer ${createHostCredentials().hostSecret}` })).status, 401);

  const rejectingServer = http.createServer((_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end("{}");
  });
  rejectingServer.on("upgrade", (_req, socket) => {
    socket.on("error", () => {});
    socket.end("HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}");
  });
  const rejectingPort = await listen(rejectingServer);
  try {
    let rejectedConnectorClosed = false;
    const rejectedConnector = new DesktopConnector({
      relayOrigin: `http://127.0.0.1:${rejectingPort}`,
      ...createHostCredentials(),
      localPort: portA,
      reconnect: false,
      onStatus: (event) => {
        if (event.type === "closed") rejectedConnectorClosed = true;
      },
    });
    await assert.rejects(() => rejectedConnector.connect(), /HTTP 401/);
    await waitFor(() => rejectedConnectorClosed && rejectedConnector.ws === null, 2000);
    rejectedConnector.stop();
  } finally {
    await closeServer(rejectingServer);
  }

  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}` }, "0".repeat(64))).status, 401);
  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}` }, "0".repeat(63))).status, 404);
  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}` }, hostZ.hostId, "?token=abc")).status, 400);
  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}`, Origin: BAD_ORIGIN }, hostZ.hostId)).status, 403);
  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}`, Cookie: "a=b" }, hostZ.hostId)).status, 403);
  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}`, "x-forwarded-host": "evil.example" }, hostZ.hostId)).status, 400);
  assert.equal((await connect({ Authorization: `Bearer ${hostZ.hostSecret}`, "x-pideck-host-id": hostZ.hostId }, hostZ.hostId)).status, 400);
  assert.equal((await connect({ Authorization: "Bearer short" }, hostZ.hostId)).status, 401);

  const { ws, frame } = await openReadyWs(
    `${relay.origin.replace(/^http/, "ws")}/v1/hosts/${hostZ.hostId}/connect`,
    { Authorization: `Bearer ${hostZ.hostSecret}` },
  );
  assert.equal(frame.type, "ready");
  assert.equal(frame.protocol, 1);
  assert.ok(Number.isInteger(frame.generation) && frame.generation >= 1);
  ws.close();

  // A new valid connection to the same host gets a strictly newer generation.
  await sleep(100);
  const second = await openReadyWs(
    `${relay.origin.replace(/^http/, "ws")}/v1/hosts/${hostZ.hostId}/connect`,
    { Authorization: `Bearer ${hostZ.hostSecret}` },
  );
  assert.ok(second.frame.generation > frame.generation);
  second.ws.close();
});

test("CORS preflight, exact origins, and no-store error responses", { timeout: 30_000 }, async () => {
  const allowedPreflight = await rawHttp(relay.origin, {
    method: "OPTIONS",
    path: `/h/${credsA.hostId}/api/ping`,
    headers: {
      Origin: ORIGIN,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization, content-type",
    },
  });
  assert.equal(allowedPreflight.status, 204);
  assert.equal(allowedPreflight.headers["access-control-allow-origin"], ORIGIN);
  assert.equal(allowedPreflight.headers["access-control-allow-methods"], "GET, POST");
  assert.equal(allowedPreflight.headers["access-control-allow-headers"], "Authorization, Content-Type");
  assert.equal(allowedPreflight.headers["cache-control"], "no-store");

  const pairPreflight = await rawHttp(relay.origin, {
    method: "OPTIONS",
    path: `/h/${credsA.hostId}/api/pair/exchange`,
    headers: {
      Origin: ORIGIN2,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(pairPreflight.status, 204);
  assert.equal(pairPreflight.headers["access-control-allow-origin"], ORIGIN2);
  assert.equal(pairPreflight.headers["access-control-allow-methods"], "POST");
  assert.equal(pairPreflight.headers["access-control-allow-headers"], "Content-Type");

  const badOriginPreflight = await rawHttp(relay.origin, {
    method: "OPTIONS",
    path: `/h/${credsA.hostId}/api/ping`,
    headers: {
      Origin: BAD_ORIGIN,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization",
    },
  });
  assert.equal(badOriginPreflight.status, 403);
  assert.equal(badOriginPreflight.headers["access-control-allow-origin"], undefined);
  assert.equal(badOriginPreflight.headers["cache-control"], "no-store");

  const pairAuthPreflight = await rawHttp(relay.origin, {
    method: "OPTIONS",
    path: `/h/${credsA.hostId}/api/pair/exchange`,
    headers: {
      Origin: ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type",
    },
  });
  assert.equal(pairAuthPreflight.status, 403);
  const deletePreflight = await rawHttp(relay.origin, {
    method: "OPTIONS",
    path: `/h/${credsA.hostId}/api/ping`,
    headers: {
      Origin: ORIGIN,
      "Access-Control-Request-Method": "DELETE",
      "Access-Control-Request-Headers": "authorization",
    },
  });
  assert.equal(deletePreflight.status, 403);
  const noAuthHeaderPreflight = await rawHttp(relay.origin, {
    method: "OPTIONS",
    path: `/h/${credsA.hostId}/api/ping`,
    headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "content-type" },
  });
  assert.equal(noAuthHeaderPreflight.status, 403);

  const forbiddenOrigin = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenA}`, Origin: BAD_ORIGIN },
  });
  assert.equal(forbiddenOrigin.status, 403);
  assert.equal(forbiddenOrigin.json.error.code, "relayOriginForbidden");
  assert.equal(forbiddenOrigin.headers.get("cache-control"), "no-store");
  assert.equal(forbiddenOrigin.headers.get("access-control-allow-origin"), null);

  const capacitorOrigin = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN2 },
  });
  assert.equal(capacitorOrigin.status, 200);
  assert.equal(capacitorOrigin.headers.get("access-control-allow-origin"), ORIGIN2);

  const errorCors = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Origin: ORIGIN },
  });
  assert.equal(errorCors.status, 401);
  assert.equal(errorCors.json.error.code, "relayDeviceTokenRequired");
  assert.equal(errorCors.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(errorCors.headers.get("cache-control"), "no-store");
  assert.equal(errorCors.headers.get("vary"), "Origin");
});

test("public API rejects forbidden tokens/query/paths/headers and supports finite poll transport", { timeout: 30_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN };
  const noBearer = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, { headers: { Origin: ORIGIN } });
  assert.equal(noBearer.status, 401);
  const malformedBearer = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: "Bearer pdm_short", Origin: ORIGIN },
  });
  assert.equal(malformedBearer.status, 401);

  for (const query of ["?token=abc", "?access_token=x", "?url=http://127.0.0.1", "?upstream=x", "?redirect_uri=x"]) {
    const response = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping${query}`, { headers: auth });
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }

  const noTransport = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/events`, { headers: auth });
  assert.equal(noTransport.status, 400);
  assert.equal(noTransport.json.error.code, "relayPollOnly");
  const streamTransport = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/events?transport=stream`, { headers: auth });
  assert.equal(streamTransport.status, 400);
  const duplicateTransport = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/events?transport=poll&transport=poll`, { headers: auth });
  assert.equal(duplicateTransport.status, 400);
  const pollEvents = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/events?transport=poll`, { headers: auth });
  assert.equal(pollEvents.status, 200);
  assert.equal(pollEvents.json.stream.marker, "finite-poll-snapshot");
  assert.equal(pollEvents.headers.get("cache-control"), "no-store");

  const pollPost = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/mobile/poll`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(pollPost.status, 200);
  assert.equal(pollPost.json.poll, true);

  const pairNoAuthJson = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ probe: 1 }),
  });
  assert.equal(pairNoAuthJson.status, 200);
  assert.equal(pairNoAuthJson.json.pair, true);

  const pairGet = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/pair/exchange`, { headers: { Origin: ORIGIN, ...auth } });
  assert.equal(pairGet.status, 405);
  const pairWithBearer = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(pairWithBearer.status, 403);
  assert.equal(pairWithBearer.json.error.code, "relayExchangeCredentialsForbidden");
  const pairText = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "text/plain" },
    body: "{}",
  });
  assert.equal(pairText.status, 403);
  assert.equal(pairText.json.error.code, "relayExchangeJsonRequired");

  const pairTooLarge = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ padding: "y".repeat(5000) }),
  });
  assert.equal(pairTooLarge.status, 413);
  assert.equal(pairTooLarge.json.error.code, "relayBodyTooLarge");
  assert.equal(pairTooLarge.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(pairTooLarge.headers.get("cache-control"), "no-store");

  const pairChunkedTooLarge = await rawHttp(relay.origin, {
    method: "POST",
    path: `/h/${credsA.hostId}/api/pair/exchange`,
    headers: { Origin: ORIGIN, "content-type": "application/json", "transfer-encoding": "chunked" },
    body: JSON.stringify({ padding: "z".repeat(5000) }),
  });
  assert.equal(pairChunkedTooLarge.status, 413);
  assert.equal(JSON.parse(pairChunkedTooLarge.text).error.code, "relayBodyTooLarge");

  const deleteMethod = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, { method: "DELETE", headers: auth });
  assert.equal(deleteMethod.status, 405);
  assert.equal(deleteMethod.headers.get("allow"), "GET, POST");

  const cookie = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { ...auth, Cookie: "session=abc" },
  });
  assert.equal(cookie.status, 403);
  assert.equal(cookie.json.error.code, "relayCookieForbidden");
  const forwarded = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { ...auth, "x-forwarded-host": "evil.example" },
  });
  assert.equal(forwarded.status, 400);
  assert.equal(forwarded.json.error.code, "relayHeaderForbidden");
  const internalSpoof = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { ...auth, "x-pideck-host-id": credsA.hostId },
  });
  assert.equal(internalSpoof.status, 400);
  const encoding = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { ...auth, "content-encoding": "gzip" },
  });
  assert.equal(encoding.status, 400);
  assert.equal(encoding.json.error.code, "relayEncodingForbidden");

  const traversalPaths = [
    `/h/${credsA.hostId}/api/../ping`,
    `/h/${credsA.hostId}/api/%2e%2e/ping`,
    `/h/${credsA.hostId}/api/%2fping`,
    `/h/${credsA.hostId}/api/..%2fping`,
    `/h/${credsA.hostId}/api/http://127.0.0.1/x`,
    `/h/${credsA.hostId}/api//ping`,
    `/h/${credsA.hostId}/api/ping%5c..%5c`,
  ];
  const pingHitsBefore = phoneA.state.hits["/api/ping"] ?? 0;
  for (const pathName of traversalPaths) {
    const response = await rawHttp(relay.origin, {
      path: pathName,
      headers: { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN },
    });
    // The Workers URL parser normalizes literal/encoded dot segments before the
    // Worker executes; those never match /h/<id>/api/* and get JSON 404. All
    // other traversal forms are rejected by validateApiTarget with 400.
    const normalizedByRuntime = pathName.endsWith("/api/../ping") || pathName.endsWith("/api/%2e%2e/ping");
    assert.equal(response.status, normalizedByRuntime ? 404 : 400, pathName);
    assert.equal(response.headers["content-type"], "application/json; charset=utf-8", pathName);
    assert.equal(response.headers["cache-control"], "no-store", pathName);
    assert.equal(response.headers["access-control-allow-origin"], ORIGIN, pathName);
    assert.equal(JSON.parse(response.text).error.code, normalizedByRuntime ? "relayNotFound" : "relayInvalidPath", pathName);
  }
  assert.equal(phoneA.state.hits["/api/ping"] ?? 0, pingHitsBefore, "traversal attempts must never reach the upstream");
});

test("Cloudflare edge-forwarded headers are ignored and stripped while spoofing headers stay forbidden", { timeout: 30_000 }, async () => {
  const edgeHeaders = {
    "x-forwarded-proto": "https",
    "x-forwarded-for": "203.0.113.10, 198.51.100.4",
    "x-real-ip": "203.0.113.10",
    "cf-connecting-ip": "203.0.113.10",
    "cf-ray": "8abc123456789000-SJC",
    "cf-visitor": '{"scheme":"https"}',
    "cdn-loop": "cloudflare",
  };
  const auth = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN };

  const edgePing = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { ...auth, ...edgeHeaders },
  });
  assert.equal(edgePing.status, 200, edgePing.text);
  assert.equal(edgePing.json.tenant, "A");
  assert.equal(edgePing.json.received.xForwardedHost, null);
  assert.equal(edgePing.json.received.xForwardedProto, null);
  assert.equal(edgePing.json.received.xForwardedFor, null);
  assert.equal(edgePing.json.received.xRealIp, null);
  assert.equal(edgePing.json.received.cfConnectingIp, null);
  assert.equal(edgePing.json.received.cfRay, null);
  assert.equal(edgePing.headers.get("access-control-allow-origin"), ORIGIN);

  // Edge metadata must never act as an origin/trust signal.
  const badOrigin = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenA}`, Origin: BAD_ORIGIN, ...edgeHeaders },
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.json.error.code, "relayOriginForbidden");
  const noOrigin = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenA}`, ...edgeHeaders },
  });
  assert.equal(noOrigin.status, 200);
  assert.equal(noOrigin.headers.get("access-control-allow-origin"), null);

  const edgePreflight = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    method: "OPTIONS",
    headers: {
      Origin: ORIGIN,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization, content-type",
      ...edgeHeaders,
    },
  });
  assert.equal(edgePreflight.status, 204);
  assert.equal(edgePreflight.headers.get("access-control-allow-origin"), ORIGIN);

  const edgePost = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/echo`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", ...edgeHeaders },
    body: JSON.stringify({ edge: true }),
  });
  assert.equal(edgePost.status, 200, edgePost.text);
  assert.equal(edgePost.json.echo.edge, true);

  // Desktop handshake through a Cloudflare edge carries the same injected headers.
  const host = createHostCredentials();
  const edgeConnect = await openReadyWs(
    `${relay.origin.replace(/^http/, "ws")}/v1/hosts/${host.hostId}/connect`,
    { Authorization: `Bearer ${host.hostSecret}`, ...edgeHeaders },
  );
  assert.equal(edgeConnect.frame.type, "ready");
  edgeConnect.ws.close();

  // Spoofed routing/host/upstream headers are still rejected with relayHeaderForbidden.
  for (const name of [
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
    "x-pideck-edge-api",
  ]) {
    const response = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
      headers: { ...auth, [name]: "evil.example" },
    });
    assert.equal(response.status, 400, name);
    assert.equal(response.json.error.code, "relayHeaderForbidden", name);
  }
  const connectSpoof = await wsStatus(
    `${relay.origin.replace(/^http/, "ws")}/v1/hosts/${host.hostId}/connect`,
    { Authorization: `Bearer ${host.hostSecret}`, "x-forwarded-host": "evil.example", "x-upstream": "127.0.0.1:9" },
  );
  assert.equal(connectSpoof.status, 400);
});

test("two-tenant isolation, downstream device token isolation, header allowlist and CORS", { timeout: 30_000 }, async () => {
  const pingA = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping?who=a`, {
    headers: { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN, "x-evil": "drop-me" },
  });
  assert.equal(pingA.status, 200);
  assert.equal(pingA.json.tenant, "A");
  assert.equal(pingA.json.received.authorizationMatches, true);
  assert.equal(pingA.json.received.origin, ORIGIN);
  assert.equal(pingA.json.received.cookie, null);
  assert.equal(pingA.json.received.xForwardedHost, null);
  assert.equal(pingA.json.received.xEvil, null);
  assert.match(pingA.json.received.host, /^127\.0\.0\.1:\d+$/);
  assert.equal(pingA.headers.get("etag"), '"ping-v1"');
  assert.equal(pingA.headers.get("set-cookie"), null);
  assert.equal(pingA.headers.get("x-custom"), null);
  assert.equal(pingA.headers.get("cache-control"), "no-store");
  assert.equal(pingA.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(pingA.headers.get("vary"), "Origin");

  const pingB = await jsonFetch(relay.origin, `/h/${credsB.hostId}/api/ping?who=b`, {
    headers: { Authorization: `Bearer ${tokenB}`, Origin: ORIGIN },
  });
  assert.equal(pingB.status, 200);
  assert.equal(pingB.json.tenant, "B");

  const tokenABefore = phoneA.state.hits["/api/ping"] ?? 0;
  const crossToken = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenB}`, Origin: ORIGIN },
  });
  assert.equal(crossToken.status, 401);
  assert.equal(crossToken.json.error.code, "mockUnauthorized");
  assert.equal(crossToken.headers.get("cache-control"), "no-store");
  assert.equal(crossToken.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(phoneA.state.hits["/api/ping"], tokenABefore + 1);

  const tokenBAgainstA = await jsonFetch(relay.origin, `/h/${credsB.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN },
  });
  assert.equal(tokenBAgainstA.status, 401);
  assert.equal(phoneB.state.hitCount === undefined, true);
});

test("pair exchange approval window is at least 65s and survives request timeout", { timeout: 30_000 }, async () => {
  const timeouts = resolveTimeouts({ RELAY_PAIR_TIMEOUT_MS: "1000" });
  assert.equal(MIN_PAIR_TIMEOUT_MS, 65_000);
  assert.equal(timeouts.pairMs, 65_000);
  assert.equal(resolveTimeouts({}).pairMs, 90_000);
  assert.ok(resolveTimeouts({}).pairMs >= 65_000);

  const started = Date.now();
  const pair = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ delayMs: 1200, synthetic: "approval" }),
  });
  const elapsed = Date.now() - started;
  assert.equal(pair.status, 200);
  assert.equal(pair.json.pair, true);
  assert.equal(pair.json.request.synthetic, "approval");
  assert.ok(elapsed >= 1100, `pair exchange should not be cut at the 700ms request timeout (took ${elapsed}ms)`);
  assert.equal(pair.headers.get("cache-control"), "no-store");
  assert.equal(pair.headers.get("access-control-allow-origin"), ORIGIN);
});

test("redirects, SSE/HTML responses and unknown upstream routes are rejected safely", { timeout: 30_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN };
  const redirect = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/redirect`, { headers: auth });
  assert.equal(redirect.status, 502);
  assert.equal(redirect.json.error.code, "relayRedirectForbidden");
  assert.equal(redirect.headers.get("cache-control"), "no-store");
  assert.equal(redirect.headers.get("access-control-allow-origin"), ORIGIN);

  const html = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/html`, { headers: auth });
  assert.equal(html.status, 502);
  assert.equal(html.json.error.code, "relayContentTypeForbidden");
  assert.equal(html.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(html.text.includes("<script>"), false);

  const sse = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/sse`, { headers: auth });
  assert.equal(sse.status, 502);
  assert.equal(sse.json.error.code, "relayContentTypeForbidden");

  const notFound = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/unknown`, { headers: auth });
  assert.equal(notFound.status, 404);
  assert.equal(notFound.json.error.code, "mockNotFound");
  assert.equal(notFound.headers.get("cache-control"), "no-store");
  assert.equal(notFound.headers.get("access-control-allow-origin"), ORIGIN);
});

test("POST bodies are preserved; 8MiB request and 8MiB response work; over-limit bodies are rejected", { timeout: 120_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN };
  const small = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/echo`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ nested: { value: 42 }, text: "synthetic" }),
  });
  assert.equal(small.status, 200);
  assert.equal(small.json.echo.nested.value, 42);
  assert.equal(small.json.echo.text, "synthetic");

  const upload = Buffer.alloc(8 * 1024 * 1024);
  for (let index = 0; index < upload.length; index += 1) upload[index] = index % 251;
  const uploadResponse = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/upload`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/octet-stream" },
    body: upload,
  });
  assert.equal(uploadResponse.status, 200, uploadResponse.text);
  assert.equal(uploadResponse.json.bytes, upload.length);
  assert.equal(uploadResponse.json.sha256, sha256(upload));
  assert.equal(phoneA.state.uploadBytes, upload.length);

  const largeResponse = await fetch(`${relay.origin}/h/${credsA.hostId}/api/large?bytes=8388608`, {
    headers: auth,
  });
  assert.equal(largeResponse.status, 200);
  assert.equal(largeResponse.headers.get("cache-control"), "no-store");
  assert.equal(largeResponse.headers.get("access-control-allow-origin"), ORIGIN);
  const largeBuffer = Buffer.from(await largeResponse.arrayBuffer());
  const expected = payloadFor("A", 8388608);
  assert.equal(largeBuffer.length, expected.length);
  assert.equal(sha256(largeBuffer), sha256(expected));
  assert.ok(CHUNK_SIZE * 2 < 8 * 1024 * 1024);

  const uploadCallsBefore = phoneA.state.uploadCalls;
  const tooLargeBody = Buffer.alloc(MAX_REQUEST_BODY + 1, 0x61);
  const tooLarge = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/upload`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/octet-stream" },
    body: tooLargeBody,
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.json.error.code, "relayBodyTooLarge");
  assert.equal(phoneA.state.uploadCalls, uploadCallsBefore);

  const oversizeBefore = phoneA.state.aborted["/api/oversize"] ?? 0;
  await assert.rejects(async () => {
    const response = await fetch(`${relay.origin}/h/${credsA.hostId}/api/oversize`, { headers: auth });
    await response.arrayBuffer();
  });
  await waitFor(() => (phoneA.state.aborted["/api/oversize"] ?? 0) > oversizeBefore, 5000);
  assert.ok(MAX_RESPONSE_BODY === 16 * 1024 * 1024);

  const afterOversize = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, { headers: auth });
  assert.equal(afterOversize.status, 200);
  assert.equal(afterOversize.json.tenant, "A");
});

test("relay timeout returns 504 and cancels the upstream request", { timeout: 30_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN };
  const before = phoneA.state.aborted["/api/slow"] ?? 0;
  const started = Date.now();
  const response = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/slow?ms=2500`, { headers: auth });
  const elapsed = Date.now() - started;
  assert.equal(response.status, 504);
  assert.equal(response.json.error.code, "relayTimeout");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
  assert.ok(elapsed < 2000, `timeout should fire near configured 700ms (took ${elapsed}ms)`);
  await waitFor(() => (phoneA.state.aborted["/api/slow"] ?? 0) > before, 3000);
});

test("client abort and streaming cancel send req-cancel and stop upstream work", { timeout: 30_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN };
  const slowBefore = phoneA.state.aborted["/api/cancel-slow"] ?? 0;
  const controller = new AbortController();
  const pending = fetch(`${relay.origin}/h/${credsA.hostId}/api/cancel-slow?ms=2500`, {
    headers: auth,
    signal: controller.signal,
  }).catch((error) => error);
  await sleep(120);
  controller.abort();
  const aborted = await pending;
  assert.ok(aborted instanceof Error);
  await waitFor(() => (phoneA.state.aborted["/api/cancel-slow"] ?? 0) > slowBefore, 3000);

  const largeBefore = phoneA.state.aborted["/api/large"] ?? 0;
  await new Promise((resolveStream, rejectStream) => {
    const url = new URL(relay.origin);
    let gotData = false;
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        path: `/h/${credsA.hostId}/api/large?bytes=4194304&delayMs=15`,
        headers: auth,
        agent: false,
      },
      (res) => {
        assert.equal(res.statusCode, 200);
        res.on("data", () => {
          if (gotData) return;
          gotData = true;
          req.destroy();
          res.destroy();
          resolveStream();
        });
        res.on("error", () => {});
      },
    );
    req.on("error", (error) => {
      if (!gotData) rejectStream(error);
    });
    req.end();
  });
  await waitFor(() => (phoneA.state.aborted["/api/large"] ?? 0) > largeBefore, 5000);

  const stillAlive = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, { headers: auth });
  assert.equal(stillAlive.status, 200);
});

test("per-host request slot limit rejects busy before reading request body", { timeout: 60_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenD}`, Origin: ORIGIN };
  const heldRequests = [];
  for (let index = 0; index < MAX_PENDING_REQUESTS; index += 1) {
    heldRequests.push(
      jsonFetch(relay.origin, `/h/${credsD.hostId}/api/mobile/poll`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ hold: true, index }),
      }),
    );
  }
  await waitFor(() => phoneD.state.holds.length === MAX_PENDING_REQUESTS, 10_000);
  const busy = await jsonFetch(relay.origin, `/h/${credsD.hostId}/api/mobile/poll`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(busy.status, 503);
  assert.equal(busy.json.error.code, "relayBusy");
  assert.equal(busy.headers.get("cache-control"), "no-store");
  assert.equal(phoneD.state.holds.length, MAX_PENDING_REQUESTS);

  const uploadsBefore = phoneD.state.uploadCalls;
  const partial = startPartialUpload(
    relay.origin,
    `/h/${credsD.hostId}/api/upload`,
    { ...auth, "content-type": "application/octet-stream" },
    MAX_REQUEST_BODY,
    Buffer.alloc(64 * 1024, 0x61),
  );
  const partialStarted = Date.now();
  const busyPartial = await partial.promise;
  partial.req.destroy();
  assert.equal(busyPartial.status, 503);
  assert.equal(JSON.parse(busyPartial.text).error.code, "relayBusy");
  assert.ok(Date.now() - partialStarted < 500, "slot rejection must not wait for a slow body");
  assert.equal(phoneD.state.uploadCalls, uploadsBefore);

  phoneD.state.releaseHolds();
  const results = await Promise.all(heldRequests);
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal(result.json.tenant, "D");
  }
});

test("replacement isolates generations, disconnect fails pending requests, and POST is never replayed", { timeout: 60_000 }, async () => {
  const auth = { Authorization: `Bearer ${tokenP}`, Origin: ORIGIN };
  const firstGeneration = connP.generation;

  // Replace the current generation while a request is pending on the old one.
  const beforeReplaceAbort = phoneP.state.aborted["/api/slow"] ?? 0;
  const pendingOnOld = jsonFetch(relay.origin, `/h/${credsP.hostId}/api/slow?ms=2500`, { headers: auth });
  await sleep(120);
  const connP2 = new DesktopConnector({ relayOrigin: relay.origin, ...credsP, localPort: portP, reconnect: false });
  await connP2.connect();
  assert.ok(connP2.generation > firstGeneration);
  const replacedResponse = await pendingOnOld;
  assert.equal(replacedResponse.status, 502);
  assert.equal(replacedResponse.json.error.code, "relayHostReplaced");
  assert.equal(replacedResponse.headers.get("cache-control"), "no-store");
  await waitFor(() => (phoneP.state.aborted["/api/slow"] ?? 0) > beforeReplaceAbort, 3000);
  await waitFor(() => !connP.ready, 2000);

  const pingAfterReplace = await jsonFetch(relay.origin, `/h/${credsP.hostId}/api/ping`, { headers: auth });
  assert.equal(pingAfterReplace.status, 200);
  assert.equal(pingAfterReplace.json.tenant, "P");

  // Start an in-flight POST, then stop the desktop connector: request fails,
  // the local POST count stays exactly once, and no replay occurs after reconnect.
  const postsBefore = phoneP.state.postCount;
  const inFlight = jsonFetch(relay.origin, `/h/${credsP.hostId}/api/post-once`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ hold: true }),
  });
  await waitFor(() => phoneP.state.postCount === postsBefore + 1, 5000);
  connP2.stop();
  const failedResponse = await inFlight;
  assert.equal(failedResponse.status, 502);
  assert.equal(failedResponse.json.error.code, "relayDesktopDisconnected");
  assert.equal(failedResponse.headers.get("cache-control"), "no-store");
  assert.equal(failedResponse.headers.get("access-control-allow-origin"), ORIGIN);

  const offline = await jsonFetch(relay.origin, `/h/${credsP.hostId}/api/ping`, { headers: auth });
  assert.equal(offline.status, 502);
  assert.equal(offline.json.error.code, "relayDesktopOffline");

  const connP3 = new DesktopConnector({ relayOrigin: relay.origin, ...credsP, localPort: portP, reconnect: false });
  await connP3.connect();
  assert.ok(connP3.generation > connP2.generation);
  await sleep(400);
  assert.equal(phoneP.state.postCount, postsBefore + 1, "POST must not be replayed after reconnect");

  const freshPost = await jsonFetch(relay.origin, `/h/${credsP.hostId}/api/post-once`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(freshPost.status, 200);
  assert.equal(phoneP.state.postCount, postsBefore + 2);
  connP3.stop();
  connP = connP3;
});

test("per-host pair rate limit is enforced and DO storage never contains host secrets", { timeout: 60_000 }, async () => {
  const outcomes = [];
  for (let index = 0; index < 21; index += 1) {
    const response = await jsonFetch(relay.origin, `/h/${credsC.hostId}/api/pair/exchange`, {
      method: "POST",
      headers: { Origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ index }),
    });
    outcomes.push(response.status);
  }
  assert.deepEqual(outcomes.slice(0, 20), new Array(20).fill(200));
  assert.equal(outcomes[20], 429);
  const limited = await jsonFetch(relay.origin, `/h/${credsC.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(limited.json.error.code, "relayRateLimited");
  assert.equal(phoneC.state.pairCount, 20);

  const secrets = [credsA, credsB, credsC, credsD, credsP].map((creds) => Buffer.from(creds.hostSecret, "ascii"));
  const tokens = [tokenA, tokenB, tokenC, tokenD, tokenP].map((token) => Buffer.from(token, "ascii"));
  const stack = [relay.persistDir];
  let scanned = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const filePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(filePath);
        continue;
      }
      const data = await fs.readFile(filePath);
      scanned += 1;
      for (const secret of secrets) {
        assert.equal(data.indexOf(secret), -1, `host secret persisted in ${entry.name}`);
      }
      for (const token of tokens) {
        assert.equal(data.indexOf(token), -1, `device token persisted in ${entry.name}`);
      }
    }
  }
  assert.ok(scanned > 0, "expected persisted Durable Object storage under wrangler persist dir");
});

test("credentials and protocol validation helpers stay local and strict", { timeout: 30_000 }, async () => {
  const creds = createHostCredentials();
  assert.match(creds.hostId, /^[0-9a-f]{64}$/);
  assert.equal(validateCredentials(creds).hostId, creds.hostId);
  assert.throws(() => validateCredentials({ hostId: "0".repeat(64), hostSecret: creds.hostSecret }));
  assert.equal(PDM_BEARER_RE.test(`Bearer ${tokenA}`), true);
  assert.equal(PDM_BEARER_RE.test("Bearer pdm_short"), false);

  assert.equal(normalizeRelayOrigin("https://relay.example/"), "https://relay.example");
  assert.equal(normalizeRelayOrigin("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.throws(() => normalizeRelayOrigin("http://relay.example"));
  assert.throws(() => normalizeRelayOrigin("https://user:pass@relay.example"));
  assert.throws(() => normalizeRelayOrigin("https://relay.example/path"));
  assert.equal(relayWebSocketUrl("https://relay.example", creds.hostId), `wss://relay.example/v1/hosts/${creds.hostId}/connect`);
  assert.equal(relayWebSocketUrl("http://127.0.0.1:8787", creds.hostId), `ws://127.0.0.1:8787/v1/hosts/${creds.hostId}/connect`);

  assert.equal(validateApiTarget("/api/ping?transport=poll").ok, true);
  assert.equal(validateApiTarget("/api/events").ok, true);
  assert.equal(validateApiTarget("http://127.0.0.1:9000/api/ping").ok, false);
  assert.equal(validateApiTarget("//evil.example/api/ping").ok, false);
  assert.equal(validateApiTarget("/api/../secret").ok, false);
  assert.equal(validateApiTarget("/api/%2e%2e/secret").ok, false);
  assert.equal(validateApiTarget("/api/ping?token=abc").ok, false);
  assert.equal(validateApiTarget("/api/events?transport=stream").ok, false);
  assert.throws(
    () => new DesktopConnector({ relayOrigin: "http://127.0.0.1:8787", ...creds, localPort: 0, reconnect: false }),
  );

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "pideck-relay-creds-"));
  try {
    const file = path.join(tmpDir, "host-credentials.json");
    await saveHostCredentials(file, creds);
    const loaded = await loadHostCredentials(file);
    assert.deepEqual(loaded, { hostId: creds.hostId, hostSecret: creds.hostSecret });
    await assert.rejects(() => saveHostCredentials(file, createHostCredentials()), /already exists/);
    if (process.platform !== "win32") {
      const info = await fs.stat(file);
      assert.equal(info.mode & 0o077, 0);
      await fs.chmod(file, 0o644);
      await assert.rejects(() => loadHostCredentials(file), /chmod 600/);
    }
    const badFile = path.join(tmpDir, "bad.json");
    await writeFile(badFile, JSON.stringify({ version: 1, hostId: "0".repeat(64), hostSecret: creds.hostSecret }), { mode: 0o600 });
    await assert.rejects(() => loadHostCredentials(badFile), /do not match/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("aggregate upload memory budget rejects excess slow uploads and timed-out bodies are cancelled", { timeout: 30_000 }, async () => {
  const headers = { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN, "content-type": "application/octet-stream" };
  const uploadsBefore = phoneA.state.uploadCalls;
  const first = startPartialUpload(relay.origin, `/h/${credsA.hostId}/api/upload`, headers, MAX_REQUEST_BODY, Buffer.alloc(64 * 1024, 0x62));
  await sleep(150);
  const second = startPartialUpload(relay.origin, `/h/${credsA.hostId}/api/upload`, headers, MAX_REQUEST_BODY, Buffer.alloc(64 * 1024, 0x62));
  await sleep(150);
  const thirdStarted = Date.now();
  const third = startPartialUpload(relay.origin, `/h/${credsA.hostId}/api/upload`, headers, MAX_REQUEST_BODY, Buffer.alloc(64 * 1024, 0x62));
  const thirdResponse = await third.promise;
  third.req.destroy();
  assert.equal(thirdResponse.status, 503);
  assert.equal(JSON.parse(thirdResponse.text).error.code, "relayBusy");
  assert.ok(Date.now() - thirdStarted < 500, "memory budget rejection must not wait for a slow body");
  const [firstResponse, secondResponse] = await Promise.all([first.promise, second.promise]);
  first.req.destroy();
  second.req.destroy();
  for (const response of [firstResponse, secondResponse]) {
    assert.equal(response.status, 504);
    assert.equal(JSON.parse(response.text).error.code, "relayTimeout");
  }
  assert.equal(phoneA.state.uploadCalls, uploadsBefore);
  const after = await jsonFetch(relay.origin, `/h/${credsA.hostId}/api/ping`, {
    headers: { Authorization: `Bearer ${tokenA}`, Origin: ORIGIN },
  });
  assert.equal(after.status, 200);
});

test("RelayHost defers SQL until connect and releases slots on aborted/disconnected/timed-out body reads", { timeout: 30_000 }, async () => {
  const hostId = "e".repeat(64);
  let sqlCalls = 0;
  const ctx = {
    storage: {
      sql: {
        exec: () => {
          sqlCalls += 1;
          return { toArray: () => [] };
        },
      },
    },
  };
  const host = new RelayHost(ctx, { RELAY_REQUEST_TIMEOUT_MS: "250", RELAY_BODY_TIMEOUT_MS: "250" });
  assert.equal(sqlCalls, 0);
  const token = `pdm_${'b'.repeat(43)}`;
  const requestUrl = `https://relay.example/h/${hostId}/api/upload`;
  const baseHeaders = {
    Authorization: `Bearer ${token}`,
    Origin: ORIGIN,
    "content-type": "application/octet-stream",
    "content-length": "4096",
    "x-pideck-host-id": hostId,
    "x-pideck-edge-api": "1",
  };
  const offline = await host.fetch(
    new Request(`https://relay.example/h/${hostId}/api/ping`, {
      headers: { Authorization: `Bearer ${token}`, Origin: ORIGIN, "x-pideck-host-id": hostId, "x-pideck-edge-api": "1" },
    }),
  );
  assert.equal(offline.status, 502);
  assert.equal(sqlCalls, 0);
  assert.equal(host.activeRequests, 0);
  assert.equal(host.activeMemoryBytes, 0);
  assert.equal(host.schemaReady, false);

  const makeHangingPost = (signal) =>
    new Request(requestUrl, {
      method: "POST",
      headers: baseHeaders,
      body: new ReadableStream({
        pull() {
          return new Promise(() => {});
        },
      }),
      duplex: "half",
      signal,
    });
  const desktop = { gen: 1, hostId, ws: { readyState: 1, bufferedAmount: 0, send() {} }, abortController: new AbortController() };
  host.desktop = desktop;

  const abortController = new AbortController();
  const abortPromise = host.fetch(makeHangingPost(abortController.signal));
  await sleep(30);
  assert.equal(host.activeRequests, 1);
  assert.equal(host.activeMemoryBytes, REQUEST_MEMORY_OVERHEAD_BYTES + 4096 * REQUEST_BODY_MEMORY_FACTOR);
  abortController.abort();
  const aborted = await abortPromise;
  assert.equal(aborted.status, 499);
  assert.equal(host.activeRequests, 0);
  assert.equal(host.activeMemoryBytes, 0);

  const disconnectPromise = host.fetch(makeHangingPost());
  await sleep(30);
  assert.equal(host.activeRequests, 1);
  desktop.abortController.abort();
  const disconnected = await disconnectPromise;
  assert.equal(disconnected.status, 502);
  assert.equal(host.activeRequests, 0);
  assert.equal(host.activeMemoryBytes, 0);

  host.desktop = { gen: 2, hostId, ws: { readyState: 1, bufferedAmount: 0, send() {} }, abortController: new AbortController() };
  const started = Date.now();
  const timedOut = await host.fetch(makeHangingPost());
  assert.equal(timedOut.status, 504);
  assert.equal((await timedOut.json()).error.code, "relayTimeout");
  assert.ok(Date.now() - started < 1500);
  assert.equal(host.activeRequests, 0);
  assert.equal(host.activeMemoryBytes, 0);
  assert.equal(sqlCalls, 0);
});

test("smoke harness runs against real wrangler dev with synthetic loopback tenants and hides credentials", { timeout: 60_000 }, async () => {
  const child = spawn(process.execPath, [path.join(projectRoot, "scripts/smoke.mjs")], {
    cwd: projectRoot,
    env: { ...process.env, RELAY_ORIGIN: relay.origin },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (data) => {
    stdout += data.toString();
  });
  child.stderr.on("data", (data) => {
    stderr += data.toString();
  });
  const code = await new Promise((resolveExit) => child.once("exit", resolveExit));
  assert.equal(code, 0, `smoke failed:\n${stdout}\n${stderr}`);
  assert.match(stdout, /SMOKE_OK/);
  assert.equal(stdout.includes("hostSecret"), false);
  assert.equal(stdout.includes("pdm_"), false);
  assert.equal(/\b[0-9a-f]{64}\b/.test(stdout), false);
  assert.equal(/\b[A-Za-z0-9_-]{43}\b/.test(stdout), false);
  for (const line of stdout.trim().split(/\r?\n/)) {
    assert.ok(line.startsWith("PASS ") || line === "SMOKE_OK", `unexpected smoke output: ${line}`);
  }
});
