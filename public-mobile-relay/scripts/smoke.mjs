#!/usr/bin/env node
// Synthetic HTTP loopback smoke harness for a deployed relay Worker.
//
// Usage: RELAY_ORIGIN=https://<new-worker>.workers.dev node scripts/smoke.mjs
//
// Uses only in-memory synthetic tenants and credentials. It does not read or
// write hostSecret/token files, does not print credentials, and never calls
// user business APIs.

import http from "node:http";
import WebSocket from "ws";
import { createHostCredentials, normalizeRelayOrigin } from "../src/node/credentials.mjs";
import { DesktopConnector } from "../src/node/desktop-connector.mjs";
import { ALLOWED_ORIGINS } from "../src/protocol.js";

const origin = process.env.RELAY_ORIGIN;
if (!origin) {
  console.error("RELAY_ORIGIN is required (for example https://pideck-mobile-relay.<subdomain>.workers.dev)");
  process.exit(2);
}

const relayOrigin = normalizeRelayOrigin(origin);
const originHeader = ALLOWED_ORIGINS[0];

// Simulate edge metadata ONLY against loopback workerd. On public Cloudflare
// URLs let the actual edge supply its own IP/Ray headers; spoofing CF-Connecting-IP
// with a reserved address can trigger edge error 1000 before the Worker runs.
const simulateEdge = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(relayOrigin).hostname);
const CF_EDGE_HEADERS = simulateEdge ? {
  "x-forwarded-proto": "https",
  "x-forwarded-for": "203.0.113.7",
  "x-real-ip": "203.0.113.7",
  "cf-connecting-ip": "203.0.113.7",
  "cf-ray": "0000000000000000-SYN",
} : {};

function syntheticToken(letter) {
  return `pdm_${letter.repeat(43)}`;
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    try {
      server.close(() => resolve());
      server.closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}

function createSyntheticPhone(label, expectedToken) {
  const state = { label, calls: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/api/ping" && req.method === "GET") {
        if (req.headers.authorization !== `Bearer ${expectedToken}`) {
          res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "synthetic unauthorized" }));
          return;
        }
        state.calls += 1;
        res.writeHead(200, { "content-type": "application/json", "cache-control": "public" }).end(JSON.stringify({ tenant: label, contentLength: body.length }));
        return;
      }
      if (url.pathname === "/api/echo" && req.method === "POST") {
        if (req.headers.authorization !== `Bearer ${expectedToken}`) {
          res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "synthetic unauthorized" }));
          return;
        }
        let parsed = null;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {}
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ tenant: label, echo: parsed, bytes: body.length }));
        return;
      }
      if (url.pathname === "/api/pair/exchange" && req.method === "POST") {
        if (req.headers.authorization !== undefined) {
          res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "synthetic pair must not carry auth" }));
          return;
        }
        let parsed = null;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {}
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ tenant: label, pair: true, request: parsed }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "synthetic not found" }));
    });
  });
  return { server, state, expectedToken };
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

function fail(message) {
  throw new Error(message);
}

const checks = [];
function pass(name) {
  checks.push(name);
  console.log(`PASS ${name}`);
}

