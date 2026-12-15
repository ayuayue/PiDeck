import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";

test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale: "en-US", serviceWorkers: "block" });

import { nativeBridge } from "./nativeBridge";

const cloud = "https://phone.trycloudflare.com";
const cloudCode = "aB9-_".repeat(8) + "Q1x";
const first = "https://first.test";
const second = "https://second.test";
const withPort = "https://first.test:18443";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function fixture(page: Page, archives: { archiveId: string; title: string; backend: string }[] = [], platform: "android" | "ios" = "android") {
  const requests: string[] = [];
  const errors: string[] = [];
  const agents = new Map<string, object>();
  let archived = false;
  let rejectCreate = true;
  const session = { projectId: "project", id: "session-a", title: "First conversation", backend: "pi", status: "idle", updatedAt: 1700000000000 };
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(nativeBridge, platform);
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin === "http://localhost" && (pathname === "/" || /^\/assets\/[\w.-]+$/.test(pathname))) {
      return route.fulfill({ path: resolve(import.meta.dirname, "../dist", pathname === "/" ? "index.html" : pathname.slice(1)) });
    }
    const method = request.method();
    requests.push(`${origin} ${method} ${pathname}`);
    if (![first, second, withPort, cloud].includes(origin) || !pathname.startsWith("/api/")) {
      errors.push(`Unexpected destination: ${origin} ${pathname}`);
      return route.abort();
    }
    const headers = { "access-control-allow-origin": "http://localhost", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST" };
    const reply = (json: object, status = 200) => route.fulfill({ headers, json, status });
    if (method === "OPTIONS") return reply({});
    const token = `pdm_${(origin === first ? "a" : "b").repeat(43)}`;
    if (pathname === "/api/pair/exchange") {
      if (request.headers().authorization || request.postDataJSON().code !== (origin === cloud ? cloudCode : origin === withPort ? "00123456" : "12345678")) errors.push("Invalid exchange");
      return reply({ deviceId: "mock", token });
    }
    if (request.headers().authorization !== `Bearer ${token}`) errors.push(`Wrong credential: ${pathname}`);
    if (pathname === "/api/pair/revoke") return reply({ ok: true });
    if (origin === cloud && pathname === "/api/state") return reply({}, 502);
    if (pathname === "/api/state") return reply({ projects: [{ id: "project", name: "Example", path: "/example" }], sessions: archived || origin === second ? [] : [session], runtimes: [], pendingUiRequests: [] });
    if (pathname === "/api/models") return reply({ models: [] });
    if (pathname === "/api/events" || pathname.endsWith("/stream")) return route.fulfill({ headers, contentType: "text/event-stream", body: ": ping\n\n" });
    if (pathname.endsWith("/messages/page")) return reply({ messages: [], total: 0, nextBefore: null });
    if (pathname === "/api/agents" && method === "GET") return reply({ agents: origin === first ? [...agents.values()] : [] });
    if (pathname === "/api/agents" || pathname === "/api/agents/custom/update") {
      if (rejectCreate) { rejectCreate = false; return reply({}, 503); }
      const agent = { ...request.postDataJSON(), id: "custom", category: "general", icon: "" };
      agents.set(agent.id, agent);
      return reply({ agent });
    }
    if (pathname === "/api/agents/custom/delete") return reply({ deleted: agents.delete("custom") });
    if (pathname === "/api/sessions/archived") return reply({ sessions: archived ? [{ ...session, archiveId: "opaque" }] : archives });
    if (method === "POST" && pathname.endsWith("/restore")) {
      const index = archives.findIndex((row) => pathname === `/api/sessions/${encodeURIComponent(row.archiveId)}/restore`);
      if (index >= 0) {
        archives.splice(index, 1);
        return reply({ ok: true });
      }
    }
    if (pathname === "/api/sessions/session-a/archive" || pathname === "/api/sessions/opaque/restore") {
      archived = pathname.endsWith("/archive");
      return reply({ ok: true });
    }
    return reply({}, 404);
  });
  await page.goto("http://localhost/");
  await expect(page.getByRole("button", { name: /^(Scan QR|扫码)$/ })).toBeVisible();
  await expect(page.locator("input:not([type=checkbox]), .pairing-card input")).toHaveCount(0);
  return { requests, errors, agents };
}

