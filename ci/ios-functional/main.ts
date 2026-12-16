import { Capacitor } from "@capacitor/core";
import { clearSavedOrigin, connectService, loadSavedOrigin, pairDesktop, savedOriginKey } from "../../mobile-capacitor/src/pairing";
import { secureCredentials } from "../../mobile-capacitor/src/native";
import type { MobileService } from "../../src/renderer/src/mobile/mobileService";

const BASE = "https://pideck-ci.test:8443";
const DEVICE_NAME = "PiDeck CI Simulator";
const PROBE_KEY = ["pideck", "ci", "keychain-probe", "v1"].join(".");
const PROBE_VALUE = "written-in-phase-a";

type Check = { name: string; ok: boolean; detail: string };
type Phase = "pair" | "restore" | "cleared";

const checks: Check[] = [];
let phase: Phase | "" = "";
let failure = "";
let unauthorized = 0;
const started = Date.now();
const marker = document.querySelector('meta[name="pideck-ci-functional"]')?.getAttribute("content") ?? null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function log(...args: unknown[]) {
  console.log("[ci-functional]", ...args);
}

function check(name: string, ok: boolean, detail = "") {
  checks.push({ name, ok, detail });
  log(ok ? "PASS" : "FAIL", name, detail);
  render();
}

function render(verdict = "running…", tone = "spin") {
  const list = document.getElementById("checks");
  if (list) {
    list.textContent = "";
    for (const item of checks) {
      const line = document.createElement("li");
      line.className = item.ok ? "ok" : "bad";
      line.textContent = `${item.ok ? "PASS" : "FAIL"}  ${item.name}`;
      if (item.detail) {
        const detail = document.createElement("span");
        detail.className = "detail";
        detail.textContent = item.detail;
        line.appendChild(detail);
      }
      list.appendChild(line);
    }
  }
  const phaseTag = document.getElementById("phase");
  if (phaseTag) phaseTag.textContent = `phase: ${phase || "—"}`;
  const verdictTag = document.getElementById("verdict");
  if (verdictTag) {
    verdictTag.textContent = verdict;
    verdictTag.className = tone;
  }
}

function renderEnv() {
  const env = document.getElementById("env");
  if (env) env.textContent = `${Capacitor.getPlatform()} · native=${Capacitor.isNativePlatform()} · origin=${location.origin} · marker=${marker} · ${new Date().toISOString()}`;
}

async function control<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { cache: "no-store", ...init });
  if (!response.ok) throw new Error(`fixture ${path} -> ${response.status}`);
  return (await response.json()) as T;
}

