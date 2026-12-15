import { execFile, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { startFixture } from "./fixture-server.mjs";

const UDID = process.env.SIM_UDID;
const APP = process.env.APP_PATH;
const EVIDENCE = process.env.EVIDENCE_DIR;
const PORT = Number(process.env.PORT || 8443);
const BASE = process.env.BASE_URL || `https://pideck-ci.test:${PORT}`;
const CERT = process.env.TLS_CERT;
const KEY = process.env.TLS_KEY;
const DEVICE_STORE = process.env.DEVICE_STORE || path.join(EVIDENCE, "devices.json");

if (!UDID || !APP || !EVIDENCE || !CERT || !KEY) {
  console.error("SIM_UDID, APP_PATH, EVIDENCE_DIR, TLS_CERT and TLS_KEY are required");
  process.exit(2);
}
mkdirSync(EVIDENCE, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const at = () => new Date().toISOString();

function exec(command, args, options = {}) {
  return new Promise((resolve, reject) =>
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) =>
      error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }),
    ),
  );
}

const simctl = (...args) => exec("xcrun", ["simctl", ...args]);

async function screenshot(name) {
  const file = path.join(EVIDENCE, `${name}.png`);
  await simctl("io", UDID, "screenshot", file);
  return file;
}

async function appPids() {
  const { stdout } = await exec("ps", ["-axo", "pid=,command="]);
  return stdout
    .split("\n")
    .filter((line) => line.includes(`/Devices/${UDID}/`) && /\/App\.app\/App(\s|$)/.test(line))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => Number.isFinite(pid));
}

async function launch(phase) {
  const logPath = path.join(EVIDENCE, `${phase}-console.log`);
  const sink = createWriteStream(logPath, { flags: "a" });
  sink.write(`\n===== ${at()} launch ${phase} =====\n`);
  const child = spawn("xcrun", ["simctl", "launch", "--console-pty", UDID, "com.pideck.mobile"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => sink.write(chunk));
  child.stderr.on("data", (chunk) => sink.write(chunk));
  let pids = [];
  for (let attempt = 0; attempt < 20 && !pids.length; attempt += 1) {
    await sleep(1000);
    pids = await appPids();
  }
  if (!pids.length) throw new Error(`app process not found after ${phase} launch`);
  return { phase, child, logPath, pids, launchedAt: at() };
}

async function stop(phase) {
  const evidence = { phase, terminatedAt: at(), pidsBefore: await appPids(), gone: false };
  try {
    await simctl("terminate", UDID, "com.pideck.mobile");
  } catch (error) {
    evidence.terminateError = String(error);
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    evidence.pidsAfter = await appPids();
    if (!evidence.pidsAfter.length) {
      evidence.gone = true;
      break;
    }
    await sleep(500);
  }
  if (!evidence.gone) throw new Error(`app still running after simctl terminate (${phase})`);
  return evidence;
}

async function control(pathname, init) {
  const response = await fetch(`${BASE}${pathname}`, { cache: "no-store", ...init });
  if (!response.ok) throw new Error(`${pathname} -> ${response.status}`);
  return response.json();
}

async function setPhase(phase) {
  await control("/__ci/phase", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phase }),
  });
}

async function waitReport(stage, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let payload;
    try {
      payload = await control("/__ci/reports");
    } catch {
      await sleep(1000);
      continue;
    }
    const failed = payload.reports.find((report) => report.failure);
    if (failed) throw new Error(`app reported failure in ${failed.phase}/${failed.stage}: ${failed.failure}`);
    const hit = payload.reports.find((report) => report.stage === stage);
    if (hit) return hit;
    await sleep(1000);
  }
  throw new Error(`timeout waiting for ${stage}`);
}

const run = { ok: false, startedAt: at(), baseUrl: BASE, udid: UDID, appPath: APP, launches: [], terminations: [], screenshots: [], errors: [] };
let fixture;

try {
  fixture = await startFixture({ cert: CERT, key: KEY, port: PORT, deviceStore: DEVICE_STORE, baseUrl: BASE });
  await control("/__ci/health");
  console.log(`[run] fixture ready at ${BASE}`);

  await setPhase("pair");
  const pair = await launch("pair");
  run.launches.push({ phase: pair.phase, pids: pair.pids, launchedAt: pair.launchedAt, log: pair.logPath });
  await waitReport("pair-complete", 240_000);
  run.screenshots.push(await screenshot("01-pair-pass"));
  run.terminations.push(await stop("pair"));
  pair.child.kill();

  await setPhase("restore");
  const restore = await launch("restore");
  run.launches.push({ phase: restore.phase, pids: restore.pids, launchedAt: restore.launchedAt, log: restore.logPath });
  await waitReport("restore-ready", 180_000);
  run.screenshots.push(await screenshot("02-restore-no-repair"));
  await control("/__ci/revoke", { method: "POST" });
  console.log("[run] desktop revoke issued");
  await waitReport("revoked", 120_000);
  run.screenshots.push(await screenshot("03-revoked-keychain-cleared"));
  run.terminations.push(await stop("restore"));
  restore.child.kill();

  await setPhase("cleared");
  const cleared = await launch("cleared");
  run.launches.push({ phase: cleared.phase, pids: cleared.pids, launchedAt: cleared.launchedAt, log: cleared.logPath });
  await waitReport("cleared", 120_000);
  run.screenshots.push(await screenshot("04-cleared-cold-start"));
  run.terminations.push(await stop("cleared"));
  cleared.child.kill();

  const fingerprints = run.launches.map((item) => item.pids.join(","));
  run.distinctLaunchPids = new Set(fingerprints).size === run.launches.length;
  run.ok = true;
  console.log("[run] functional phases complete");
} catch (error) {
  run.errors.push(String(error));
  console.error(`[run] FAILED: ${String(error)}`);
  try {
    run.screenshots.push(await screenshot("failure"));
  } catch {
    // screenshot failure must not hide the original error
  }
} finally {
  try {
    run.summary = await control("/__ci/summary");
  } catch (error) {
    run.summaryError = String(error);
  }
  const target = path.join(EVIDENCE, "run.json");
  writeFileSync(target, JSON.stringify(run, null, 2));
  console.log(`[run] evidence written to ${target}`);
  await fixture?.stop().catch(() => undefined);
  if (!run.ok) process.exitCode = 1;
}