async function emit(page: Page, name: string, data: object) {
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent("mock-native", { detail })), { name, data });
  await expect(page.locator("body")).toHaveAttribute("data-delivered", "1");
}

async function back(page: Page, canGoBack = true) {
  await emit(page, "App:backButton", { canGoBack });
}

async function scan(page: Page, rawValue?: string) {
  await button(page, "Scan QR").click();
  await expect(page.locator("body")).toHaveAttribute("data-camera", "on");
  if (rawValue) await emit(page, "BarcodeScanner:barcodesScanned", { barcodes: [{ rawValue }] });
  else await back(page, false);
  await expect(button(page, "Scan QR")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-camera", "on");
}

async function pair(page: Page, origin: string) {
  await scan(page, `pideck://pair?url=${encodeURIComponent(origin)}&code=12345678`);
  await expect(page.locator("#server-origin")).toHaveText(origin);
  await button(page, "Pair device").click();
  await expect(button(page, "More actions")).toBeVisible();
}

async function menu(page: Page, name: string) {
  await button(page, "More actions").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function capture(page: Page, name: string) {
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 360);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled" });
}

function archiveRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    archiveId: `opaque-${index}`,
    title: index % 7 === 1 ? `Archive ${index} ${"extended".repeat(12)}` : `Archive ${index}`,
    backend: "pi",
  }));
}

