import { test as base, expect } from "./fixtures";
import type { ElectronApplication, Page } from "@playwright/test";
import type { SessionCatalogEntry } from "../src/main/sessions/SessionCatalog";
import type { SeedProject } from "./fixtures";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { armStartupOverlayDismissal } from "./startupOverlays";

const enabled = process.env.PIDECK_CATALOG_MEASURE === "1";
const fileCount = Number(process.env.PIDECK_CATALOG_MEASURE_FILES ?? 1000);
const acpCount = Number(process.env.PIDECK_CATALOG_MEASURE_ACP ?? 1000);
const projectId = "catalog-measurement";
const projectName = "Catalog measurement";
const channel = "sessions:catalog-list";

type HandlerSample = {
	projectId: string;
	scan: boolean;
	startUptimeMs: number;
	endUptimeMs: number;
	handlerMs: number;
	count: number;
	accessCalls: number;
	existsSyncCalls: number;
	probeSumMs: number;
	probeMaxConcurrency: number;
	beforeProbeMs: number | null;
	probeWindowMs: number | null;
	afterProbeMs: number | null;
};
type ProbeState = {
	installedUptimeMs: number;
	calls: HandlerSample[];
	accessCalls: number;
	existsSyncCalls: number;
	probeSumMs: number;
	inFlight: number;
	probeMaxConcurrency: number;
	firstProbeStartMs: number | null;
	lastProbeEndMs: number | null;
};
type RendererMarks = { overlayPresentAtInstall: boolean; overlayGoneEpochMs: number | null; firstRowEpochMs: number | null };
declare global {
	var catalogMeasurement: ProbeState;
	interface Window {
		catalogMeasurement: RendererMarks;
	}
}

/** Fixtures own every profile and project; empty files live outside pi's scanned session roots. */
const test = base.extend<{ measurementProject: SeedProject }>({
	userDataRoot: async ({}, use) => {
		const root = await mkdtemp(join(tmpdir(), "pideck-catalog-measure-"));
		try {
			await use(root);
		} finally {
			await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
		}
	},
	measurementProject: async ({ userDataRoot }, use) => {
		const path = join(userDataRoot, "synthetic-project");
		await mkdir(path, { recursive: true });
		await use({ id: projectId, name: projectName, path });
	},
	seedProjects: async ({ userDataRoot, measurementProject }, use) => {
		if (!Number.isInteger(fileCount) || fileCount < 1 || fileCount > 1500 || !Number.isInteger(acpCount) || acpCount < 0 || acpCount > 10000) throw new Error("FILES must be 1..1500 (below liveness cache capacity); ACP must be 0..10000");
		const dir = join(userDataRoot, "synthetic-empty-files");
		await mkdir(dir, { recursive: true });
		await mkdir(join(userDataRoot, "profile"), { recursive: true });
		const sessions: SessionCatalogEntry[] = [];
		for (let index = 0; index < fileCount + acpCount; index++) {
			const isFile = index < fileCount;
			const filePath = isFile ? join(dir, `${index}.jsonl`) : undefined;
			if (filePath) await writeFile(filePath, "");
			sessions.push({
				id: `catalog-measure-${index}`,
				projectId,
				title: `Synthetic catalog ${String(index).padStart(6, "0")}`,
				titleOrigin: "manual",
				titleLocked: true,
				backend: isFile ? "pi" : "acp",
				source: "pi",
				environment: "native",
				status: "active",
				...(filePath ? { filePath } : { acpToolId: "catalog-measure-offline", acpSessionId: `synthetic-acp-${index}`, acpOrigin: { namespace: "codebuddy", cwd: measurementProject.path } }),
				createdAt: 1_800_000_000_000 + index,
				updatedAt: 1_800_000_000_000 + index,
			});
		}
		await writeFile(join(userDataRoot, "profile", "session-catalog.json"), JSON.stringify({ version: 1, sessions }));
		await use([measurementProject]);
	},
	seedSettings: async ({ userDataRoot }, use) => {
		await use({ projectSortMode: "manual", dshAutoImportSessions: false, dshHomeDir: join(userDataRoot, "dsh-home"), acpEnabled: false, agentMemoryEnabled: false, developerDiagnostics: false });
	},
});

test.skip(!enabled, "Opt-in process-cold measurement, not an OS cold-cache benchmark or timing gate");

