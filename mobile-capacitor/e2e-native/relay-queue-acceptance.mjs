#!/usr/bin/env node
/**
 * Real-bridge acceptance for the production RelayExecutor queue/cancel bounds.
 *
 * Runs against one explicitly selected, already-installed Android AVD app:
 *   node mobile-capacitor/e2e-native/relay-queue-acceptance.mjs \
 *     --serial emulator-5580 --output-dir <evidence-dir> [--expected-sha256 <hex>]
 *
 * The measured path is the delivered APK's real Capacitor WebView bridge:
 *   window.Capacitor.Plugins.RelayHttp.request/cancel
 *     -> production RelayHttpPlugin -> production RelayExecutor (16 workers + 16 queue slots)
 *
 * Network fixture: a short-lived native net.Server on 127.0.0.1:443 accepts TCP and reads/counts
 * TLS ClientHello bytes but never writes a byte back. The device reaches it through the AVD's
 * 10.0.2.2 host alias and https://10-0-2-2.sslip.io. TLS is deliberately stalled, never completed,
 * and no trust store, CA, or verification setting is touched. No public relay or real model request
 * is made. If 127.0.0.1:443 is already serving, the run refuses immediately and leaves it alone.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PACKAGE = "com.pideck.mobile";
const ORIGIN = "https://10-0-2-2.sslip.io";
const REQUEST_PATH = "/api/state";
const REQUEST_METHOD = "GET";
const HARNESS_KEY = "__pideckRelayQueueAcceptance";

const BIND_HOST = "127.0.0.1";
const BIND_PORT = 443;
const MAX_SERVER_CONNECTIONS = 64;
const MAX_PARALLEL_WORKERS = 16;
const MAX_QUEUED = 16;
const FAST_REJECTION_LIMIT_MS = 2000;
const NATIVE_CONNECT_TIMEOUT_MS = 15000;
const STAGE_TIMEOUT_MS = 10000;
const OVERALL_TIMEOUT_MS = 90000;
const HARD_TIMEOUT_RESERVE_MS = 7000;
const EXPECTED_VERSION_NAME = "1.0.15";
const EXPECTED_VERSION_CODE = 16;

let runStartedAt = 0;
let runDeadline = 0;
let activeToken = null;
let report = null;
let reportFinalized = false;
let outputDir = null;
let serial = null;
let expectedSha256 = null;
let serverApi = null;
let device = null;
let page = null;
let cleanupPromise = null;
let hardWatchdog = null;

const usedIds = new Set();
const attemptMeta = new Map();
const cleanupState = {
  started: false,
  startedAt: null,
  finishedAt: null,
  cancelAllIds: null,
  socketsDestroyed: 0,
  serverClosed: false,
  deviceClosed: false,
  emulatorKilled: false,
  errors: [],
  note: "",
};

function usage() {
  return (
    "Usage: node mobile-capacitor/e2e-native/relay-queue-acceptance.mjs " +
    "--serial <emulator-serial> --output-dir <evidence-dir> [--expected-sha256 <64-hex>]"
  );
}

function parseArgs(argv) {
  const parsed = { serial: null, outputDir: null, expectedSha256: null };
  const seen = new Set();
  const allowed = new Set(["--serial", "--output-dir", "--expected-sha256"]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    let key;
    let value;
    const eq = arg.indexOf("=");
    if (eq >= 0) {
      key = arg.slice(0, eq);
      value = arg.slice(eq + 1);
    } else {
      key = arg;
      value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`missing value for ${key}`);
      }
      i += 1;
    }
    if (!allowed.has(key)) throw new Error(`unknown option: ${key}`);
    if (seen.has(key)) throw new Error(`duplicate option: ${key}`);
    if (value === "") throw new Error(`empty value for ${key}`);
    seen.add(key);
    if (key === "--serial") parsed.serial = value;
    if (key === "--output-dir") parsed.outputDir = value;
    if (key === "--expected-sha256") parsed.expectedSha256 = value;
  }

  if (!parsed.serial) {
    throw new Error("--serial is required; no device is selected implicitly");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(parsed.serial)) {
    throw new Error(`invalid serial: ${parsed.serial}`);
  }
  if (!parsed.outputDir) throw new Error("--output-dir is required");
  if (parsed.expectedSha256 !== null && !/^[0-9a-fA-F]{64}$/.test(parsed.expectedSha256)) {
    throw new Error("--expected-sha256 must be exactly 64 hex characters");
  }
  return {
    serial: parsed.serial,
    outputDir: resolve(parsed.outputDir),
    expectedSha256: parsed.expectedSha256 === null ? null : parsed.expectedSha256.toLowerCase(),
  };
}

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function remainingBudgetMs() {
  return runDeadline - Date.now();
}

function stageTimeout(requestedMs = STAGE_TIMEOUT_MS) {
  const remaining = remainingBudgetMs();
  if (remaining <= 0) throw new Error("overall 90s timeout budget is exhausted");
  return Math.max(1, Math.floor(Math.min(requestedMs, remaining)));
}

function withTimeout(promise, timeoutMs, label) {
  const ms = Math.max(1, Math.floor(timeoutMs));
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

async function waitUntil(label, predicate, timeoutMs = STAGE_TIMEOUT_MS, intervalMs = 50) {
  const started = Date.now();
  const limit = stageTimeout(timeoutMs);
  const end = started + limit;
  while (true) {
    const value = await predicate();
    if (value) return { value, elapsedMs: Date.now() - started };
    const left = end - Date.now();
    if (left <= 0) {
      throw new Error(`${label} timed out after ${Date.now() - started}ms (stage limit ${timeoutMs}ms)`);
    }
    await sleep(Math.min(intervalMs, Math.max(1, left)));
  }
}

function sanitizeString(value) {
  let out = String(value);
  if (activeToken) out = out.split(activeToken).join("<redacted-token>");
  return out;
}

function sanitizeValue(value, seen = new WeakSet()) {
  if (typeof value === "string") return sanitizeString(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, seen));
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = /^authorization$/i.test(key) ? "<redacted>" : sanitizeValue(item, seen);
    }
    return out;
  }
  return value;
}

function probeExistingListener(port, { host = BIND_HOST, timeoutMs = 2000 } = {}) {
  return new Promise((resolvePreflight) => {
    const socket = connect({ host, port });
    let settled = false;
    const finish = (taken, reason) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePreflight({ taken, reason });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true, "an existing listener accepted a connection"));
    socket.once("timeout", () => finish(false, "no listener answered before the timeout"));
    socket.once("error", (error) => finish(false, error?.code ?? "connect failed"));
  });
}

function createStalledTlsServer() {
  let acceptedTotal = 0;
  let helloBytes = 0;
  let socketsWithHelloBytes = 0;
  let refusedBeyondCap = 0;
  const activeSockets = new Set();
  const socketInfo = new Map();
  const connections = [];

  const server = createServer((socket) => {
    if (acceptedTotal >= MAX_SERVER_CONNECTIONS) {
      refusedBeyondCap += 1;
      socket.destroy();
      return;
    }
    acceptedTotal += 1;
    const info = {
      index: acceptedTotal,
      acceptedAt: nowIso(),
      acceptedAtMs: Date.now() - runStartedAt,
      firstByteAt: null,
      firstByteAtMs: null,
      tlsHelloBytes: 0,
      closedAt: null,
      closedAtMs: null,
      closedByCleanup: false,
    };
    connections.push(info);
    activeSockets.add(socket);
    socketInfo.set(socket, info);

    // Count bytes without decoding, storing, or replying. TLS ClientHello remains unanswered.
    socket.on("data", (chunk) => {
      if (!info.firstByteAt) {
        const at = Date.now();
        info.firstByteAt = nowIso(at);
        info.firstByteAtMs = at - runStartedAt;
        socketsWithHelloBytes += 1;
      }
      info.tlsHelloBytes += chunk.length;
      helloBytes += chunk.length;
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      if (info.closedAt === null) {
        const closedAt = Date.now();
        info.closedAt = nowIso(closedAt);
        info.closedAtMs = closedAt - runStartedAt;
      }
      activeSockets.delete(socket);
      socketInfo.delete(socket);
    });
  });
  server.maxConnections = MAX_SERVER_CONNECTIONS;

  const stats = () => ({
    bindAddress: BIND_HOST,
    port: BIND_PORT,
    maxConnectionsLimit: MAX_SERVER_CONNECTIONS,
    acceptedTotal,
    active: activeSockets.size,
    tlsHelloBytes: helloBytes,
    socketsWithHelloBytes,
    refusedBeyondCap,
    connections: connections.map((entry) => ({ ...entry })),
  });

  const destroyAllSockets = () => {
    let destroyed = 0;
    for (const socket of [...activeSockets]) {
      const info = socketInfo.get(socket);
      activeSockets.delete(socket);
      if (info) {
        info.closedByCleanup = true;
        if (info.closedAt === null) {
          const closedAt = Date.now();
          info.closedAt = nowIso(closedAt);
          info.closedAtMs = closedAt - runStartedAt;
        }
      }
      try {
        socket.destroy();
        destroyed += 1;
      } catch {
        // best effort during cleanup
      }
    }
    return destroyed;
  };

  const close = (timeoutMs) =>
    new Promise((resolveClose, rejectClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          server.closeAllConnections?.();
        } catch {
          // ignore close fallback errors
        }
        rejectClose(new Error(`server close timed out after ${timeoutMs}ms`));
      }, Math.max(1, timeoutMs));
      try {
        server.close((error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) rejectClose(error);
          else resolveClose();
        });
      } catch (error) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (error?.code === "ERR_SERVER_NOT_RUNNING") resolveClose();
          else rejectClose(error);
        }
      }
    });

  return { server, stats, destroyAllSockets, close };
}

async function startStalledServer() {
  const existing = await probeExistingListener(BIND_PORT, {
    host: BIND_HOST,
    timeoutMs: stageTimeout(2000),
  });
  if (existing.taken) {
    throw new Error(
      `${BIND_HOST}:${BIND_PORT} is already in use (${existing.reason}); ` +
        "refusing to share, replace, or kill an existing listener",
    );
  }

  const api = createStalledTlsServer();
  let aborted = false;
  try {
    await withTimeout(
      new Promise((resolveListen, rejectListen) => {
        const onError = (error) => {
          api.server.off("listening", onListening);
          rejectListen(error);
        };
        const onListening = () => {
          api.server.off("error", onError);
          if (aborted) {
            try {
              api.server.close();
            } catch {
              // ignore
            }
            return;
          }
          resolveListen();
        };
        api.server.once("error", onError);
        api.server.once("listening", onListening);
        api.server.listen({ host: BIND_HOST, port: BIND_PORT, exclusive: true });
      }),
      stageTimeout(),
      `bind ${BIND_HOST}:${BIND_PORT}`,
    );
  } catch (error) {
    aborted = true;
    try {
      api.server.close();
    } catch {
      // ignore
    }
    throw new Error(
      `failed to bind ${BIND_HOST}:${BIND_PORT} (${sanitizeString(error?.code ?? error?.message ?? error)}); ` +
        "refusing to share or kill an existing listener",
    );
  }

  const address = api.server.address();
  if (
    !address ||
    typeof address === "string" ||
    address.address !== BIND_HOST ||
    address.port !== BIND_PORT
  ) {
    try {
      api.server.close();
    } catch {
      // ignore
    }
    throw new Error(`refusing server bound to unexpected address ${JSON.stringify(address)}`);
  }
  api.server.on("error", () => undefined);
  return api;
}

function runProcess(file, args, options = {}) {
  const {
    timeoutMs = STAGE_TIMEOUT_MS,
    encoding = "utf8",
    maxBuffer = 8 * 1024 * 1024,
  } = options;
  return new Promise((resolveProcess) => {
    execFile(
      file,
      args,
      { encoding, timeout: timeoutMs, maxBuffer, windowsHide: true },
      (error, stdout, stderr) => {
        resolveProcess({
          ok: !error,
          status: error ? (typeof error.code === "number" ? error.code : null) : 0,
          error: error
            ? {
                code: error.code ?? null,
                killed: Boolean(error.killed),
                message: error.message,
              }
            : null,
          stdout: stdout ?? (encoding === "buffer" ? Buffer.alloc(0) : ""),
          stderr: stderr ?? (encoding === "buffer" ? Buffer.alloc(0) : ""),
        });
      },
    );
  });
}

async function adbRun(args, options = {}) {
  const timeoutMs = options.timeoutMs ?? stageTimeout();
  const result = await runProcess(
    "adb",
    ["-s", serial, ...args],
    {
      timeoutMs,
      encoding: options.encoding ?? "utf8",
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
    },
  );
  if (!result.ok && !options.allowFailure) {
    const errText = String(result.stderr ?? "").trim().slice(0, 400);
    throw new Error(
      `adb ${args.slice(0, 3).join(" ")} failed (${result.error?.message ?? result.status}): ${errText}`,
    );
  }
  return result;
}

function recordCheck(name, ok, details = {}) {
  const entry = { name, ok: Boolean(ok), ...details };
  report.checks.push(entry);
  const actual = details.actual === undefined ? "" : ` actual=${JSON.stringify(details.actual).slice(0, 420)}`;
  console.log(`${entry.ok ? "PASS" : "FAIL"} ${name}${actual}`);
  if (!entry.ok) throw new Error(`acceptance check failed: ${name}`);
}

function recordObservation(step) {
  const stats = serverApi.stats();
  report.serverObservations.push({
    step,
    at: nowIso(),
    elapsedMs: Date.now() - runStartedAt,
    acceptedTotal: stats.acceptedTotal,
    active: stats.active,
    tlsHelloBytes: stats.tlsHelloBytes,
    socketsWithHelloBytes: stats.socketsWithHelloBytes,
    refusedBeyondCap: stats.refusedBeyondCap,
  });
  return stats;
}

function planRequest(attemptKey, requestId, role) {
  if (attemptMeta.has(attemptKey)) throw new Error(`duplicate attempt key: ${attemptKey}`);
  const sequence = attemptMeta.size + 1;
  attemptMeta.set(attemptKey, { sequence, role });
  usedIds.add(requestId);
  return { attemptKey, id: requestId };
}

async function initHarness() {
  const result = await withTimeout(
    page.evaluate((key) => {
      window[key] = { attempts: {}, order: [], createdAt: Date.now() };
      return { ok: true, createdAt: window[key].createdAt };
    }, HARNESS_KEY),
    stageTimeout(),
    "initialize page bridge harness",
  );
  if (!result?.ok) throw new Error("failed to initialize page bridge harness");
}

async function startAttempts(specs) {
  const result = await withTimeout(
    page.evaluate(
      ({ harnessKey, origin, requestPath, method, token, specs }) => {
        const harness = window[harnessKey];
        if (!harness) return { ok: false, error: "page bridge harness is missing" };
        const plugin = window.Capacitor?.Plugins?.RelayHttp;
        if (!plugin || typeof plugin.request !== "function") {
          return { ok: false, error: "RelayHttp.request is unavailable" };
        }
        const describeError = (error) => ({
          code: error && typeof error === "object" && "code" in error ? (error.code ?? null) : null,
          message: String(
            error && typeof error === "object" && "message" in error ? error.message : error,
          ),
        });
        const started = [];
        for (const spec of specs) {
          if (harness.attempts[spec.attemptKey]) {
            return { ok: false, error: `duplicate attempt key: ${spec.attemptKey}` };
          }
          const attempt = {
            attemptKey: spec.attemptKey,
            requestId: spec.id,
            status: "pending",
            startedAt: Date.now(),
            settledAt: null,
            settleCount: 0,
            duplicateSettlement: 0,
            error: null,
            result: null,
          };
          harness.attempts[spec.attemptKey] = attempt;
          harness.order.push(spec.attemptKey);
          started.push(spec.attemptKey);

          // Start the native bridge promise and only register its settled state. Do not await it:
          // all 16 workers are deliberately blocked in TLS, so awaiting would deadlock the test.
          let pending;
          try {
            pending = plugin.request({
              id: spec.id,
              origin,
              path: requestPath,
              method,
              authorization: `Bearer ${token}`,
            });
          } catch (error) {
            attempt.settleCount += 1;
            attempt.status = "rejected";
            attempt.settledAt = Date.now();
            attempt.error = describeError(error);
            continue;
          }
          if (!pending || typeof pending.then !== "function") {
            attempt.settleCount += 1;
            attempt.status = "rejected";
            attempt.settledAt = Date.now();
            attempt.error = {
              code: "relay-http-bridge-error",
              message: "RelayHttp.request did not return a Promise",
            };
            continue;
          }
          pending.then(
            (value) => {
              attempt.settleCount += 1;
              if (attempt.status !== "pending") {
                attempt.duplicateSettlement += 1;
                return;
              }
              attempt.status = "fulfilled";
              attempt.settledAt = Date.now();
              attempt.result = value;
            },
            (error) => {
              attempt.settleCount += 1;
              if (attempt.status !== "pending") {
                attempt.duplicateSettlement += 1;
                return;
              }
              attempt.status = "rejected";
              attempt.settledAt = Date.now();
              attempt.error = describeError(error);
            },
          );
        }
        return { ok: true, started, now: Date.now() };
      },
      {
        harnessKey: HARNESS_KEY,
        origin: ORIGIN,
        requestPath: REQUEST_PATH,
        method: REQUEST_METHOD,
        token: activeToken,
        specs,
      },
    ),
    stageTimeout(),
    `start ${specs.length} bridge request(s)`,
  );
  if (!result?.ok) throw new Error(`failed to start bridge requests: ${result?.error ?? "unknown"}`);
  if (
    !Array.isArray(result.started) ||
    result.started.length !== specs.length ||
    specs.some((spec) => !result.started.includes(spec.attemptKey))
  ) {
    throw new Error("not all bridge requests were registered in the page harness");
  }
  return result;
}

async function snapshotAttempts() {
  return withTimeout(
    page.evaluate((key) => {
      const harness = window[key];
      if (!harness) return { now: Date.now(), missingHarness: true, attempts: [] };
      return {
        now: Date.now(),
        missingHarness: false,
        attempts: harness.order.map((attemptKey) => {
          const attempt = harness.attempts[attemptKey];
          return {
            attemptKey: attempt.attemptKey,
            requestId: attempt.requestId,
            status: attempt.status,
            startedAt: attempt.startedAt,
            settledAt: attempt.settledAt,
            settleCount: attempt.settleCount,
            duplicateSettlement: attempt.duplicateSettlement ?? 0,
            error: attempt.error ?? null,
            result: attempt.result ?? null,
          };
        }),
      };
    }, HARNESS_KEY),
    stageTimeout(),
    "snapshot bridge attempts",
  );
}

function byKey(snapshot, attemptKey) {
  const attempt = snapshot.attempts.find((entry) => entry.attemptKey === attemptKey);
  if (!attempt) throw new Error(`attempt ${attemptKey} is missing from bridge state`);
  return attempt;
}

function summarizeAttempts(snapshot) {
  const summary = {
    total: snapshot.attempts.length,
    pending: 0,
    rejected: 0,
    fulfilled: 0,
    cancelled: 0,
    failed: 0,
    otherErrorCodes: {},
    settleCountNotOne: 0,
    duplicateSettlements: 0,
  };
  for (const attempt of snapshot.attempts) {
    if (attempt.status === "pending") summary.pending += 1;
    else if (attempt.status === "fulfilled") summary.fulfilled += 1;
    else if (attempt.status === "rejected") {
      summary.rejected += 1;
      const code = attempt.error?.code ?? null;
      if (code === "relay-http-cancelled") summary.cancelled += 1;
      else if (code === "relay-http-failed") summary.failed += 1;
      else summary.otherErrorCodes[String(code)] = (summary.otherErrorCodes[String(code)] ?? 0) + 1;
    } else {
      summary.otherErrorCodes[String(attempt.status)] =
        (summary.otherErrorCodes[String(attempt.status)] ?? 0) + 1;
    }
    if (attempt.settleCount !== 1) summary.settleCountNotOne += 1;
    if (attempt.duplicateSettlement) summary.duplicateSettlements += attempt.duplicateSettlement;
  }
  return summary;
}

function recordAttemptsSnapshot(snapshot) {
  const attempts = snapshot.attempts
    .map((attempt) => {
      const meta = attemptMeta.get(attempt.attemptKey) ?? { sequence: 9999, role: "unknown" };
      return {
        sequence: meta.sequence,
        role: meta.role,
        attemptKey: attempt.attemptKey,
        requestId: attempt.requestId,
        status: attempt.status,
        startedAt: nowIso(attempt.startedAt),
        startedAtMs: attempt.startedAt - runStartedAt,
        settledAt: attempt.settledAt === null ? null : nowIso(attempt.settledAt),
        durationMs: attempt.settledAt === null ? null : attempt.settledAt - attempt.startedAt,
        settleCount: attempt.settleCount,
        duplicateSettlementCount: attempt.duplicateSettlement ?? 0,
        error: attempt.error
          ? {
              code: attempt.error.code ?? null,
              message: sanitizeString(attempt.error.message ?? "").slice(0, 500),
            }
          : null,
        result: attempt.result ?? null,
      };
    })
    .sort((a, b) => a.sequence - b.sequence);

  report.bridge.attempts = attempts;
  report.bridge.attemptsCapturedAt = nowIso(snapshot.now);
  return attempts;
}

async function cancelIds(ids) {
  if (ids.length === 0) return { ok: true, outcomes: [] };
  const result = await withTimeout(
    page.evaluate(async (requestIds) => {
      const plugin = window.Capacitor?.Plugins?.RelayHttp;
      if (!plugin || typeof plugin.cancel !== "function") {
        return { ok: false, reason: "RelayHttp.cancel is unavailable", outcomes: [] };
      }
      const outcomes = await Promise.all(
        requestIds.map(async (id) => {
          try {
            await plugin.cancel({ id });
            return { id, ok: true };
          } catch (error) {
            return {
              id,
              ok: false,
              code: error && typeof error === "object" && "code" in error ? (error.code ?? null) : null,
              message: String(
                error && typeof error === "object" && "message" in error ? error.message : error,
              ),
            };
          }
        }),
      );
      return { ok: outcomes.every((outcome) => outcome.ok), outcomes };
    }, ids),
    stageTimeout(),
    `cancel ${ids.length} request ID(s)`,
  );
  if (!result?.ok) {
    throw new Error(`RelayHttp.cancel did not resolve cleanly: ${JSON.stringify(result).slice(0, 400)}`);
  }
  return result;
}

async function waitAttemptSettled(attemptKey, label) {
  const waited = await waitUntil(
    label,
    async () => {
      const snapshot = await snapshotAttempts();
      const attempt = snapshot.attempts.find((entry) => entry.attemptKey === attemptKey);
      if (!attempt || attempt.status === "pending") return null;
      return { attempt, snapshot };
    },
    STAGE_TIMEOUT_MS,
  );
  return waited.value;
}

async function assertExplicitEmulator() {
  const devicesResult = await runProcess("adb", ["devices"], {
    timeoutMs: stageTimeout(),
  });
  if (!devicesResult.ok) {
    throw new Error(`adb devices failed: ${devicesResult.error?.message ?? "unknown error"}`);
  }
  const lines = devicesResult.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const entry = lines.find((line) => line.split(/\s+/)[0] === serial);
  if (!entry) {
    throw new Error(
      `explicit serial ${serial} is not present in adb devices; refusing to select another device`,
    );
  }
  const state = entry.split(/\s+/)[1] ?? "";
  if (state !== "device") {
    throw new Error(`explicit serial ${serial} is ${state || "not ready"}; refusing to continue`);
  }
  const qemu = await adbRun(["shell", "getprop", "ro.kernel.qemu"]);
  if (qemu.stdout.trim() !== "1") {
    throw new Error(
      `explicit serial ${serial} is not an Android emulator ` +
        `(ro.kernel.qemu=${qemu.stdout.trim() || "unset"}); refusing non-AVD device`,
    );
  }
  return { adbState: state, qemu: qemu.stdout.trim() };
}

async function findReadyPage(androidDevice, deadlineAt) {
  let views;
  try {
    views = androidDevice.webViews();
  } catch {
    return null;
  }
  for (const view of views) {
    let pkg = null;
    try {
      pkg = view.pkg();
    } catch {
      continue;
    }
    if (pkg !== PACKAGE) continue;

    let candidate;
    try {
      const left = Math.max(1, deadlineAt - Date.now());
      candidate = await withTimeout(view.page(), Math.min(3000, left), "attach WebView page");
    } catch {
      continue;
    }
    try {
      candidate.setDefaultTimeout(STAGE_TIMEOUT_MS);
      const left = Math.max(1, deadlineAt - Date.now());
      const ready = await withTimeout(
        candidate.evaluate(() => ({
          native: window.Capacitor?.isNativePlatform?.() === true,
          platform:
            typeof window.Capacitor?.getPlatform === "function"
              ? window.Capacitor.getPlatform()
              : null,
        })),
        Math.min(3000, left),
        "probe WebView Capacitor readiness",
      );
      if (ready?.native) return candidate;
    } catch {
      // The WebView may still be loading; poll again until this stage's deadline.
    }
  }
  return null;
}

async function connectWebView(androidDevice) {
  const started = Date.now();
  const deadlineAt = Math.min(started + STAGE_TIMEOUT_MS, runDeadline);
  let launched = false;

  while (Date.now() < deadlineAt) {
    const found = await findReadyPage(androidDevice, deadlineAt);
    if (found) {
      page = found;
      page.setDefaultTimeout(STAGE_TIMEOUT_MS);
      return { launched, elapsedMs: Date.now() - started };
    }
    if (!launched) {
      const left = Math.max(1, deadlineAt - Date.now());
      await adbRun(
        ["shell", "am", "start", "-W", "-n", `${PACKAGE}/.MainActivity`],
        { timeoutMs: Math.min(8000, left) },
      );
      launched = true;
      continue;
    }
    const left = deadlineAt - Date.now();
    if (left <= 0) break;
    await sleep(Math.min(250, left));
  }
  throw new Error(
    `no ready PiDeck Capacitor WebView on explicit serial ${serial} within ${STAGE_TIMEOUT_MS}ms ` +
      `(launched=${launched})`,
  );
}

async function probeBridge() {
  const probe = await withTimeout(
    page.evaluate(() => {
      const cap = window.Capacitor;
      const relay = cap?.Plugins?.RelayHttp;
      const app = cap?.Plugins?.App;
      return {
        platform: typeof cap?.getPlatform === "function" ? cap.getPlatform() : null,
        isNativePlatform:
          typeof cap?.isNativePlatform === "function" ? cap.isNativePlatform() === true : false,
        relayAvailable: Boolean(relay),
        relayRequest: typeof relay?.request === "function",
        relayCancel: typeof relay?.cancel === "function",
        appPluginAvailable: Boolean(app),
        appGetInfo: typeof app?.getInfo === "function",
      };
    }),
    stageTimeout(),
    "probe Capacitor bridge plugins",
  );
  report.bridge.probe = probe;
  recordCheck(
    "real Capacitor native Android WebView bridge is active",
    probe.isNativePlatform && probe.platform === "android",
    {
      expected: "Capacitor.isNativePlatform() === true and getPlatform() === 'android'",
      actual: { platform: probe.platform, isNativePlatform: probe.isNativePlatform },
    },
  );
  recordCheck(
    "production RelayHttp plugin exposes request and cancel on the Capacitor bridge",
    probe.relayAvailable && probe.relayRequest && probe.relayCancel,
    {
      expected: "window.Capacitor.Plugins.RelayHttp has request() and cancel()",
      actual: {
        relayAvailable: probe.relayAvailable,
        relayRequest: probe.relayRequest,
        relayCancel: probe.relayCancel,
      },
    },
  );
}

async function collectVersionAndApk() {
  let appInfoProbe;
  try {
    appInfoProbe = await withTimeout(
      page.evaluate(async () => {
        const app = window.Capacitor?.Plugins?.App;
        if (!app || typeof app.getInfo !== "function") {
          return { supported: false, raw: null, reason: "App.getInfo unavailable" };
        }
        try {
          const raw = await app.getInfo();
          return { supported: true, raw, reason: null };
        } catch (error) {
          return {
            supported: false,
            raw: null,
            reason: String(
              error && typeof error === "object" && "message" in error ? error.message : error,
            ),
          };
        }
      }),
      stageTimeout(),
      "App.getInfo",
    );
  } catch (error) {
    appInfoProbe = {
      supported: false,
      raw: null,
      reason: `App.getInfo evaluate failed: ${error?.message ?? error}`,
    };
  }

  const rawInfo =
    appInfoProbe?.supported && appInfoProbe.raw && typeof appInfoProbe.raw === "object"
      ? appInfoProbe.raw
      : null;
  const rawCode =
    rawInfo?.build !== undefined
      ? Number(rawInfo.build)
      : rawInfo?.versionCode !== undefined
        ? Number(rawInfo.versionCode)
        : null;
  const appInfo = {
    supported: Boolean(appInfoProbe?.supported && rawInfo),
    reason: appInfoProbe?.reason ?? null,
    raw: rawInfo,
    resolved: rawInfo
      ? {
          appId: rawInfo.id ?? rawInfo.appId ?? null,
          versionName: rawInfo.version ?? rawInfo.versionName ?? null,
          versionCode: Number.isFinite(rawCode) ? rawCode : null,
        }
      : null,
    matchesExpected: false,
    appIdMatches: false,
  };
  if (appInfo.resolved) {
    appInfo.appIdMatches = appInfo.resolved.appId === PACKAGE;
    appInfo.matchesExpected =
      appInfo.appIdMatches &&
      appInfo.resolved.versionName === EXPECTED_VERSION_NAME &&
      appInfo.resolved.versionCode === EXPECTED_VERSION_CODE;
  }

  const dumpResult = await adbRun(
    ["shell", "dumpsys", "package", PACKAGE],
    { allowFailure: true },
  );
  const dumpsys = {
    source: `adb shell dumpsys package ${PACKAGE}`,
    available: false,
    versionName: null,
    versionCode: null,
    matchesExpected: false,
    error: dumpResult.ok ? null : dumpResult.error?.message ?? "dumpsys failed",
  };
  if (dumpResult.ok) {
    const codeMatch = /versionCode=(\d+)/.exec(dumpResult.stdout);
    const nameMatch = /versionName=([^\s]+)/.exec(dumpResult.stdout);
    dumpsys.available = Boolean(codeMatch || nameMatch);
    dumpsys.versionCode = codeMatch ? Number(codeMatch[1]) : null;
    dumpsys.versionName = nameMatch ? nameMatch[1].replace(/^["']|["']$/g, "") : null;
    dumpsys.matchesExpected =
      dumpsys.versionCode === EXPECTED_VERSION_CODE &&
      dumpsys.versionName === EXPECTED_VERSION_NAME;
  }

  recordCheck(
    "version evidence is available from App.getInfo or adb fallback",
    appInfo.supported || dumpsys.available,
    {
      expected: "App.getInfo plugin or adb dumpsys package reports the installed app",
      actual: {
        appGetInfoSupported: appInfo.supported,
        appGetInfoReason: appInfo.reason,
        dumpsysAvailable: dumpsys.available,
      },
    },
  );
  if (appInfo.supported) {
    recordCheck("App.getInfo reports package com.pideck.mobile", appInfo.appIdMatches, {
      expected: PACKAGE,
      actual: appInfo.resolved?.appId ?? null,
    });
    recordCheck(
      `App.getInfo reports version ${EXPECTED_VERSION_NAME} (${EXPECTED_VERSION_CODE})`,
      appInfo.matchesExpected,
      {
        expected: `${EXPECTED_VERSION_NAME} (${EXPECTED_VERSION_CODE})`,
        actual: appInfo.resolved,
      },
    );
  }
  if (dumpsys.available) {
    recordCheck(
      `adb dumpsys package reports version ${EXPECTED_VERSION_NAME} (${EXPECTED_VERSION_CODE})`,
      dumpsys.matchesExpected,
      {
        expected: `${EXPECTED_VERSION_NAME} (${EXPECTED_VERSION_CODE})`,
        actual: { versionName: dumpsys.versionName, versionCode: dumpsys.versionCode },
      },
    );
  } else if (appInfo.supported) {
    report.versionNotes = [
      ...(report.versionNotes ?? []),
      "adb dumpsys package did not provide version fields; App.getInfo supplied version evidence",
    ];
  }

  const pathResult = await adbRun(["shell", "pm", "path", PACKAGE], { allowFailure: true });
  const installedPaths = pathResult.ok
    ? pathResult.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("package:"))
        .map((line) => line.slice("package:".length).trim())
        .filter(Boolean)
    : [];
  const apkPath = installedPaths[0] ?? null;

  let sha256 = null;
  let hashMethod = null;
  let hashError = null;
  if (!apkPath) {
    hashError = pathResult.ok
      ? `pm path ${PACKAGE} returned no package path`
      : pathResult.error?.message ?? "pm path failed";
  } else {
    const shaResult = await adbRun(["shell", "sha256sum", apkPath], { allowFailure: true });
    if (shaResult.ok) {
      const match = /^([0-9a-fA-F]{64})\b/m.exec(shaResult.stdout);
      if (match) {
        sha256 = match[1].toLowerCase();
        hashMethod = "adb shell sha256sum";
      } else {
        hashError = "sha256sum output contained no 64-hex digest";
      }
    } else {
      hashError = shaResult.error?.message ?? "adb shell sha256sum failed";
    }
    if (!sha256) {
      const catResult = await runProcess(
        "adb",
        ["-s", serial, "exec-out", "cat", apkPath],
        {
          encoding: "buffer",
          timeoutMs: stageTimeout(),
          maxBuffer: 128 * 1024 * 1024,
        },
      );
      if (catResult.ok && Buffer.isBuffer(catResult.stdout) && catResult.stdout.length > 0) {
        sha256 = createHash("sha256").update(catResult.stdout).digest("hex");
        hashMethod = "adb exec-out cat + local sha256";
        hashError = null;
      } else if (!hashError) {
        hashError = "adb exec-out cat fallback failed";
      }
    }
  }

  const sha256Matches = expectedSha256 === null ? null : sha256 === expectedSha256;
  report.version = {
    expected: { versionName: EXPECTED_VERSION_NAME, versionCode: EXPECTED_VERSION_CODE },
    appGetInfo: appInfo,
    dumpsysPackage: dumpsys,
    resolvedSource: appInfo.supported
      ? "window.Capacitor.Plugins.App.getInfo (cross-checked with adb dumpsys package)"
      : "adb dumpsys package fallback (App.getInfo unavailable)",
    matchesExpected: appInfo.supported
      ? appInfo.matchesExpected && (!dumpsys.available || dumpsys.matchesExpected)
      : dumpsys.matchesExpected,
  };
  report.apk = {
    packageName: PACKAGE,
    paths: installedPaths,
    path: apkPath,
    sha256,
    hashMethod,
    hashError,
    expectedSha256,
    expectedSha256Provided: expectedSha256 !== null,
    sha256Matches,
  };

  recordCheck("installed APK sha256 was computed from the explicit device", Boolean(sha256), {
    expected: "64-hex sha256 of the installed base APK",
    actual: { apkPath, sha256, hashMethod, hashError },
  });
  if (expectedSha256 !== null) {
    recordCheck("installed APK sha256 matches --expected-sha256", sha256Matches === true, {
      expected: expectedSha256,
      actual: sha256,
    });
  }
}

async function cleanupCancellationSnapshot() {
  if (!page || usedIds.size === 0) return;
  try {
    await sleep(100);
    const snapshot = await withTimeout(
      snapshotAttempts(),
      1500,
      "capture bridge state after cleanup cancellation",
    );
    recordAttemptsSnapshot(snapshot);
  } catch (error) {
    cleanupState.errors.push(`post-cancel snapshot: ${sanitizeString(error?.message ?? error)}`);
  }
}

async function doCleanup(emergency) {
  cleanupState.started = true;
  cleanupState.startedAt = nowIso();
  const fast = emergency || remainingBudgetMs() < 3000;

  // 1) Cancel every request ID this script ever generated while the page is still alive.
  if (page && usedIds.size > 0) {
    try {
      const ids = [...usedIds];
      const result = await withTimeout(
        page.evaluate(async (requestIds) => {
          const plugin = window.Capacitor?.Plugins?.RelayHttp;
          if (!plugin || typeof plugin.cancel !== "function") {
            return { ok: false, reason: "RelayHttp.cancel unavailable", outcomes: [] };
          }
          const outcomes = await Promise.all(
            requestIds.map(async (id) => {
              try {
                await plugin.cancel({ id });
                return { id, ok: true };
              } catch (error) {
                return {
                  id,
                  ok: false,
                  code:
                    error && typeof error === "object" && "code" in error
                      ? (error.code ?? null)
                      : null,
                  message: String(
                    error && typeof error === "object" && "message" in error
                      ? error.message
                      : error,
                  ),
                };
              }
            }),
          );
          return { ok: outcomes.every((outcome) => outcome.ok), outcomes };
        }, ids),
        fast ? 1500 : 4000,
        "cleanup cancel all script IDs",
      );
      cleanupState.cancelAllIds = {
        attempted: ids.length,
        ok: Boolean(result?.ok),
        failed: (result?.outcomes ?? [])
          .filter((outcome) => !outcome.ok)
          .map((outcome) => ({ id: outcome.id, code: outcome.code ?? null })),
        reason: result?.reason ?? null,
      };
    } catch (error) {
      cleanupState.errors.push(`cleanup cancel IDs: ${sanitizeString(error?.message ?? error)}`);
      cleanupState.cancelAllIds = {
        attempted: usedIds.size,
        ok: false,
        failed: [],
        reason: sanitizeString(error?.message ?? error),
      };
    }
    await cleanupCancellationSnapshot();
  } else if (page && usedIds.size === 0) {
    cleanupState.cancelAllIds = { attempted: 0, ok: true, failed: [], reason: null };
  } else {
    cleanupState.cancelAllIds = {
      attempted: usedIds.size,
      ok: usedIds.size === 0,
      failed: usedIds.size === 0 ? [] : [{ id: "(page unavailable)", code: null }],
      reason: usedIds.size === 0 ? null : "WebView page was never available",
    };
  }

  // 2) Destroy only this script's server sockets.
  if (serverApi) {
    try {
      cleanupState.socketsDestroyed = serverApi.destroyAllSockets();
    } catch (error) {
      cleanupState.errors.push(`destroy sockets: ${sanitizeString(error?.message ?? error)}`);
      cleanupState.socketsDestroyed = 0;
    }
  }

  // 3) Close only this script's server (never touch an existing listener).
  if (serverApi) {
    try {
      await serverApi.close(fast ? 1500 : 4000);
      cleanupState.serverClosed = true;
    } catch (error) {
      cleanupState.errors.push(`close server: ${sanitizeString(error?.message ?? error)}`);
      cleanupState.serverClosed = false;
    }
  } else {
    cleanupState.serverClosed = true;
  }

  // 4) Close Playwright's adb automation connection; do not stop the emulator.
  if (device) {
    try {
      await withTimeout(
        device.close(),
        fast ? 1500 : 4000,
        "close Playwright Android automation connection",
      );
      cleanupState.deviceClosed = true;
    } catch (error) {
      cleanupState.errors.push(`close automation connection: ${sanitizeString(error?.message ?? error)}`);
      cleanupState.deviceClosed = false;
    }
  } else {
    cleanupState.deviceClosed = true;
  }
  cleanupState.emulatorKilled = false;
  cleanupState.finishedAt = nowIso();
  cleanupState.note =
    "device.close() closes only Playwright's adb automation connection; the emulator process is left running. " +
    "No CA was injected, no trust source changed, and TLS verification stayed enabled.";
}

function ensureCleanup(emergency = false) {
  if (!cleanupPromise) cleanupPromise = doCleanup(emergency);
  return cleanupPromise;
}

function finalizeAndWriteReport() {
  if (reportFinalized) return false;
  reportFinalized = true;

  report.timing.finishedAt = nowIso();
  report.timing.durationMs = Date.now() - runStartedAt;
  if (serverApi) {
    const stats = serverApi.stats();
    report.server = {
      ...report.server,
      ...stats,
      observations: report.serverObservations,
      cleanupDestroyedSockets: cleanupState.socketsDestroyed,
      closedByCleanup: cleanupState.serverClosed,
    };
  } else {
    report.server = {
      ...report.server,
      observations: report.serverObservations,
      cleanupDestroyedSockets: cleanupState.socketsDestroyed,
      closedByCleanup: cleanupState.serverClosed,
    };
  }
  report.cleanup = { ...cleanupState, errors: [...cleanupState.errors] };
  if (!report.checks.some((check) => check.name === "cleanup cancelled script IDs, destroyed sockets, and closed server/automation")) {
    const idsCancelled = cleanupState.cancelAllIds;
    const cancelOk =
      idsCancelled === null
        ? usedIds.size === 0
        : idsCancelled.ok === true && idsCancelled.attempted === usedIds.size;
    const cleanupOk =
      cleanupState.started === true &&
      cleanupState.serverClosed === true &&
      cleanupState.deviceClosed === true &&
      cleanupState.emulatorKilled === false &&
      cleanupState.errors.length === 0 &&
      cancelOk;
    report.checks.push({
      name: "cleanup cancelled script IDs, destroyed sockets, and closed server/automation",
      ok: cleanupOk,
      expected:
        "all script IDs cancelled, own sockets destroyed, own server closed, automation closed, emulator untouched",
      actual: {
        started: cleanupState.started,
        attemptedIds: idsCancelled?.attempted ?? 0,
        expectedIds: usedIds.size,
        cancelOk: idsCancelled?.ok ?? false,
        socketsDestroyed: cleanupState.socketsDestroyed,
        serverClosed: cleanupState.serverClosed,
        deviceClosed: cleanupState.deviceClosed,
        emulatorKilled: cleanupState.emulatorKilled,
        errors: [...cleanupState.errors],
      },
    });
  }
  report.ok = !report.failure && report.checks.length > 0 && report.checks.every((check) => check.ok);
  if (!report.ok && !report.failure) {
    report.failure = report.checks.find((check) => !check.ok)?.name ?? "acceptance failed";
  }

  const safeReport = sanitizeValue(report);
  try {
    writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(safeReport, null, 2)}\n`);
    writeFileSync(join(outputDir, "REPORT.md"), renderMarkdown(safeReport));
    return true;
  } catch (error) {
    console.error(`Failed to write reports: ${sanitizeString(error?.message ?? error)}`);
    return false;
  }
}

function mdEscape(value) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function mdTable(headers, rows) {
  const lines = [
    `| ${headers.map(mdEscape).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) lines.push(`| ${row.map(mdEscape).join(" | ")} |`);
  return lines.join("\n");
}

function renderMarkdown(r) {
  const lines = [];
  lines.push("# PiDeck RelayHttp queue acceptance");
  lines.push("");
  lines.push(`**Result: ${r.ok ? "PASS" : "FAIL"}**${r.failure ? ` — ${mdEscape(r.failure)}` : ""}`);
  lines.push("");
  lines.push("## Scope and explicit limits");
  lines.push("");
  lines.push(
    `- **Real AVD bridge test:** explicit AVD \`${r.serial}\`, installed package \`${r.packageName}\`, ` +
      "real Android WebView and real Capacitor `window.Capacitor.Plugins.RelayHttp` bridge into the " +
      "production `RelayHttpPlugin` and production `RelayExecutor` (16 workers, 16-slot queue).",
  );
  lines.push(
    "- **TLS is deliberately unsuccessful.** A short-lived native `net.Server` on " +
      "`127.0.0.1:443` accepts TCP and never answers the TLS ClientHello; only byte counts are kept. " +
      "No TLS handshake ever completed.",
  );
  lines.push(
    "- **Not a Cloudflare public relay test and not a real model test.** No external fixture requests " +
      "were made; the origin is `https://10-0-2-2.sslip.io` via the AVD host alias `10.0.2.2`.",
  );
  lines.push(
    "- **No trust changes:** no CA was injected, no trust source changed, and TLS verification was " +
      "never disabled. There was no `connectOverCDP` use.",
  );
  lines.push(
    `- Authorization used a newly generated random test token (\`pdm_\` + 43 chars); its value is ` +
      "not stored in this report or printed.",
  );
  lines.push("");

  lines.push("## Device, version and delivered APK");
  lines.push("");
  lines.push(`- Serial: \`${r.serial}\``);
  lines.push(`- Package: \`${r.packageName}\``);
  const v = r.version ?? {};
  lines.push(
    `- Expected version: \`${v.expected?.versionName ?? "?"} (${v.expected?.versionCode ?? "?"})\``,
  );
  if (v.appGetInfo?.supported) {
    lines.push(
      `- \`App.getInfo()\`: ${JSON.stringify(v.appGetInfo.resolved)} ` +
        `(matches=${v.appGetInfo.matchesExpected})`,
    );
  } else {
    lines.push(
      `- \`App.getInfo()\`: unavailable (${mdEscape(v.appGetInfo?.reason ?? "unsupported")}); ` +
        "used adb dumpsys fallback",
    );
  }
  lines.push(
    `- \`adb dumpsys package\`: versionName=${mdEscape(v.dumpsysPackage?.versionName ?? "null")}, ` +
      `versionCode=${mdEscape(v.dumpsysPackage?.versionCode ?? "null")}, ` +
      `matches=${v.dumpsysPackage?.matchesExpected}`,
  );
  lines.push(`- Version evidence source: ${mdEscape(v.resolvedSource ?? "unknown")}`);
  lines.push(`- Installed APK path: \`${mdEscape(r.apk?.path ?? "null")}\``);
  lines.push(
    `- Installed APK sha256: \`${mdEscape(r.apk?.sha256 ?? "null")}\` ` +
      `(${mdEscape(r.apk?.hashMethod ?? "unavailable")})`,
  );
  lines.push(
    `- Expected sha256 argument: \`${mdEscape(r.apk?.expectedSha256 ?? "(not provided)")}\`; ` +
      `sha256Matches=${mdEscape(r.apk?.sha256Matches)}`,
  );
  lines.push("");

  lines.push("## Server evidence");
  lines.push("");
  lines.push(
    `- Listener: \`${r.server?.bindAddress ?? BIND_HOST}:${r.server?.port ?? BIND_PORT}\`, ` +
      `max total tracked connections=${r.server?.maxConnectionsLimit ?? MAX_SERVER_CONNECTIONS}, ` +
      `refused beyond cap=${r.server?.refusedBeyondCap ?? "?"}`,
  );
  lines.push(`- Exact accepted connections: **${r.server?.acceptedTotal ?? "?"}**`);
  lines.push(`- Active sockets at end: **${r.server?.active ?? "?"}**`);
  lines.push(
    `- TLS ClientHello bytes counted (never stored/decoded): ` +
      `${r.server?.tlsHelloBytes ?? "?"} bytes across ${r.server?.socketsWithHelloBytes ?? "?"} sockets`,
  );
  lines.push(
    `- Server cleanup: destroyed sockets=${r.cleanup?.socketsDestroyed ?? "?"}, ` +
      `closed=${r.cleanup?.serverClosed ?? "?"}`,
  );
  lines.push("");
  lines.push("### Connection observations");
  lines.push("");
  lines.push(
    mdTable(
      ["Step", "Accepted", "Active", "Hello bytes", "Hello sockets"],
      (r.server?.observations ?? []).map((observation) => [
        observation.step,
        observation.acceptedTotal,
        observation.active,
        observation.tlsHelloBytes,
        observation.socketsWithHelloBytes,
      ]),
    ),
  );
  lines.push("");
  lines.push("### Accepted connection log");
  lines.push("");
  lines.push(
    mdTable(
      ["#", "Accepted at (ms)", "First bytes at (ms)", "Hello bytes", "Closed at (ms)"],
      (r.server?.connections ?? []).map((connection) => [
        connection.index,
        connection.acceptedAtMs,
        connection.firstByteAtMs ?? "none",
        connection.tlsHelloBytes,
        connection.closedAtMs ?? "open",
      ]),
    ),
  );
  lines.push("");

  lines.push("## Checks");
  lines.push("");
  lines.push(
    mdTable(
      ["Check", "Result", "Expected", "Actual"],
      (r.checks ?? []).map((check) => [
        check.name,
        check.ok ? "PASS" : "FAIL",
        typeof check.expected === "string" ? check.expected : JSON.stringify(check.expected ?? ""),
        typeof check.actual === "string" ? check.actual : JSON.stringify(check.actual ?? ""),
      ]),
    ),
  );
  lines.push("");

  lines.push("## Timing");
  lines.push("");
  lines.push(`- Started: ${r.timing?.startedAt ?? "?"}`);
  lines.push(`- Finished: ${r.timing?.finishedAt ?? "?"}`);
  lines.push(
    `- Duration: ${r.timing?.durationMs ?? "?"} ms (overall budget ${OVERALL_TIMEOUT_MS} ms; ` +
      `hard watchdog fires ${HARD_TIMEOUT_RESERVE_MS} ms before the budget to reserve cleanup time)`,
  );
  lines.push(`- Stage timeout budget: ${STAGE_TIMEOUT_MS} ms`);
  lines.push(`- Native OkHttp connect timeout used by production code: ${NATIVE_CONNECT_TIMEOUT_MS} ms`);
  lines.push(
    `- Initial 16 connections accepted after: ${r.timing?.initialConnectionsAcceptedMs ?? "?"} ms`,
  );
  lines.push(`- Critical matrix duration: ${r.timing?.criticalMatrixMs ?? "?"} ms`);
  lines.push(
    `- Native connect timeout margin check: initialWithin=${r.timing?.initialWithinNativeTimeout}, ` +
      `criticalMatrixWithin=${r.timing?.criticalMatrixWithinNativeTimeout}`,
  );
  lines.push(`- Recovery connection 17 accepted after: ${r.timing?.recoveryAcceptMs ?? "?"} ms`);
  lines.push("");

  lines.push("## Real bridge request results");
  lines.push("");
  lines.push(
    mdTable(
      ["#", "Role", "Request UUID", "Status", "Error code", "Duration (ms)", "Settlements"],
      (r.bridge?.attempts ?? []).map((attempt) => [
        attempt.sequence,
        attempt.role,
        attempt.requestId,
        attempt.status,
        attempt.error?.code ?? "",
        attempt.durationMs ?? "pending",
        attempt.settleCount,
      ]),
    ),
  );
  lines.push("");
  lines.push(
    "Notes: the replacement attempt reuses the cancelled queued request's exact UUID. " +
      "Each attempt is a real `RelayHttp.request()` promise settled through the Capacitor bridge.",
  );
  lines.push("");

  lines.push("## Cleanup");
  lines.push("");
  lines.push(
    `- Cancelled all script IDs in finally: attempted=${r.cleanup?.cancelAllIds?.attempted ?? "?"}, ` +
      `ok=${r.cleanup?.cancelAllIds?.ok ?? "?"}`,
  );
  lines.push(`- Sockets destroyed in finally: ${r.cleanup?.socketsDestroyed ?? "?"}`);
  lines.push(`- Server closed in finally: ${r.cleanup?.serverClosed ?? "?"}`);
  lines.push(`- Playwright automation connection closed: ${r.cleanup?.deviceClosed ?? "?"}`);
  lines.push(`- Emulator process killed by script: ${r.cleanup?.emulatorKilled ?? false}`);
  lines.push(`- ${mdEscape(r.cleanup?.note ?? "")}`);
  if ((r.cleanup?.errors ?? []).length > 0) {
    lines.push(`- Cleanup errors: ${r.cleanup.errors.map(mdEscape).join("; ")}`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

async function runAcceptance(args) {
  serial = args.serial;
  outputDir = args.outputDir;
  expectedSha256 = args.expectedSha256;

  mkdirSync(outputDir, { recursive: true });
  runStartedAt = Date.now();
  runDeadline = runStartedAt + OVERALL_TIMEOUT_MS;
  activeToken = `pdm_${randomBytes(32).toString("base64url")}`;
  if (!/^pdm_[\w-]{43}$/.test(activeToken)) {
    throw new Error("internal error: generated test token did not match the required pdm_ format");
  }

  report = {
    title: "PiDeck RelayHttp queue acceptance (real Capacitor bridge, TLS deliberately stalled)",
    ok: false,
    failure: null,
    hardTimeout: false,
    cli: { serial, outputDir, expectedSha256 },
    packageName: PACKAGE,
    origin: ORIGIN,
    request: {
      method: REQUEST_METHOD,
      path: REQUEST_PATH,
      authorizationScheme:
        "Bearer pdm_* (newly generated 43-char base64url test token; value never recorded)",
    },
    scope: {
      environment:
        "Android AVD real WebView + real Capacitor RelayHttp bridge + production RelayHttpPlugin/RelayExecutor",
      tlsCompleted: false,
      tlsDeliberatelyStalled: true,
      tlsVerificationDisabled: false,
      trustStoreModified: false,
      caInjected: false,
      cloudflarePublicRelayTested: false,
      realModelTested: false,
      externalFixtureRequests: "none",
      summary:
        "Real bridge queue/cancel acceptance on an AVD; TLS handshake is intentionally left unanswered, " +
        "so nothing here is a successful TLS request, a Cloudflare public relay test, or a real model call.",
    },
    timing: {
      startedAt: nowIso(runStartedAt),
      totalBudgetMs: OVERALL_TIMEOUT_MS,
      stageBudgetMs: STAGE_TIMEOUT_MS,
      nativeConnectTimeoutMs: NATIVE_CONNECT_TIMEOUT_MS,
      fastRejectionLimitMs: FAST_REJECTION_LIMIT_MS,
      milestones: [],
    },
    checks: [],
    serverObservations: [],
    bridge: { probe: null, attempts: [], attemptsCapturedAt: null },
    server: {
      bindAddress: BIND_HOST,
      port: BIND_PORT,
      maxConnectionsLimit: MAX_SERVER_CONNECTIONS,
      startedAt: null,
    },
  };

  hardWatchdog = setTimeout(() => {
    if (reportFinalized) return;
    report.hardTimeout = true;
    report.ok = false;
    if (!report.failure) report.failure = "overall 90s budget exhausted (cleanup reserve watchdog)";
    void ensureCleanup(true)
      .catch(() => undefined)
      .finally(() => {
        finalizeAndWriteReport();
        process.exit(1);
      });
  }, Math.max(1, runDeadline - Date.now() - HARD_TIMEOUT_RESERVE_MS));

  try {
    // 1) Bind the stalled TCP fixture first: an already-bound 443 is rejected before touching the app.
    serverApi = await startStalledServer();
    report.server.startedAt = nowIso();
    recordCheck(
      `short-lived stalled TLS TCP listener bound ${BIND_HOST}:${BIND_PORT}`,
      true,
      {
        expected: `${BIND_HOST}:${BIND_PORT} accepted without replacing an existing listener`,
        actual: serverApi.stats(),
      },
    );

    // 2) Explicit AVD only: exact serial present in adb and ro.kernel.qemu=1 (no implicit device).
    const emulator = await assertExplicitEmulator();
    recordCheck("explicit serial is a connected Android emulator", true, {
      expected: `adb serial ${serial} state=device and ro.kernel.qemu=1`,
      actual: emulator,
    });

    // 3) Connect Playwright Android to the exact serial and its PiDeck WebView (never connectOverCDP).
    const { _android } = await import("playwright");
    const devices = await withTimeout(
      _android.devices(),
      stageTimeout(),
      "enumerate Playwright Android devices",
    );
    device = devices.find((candidate) => {
      try {
        return candidate.serial() === serial;
      } catch {
        return false;
      }
    });
    if (!device) {
      throw new Error(
        `Playwright Android did not expose explicit serial ${serial}; refusing to choose another device`,
      );
    }
    const webview = await connectWebView(device);
    report.webview = {
      serial,
      packageName: PACKAGE,
      launched: webview.launched,
      elapsedMs: webview.elapsedMs,
    };
    recordCheck("real PiDeck WebView found on the explicit serial", Boolean(page), {
      expected: `AndroidWebView pkg=${PACKAGE} with Capacitor native platform ready`,
      actual: report.webview,
    });

    await probeBridge();
    await initHarness();
    await collectVersionAndApk();

    // 4) Critical matrix: all must finish before the 15s native connect timeout.
    const initialSpecs = Array.from({ length: MAX_PARALLEL_WORKERS }, (_, index) =>
      planRequest(`run-${String(index + 1).padStart(2, "0")}`, randomUUID(), "running-initial"),
    );
    const initialStartAt = Date.now();
    report.timing.initialBatchStartedAt = nowIso(initialStartAt);
    report.timing.milestones.push({
      step: "initial-16-started",
      elapsedMs: initialStartAt - runStartedAt,
    });
    await startAttempts(initialSpecs);

    const initialWait = await waitUntil(
      "16 initial requests accepted as stalled TLS sockets",
      async () => {
        const snapshot = await snapshotAttempts();
        const settledEarly = initialSpecs
          .map((spec) => byKey(snapshot, spec.attemptKey))
          .filter((attempt) => attempt.status !== "pending");
        if (settledEarly.length > 0) {
          throw new Error(
            `initial request settled before 16 sockets were accepted: ` +
              JSON.stringify(settledEarly.map((attempt) => attempt.attemptKey)),
          );
        }
        const stats = serverApi.stats();
        if (
          stats.acceptedTotal >= MAX_PARALLEL_WORKERS &&
          stats.active >= MAX_PARALLEL_WORKERS &&
          stats.socketsWithHelloBytes >= MAX_PARALLEL_WORKERS
        ) {
          return { stats, snapshot };
        }
        return null;
      },
      STAGE_TIMEOUT_MS,
    );
    const initialStats = recordObservation("initial-16-accepted");
    const initialSnapshot = initialWait.value.snapshot;
    const initialAcceptedAt = Date.now();
    const initialConnectionsAcceptedMs = initialAcceptedAt - initialStartAt;
    report.timing.initialConnectionsAcceptedMs = initialConnectionsAcceptedMs;
    report.timing.initialWithinNativeTimeout = initialConnectionsAcceptedMs < NATIVE_CONNECT_TIMEOUT_MS;
    report.timing.milestones.push({
      step: "initial-16-accepted",
      elapsedMs: initialAcceptedAt - runStartedAt,
    });
    recordCheck(
      "16 running requests reached stalled TLS sockets",
      initialConnectionsAcceptedMs < NATIVE_CONNECT_TIMEOUT_MS &&
        initialStats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        initialStats.active === MAX_PARALLEL_WORKERS &&
        initialStats.socketsWithHelloBytes === MAX_PARALLEL_WORKERS,
      {
        expected: `accepted=16 active=16 socketsWithHelloBytes=16 within ${NATIVE_CONNECT_TIMEOUT_MS}ms`,
        actual: {
          acceptedTotal: initialStats.acceptedTotal,
          active: initialStats.active,
          socketsWithHelloBytes: initialStats.socketsWithHelloBytes,
          initialConnectionsAcceptedMs,
        },
      },
    );
    recordCheck(
      "initial 16 requests are pending on the real bridge",
      initialSpecs.every((spec) => byKey(initialSnapshot, spec.attemptKey).status === "pending"),
      {
        expected: "all 16 initial bridge attempts pending",
        actual: summarizeAttempts(initialSnapshot),
      },
    );

    // Fill the 16-slot wait queue.
    const queuedSpecs = Array.from({ length: MAX_QUEUED }, (_, index) =>
      planRequest(`queue-${String(index + 1).padStart(2, "0")}`, randomUUID(), "queued-initial"),
    );
    await startAttempts(queuedSpecs);
    await sleep(Math.min(300, stageTimeout()));
    const queuedSnapshot = await snapshotAttempts();
    const queuedObserved = recordObservation("after-16-queued-submitted");
    recordCheck(
      "16 additional pending requests fill the wait queue without new outbound connections",
      queuedSpecs.every((spec) => byKey(queuedSnapshot, spec.attemptKey).status === "pending") &&
        initialSpecs.every((spec) => byKey(queuedSnapshot, spec.attemptKey).status === "pending") &&
        queuedObserved.acceptedTotal === MAX_PARALLEL_WORKERS &&
        queuedObserved.active === MAX_PARALLEL_WORKERS,
      {
        expected: "32 bridge attempts pending; server accepted stays 16 and active stays 16",
        actual: {
          summary: summarizeAttempts(queuedSnapshot),
          acceptedTotal: queuedObserved.acceptedTotal,
          active: queuedObserved.active,
        },
      },
    );

    // 33rd must be rejected immediately by the full queue, without an outbound socket.
    const reject33Spec = planRequest("reject-33rd", randomUUID(), "reject-33rd-queue-full");
    const reject33Start = Date.now();
    await startAttempts([reject33Spec]);
    const reject33 = await waitAttemptSettled("reject-33rd", "33rd request settles");
    const reject33ElapsedMs = Date.now() - reject33Start;
    const reject33NetworkMs =
      reject33.attempt.settledAt === null
        ? null
        : reject33.attempt.settledAt - reject33.attempt.startedAt;
    const reject33Stats = recordObservation("after-33rd-rejected");
    recordCheck(
      "33rd request fails fast with relay-http-failed and makes no connection",
      reject33.attempt.status === "rejected" &&
        reject33.attempt.error?.code === "relay-http-failed" &&
        reject33.attempt.settleCount === 1 &&
        reject33ElapsedMs <= FAST_REJECTION_LIMIT_MS &&
        reject33NetworkMs !== null &&
        reject33NetworkMs <= FAST_REJECTION_LIMIT_MS &&
        reject33Stats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        reject33Stats.active === MAX_PARALLEL_WORKERS,
      {
        expected:
          `rejected code=relay-http-failed within ${FAST_REJECTION_LIMIT_MS}ms; ` +
          "server accepted=16 active=16",
        actual: {
          status: reject33.attempt.status,
          code: reject33.attempt.error?.code ?? null,
          message: reject33.attempt.error?.message ?? null,
          elapsedMs: reject33ElapsedMs,
          attemptDurationMs: reject33NetworkMs,
          acceptedTotal: reject33Stats.acceptedTotal,
          active: reject33Stats.active,
        },
      },
    );

    // Cancel one queued ID: exactly one relay-http-cancelled settlement, still no outbound socket.
    const firstQueuedSpec = queuedSpecs[0];
    await cancelIds([firstQueuedSpec.id]);
    const queuedCancel = await waitAttemptSettled(
      firstQueuedSpec.attemptKey,
      "cancelled queued request settles",
    );
    const queuedCancelStats = recordObservation("after-cancel-one-queued");
    recordCheck(
      "cancelling one queued ID yields exactly one relay-http-cancelled",
      queuedCancel.attempt.status === "rejected" &&
        queuedCancel.attempt.error?.code === "relay-http-cancelled" &&
        queuedCancel.attempt.settleCount === 1 &&
        queuedCancel.attempt.duplicateSettlement === 0 &&
        queuedCancelStats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        queuedCancelStats.active === MAX_PARALLEL_WORKERS,
      {
        expected: "one settlement with code=relay-http-cancelled; server accepted=16 active=16",
        actual: {
          status: queuedCancel.attempt.status,
          code: queuedCancel.attempt.error?.code ?? null,
          settleCount: queuedCancel.attempt.settleCount,
          duplicateSettlement: queuedCancel.attempt.duplicateSettlement,
          acceptedTotal: queuedCancelStats.acceptedTotal,
          active: queuedCancelStats.active,
        },
      },
    );

    // Reuse the exact same UUID immediately: inFlight must have been released, so it queues pending.
    const replacementSpec = planRequest(
      "queue-01-replacement",
      firstQueuedSpec.id,
      "queued-replacement-same-uuid",
    );
    await startAttempts([replacementSpec]);
    await sleep(Math.min(300, stageTimeout()));
    const replacementSnapshot = await snapshotAttempts();
    const replacementAttempt = byKey(replacementSnapshot, replacementSpec.attemptKey);
    const replacementStats = recordObservation("after-same-uuid-replacement");
    recordCheck(
      "replacement with the same UUID stays pending, proving inFlight was released",
      replacementAttempt.status === "pending" &&
        replacementAttempt.settleCount === 0 &&
        replacementAttempt.requestId === firstQueuedSpec.id &&
        replacementStats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        replacementStats.active === MAX_PARALLEL_WORKERS,
      {
        expected: "replacement attempt pending; server accepted=16 active=16",
        actual: {
          status: replacementAttempt.status,
          settleCount: replacementAttempt.settleCount,
          sameUuid: replacementAttempt.requestId === firstQueuedSpec.id,
          acceptedTotal: replacementStats.acceptedTotal,
          active: replacementStats.active,
        },
      },
    );

    // The replacement filled the queue slot again, so the next fresh ID must be rejected.
    const rejectAfterReplacementSpec = planRequest(
      "reject-after-replacement",
      randomUUID(),
      "reject-queue-full-after-replacement",
    );
    const rejectAfterStart = Date.now();
    await startAttempts([rejectAfterReplacementSpec]);
    const rejectAfter = await waitAttemptSettled(
      "reject-after-replacement",
      "request after replacement settles",
    );
    const rejectAfterElapsedMs = Date.now() - rejectAfterStart;
    const rejectAfterNetworkMs =
      rejectAfter.attempt.settledAt === null
        ? null
        : rejectAfter.attempt.settledAt - rejectAfter.attempt.startedAt;
    const rejectAfterStats = recordObservation("after-queue-full-after-replacement");
    const replacementStillPending = byKey(
      await snapshotAttempts(),
      replacementSpec.attemptKey,
    ).status;
    recordCheck(
      "queue is still full after replacement: next request fails fast with relay-http-failed",
      rejectAfter.attempt.status === "rejected" &&
        rejectAfter.attempt.error?.code === "relay-http-failed" &&
        rejectAfter.attempt.settleCount === 1 &&
        rejectAfterElapsedMs <= FAST_REJECTION_LIMIT_MS &&
        rejectAfterNetworkMs !== null &&
        rejectAfterNetworkMs <= FAST_REJECTION_LIMIT_MS &&
        replacementStillPending === "pending" &&
        rejectAfterStats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        rejectAfterStats.active === MAX_PARALLEL_WORKERS,
      {
        expected:
          `rejected code=relay-http-failed within ${FAST_REJECTION_LIMIT_MS}ms; ` +
          "replacement pending; server accepted=16 active=16",
        actual: {
          status: rejectAfter.attempt.status,
          code: rejectAfter.attempt.error?.code ?? null,
          elapsedMs: rejectAfterElapsedMs,
          attemptDurationMs: rejectAfterNetworkMs,
          replacementStillPending,
          acceptedTotal: rejectAfterStats.acceptedTotal,
          active: rejectAfterStats.active,
        },
      },
    );

    // Cancel every queued ID (including the replacement) before cancelling any running worker.
    const allQueuedIds = queuedSpecs.map((spec) => spec.id);
    await cancelIds(allQueuedIds);
    const queuedSettledWait = await waitUntil(
      "all queued requests settle as cancelled",
      async () => {
        const snapshot = await snapshotAttempts();
        const queuedAttemptKeys = [
          ...queuedSpecs.map((spec) => spec.attemptKey),
          replacementSpec.attemptKey,
        ];
        const settled = queuedAttemptKeys.every(
          (attemptKey) => byKey(snapshot, attemptKey).status !== "pending",
        );
        if (!settled) return null;
        return { snapshot, stats: serverApi.stats() };
      },
      STAGE_TIMEOUT_MS,
    );
    const queuedSettledSnapshot = queuedSettledWait.value.snapshot;
    const queuedAllCancelStats = recordObservation("after-cancel-all-queued");
    const queuedAttemptKeys = [
      ...queuedSpecs.map((spec) => spec.attemptKey),
      replacementSpec.attemptKey,
    ];
    const queuedAllCancelled = queuedAttemptKeys.every((attemptKey) => {
      const attempt = byKey(queuedSettledSnapshot, attemptKey);
      return (
        attempt.status === "rejected" &&
        attempt.error?.code === "relay-http-cancelled" &&
        attempt.settleCount === 1 &&
        attempt.duplicateSettlement === 0
      );
    });
    const runningStillPendingBeforeCancel = initialSpecs.every(
      (spec) => byKey(queuedSettledSnapshot, spec.attemptKey).status === "pending",
    );
    recordCheck(
      "all queued requests including replacement cancel once; no queued request reached the network",
      queuedAllCancelled &&
        runningStillPendingBeforeCancel &&
        queuedAllCancelStats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        queuedAllCancelStats.active === MAX_PARALLEL_WORKERS,
      {
        expected:
          "every queued attempt rejected code=relay-http-cancelled once; " +
          "running still pending; server accepted=16 active=16",
        actual: {
          queuedAttemptCount: queuedAttemptKeys.length,
          queuedAllCancelled,
          runningStillPendingBeforeCancel,
          acceptedTotal: queuedAllCancelStats.acceptedTotal,
          active: queuedAllCancelStats.active,
        },
      },
    );

    // Now cancel every running worker and observe all bridge attempts settle plus active sockets 0.
    await cancelIds(initialSpecs.map((spec) => spec.id));
    const runningCancelWait = await waitUntil(
      "all running cancels settle and server active sockets reach 0",
      async () => {
        const snapshot = await snapshotAttempts();
        const allSettled =
          snapshot.attempts.length > 0 &&
          snapshot.attempts.every((attempt) => attempt.status !== "pending");
        const stats = serverApi.stats();
        if (!allSettled || stats.active !== 0) return null;
        return { snapshot, stats };
      },
      STAGE_TIMEOUT_MS,
    );
    const afterRunningSnapshot = runningCancelWait.value.snapshot;
    const afterRunningStats = recordObservation("after-cancel-all-running");
    const criticalMatrixEndAt = Date.now();
    const criticalMatrixMs = criticalMatrixEndAt - initialStartAt;
    report.timing.criticalMatrixMs = criticalMatrixMs;
    report.timing.criticalMatrixWithinNativeTimeout = criticalMatrixMs < NATIVE_CONNECT_TIMEOUT_MS;
    report.timing.milestones.push({
      step: "all-running-cancelled-active0",
      elapsedMs: criticalMatrixEndAt - runStartedAt,
    });

    const runningAttemptsCancelled = initialSpecs.every((spec) => {
      const attempt = byKey(afterRunningSnapshot, spec.attemptKey);
      return (
        attempt.status === "rejected" &&
        attempt.error?.code === "relay-http-cancelled" &&
        attempt.settleCount === 1 &&
        attempt.duplicateSettlement === 0
      );
    });
    recordCheck(
      "all running requests cancel once with relay-http-cancelled before the 15s native timeout",
      runningAttemptsCancelled && criticalMatrixMs < NATIVE_CONNECT_TIMEOUT_MS,
      {
        expected:
          "16 running attempts rejected code=relay-http-cancelled once; " +
          `critical matrix < ${NATIVE_CONNECT_TIMEOUT_MS}ms`,
        actual: {
          runningAttemptsCancelled,
          criticalMatrixMs,
          nativeConnectTimeoutMs: NATIVE_CONNECT_TIMEOUT_MS,
        },
      },
    );

    const preRecoverySummary = summarizeAttempts(afterRunningSnapshot);
    recordCheck(
      "all script requests settle; exact accepts remain 16 and active sockets are 0",
      afterRunningSnapshot.attempts.every((attempt) => attempt.status !== "pending") &&
        preRecoverySummary.total === 35 &&
        preRecoverySummary.cancelled === 33 &&
        preRecoverySummary.failed === 2 &&
        preRecoverySummary.fulfilled === 0 &&
        preRecoverySummary.settleCountNotOne === 0 &&
        preRecoverySummary.duplicateSettlements === 0 &&
        afterRunningStats.acceptedTotal === MAX_PARALLEL_WORKERS &&
        afterRunningStats.active === 0,
      {
        expected:
          "35 attempts settled: 33 cancelled + 2 relay-http-failed; " +
          "exact accepted=16 active=0 (queued never opened sockets)",
        actual: {
          summary: preRecoverySummary,
          acceptedTotal: afterRunningStats.acceptedTotal,
          active: afterRunningStats.active,
        },
      },
    );

    // Capacity recovery: one fresh ID must open the 17th TCP/TLS-stalled connection.
    const recoverySpec = planRequest("recovery-17th", randomUUID(), "running-recovery-17");
    const recoveryStart = Date.now();
    await startAttempts([recoverySpec]);
    const recoveryWait = await waitUntil(
      "new request opens the 17th connection after capacity recovery",
      async () => {
        const snapshot = await snapshotAttempts();
        const attempt = byKey(snapshot, recoverySpec.attemptKey);
        if (attempt.status !== "pending") {
          throw new Error(
            `recovery request settled before opening a connection: ` +
              `status=${attempt.status} code=${attempt.error?.code ?? "null"}`,
          );
        }
        const stats = serverApi.stats();
        if (
          stats.acceptedTotal >= MAX_PARALLEL_WORKERS + 1 &&
          stats.socketsWithHelloBytes >= MAX_PARALLEL_WORKERS + 1
        ) {
          return { snapshot, stats, attempt };
        }
        return null;
      },
      STAGE_TIMEOUT_MS,
    );
    const recoveryStats = recordObservation("recovery-17th-accepted");
    const recoveryAttempt = recoveryWait.value.attempt;
    const recoveryAcceptedAt = Date.now();
    const recoveryAcceptMs = recoveryAcceptedAt - recoveryStart;
    report.timing.recoveryAcceptMs = recoveryAcceptMs;
    report.timing.milestones.push({
      step: "recovery-17th-accepted",
      elapsedMs: recoveryAcceptedAt - runStartedAt,
    });
    recordCheck(
      "capacity recovered: fresh request opens the 17th server connection",
      recoveryAttempt.status === "pending" &&
        recoveryStats.acceptedTotal === MAX_PARALLEL_WORKERS + 1 &&
        recoveryStats.active === 1 &&
        recoveryStats.socketsWithHelloBytes >= MAX_PARALLEL_WORKERS + 1,
      {
        expected: "pending recovery attempt; server accepted=17 active=1",
        actual: {
          status: recoveryAttempt.status,
          acceptedTotal: recoveryStats.acceptedTotal,
          active: recoveryStats.active,
          socketsWithHelloBytes: recoveryStats.socketsWithHelloBytes,
          recoveryAcceptMs,
        },
      },
    );

    await cancelIds([recoverySpec.id]);
    const recoveryCancelWait = await waitUntil(
      "17th request cancels once and active sockets return to 0",
      async () => {
        const snapshot = await snapshotAttempts();
        const attempt = byKey(snapshot, recoverySpec.attemptKey);
        const stats = serverApi.stats();
        if (attempt.status === "pending" || stats.active !== 0) return null;
        return { snapshot, stats, attempt };
      },
      STAGE_TIMEOUT_MS,
    );
    const finalSnapshot = recoveryCancelWait.value.snapshot;
    const finalStats = recordObservation("after-cancel-recovery-17th");
    const finalAttempt = recoveryCancelWait.value.attempt;
    const finalSummary = summarizeAttempts(finalSnapshot);
    recordCheck(
      "recovery request cancels once; exact accepts stay 17 and active sockets are 0",
      finalAttempt.status === "rejected" &&
        finalAttempt.error?.code === "relay-http-cancelled" &&
        finalAttempt.settleCount === 1 &&
        finalAttempt.duplicateSettlement === 0 &&
        finalSummary.total === 36 &&
        finalSummary.pending === 0 &&
        finalSummary.cancelled === 34 &&
        finalSummary.failed === 2 &&
        finalSummary.fulfilled === 0 &&
        finalSummary.settleCountNotOne === 0 &&
        finalSummary.duplicateSettlements === 0 &&
        finalStats.acceptedTotal === MAX_PARALLEL_WORKERS + 1 &&
        finalStats.active === 0,
      {
        expected:
          "36 attempts settled: 34 cancelled + 2 relay-http-failed; " +
          "exact accepted=17 active=0",
        actual: {
          status: finalAttempt.status,
          code: finalAttempt.error?.code ?? null,
          settleCount: finalAttempt.settleCount,
          summary: finalSummary,
          acceptedTotal: finalStats.acceptedTotal,
          active: finalStats.active,
        },
      },
    );

    recordAttemptsSnapshot(finalSnapshot);
    report.bridge.summary = finalSummary;
    console.log(
      `Complete: acceptedTotal=${finalStats.acceptedTotal} active=${finalStats.active} ` +
        `tlsHelloBytes=${finalStats.tlsHelloBytes} attempts=${finalSummary.total}`,
    );
  } catch (error) {
    if (!report.failure) report.failure = sanitizeString(error?.message ?? String(error));
    report.ok = false;
    console.error(`ERROR: ${report.failure}`);
  } finally {
    await ensureCleanup(report.hardTimeout === true);
    if (hardWatchdog) {
      clearTimeout(hardWatchdog);
      hardWatchdog = null;
    }
    const written = finalizeAndWriteReport();
    console.log(`Result: ${report.ok ? "PASS" : "FAIL"}${report.failure ? ` (${sanitizeString(report.failure)})` : ""}`);
    console.log(`report.json: ${join(outputDir, "report.json")}`);
    console.log(`REPORT.md: ${join(outputDir, "REPORT.md")}`);
    process.exitCode = report.ok && written ? 0 : 1;
  }
  return report.ok ? 0 : 1;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  try {
    await runAcceptance(args);
  } catch (error) {
    console.error(`FATAL: ${sanitizeString(error?.message ?? String(error))}`);
    process.exitCode = 1;
  }
}

await main();
// Keep the process alive briefly when stdout is piped, then exit without leaving handles behind.
const exitCode = typeof process.exitCode === "number" ? process.exitCode : 1;
setTimeout(() => process.exit(exitCode), 300);