test("large archive limits mounted rows, filters and restores the last visible session at 360px", async ({ page }) => {
  const { requests, errors } = await fixture(page, archiveRows(1201));
  await pair(page, first);
  await menu(page, "Session archive");
  const dialog = page.getByRole("dialog");
  const restore = button(page, "Restore");
  const title = (index: number) => dialog.getByText(`Archive ${index}`, { exact: true });
  await expect(title(0)).toBeInViewport();
  const initialRows = await restore.count();
  expect(initialRows).toBeLessThan(32);
  await expect(title(1200)).toHaveCount(0);
  const list = dialog.getByRole("list");
  const scrollToEnd = () => list.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await scrollToEnd();
  await expect(title(1200)).toBeInViewport();
  const search = dialog.getByRole("searchbox");
  await search.fill("archive 1200");
  await expect(search).toBeFocused();
  await expect(restore).toHaveCount(1);
  await expect(title(1200)).toBeInViewport();
  await search.fill("missing");
  await expect(dialog.getByText("No results found")).toBeVisible();
  await search.clear();
  await expect(title(0)).toBeInViewport();
  await expect(search).toBeFocused();
  await scrollToEnd();
  await expect(title(1200)).toBeInViewport();
  await scrollToEnd();
  await expect(restore.last()).toBeInViewport({ ratio: 1 });
  const bottomRows = await restore.count();
  const descendants = await list.locator("*").count();
  await test.step(`1201 archives: ${initialRows} initial rows, ${bottomRows} bottom rows, ${descendants} bottom elements`, async () => {
    expect(bottomRows).toBeLessThan(32);
    expect(descendants).toBeLessThan(256);
  });
  for (const region of [dialog, list]) expect(await region.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  await capture(page, "archive-bottom");
  await list.getByRole("listitem").filter({ hasText: "Archive 1200" }).getByRole("button").tap();
  await expect(dialog.getByText("Session restored")).toBeVisible();
  await expect(title(1200)).toHaveCount(0);
  await expect(title(1199)).toBeInViewport();
  await expect(restore.last()).toBeFocused();
  await expect(restore.last()).toBeInViewport({ ratio: 1 });
  expect(requests.filter((entry) => entry.endsWith("/restore"))).toEqual([`${first} POST /api/sessions/opaque-1200/restore`]);
  await back(page);
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("short archive shows loading, failure, retry and every row without scrolling", async ({ page }) => {
  const { errors } = await fixture(page, archiveRows(3));
  await pair(page, first);
  const pending = Promise.withResolvers<void>();
  await page.route(`${first}/api/sessions/archived`, async (route) => {
    await pending.promise;
    await route.fulfill({ status: 503, headers: { "access-control-allow-origin": "http://localhost" }, json: {} });
  }, { times: 1 });
  await menu(page, "Session archive");
  const dialog = page.getByRole("dialog");
  try {
    await expect(dialog.getByText("Loading…")).toBeVisible();
  } finally {
    pending.resolve();
  }
  await expect(dialog.getByRole("alert")).toHaveText("Failed to load archived sessions.");
  await button(page, "Retry").click();
  await expect(button(page, "Restore")).toHaveCount(3);
  for (const restore of await button(page, "Restore").all()) await expect(restore).toBeInViewport({ ratio: 1 });
  await expect(dialog.locator("[data-virtual-stack]")).toHaveCount(0);
  for (const remaining of [2, 1, 0]) {
    await button(page, "Restore").first().tap();
    if (remaining) await expect(button(page, "Restore").first()).toBeFocused();
    await expect(button(page, "Restore")).toHaveCount(remaining);
  }
  await expect(dialog.getByText("No archived sessions")).toBeVisible();
  await expect(button(page, "Refresh")).toBeFocused();
  expect(errors).toEqual([]);
});

test("agent editor keeps all three fields and actions reachable on a short touch screen", async ({ page }) => {
  const { errors } = await fixture(page);
  await pair(page, first);
  await menu(page, "Agents");
  await button(page, "New agent").tap();
  await page.setViewportSize({ width: 360, height: 380 });
  const form = page.getByRole("dialog").locator("form");
  await expect(form.getByRole("textbox")).toHaveCount(3);
  await form.locator("input").first().fill("Mobile");
  await form.locator("input").last().fill("Short screen");
  await form.locator("textarea").tap();
  await form.locator("textarea").fill("Review");
  await expect(form.locator("textarea")).toBeFocused();
  await expect(button(page, "Save")).toBeEnabled();
  await expect(button(page, "Save")).toBeInViewport({ ratio: 1 });
  await capture(page, "agent-short");
  await button(page, "Cancel").tap();
  await expect(button(page, "New agent")).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("Chinese pairing on an older Android WebView", () => {
  test.use({ locale: "zh-CN" });
  test("Chinese pairing has no address or code fields and scans an invite", async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(URLSearchParams.prototype, "size");
      Reflect.deleteProperty(AbortSignal, "any");
    });
    const { requests, errors } = await fixture(page);
    await expect(page.locator(".logo-mark")).toBeVisible();
    await expect(page.getByRole("heading")).toHaveText("连接 PiDeck 电脑端");
    const invite = "pideck://pair?url=" + encodeURIComponent(withPort) + "&code=00123456";
    for (const rawValues of [[first], [invite + "&code=12345678"], [first, invite]]) {
      await button(page, "扫码").click();
      await expect(page.locator("body")).toHaveAttribute("data-camera", "on");
      await emit(page, "BarcodeScanner:barcodesScanned", { barcodes: rawValues.map(rawValue => ({ rawValue })) });
      await expect(button(page, "扫码")).toBeVisible();
      if (rawValues.length === 1) {
        expect(await page.getByRole("alert").textContent()).toContain(rawValues[0] === first ? "网页访问码" : "未识别到有效邀请");
        await expect(button(page, "确认配对")).toHaveCount(0);
      }
    }
    await expect(page.locator("#pair-code")).toHaveCount(0);
    await expect(page.locator("input:not([type=checkbox]), .pairing-card input")).toHaveCount(0);
    expect(requests).toEqual([]);
    await expect(page.locator("#server-origin")).toHaveText(withPort);
    await expect(button(page, "确认配对")).toBeEnabled();
    await capture(page, "pair-zh");
    await button(page, "确认配对").click();
    await expect.poll(() => requests).toContain(`${withPort} POST /api/pair/exchange`);
    expect(errors).toEqual([]);
  });
});

test("Quick Tunnel verifies the phone number, then a dead tunnel can be forgotten and rescanned", async ({ page }) => {
  const { requests, errors } = await fixture(page);
  let resume!: () => void;
  const approved = new Promise<void>((resolve) => { resume = resolve; });
  let name = "";
  await page.route(cloud + "/api/pair/exchange", async (route) => {
    name = route.request().postDataJSON().deviceName;
    await approved;
    await route.fallback();
  });
  await scan(page, "pideck://pair?url=" + encodeURIComponent(cloud) + "&code=" + cloudCode);
  expect(requests).toEqual([]);
  await button(page, "Pair device").click();
  await expect.poll(() => name).toMatch(/^Android device · \d{6}$/);
  await expect(page.getByRole("status").filter({ hasText: name })).toBeVisible();
  await capture(page, "desktop-approval");
  resume();
  await button(page, "Forget and scan again").click();
  await expect(button(page, "Scan QR")).toBeVisible();
  const boundary = requests.length;
  await pair(page, second);
  expect(requests.slice(boundary).every((entry) => entry.startsWith(second))).toBe(true);
  expect(errors).toEqual([]);
});

test("QR validation, cancellation and explicit confirmation before exchange", async ({ page }) => {
  const { requests, errors } = await fixture(page);
  await scan(page);
  await expect(page.locator("body")).not.toHaveAttribute("data-minimized", "yes");
  const invite = `pideck://pair?url=${encodeURIComponent(first)}&code=12345678`;
  for (const invalid of [invite.replace("pideck:", "https:"), invite.replace("pair?", "pair/path?"), `${invite}&code=87654321`, `${invite}#fragment`, invite.slice(0, -1), invite.replace("first.test", "127.0.0.1")]) {
    await scan(page, invalid);
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(button(page, "Pair device")).toHaveCount(0);
  }
  await scan(page, invite);
  await expect(page.locator("#server-origin")).toHaveText(first);
  await expect(page.locator("input:not([type=checkbox]), .pairing-card input")).toHaveCount(0);
  await capture(page, "invitation");
  expect(requests).toEqual([]);
  await button(page, "Pair device").click();
  await expect(button(page, "More actions")).toBeVisible();
  expect(requests.filter((entry) => entry.includes("POST /api/pair/exchange"))).toEqual([`${first} POST /api/pair/exchange`]);
  expect(errors).toEqual([]);
});

test("agent create retry, edit, delete cancellation and confirmation, Android back", async ({ page }) => {
  const { requests, errors, agents } = await fixture(page);
  await pair(page, first);
  await menu(page, "Agents");
  await button(page, "New agent").click();
  await back(page, false);
  await expect(button(page, "New agent")).toBeVisible();
  await button(page, "New agent").click();
  const form = page.getByRole("dialog").locator("form");
  await form.locator("input").first().fill("Local agent");
  await form.locator("textarea").fill("Review the example");
  await button(page, "Save").click();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.locator("input").first()).toHaveValue("Local agent");
  await capture(page, "retry");
  await button(page, "Retry").click();
  await button(page, "Edit").click();
  await form.locator("input").first().fill("Edited agent");
  await button(page, "Save").click();
  await expect(page.getByText("Edited agent", { exact: true })).toBeVisible();
  expect(agents.get("custom")).toMatchObject({ name: "Edited agent", systemPrompt: "Review the example" });
  await button(page, "Delete").click();
  await button(page, "Cancel").click();
  expect(requests.some((entry) => entry.endsWith("/delete"))).toBe(false);
  await button(page, "Delete").click();
  await button(page, "Confirm Delete").click();
  await expect(button(page, "New agent")).toBeVisible();
  expect(agents.size).toBe(0);
  expect(requests.filter((entry) => entry.includes("POST /api/agents"))).toEqual(["", "", "/custom/update", "/custom/delete"].map((path) => `${first} POST /api/agents${path}`));
  await back(page, false);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await back(page, false);
  await expect(page.locator("body")).toHaveAttribute("data-minimized", "yes");
  expect(errors).toEqual([]);
});

test("archive, restore by opaque id and switch desktops without old session traffic", async ({ page }) => {
  const { requests, errors } = await fixture(page);
  await pair(page, first);
  await button(page, "Open projects").click();
  await button(page, "Example").click();
  await page.getByText("First conversation", { exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/s\/session-a$/);
  await menu(page, "Session archive");
  await button(page, "Archive Session").click();
  await back(page);
  await expect(button(page, "Archive Session")).toBeVisible();
  await button(page, "Archive Session").click();
  await button(page, "Cancel").click();
  expect(requests.some((entry) => entry.endsWith("/archive"))).toBe(false);
  await button(page, "Archive Session").click();
  await button(page, "Confirm").click();
  await expect(button(page, "Restore")).toBeVisible();
  await capture(page, "archive");
  await button(page, "Restore").click();
  await expect(button(page, "Restore")).toHaveCount(0);
  expect(requests.filter((entry) => entry.includes("POST /api/sessions"))).toEqual([`${first} POST /api/sessions/session-a/archive`, `${first} POST /api/sessions/opaque/restore`]);
  await back(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL("http://localhost/");
  await button(page, "Open projects").click();
  await page.getByText("First conversation", { exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/s\/session-a$/);
  await menu(page, "Revoke access and change desktop");
  await expect(page.locator("#server-origin")).toHaveCount(0);
  await expect(button(page, "Scan QR")).toBeVisible();
  await expect(page).toHaveURL("http://localhost/");
  expect(requests).toContain(`${first} POST /api/pair/revoke`);
  const boundary = requests.length;
  await pair(page, second);
  await menu(page, "Agents");
  await expect(button(page, "New agent")).toBeEnabled();
  await back(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await back(page);
  await expect(page.locator("body")).toHaveAttribute("data-minimized", "yes");
  await expect(page).toHaveURL("http://localhost/");
  expect(requests.slice(boundary).every((entry) => entry.startsWith(second) && !entry.includes("session-a"))).toBe(true);
  expect(errors).toEqual([]);
});

for (const platform of ["android", "ios"] as const) {
  test(platform + " update checks once, verifies redirect, exposes only platform actions and keeps pairing intact", async ({ page }) => {
    const { errors, requests } = await fixture(page, [], platform);
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("checks"))).toBe("2");
    await button(page, "App updates").tap();
    const panel = page.getByRole("dialog", {name: "App updates"});
    await expect(panel.getByRole("status")).toContainText("1.0.5");
    await capture(page, platform + "-updates");
    if (platform === "android") {
      expect(await page.evaluate(() => sessionStorage.getItem("installer"))).toBeNull();
      await panel.getByRole("checkbox").check();
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("installer"))).toContain('"versionCode":6');
      expect(await page.evaluate(() => sessionStorage.getItem("store"))).toBeNull();
    } else {
      await expect(panel.getByRole("checkbox")).toHaveCount(0);
      await button(page, "Open App Store").tap();
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("store"))).toBe("https://apps.apple.com/app/id123456789");
      expect(await page.evaluate(() => sessionStorage.getItem("installer"))).toBeNull();
    }
    await back(page, false);
    await expect(panel).not.toBeVisible();
    expect(requests).toEqual([]);
    await pair(page, first);
    await button(page, "Open projects").tap();
    await button(page, "App updates").tap();
    await expect(panel).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("checks"))).toBe("2");
    expect(errors).toEqual([]);
  });
}