async function requestJson(path, options = {}) {
  const response = await fetch(`${relayOrigin}${path}`, {
    ...options,
    redirect: "manual",
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { response, text, json };
}

let connectorA;
let connectorB;
let phoneA;
let phoneB;

try {
  const health = await requestJson("/health");
  if (health.response.status !== 200 || typeof health.json?.version !== "string" || typeof health.json?.protocol !== "number") fail("health response invalid");
  if (Object.keys(health.json).sort().join(",") !== "protocol,version") fail("health exposes unexpected fields");
  pass("health");

  const credsA = createHostCredentials();
  const credsB = createHostCredentials();
  const tokenA = syntheticToken("a");
  const tokenB = syntheticToken("b");
  phoneA = createSyntheticPhone("A", tokenA);
  phoneB = createSyntheticPhone("B", tokenB);
  const portA = await listen(phoneA.server);
  const portB = await listen(phoneB.server);

  connectorA = new DesktopConnector({ relayOrigin, hostId: credsA.hostId, hostSecret: credsA.hostSecret, localPort: portA, reconnect: false });
  connectorB = new DesktopConnector({ relayOrigin, hostId: credsB.hostId, hostSecret: credsB.hostSecret, localPort: portB, reconnect: false });
  await Promise.all([connectorA.connect(), connectorB.connect()]);

  const pingA = await requestJson(`/h/${credsA.hostId}/api/ping`, {
    headers: { authorization: `Bearer ${tokenA}`, origin: originHeader },
  });
  if (pingA.response.status !== 200 || pingA.json?.tenant !== "A" || phoneA.state.calls !== 1) fail("tenant A ping failed");
  if (pingA.response.headers.get("access-control-allow-origin") !== originHeader) fail("tenant A CORS header missing");
  if (pingA.response.headers.get("cache-control") !== "no-store") fail("tenant A cache-control not no-store");
  pass("tenant-a-http");

  const edgePingA = await requestJson(`/h/${credsA.hostId}/api/ping`, {
    headers: { authorization: `Bearer ${tokenA}`, origin: originHeader, ...CF_EDGE_HEADERS },
  });
  if (edgePingA.response.status !== 200 || edgePingA.json?.tenant !== "A") {
    fail(`cloudflare edge header HTTP compatibility failed (HTTP ${edgePingA.response.status}; response body withheld)`);
  }
  pass("cloudflare-edge-headers-http");

  const edgePair = await requestJson(`/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { origin: originHeader, "content-type": "application/json", ...CF_EDGE_HEADERS },
    body: JSON.stringify({ synthetic: true, edge: true }),
  });
  if (edgePair.response.status !== 200 || edgePair.json?.pair !== true) {
    fail(`cloudflare edge header pair compatibility failed (HTTP ${edgePair.response.status}; response body withheld)`);
  }
  pass("cloudflare-edge-headers-pair");

  const edgeCreds = createHostCredentials();
  const edgeReady = await new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${relayOrigin.replace(/^http/, "ws")}/v1/hosts/${edgeCreds.hostId}/connect`,
      {
        headers: { Authorization: `Bearer ${edgeCreds.hostSecret}`, ...CF_EDGE_HEADERS },
        followRedirects: false,
      },
    );
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("cloudflare edge header connect timed out"));
    }, 15_000);
    ws.on("unexpected-response", (req, res) => {
      clearTimeout(timer);
      const status = res.statusCode;
      cleanupRejectedUpgrade(ws, req, res).then(() => {
        reject(new Error(`cloudflare edge header connect rejected (${status})`));
      });
    });
    ws.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`cloudflare edge header connect error (${error?.code ?? "unknown"})`));
    });
    ws.on("message", (data) => {
      let frame = null;
      try {
        frame = JSON.parse(data.toString());
      } catch {}
      if (frame?.type !== "ready") return;
      clearTimeout(timer);
      resolve({ ws, frame });
    });
  });
  if (edgeReady.frame.protocol !== 1) fail("cloudflare edge header connect protocol invalid");
  edgeReady.ws.terminate();
  pass("cloudflare-edge-headers-connect");

  const pingB = await requestJson(`/h/${credsB.hostId}/api/ping`, {
    headers: { authorization: `Bearer ${tokenB}`, origin: originHeader },
  });
  if (pingB.response.status !== 200 || pingB.json?.tenant !== "B") fail("tenant B ping failed");
  pass("tenant-b-http");

  const crossToken = await requestJson(`/h/${credsA.hostId}/api/ping`, {
    headers: { authorization: `Bearer ${tokenB}`, origin: originHeader },
  });
  if (crossToken.response.status !== 401) fail("cross-tenant token was not rejected by synthetic phone");
  pass("synthetic-token-isolation");

  const echoPayload = { hello: "synthetic", nested: { n: 7 } };
  const echoA = await requestJson(`/h/${credsA.hostId}/api/echo`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokenA}`, origin: originHeader, "content-type": "application/json" },
    body: JSON.stringify(echoPayload),
  });
  if (echoA.response.status !== 200 || echoA.json?.tenant !== "A" || echoA.json?.echo?.nested?.n !== 7) fail("POST echo failed");
  pass("post-http");

  const pair = await requestJson(`/h/${credsA.hostId}/api/pair/exchange`, {
    method: "POST",
    headers: { origin: originHeader, "content-type": "application/json" },
    body: JSON.stringify({ synthetic: true }),
  });
  if (pair.response.status !== 200 || pair.json?.pair !== true) fail("pair exchange failed");
  pass("pair-exchange-without-bearer");

  const badOrigin = await requestJson(`/h/${credsA.hostId}/api/ping`, {
    headers: { authorization: `Bearer ${tokenA}`, origin: "https://evil.example" },
  });
  if (badOrigin.response.status !== 403) fail("forged Origin was not rejected");
  if (badOrigin.response.headers.get("cache-control") !== "no-store") fail("forged Origin error is cacheable");
  pass("origin-rejected");

  // Wrong host secret must fail before any Durable Object state is touched.
  const wrongSecret = createHostCredentials().hostSecret;
  const wsError = await new Promise((resolve) => {
    const ws = new WebSocket(`${relayOrigin.replace(/^http/, "ws")}/v1/hosts/${credsA.hostId}/connect`, {
      headers: { Authorization: `Bearer ${wrongSecret}` },
      followRedirects: false,
    });
    ws.on("open", () => {
      ws.close();
      resolve("unexpected-open");
    });
    ws.on("unexpected-response", (req, res) => {
      const status = res.statusCode;
      cleanupRejectedUpgrade(ws, req, res).then(() => resolve(status));
    });
    ws.on("error", () => {});
  });
  if (wsError !== 401) fail(`wrong host secret did not get 401 (${wsError})`);
  pass("wrong-host-secret");

  console.log("SMOKE_OK");
} catch (error) {
  console.error(`SMOKE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  connectorA?.stop();
  connectorB?.stop();
  if (phoneA) await closeServer(phoneA.server);
  if (phoneB) await closeServer(phoneB.server);
}
