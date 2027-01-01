/// <reference path="../src/renderer/src/types.d.ts" />
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Automation isolation");
test.use({ seedProjects: [project], seedSettings: { standbyRuntimeEnabled: false }, mockSessionInProject: true });
async function openHistory(w: import("@playwright/test").Page, app: import("@playwright/test").ElectronApplication) {
	test.setTimeout(110000);
	await expect(w.locator("#boot-overlay")).toHaveCount(0, { timeout: 30000 });
	expect(await app.evaluate(({ app }) => app.getPath("userData").includes("pideck-mockpi-"))).toBe(true);
	const create = (prompt: string) => w.evaluate(({ projectId, prompt }) => window.piDesktop.automation.createTask({ projectId, name: "Recurring check", prompt, schedule: { type: "manual" }, backend: "pi" }), { projectId: project.id, prompt });
	const catalog = () => w.evaluate(async (id) => (await window.piDesktop.sessions.listCatalog(id, { scan: false })).map((row) => row.id), project.id);
	const run = async (taskId: string) => {
		const queued = await w.evaluate((id) => window.piDesktop.automation.runNow(id), taskId);
		const current = () => w.evaluate(async (id) => (await window.piDesktop.automation.getSnapshot()).runs.find((run) => run.id === id), queued.id);
		await expect
			.poll(
				async () => {
					const r = await current();
					return r && !["starting", "queued", "running"].includes(r.status) ? r.status : "waiting";
				},
				{ timeout: 35000 },
			)
			.toBe("succeeded");
		return (await current())!;
	};
	const task = await create("first-probe");
	const a = await run(task.id);
	expect(a.sessionId).toBeTruthy();
	await expect.poll(catalog).toEqual([a.sessionId]);
	await w.evaluate((id) => window.piDesktop.automation.updateTask(id, { prompt: "second-probe" }), task.id);
	const b = await run(task.id);
	expect(b.sessionId).toBe(a.sessionId);
	expect(b.id).not.toBe(a.id);
	await expect.poll(catalog).toEqual([a.sessionId]);
	const read = async (runId: string) =>
		w.evaluate(
			async ({ sessionId, runId }) => {
				const page = await window.piDesktop.sessions.readRecordMessagePage(sessionId, undefined, 1, { beforeEntryId: JSON.stringify(["automation", runId, 0]), includeBeforeEntry: true });
				return page.messages
					.filter((m) => m.meta?.automationRunId === runId)
					.map((m) => m.text)
					.join("\n");
			},
			{ sessionId: a.sessionId!, runId },
		);
	expect(await read(a.id)).toContain("first-probe");
	expect(await read(b.id)).toContain("second-probe");
	expect(await read(b.id)).not.toContain("first-probe");
	const showProject = async () => {
		await w.getByRole("tab", { name: "项目", exact: true }).click();
		const folder = w.locator('[data-project-row-id="' + project.id + '"] button.project-fold.folded');
		if (await folder.count()) await folder.click();
	};
	await w.reload();
	await showProject();
	const owned = w.locator(".conversation:visible").filter({ hasText: "Recurring check" });
	await expect(owned).toHaveCount(1);
	await owned.click();
	const timeline = w.locator(".message-timeline:visible");
	await expect(timeline).toContainText("first-probe");
	await expect(timeline).toContainText("second-probe");
	return { a, task, read, timeline, run, create, catalog, showProject };
}
test("automation reuses a persisted session while each trigger has an independent transcript", async ({ window: w, app }) => {
	const { a, run, create, catalog, showProject } = await openHistory(w, app);
	const peer = await create("peer-probe");
	const c = await run(peer.id);
	expect(c.sessionId).not.toBe(a.sessionId);
	await expect.poll(async () => (await catalog()).length).toBe(2);
	await showProject();
	await expect(w.locator(".conversation:visible").filter({ hasText: "Recurring check" })).toHaveCount(2);
});