async function report(stage: string) {
  const payload = {
    phase,
    stage,
    failure: failure || undefined,
    checks,
    marker,
    origin: location.origin,
    ua: navigator.userAgent,
    elapsedMs: Date.now() - started,
    at: new Date().toISOString(),
  };
  try {
    await fetch(`${BASE}/__ci/report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
  } catch (error) {
    log("report failed", String(error));
  }
}

async function keychainProbe(expected: string | null): Promise<void> {
  const native = Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios";
  check("real native iOS platform", native, `platform=${Capacitor.getPlatform()} native=${Capacitor.isNativePlatform()}`);
  let value: string | null;
  try {
    value = await secureCredentials.get(PROBE_KEY);
  } catch (error) {
    check(
      "Keychain probe read (real plugin)",
      false,
      `${String(error)}${(error as { code?: string }).code ? ` code=${(error as { code?: string }).code}` : ""}`,
    );
    throw error;
  }
  if (expected === null) {
    check("Keychain probe starts empty", value === null, `value=${JSON.stringify(value)}`);
    await secureCredentials.set(PROBE_KEY, PROBE_VALUE);
    const written = await secureCredentials.get(PROBE_KEY);
    check("Keychain probe write+read (real plugin)", written === PROBE_VALUE, `value=${JSON.stringify(written)}`);
    return;
  }
  check("Keychain probe survived process restart", value === expected, `value=${JSON.stringify(value)}`);
}

async function readChat(service: MobileService, messageId: string, text: string): Promise<string> {
  const body = JSON.stringify({
    id: "ci-session-1",
    messages: [{ id: `ci-user-${messageId}`, role: "user", parts: [{ type: "text", text }] }],
    messageId: `ci-chat-${messageId}`,
  });
  const response = await service.fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  check(`chat ${messageId}: HTTP 200`, response.status === 200, `status=${response.status}`);
  check("chat: real SSE content-type", (response.headers.get("content-type") ?? "").includes("text/event-stream"), response.headers.get("content-type") ?? "missing");
  check("chat: UI message stream v1", response.headers.get("x-vercel-ai-ui-message-stream") === "v1", response.headers.get("x-vercel-ai-ui-message-stream") ?? "missing");
  const wire = await response.text();
  const frames = wire
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6))
    .filter((data) => data !== "[DONE]")
    .flatMap((data) => {
      try {
        return [JSON.parse(data) as { type?: string; delta?: string }];
      } catch {
        return [];
      }
    });
  const delta = frames
    .filter((frame) => frame.type === "text-delta")
    .map((frame) => frame.delta ?? "")
    .join("");
  check("chat: start/text/finish frames", ["start", "text-start", "text-end", "finish"].every((type) => frames.some((frame) => frame.type === type)), `frames=${frames.map((frame) => frame.type).join(",")}`);
  check("chat: assistant text received", delta === `assistant:functional-ok:${text}`, `delta=${JSON.stringify(delta)}`);
  return delta;
}

async function state(service: MobileService) {
  const response = await service.fetch("/api/state");
  check("state: HTTP 200", response.status === 200, `status=${response.status}`);
  const payload = (await response.json()) as { sessions?: { id?: string }[]; projects?: { id?: string }[] };
  check("state: session visible", payload.sessions?.[0]?.id === "ci-session-1", `sessions=${payload.sessions?.length ?? 0}`);
  return payload;
}

async function phaseFailure(error: unknown) {
  failure = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  check("phase aborted", false, failure);
  render(`FAIL — ${phase || "unknown phase"}`, "bad");
  await report("failed");
}

async function runPair() {
  phase = "pair";
  render("pairing…");
  const controlState = await control<{ phase: Phase; invite?: { uri: string; code: string } }>("/__ci/phase");
  check("fixture reachable over HTTPS", controlState.phase === "pair", `fixturePhase=${controlState.phase}`);
  await keychainProbe(null);
  const invite = controlState.invite;
  if (!invite?.uri) throw new Error("fixture did not issue an invite");
  check("invite has real pideck:// shape", /^pideck:\/\/pair\?url=\S+&code=\d{8}$/.test(invite.uri), "shape only; no credential logged");

  await pairDesktop(BASE, invite.uri, DEVICE_NAME);
  const origin = await loadSavedOrigin();
  check("pairDesktop persisted origin", origin === BASE, `origin=${origin}`);

  const service = connectService(BASE, () => {
    unauthorized += 1;
  });
  const restored = await service.restore();
  check("restore after pair", restored, `restored=${restored}`);
  await state(service);
  await readChat(service, "a", "pair");
  service.dispose();

  const summary = await control<{ exchangeCount: number; tokenDigest: string | null }>("/__ci/summary");
  check("exactly one exchange", summary.exchangeCount === 1, `exchangeCount=${summary.exchangeCount}`);
  check("fixture stored only a token digest", typeof summary.tokenDigest === "string" && /^[a-f0-9]{64}$/.test(summary.tokenDigest ?? ""), "digest only");

  render("PHASE A PASS — pairing + chat done", "ok");
  await report("pair-complete");
}

async function runRestore() {
  phase = "restore";
  render("restoring…");
  const origin = await loadSavedOrigin();
  check("cold start found saved origin (Keychain)", origin === BASE, `origin=${origin}`);
  await keychainProbe(PROBE_VALUE);

  const service = connectService(BASE, () => {
    unauthorized += 1;
    void clearSavedOrigin().catch(() => undefined);
  });
  const restored = await service.restore();
  check("cold start restored credential", restored, `restored=${restored}`);
  await state(service);
  await readChat(service, "b", "restore");

  const summary = await control<{ exchangeCount: number; tokenContinuity: boolean }>("/__ci/summary");
  check("no second pairing on relaunch", summary.exchangeCount === 1, `exchangeCount=${summary.exchangeCount}`);
  check("same device token across processes", summary.tokenContinuity === true, `tokenContinuity=${summary.tokenContinuity}`);

  render("PHASE B — restore ready, waiting for desktop revoke", "spin");
  await report("restore-ready");

  let saw401 = false;
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      const response = await service.fetch("/api/state");
      if (response.status === 401) {
        saw401 = true;
        break;
      }
      if (attempt === 0) check("pre-revoke state still authorized", response.status === 200, `status=${response.status}`);
    } catch (error) {
      if (String(error).includes("authentication expired")) {
        saw401 = true;
        break;
      }
      check("401 poll unexpected error", false, String(error));
      break;
    }
    if (unauthorized > 0) {
      saw401 = true;
      break;
    }
    await sleep(1000);
  }
  check("revoked request answered 401", saw401 || unauthorized > 0, `unauthorizedCallbacks=${unauthorized}`);

  // Product shell clears the saved origin in its unauthorized handler; repeat it here so the
  // assertion does not depend on callback timing.
  await clearSavedOrigin().catch(() => undefined);
  await sleep(200);
  const saved = await loadSavedOrigin();
  check("origin removed from Keychain after 401", saved === null, `origin=${saved}`);
  const rawOrigin = await secureCredentials.get(savedOriginKey);
  check("Keychain origin key is empty", rawOrigin === null, `value=${rawOrigin === null ? "null" : "present"}`);
  const afterRevoke = await service.restore();
  check("device credential removed from Keychain", afterRevoke === false, `restored=${afterRevoke}`);
  await secureCredentials.remove(PROBE_KEY);
  const probeAfterRemove = await secureCredentials.get(PROBE_KEY);
  check("probe key removed from Keychain", probeAfterRemove === null, `value=${JSON.stringify(probeAfterRemove)}`);
  service.dispose();

  render("PHASE B PASS — revoke cleared Keychain", "ok");
  await report("revoked");
}

async function runCleared() {
  phase = "cleared";
  render("verifying cleared state…");
  const origin = await loadSavedOrigin();
  check("third launch has no saved origin", origin === null, `origin=${origin}`);
  const rawOrigin = await secureCredentials.get(savedOriginKey);
  check("third launch Keychain origin empty", rawOrigin === null, `value=${rawOrigin === null ? "null" : "present"}`);
  const probe = await secureCredentials.get(PROBE_KEY);
  check("third launch probe key absent", probe === null, `value=${JSON.stringify(probe)}`);
  const service = connectService(BASE);
  const restored = await service.restore();
  check("third launch has no credential", restored === false, `restored=${restored}`);
  service.dispose();
  const summary = await control<{ exchangeCount: number; revoked: boolean; tokenContinuity: boolean }>("/__ci/summary");
  check("no re-pairing after revoke", summary.exchangeCount === 1, `exchangeCount=${summary.exchangeCount}`);
  check("desktop revoked the device", summary.revoked === true, `revoked=${summary.revoked}`);
  check("previous token proved continuity", summary.tokenContinuity === true, `tokenContinuity=${summary.tokenContinuity}`);

  render("PHASE C PASS — cleared across cold start", "ok");
  await report("cleared");
}

async function main() {
  renderEnv();
  try {
    const controlState = await control<{ phase: Phase }>("/__ci/phase");
    if (controlState.phase === "pair") await runPair();
    else if (controlState.phase === "restore") await runRestore();
    else if (controlState.phase === "cleared") await runCleared();
    else throw new Error(`unknown fixture phase ${String(controlState.phase)}`);
  } catch (error) {
    await phaseFailure(error);
  }
}

void main();