test("rate limit, expired invitation, rescan, temporary gateway failure and recovery without second exchange", async ({page}) => {
  const {errors, requests} = await fixture(page);
  const choice = "pideck://pair?url=" + encodeURIComponent(first) + "&code=12345678";
  const fail = (path: string, status: number) => page.route(first + path, route => route.fulfill({status, headers:{"access-control-allow-origin":"http://localhost"}, json:{}}), {times:1});
  await scan(page, choice);
  await fail("/api/pair/exchange", 429);
  await button(page, "Pair device").tap();
  await expect(page.getByRole("alert")).toContainText("Too many requests");
  await fail("/api/pair/exchange", 401);
  await button(page, "Retry").tap();
  await expect(page.getByRole("alert")).toContainText("expired");
  await expect(page.locator("#server-origin")).toHaveCount(0);
  await scan(page, choice);
  await fail("/api/state", 502);
  await button(page, "Pair device").tap();
  await expect(page.getByRole("alert")).toContainText("relay");
  await button(page, "Retry").tap();
  await expect(button(page, "More actions")).toBeVisible();
  expect(requests.filter(item=>item.includes("POST /api/pair/exchange"))).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("foreground before the relay recovers keeps the draft and reconnects without rescanning", async ({page}) => {
  const {requests, errors} = await fixture(page);
  await pair(page, first);
  const input = page.locator("textarea:visible").first();
  await input.fill("unsent on this device");
  let unavailable = true, failures = 0, recovered = 0;
  await page.route(first + "/api/state", async route => {
    if (unavailable) {
      failures++;
      return route.abort("internetdisconnected");
    }
    recovered++;
    return route.fallback();
  });
  const notify = (isActive: boolean) => page.evaluate(active => {
    window.dispatchEvent(new CustomEvent("mock-native", {detail:{name:"App:appStateChange",data:{isActive:active}}}));
  }, isActive);
  await notify(false);
  await notify(true);
  await expect.poll(() => failures).toBeGreaterThan(0);
  await expect.poll(() => failures, {timeout: 4500}).toBeGreaterThan(1);
  unavailable = false;
  // No second online event: the OS already reported connected before DNS was ready.
  await expect.poll(() => recovered, {timeout: 6000}).toBeGreaterThan(0);
  await expect(input).toHaveValue("unsent on this device");
  await expect(page.locator(".pairing-card")).toHaveCount(0);
  expect(requests.filter(item=>item.includes("POST /api/pair/exchange"))).toHaveLength(1);
  expect(requests.some(item=>item.includes("POST /api/chat"))).toBe(false);
  expect(errors).toEqual([]);
});

test("a network change supersedes a hung foreground refresh without losing the composer", async ({page}) => {
  const {requests, errors} = await fixture(page);
  await pair(page, first);
  const input = page.locator("textarea:visible").first();
  await input.fill("offline draft");
  let firstPending = false, fresh = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => {release = resolve;});
  await page.route(first + "/api/state", async route => {
    if (!firstPending) {
      firstPending = true;
      await held;
      await route.abort().catch(() => undefined);
      return;
    }
    fresh = true;
    await route.fallback();
  });
  try {
    await page.evaluate(() => {
      for (const isActive of [false, true]) window.dispatchEvent(new CustomEvent("mock-native", {detail:{name:"App:appStateChange",data:{isActive}}}));
    });
    await expect.poll(() => firstPending).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => fresh, {timeout: 1800}).toBe(true);
  } finally { release(); }
  await expect(input).toHaveValue("offline draft");
  await expect(page.locator(".pairing-card")).toHaveCount(0);
  expect(requests.filter(item=>item.includes("POST /api/pair/exchange"))).toHaveLength(1);
  expect(requests.some(item=>item.includes("POST /api/chat"))).toBe(false);
  expect(errors).toEqual([]);
});

test("short screen, dark mode, touch size and drawer navigation", async ({page}) => {
  await page.emulateMedia({colorScheme:"dark", reducedMotion:"reduce"});
  await page.setViewportSize({width:320, height:568});
  const {errors} = await fixture(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const scanButton = button(page,"Scan QR");
  await expect(scanButton).toBeInViewport({ratio:1});
  expect((await scanButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({path:test.info().outputPath("start-dark.png")});
  await pair(page, first);
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth",320);
  await expect(button(page,"Open projects")).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath("chat-dark.png")});
  await button(page,"Open projects").tap();
  await expect(button(page,"App updates")).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath("drawer-dark.png")});
  await back(page);
  await page.setViewportSize({width:740,height:360});
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth",740);
  await expect(button(page,"More actions")).toBeInViewport({ratio:1});
  expect(errors).toEqual([]);
});