/** Wrap (never replace with a stub) the registered production handler and metadata-only probes. */
async function installMainMeasurement(app: ElectronApplication, userDataRoot: string) {
	return app.evaluate(
		async ({ ipcMain }, { channel, prefix }) => {
			// Electron exposes no public handler getter. Fail loudly if this test-only seam changes.
			const handlers = Reflect.get(ipcMain, "_invokeHandlers");
			if (!(handlers instanceof Map)) throw new Error("Electron _invokeHandlers unavailable");
			const deadline = Date.now() + 30_000;
			while (!handlers.has(channel) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
			const original: unknown = handlers.get(channel);
			if (typeof original !== "function") throw new Error(`Missing production handler ${channel}`);
			const state: ProbeState = { installedUptimeMs: process.uptime() * 1000, calls: [], accessCalls: 0, existsSyncCalls: 0, probeSumMs: 0, inFlight: 0, probeMaxConcurrency: 0, firstProbeStartMs: null, lastProbeEndMs: null };
			Object.assign(globalThis, { catalogMeasurement: state });
			const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule("node:module");
			const require = createRequire(joinForRequire(process.cwd()));
			/** createRequire needs an absolute filename, not an existing file. */
			function joinForRequire(cwd: string) {
				return `${cwd.replace(/[\\/]$/, "")}/catalog-measurement.cjs`;
			}
			const fs: typeof import("node:fs") = require("node:fs");
			const fsp: typeof import("node:fs/promises") = require("node:fs/promises");
			const access = fsp.access;
			fsp.access = async (...args: Parameters<typeof access>) => {
				if (typeof args[0] !== "string" || !args[0].startsWith(prefix)) return access(...args);
				const start = performance.now();
				state.firstProbeStartMs ??= start;
				state.accessCalls++;
				state.inFlight++;
				state.probeMaxConcurrency = Math.max(state.probeMaxConcurrency, state.inFlight);
				try {
					return await access(...args);
				} finally {
					state.inFlight--;
					state.lastProbeEndMs = performance.now();
					state.probeSumMs += state.lastProbeEndMs - start;
				}
			};
			const existsSync = fs.existsSync;
			fs.existsSync = (...args: Parameters<typeof existsSync>) => {
				if (typeof args[0] !== "string" || !args[0].startsWith(prefix)) return existsSync(...args);
				const start = performance.now();
				state.firstProbeStartMs ??= start;
				state.existsSyncCalls++;
				try {
					return existsSync(...args);
				} finally {
					state.lastProbeEndMs = performance.now();
					state.probeSumMs += state.lastProbeEndMs - start;
				}
			};
			syncBuiltinESMExports();
			ipcMain.removeHandler(channel);
			ipcMain.handle(channel, async (event, project: string, options?: { scan?: boolean }) => {
				const start = performance.now();
				const startUptimeMs = process.uptime() * 1000;
				const before = { access: state.accessCalls, exists: state.existsSyncCalls, sum: state.probeSumMs };
				state.firstProbeStartMs = null;
				state.lastProbeEndMs = null;
				state.probeMaxConcurrency = 0;
				const result: unknown = await original(event, project, options);
				const end = performance.now();
				state.calls.push({
					projectId: project,
					scan: options?.scan !== false,
					startUptimeMs,
					endUptimeMs: process.uptime() * 1000,
					handlerMs: end - start,
					count: Array.isArray(result) ? result.length : -1,
					accessCalls: state.accessCalls - before.access,
					existsSyncCalls: state.existsSyncCalls - before.exists,
					probeSumMs: state.probeSumMs - before.sum,
					probeMaxConcurrency: state.probeMaxConcurrency,
					beforeProbeMs: state.firstProbeStartMs === null ? null : state.firstProbeStartMs - start,
					probeWindowMs: state.firstProbeStartMs === null || state.lastProbeEndMs === null ? null : state.lastProbeEndMs - state.firstProbeStartMs,
					afterProbeMs: state.lastProbeEndMs === null ? null : end - state.lastProbeEndMs,
				});
				return result;
			});
			return state.installedUptimeMs;
		},
		{ channel, prefix: join(userDataRoot, "synthetic-empty-files") },
	);
}

/** Observe actual DOM changes; already-completed boot observations are explicitly upper bounds. */
async function installRendererMeasurement(window: Page) {
	await window.evaluate(() => {
		const marks: RendererMarks = { overlayPresentAtInstall: !!document.querySelector("#boot-overlay"), overlayGoneEpochMs: null, firstRowEpochMs: null };
		Object.assign(globalThis.window, { catalogMeasurement: marks });
		const observe = () => {
			const now = performance.timeOrigin + performance.now();
			if (!document.querySelector("#boot-overlay") && marks.overlayGoneEpochMs === null) marks.overlayGoneEpochMs = now;
			const row = Array.from(document.querySelectorAll("button, [role='button']")).find((element) => element.textContent?.includes("Synthetic catalog "));
			if (row && row.getBoundingClientRect().height > 0 && marks.firstRowEpochMs === null) marks.firstRowEpochMs = now;
		};
		const observer = new MutationObserver(observe);
		observer.observe(document, { childList: true, subtree: true, attributes: true });
		observe();
		globalThis.window.setTimeout(() => observer.disconnect(), 90_000);
	});
}

/** Renderer round trip includes preload, transport, queueing and serialization, unlike handlerMs. */
async function invokeList(window: Page) {
	return window.evaluate(async (id) => {
		const start = performance.now();
		if (!globalThis.window.piDesktop) throw new Error("Production preload API unavailable");
		const records = await globalThis.window.piDesktop.sessions.listCatalog(id, { scan: false });
		return { roundTripMs: performance.now() - start, count: records.length };
	}, projectId);
}

/** Each Playwright repeat launches and closes a fresh Electron process with the standard fixture. */
test("catalog process-cold startup and segmented IPC measurement", async ({ app, userDataRoot, measurementProject }, testInfo) => {
	test.setTimeout(120_000);
	const installedUptimeMs = await installMainMeasurement(app, userDataRoot);
	const window = await app.firstWindow();
	await window.waitForLoadState("domcontentloaded");
	await installRendererMeasurement(window);
	await armStartupOverlayDismissal(window);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await expect(window.locator(".wechat-shell")).toBeVisible();
	const bootObservedUptimeMs = await app.evaluate(() => process.uptime() * 1000);
	const beforeCalls = await app.evaluate(() => globalThis.catalogMeasurement.calls.filter((call) => call.projectId === "catalog-measurement"));
	// Do not silently rename an already warm startup call as cold.
	expect(beforeCalls, "Workload project must not have been prefetched before controlled first call").toEqual([]);
	const cold = await invokeList(window);
	const warm = [];
	for (let index = 0; index < 3; index++) warm.push(await invokeList(window));
	const controlledCalls = await app.evaluate(() => globalThis.catalogMeasurement.calls.filter((call) => call.projectId === "catalog-measurement"));
	expect(controlledCalls).toHaveLength(4);
	expect(cold.count).toBe(fileCount + acpCount);
	expect(controlledCalls[0].accessCalls + controlledCalls[0].existsSyncCalls, "Cold label requires observed metadata probes of every synthetic file").toBe(fileCount);
	for (const call of controlledCalls.slice(1)) {
		expect(call.count).toBe(fileCount + acpCount);
		expect(call.accessCalls + call.existsSyncCalls, "Warm label requires zero metadata probes").toBe(0);
	}
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const interactionEpochMs = await window.evaluate(() => performance.timeOrigin + performance.now());
	await window
		.getByRole("button", { name: new RegExp(measurementProject.name) })
		.first()
		.press("Enter");
	await expect(window.getByRole("button", { name: /Synthetic catalog/ }).first()).toBeVisible({ timeout: 30_000 });
	const firstRowObservedUptimeMs = await app.evaluate(() => process.uptime() * 1000);
	const marks = await window.evaluate(() => globalThis.window.catalogMeasurement);
	const clock = await app.evaluate(() => ({ epochMs: Date.now(), uptimeMs: process.uptime() * 1000, pid: process.pid, versions: process.versions }));
	const processStartEpochMs = clock.epochMs - clock.uptimeMs;
	const observedCalls = await app.evaluate(() => globalThis.catalogMeasurement.calls);
	const report = {
		label: process.env.PIDECK_CATALOG_MEASURE_LABEL ?? "current-no-baseline",
		repeat: testInfo.repeatEachIndex,
		platform: process.platform,
		arch: process.arch,
		pid: clock.pid,
		versions: clock.versions,
		mode: process.env.PIDEK_E2E_EXECUTABLE_PATH ? "packaged" : "built",
		mainBundleSha256: process.env.PIDEK_E2E_EXECUTABLE_PATH
			? null
			: createHash("sha256")
					.update(readFileSync(resolve(__dirname, "../out/main/index.js")))
					.digest("hex"),
		workload: { catalogRecords: fileCount + acpCount, emptyLocalFiles: fileCount, acpRecords: acpCount, bodies: "none; zero-byte files outside scanner roots", profile: "fresh temporary profile per process" },
		installedUptimeMs,
		boot: { ...marks, overlayGoneUptimeMs: marks.overlayGoneEpochMs === null ? null : marks.overlayGoneEpochMs - processStartEpochMs, bootObservedUptimeMs, exactRemovalObserved: marks.overlayPresentAtInstall },
		firstList: {
			firstRowUptimeMs: marks.firstRowEpochMs === null ? null : marks.firstRowEpochMs - processStartEpochMs,
			firstRowObservedUptimeMs,
			interactionToRowMs: marks.firstRowEpochMs === null ? null : marks.firstRowEpochMs - interactionEpochMs,
			cacheState: "after controlled cold + three warm reads; includes deliberate harness interaction, NOT automatic startup-first-list",
		},
		ipc: [cold, ...warm].map((roundTrip, index) => ({ phase: index === 0 ? "process-first-cold" : `warm-${index}`, ...roundTrip, ...controlledCalls[index], outsideHandlerMs: roundTrip.roundTripMs - controlledCalls[index].handlerMs })),
		observedCalls,
		limitations: [
			"No verified pre-fix baseline; no total-speedup claim",
			"Process restarts, not OS cold cache; files were just seeded",
			"Metadata-probe and handler wrappers add overhead; probeSumMs overlaps concurrent probes and is NOT an additive phase",
			"Observer installed after Electron launch; overlay absence on install is an upper bound; cross-process epoch conversion has clock/polling uncertainty",
			"UI first row follows deliberate IPC probes and project activation; not the old sessions:list milestone",
			"No transcript restore, real user sessions, external CLI or network workload is exercised",
		],
	};
	await writeFile(testInfo.outputPath("catalog-measurement.json"), JSON.stringify(report, null, 2));
	await testInfo.attach("catalog-measurement", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
	await window.screenshot({ path: testInfo.outputPath("first-list.png") });
	console.log(JSON.stringify({ repeat: report.repeat, pid: report.pid, boot: report.boot, firstList: report.firstList, ipc: report.ipc }));
});

/** A separate fresh process measures UI-first navigation without the controlled IPC pre-reads. */
test("catalog process-cold UI first-list measurement without pre-reads", async ({ app, userDataRoot, measurementProject }, testInfo) => {
	test.setTimeout(120_000);
	const installedUptimeMs = await installMainMeasurement(app, userDataRoot);
	const window = await app.firstWindow();
	await window.waitForLoadState("domcontentloaded");
	await installRendererMeasurement(window);
	await armStartupOverlayDismissal(window);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	const before = await app.evaluate(() => globalThis.catalogMeasurement.calls.filter((call) => call.projectId === "catalog-measurement"));
	expect(before).toEqual([]);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const interactionEpochMs = await window.evaluate(() => performance.timeOrigin + performance.now());
	await window
		.getByRole("button", { name: new RegExp(measurementProject.name) })
		.first()
		.press("Enter");
	await expect(window.getByRole("button", { name: /Synthetic catalog/ }).first()).toBeVisible({ timeout: 30_000 });
	const firstRowObservedUptimeMs = await app.evaluate(() => process.uptime() * 1000);
	const marks = await window.evaluate(() => globalThis.window.catalogMeasurement);
	const state = await app.evaluate(() => ({ epochMs: Date.now(), uptimeMs: process.uptime() * 1000, pid: process.pid, calls: globalThis.catalogMeasurement.calls }));
	const calls = state.calls.filter((call) => call.projectId === "catalog-measurement");
	expect(calls.length).toBeGreaterThan(0);
	expect(calls[0].count).toBe(fileCount + acpCount);
	expect(calls[0].accessCalls + calls[0].existsSyncCalls).toBe(fileCount);
	const report = {
		label: process.env.PIDECK_CATALOG_MEASURE_LABEL ?? "current-no-baseline",
		repeat: testInfo.repeatEachIndex,
		pid: state.pid,
		platform: process.platform,
		arch: process.arch,
		mainBundleSha256: process.env.PIDEK_E2E_EXECUTABLE_PATH
			? null
			: createHash("sha256")
					.update(readFileSync(resolve(__dirname, "../out/main/index.js")))
					.digest("hex"),
		workload: { fileCount, acpCount },
		installedUptimeMs,
		boot: { exactRemovalObserved: marks.overlayPresentAtInstall, overlayGoneUptimeMs: marks.overlayGoneEpochMs === null ? null : marks.overlayGoneEpochMs - (state.epochMs - state.uptimeMs) },
		firstList: { firstRowUptimeMs: marks.firstRowEpochMs === null ? null : marks.firstRowEpochMs - (state.epochMs - state.uptimeMs), firstRowObservedUptimeMs, interactionToRowMs: marks.firstRowEpochMs === null ? null : marks.firstRowEpochMs - interactionEpochMs },
		calls,
		limitations: ["No pre-fix baseline; not OS cold cache", "UI-first project activation, not automatic startup list; includes test-driver interaction", "Metadata wrappers/observer add overhead; background scan scheduling is real", "Epoch conversion and Playwright observed uptime have clock/observation uncertainty"],
	};
	await writeFile(testInfo.outputPath("catalog-ui-first-measurement.json"), JSON.stringify(report, null, 2));
	await testInfo.attach("catalog-ui-first-measurement", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
	await window.screenshot({ path: testInfo.outputPath("first-list.png") });
	console.log(JSON.stringify(report));
});
