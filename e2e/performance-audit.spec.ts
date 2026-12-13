import { test, expect } from "./fixtures";
import { makeSeedProject, openSettings } from "./open-session";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";

/** Opt-in, offline benchmark: identical isolated profiles, workload and sampling before/after. */
const enabled = process.env.PIDECK_PERFORMANCE_AUDIT === "1";
test.skip(!enabled, "Opt-in measurement, not a timing gate");
const project = enabled ? makeSeedProject("PerformanceAudit") : undefined;
if (project) {
	for (let index = 0; index < 1200; index++) {
		writeFileSync(join(project.path, `bulk-${String(index).padStart(4, "0")}.ts`), `export const value = ${index};\n`);
	}
}
test.use({ seedProjects: project ? [project] : undefined, seedSettings: { developerDiagnostics: false, agentMemoryEnabled: false } });

test("isolated startup, idle and file/settings workload", async ({ app, window }, testInfo) => {
	test.skip(process.env.PIDECK_PERFORMANCE_AUDIT !== "1", "Opt-in measurement, not a timing gate");
	test.setTimeout(120_000);
	const errors: string[] = [];
	window.on("pageerror", (error) => errors.push(error.message));
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await expect(window.locator(".wechat-shell")).toBeVisible();
	const readyUptimeMs = await app.evaluate(() => Math.round(process.uptime() * 1000));
	const samples = [];
	/** Electron process metrics exclude arbitrary external descendants; never call this whole-tree RSS. */
	async function sample(phase: string) {
		const processes = await app.evaluate(({ app }) => ({
			uptimeMs: Math.round(process.uptime() * 1000),
			main: process.memoryUsage(),
			processes: app.getAppMetrics().map((item) => ({ pid: item.pid, creationTime: item.creationTime, type: item.type, name: item.name, serviceName: item.serviceName, memory: item.memory, cpu: item.cpu })),
		}));
		const renderer = await window.evaluate(() => {
			const memory = performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } };
			return { heap: memory.memory ? { usedJSHeapSize: memory.memory.usedJSHeapSize, totalJSHeapSize: memory.memory.totalJSHeapSize } : null, domNodes: document.querySelectorAll("*").length };
		});
		samples.push({ phase, ...processes, renderer });
	}
	await sample("startup");
	for (let index = 0; index < 5; index++) {
		await window.waitForTimeout(3000);
		await sample("idle");
	}
	const timings: Record<string, number> = {};
	let start = performance.now();
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.locator(".conversation", { hasText: "PerformanceAudit" }).first().click();
	await window.locator(".header-drawer-toggle").first().click();
	await expect(window.locator(".files-panel .file-node-row").first()).toBeVisible();
	timings.projectAndDrawerMs = Math.round(performance.now() - start);
	const mountedFileRows = await window.locator(".files-panel .file-node-row").count();
	expect(mountedFileRows).toBeGreaterThan(0);
	expect(mountedFileRows).toBeLessThanOrEqual(260);
	await sample("files");
	start = performance.now();
	await openSettings(window);
	timings.settingsOpenMs = Math.round(performance.now() - start);
	await sample("settings");
	await window.waitForTimeout(3000);
	await sample("settled-usage");
	const output = resolve(process.env.PIDECK_PERFORMANCE_OUTPUT ?? ".tmp/performance-audit");
	mkdirSync(output, { recursive: true });
	const stem = `${process.env.PIDECK_PERFORMANCE_LABEL ?? "run"}-${testInfo.repeatEachIndex}`;
	await window.screenshot({ path: join(output, `${stem}.png`) });
	writeFileSync(
		join(output, `${stem}.json`),
		JSON.stringify(
			{
				mode: process.env.PIDEK_E2E_EXECUTABLE_PATH ? "packaged" : "built",
				platform: process.platform,
				arch: process.arch,
				node: process.version,
				windowMode: "quiet/offscreen, background throttling disabled",
				readyUptimeMs,
				timings,
				mountedFileRows,
				samples,
				errors,
			},
			null,
			2,
		),
	);
	expect(errors).toEqual([]);
});
