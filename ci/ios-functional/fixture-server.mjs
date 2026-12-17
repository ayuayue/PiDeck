import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:https";
import { MobilePairing, handleMobileWebGate, isMobileWebOrigin, mobileWebCorsHeaders } from "./build/desktop.mjs";

const LIMIT = 1024 * 1024;
const digest = (value) => createHash("sha256").update(value).digest("hex");

function json(response, status, body, extra = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    ...extra,
  });
  response.end(payload);
}

function cors(response) {
  return mobileWebCorsHeaders(response) ?? {};
}

async function readBody(request, limit = LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("Request too large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(request) {
  const raw = await readBody(request);
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { statusCode: 400 });
  }
}

/**
 * Runner-local stand-in for the desktop. Pairing, revoke, CORS and the mobile origin gate are
 * the real production modules; session state and chat replies are fixture data.
 */
export async function startFixture({ cert, key, port, deviceStore, baseUrl, log = console.log }) {
  const pairing = new MobilePairing(deviceStore, async () => baseUrl);
  const service = { host: "127.0.0.1", port, requiresAuth: true };
  const state = {
    phase: "pair",
    invite: null,
    exchangeCount: 0,
    tokenDigest: null,
    tokenContinuity: false,
    revoked: false,
    unauthorized: 0,
    lastDeviceId: null,
    reports: [],
    requests: [],
    authorizedByPhase: {},
  };

  async function control(request, response, url) {
    // Control routes carry no credentials; GET requests from the web view may omit Origin, so use *.
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
    };
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers);
      response.end();
      return;
    }
    if (url.pathname === "/__ci/health") return json(response, 200, { ok: true }, headers);
    if (url.pathname === "/__ci/phase" && request.method === "GET") {
      if (state.phase === "pair" && !state.invite) {
        const status = await pairing.manage({ action: "invite" }, service);
        state.invite = status.invite ? { uri: status.invite.uri, code: status.invite.code, expiresAt: status.invite.expiresAt } : null;
        if (!state.invite) throw new Error("Invite was not issued");
      }
      return json(response, 200, { phase: state.phase, invite: state.phase === "pair" ? state.invite && { uri: state.invite.uri, code: state.invite.code } : undefined }, headers);
    }
    if (url.pathname === "/__ci/phase" && request.method === "POST") {
      const body = await readJson(request);
      if (!["pair", "restore", "cleared"].includes(body?.phase)) return json(response, 400, { error: "Invalid phase" }, headers);
      state.phase = body.phase;
      if (state.phase !== "pair") state.invite = null;
      log(`[fixture] phase -> ${state.phase}`);
      return json(response, 200, { phase: state.phase }, headers);
    }
    if (url.pathname === "/__ci/report" && request.method === "POST") {
      const body = await readJson(request);
      if (!body || typeof body.stage !== "string" || !Array.isArray(body.checks)) return json(response, 400, { error: "Invalid report" }, headers);
      state.reports.push({
        phase: body.phase,
        stage: body.stage,
        failure: typeof body.failure === "string" ? body.failure : null,
        checks: body.checks.map((item) => ({ name: String(item?.name), ok: Boolean(item?.ok), detail: String(item?.detail ?? "") })),
        marker: body.marker ?? null,
        origin: body.origin ?? null,
        ua: body.ua ?? null,
        elapsedMs: body.elapsedMs ?? null,
        at: body.at ?? new Date().toISOString(),
      });
      log(`[fixture] report ${body.phase}/${body.stage} failure=${body.failure ?? "none"}`);
      return json(response, 200, { ok: true }, headers);
    }
    if (url.pathname === "/__ci/reports" && request.method === "GET") {
      return json(response, 200, { phase: state.phase, reports: state.reports }, headers);
    }
    if (url.pathname === "/__ci/summary" && request.method === "GET") {
      const devices = await readFile(deviceStore, "utf8")
        .then((raw) => JSON.parse(raw).length)
        .catch(() => 0);
      return json(
        response,
        200,
        {
          phase: state.phase,
          exchangeCount: state.exchangeCount,
          tokenDigest: state.tokenDigest,
          tokenContinuity: state.tokenContinuity,
          revoked: state.revoked,
          unauthorized: state.unauthorized,
          deviceCount: devices,
          authorizedByPhase: state.authorizedByPhase,
          reports: state.reports,
          requests: state.requests.slice(-60),
        },
        headers,
      );
    }
    if (url.pathname === "/__ci/revoke" && request.method === "POST") {
      if (!state.lastDeviceId) return json(response, 409, { error: "No paired device" }, headers);
      await pairing.revoke(state.lastDeviceId);
      state.revoked = true;
      log(`[fixture] revoked device ${state.lastDeviceId.slice(0, 8)}…`);
      return json(response, 200, { revoked: true }, headers);
    }
    return json(response, 404, { error: "Unknown control endpoint" }, headers);
  }

  async function handler(request, response) {
    const url = new URL(request.url, baseUrl);
    const startedAt = Date.now();
    response.once("finish", () => {
      state.requests.push({
        method: request.method,
        path: url.pathname,
        status: response.statusCode,
        origin: request.headers.origin ?? null,
        hasAuthorization: Boolean(request.headers.authorization),
        ms: Date.now() - startedAt,
      });
    });
    try {
      if (url.pathname.startsWith("/__ci/")) return await control(request, response, url);
      if (handleMobileWebGate(request, response, url)) return;

      if (url.pathname === "/api/pair/exchange" && request.method === "POST") {
        const body = await readJson(request);
        const issued = await pairing.exchange(request, service, body);
        if (!issued) return json(response, 403, { code: "webError.unauthorized", error: "Pairing invitation is not valid" }, cors(response));
        state.exchangeCount += 1;
        state.lastDeviceId = issued.deviceId;
        state.tokenDigest = digest(issued.token);
        log(`[fixture] exchange issued device ${issued.deviceId.slice(0, 8)}… (no token logged)`);
        return json(response, 200, issued, cors(response));
      }

      const deviceId = await pairing.authorize(request, response, service);
      if (!deviceId) {
        state.unauthorized += 1;
        return json(response, 401, { code: "webError.unauthorized", error: "A mobile device token is required" }, cors(response));
      }
      state.authorizedByPhase[state.phase] = (state.authorizedByPhase[state.phase] ?? 0) + 1;
      const bearer = /^Bearer (pdm_[\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
      if (bearer && state.tokenDigest && digest(bearer) === state.tokenDigest) state.tokenContinuity = true;

      if (url.pathname === "/api/state" && request.method === "GET") {
        const etag = '"ci-state-v1"';
        if (request.headers["if-none-match"] === etag) {
          response.writeHead(304, { etag, "cache-control": "no-store", ...cors(response) });
          return response.end();
        }
        return json(
          response,
          200,
          {
            projects: [{ id: "ci-project", name: "PiDeck CI", path: "/ci" }],
            sessions: [{ id: "ci-session-1", projectId: "ci-project", title: "Functional session" }],
            runtimes: [],
          },
          { etag, ...cors(response) },
        );
      }

      if (url.pathname === "/api/chat" && request.method === "POST") {
        const body = await readJson(request);
        const user = body?.messages?.findLast?.((message) => message?.role === "user");
        const text = user?.parts?.find((part) => part?.type === "text")?.text ?? "";
        const expected = `assistant:functional-ok:${text}`;
        const frames = [
          { type: "start", messageId: `ci-assistant-${body?.messageId ?? "x"}` },
          { type: "start-step" },
          { type: "text-start", id: "ci-text" },
          { type: "text-delta", id: "ci-text", delta: expected.slice(0, 16) },
          { type: "text-delta", id: "ci-text", delta: expected.slice(16) },
          { type: "text-end", id: "ci-text" },
          { type: "finish" },
        ];
        const wire = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          "x-vercel-ai-ui-message-stream": "v1",
          ...cors(response),
        });
        response.end(wire);
        return;
      }

      return json(response, 404, { error: "Unknown fixture route" }, cors(response));
    } catch (error) {
      log(`[fixture] ${request.method} ${url.pathname} failed: ${String(error)}`);
      if (!response.headersSent) json(response, error.statusCode ?? 500, { error: "Fixture failure" }, cors(response));
      else response.end();
    }
  }

  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (request, response) => void handler(request, response));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  log(`[fixture] listening ${baseUrl} (pairing/origin modules: production)`);

  return {
    state,
    setPhase(phase) {
      state.phase = phase;
      if (phase !== "pair") state.invite = null;
    },
    summary: () => ({ exchangeCount: state.exchangeCount, tokenDigest: state.tokenDigest, tokenContinuity: state.tokenContinuity, revoked: state.revoked }),
    async stop() {
      pairing.stop();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