test("open run details survive completion and refresh the final transcript", async ({ window: w, app }) => {
	test.setTimeout(75000);
	await expect(w.locator("#boot-overlay")).toHaveCount(0, { timeout: 30000 });
	expect(await app.evaluate(({ app }) => app.getPath("userData").includes("pideck-mockpi-"))).toBe(true);
	const runId = await w.evaluate(async (projectId) => {
		const task = await window.piDesktop.automation.createTask({ projectId, name: "Live detail check", prompt: "SLOWDRIP live-probe", schedule: { type: "manual" }, backend: "pi" });
		return (await window.piDesktop.automation.runNow(task.id)).id;
	}, project.id);
	const status = () => w.evaluate(async (id) => (await window.piDesktop.automation.getSnapshot()).runs.find((r) => r.id === id)?.status, runId);
	await expect.poll(status, { timeout: 15000 }).toBe("running");
	await w.getByRole("button", { name: "更多", exact: true }).first().click();
	await w.getByText("定时任务", { exact: true }).first().click({ timeout: 8000 });
	const inbox = w.locator('[data-close-id="automation"]:visible');
	await inbox.getByRole("tab", { name: /收件箱/ }).click();
	const details = inbox.locator("details").filter({ hasText: "详情" });
	await details.locator("summary").click();
	await expect(details).toHaveJSProperty("open", true);
	expect(await status()).toBe("running");
	await expect.poll(status, { timeout: 40000 }).toBe("succeeded");
	await expect(inbox.getByRole("checkbox", { name: "Live detail check" })).toBeVisible();
	await expect(details).toHaveJSProperty("open", true);
	await expect(details).toContainText("live-probe");
});

for (const waitIdle of [false, true])
	test("automation preserves the manual process while " + (waitIdle ? "idle" : "running"), async ({ window: w, app }) => {
		const { a, task, read, timeline, catalog } = await openHistory(w, app);
		const editor = w.locator(".composer:visible .rich-input:visible").first();
		await editor.click();
		await w.keyboard.insertText("SLOWDRIP manual-probe");
		await w.keyboard.press("Enter");
		await expect(timeline).toContainText("manual-probe", { timeout: 12000 });
		const runtimes = () => w.evaluate(async (id) => (await window.piDesktop.sessions.listRuntimes()).filter((r) => r.sessionId === id).map((r) => ({ id: r.sessionId, status: r.status, busy: r.status === "running" })), a.sessionId);
		await expect.poll(async () => (await runtimes()).some((r) => r.busy), { timeout: 9000 }).toBe(true);
		await w.evaluate((id) => window.piDesktop.automation.updateTask(id, { prompt: "scheduled-probe" }), task.id);
		if (waitIdle) await expect.poll(async () => (await runtimes()).some((r) => r.status === "idle"), { timeout: 52000 }).toBe(true);
		const binding = () =>
			w.evaluate(async (id) => {
				const r = (await window.piDesktop.sessions.listRuntimes()).find((r) => r.sessionId === id);
				return r && [r.agentId, r.runtimeGeneration];
			}, a.sessionId);
		const original = await binding();
		expect(original?.[0]).toBeTruthy();
		expect(original?.[1]).toBeGreaterThan(0);
		const pending = await w.evaluate((id) => window.piDesktop.automation.runNow(id), task.id);
		const current = () => w.evaluate(async (id) => (await window.piDesktop.automation.getSnapshot()).runs.find((r) => r.id === id), pending.id);
		await expect.poll(async () => (await current())?.status, { timeout: 50000 }).not.toMatch(/^(starting|queued|running)$/);
		const r = await current();
		const saved = await read(pending.id);
		expect(saved).not.toContain("manual-probe");
		expect(await binding()).toEqual(original);
		expect(r?.sessionId).toBe(a.sessionId);
		expect(r?.status, r?.error).toEqual("succeeded");
		expect(saved).toContain("scheduled-probe");
		await expect.poll(catalog).toEqual([a.sessionId]);
		await expect(timeline).toContainText("manual-probe");
	});
