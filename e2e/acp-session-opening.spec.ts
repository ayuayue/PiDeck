import { test, expect } from "./fixtures";
import { makeSeedProject } from "./open-session";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const project = makeSeedProject("acp-opening");
const tool = { id: "opening-codebuddy", name: "CodeBuddy", command: "pideck-e2e-not-installed", args: ["--acp"], enabled: true };
test.use({
	seedProjects: [project],
	seedSettings: { acpEnabled: true, acpTools: [tool], sessionTabOpenMode: "permanent" },
	userDataRoot: async ({}, use) => {
		const root = await mkdtemp(join(tmpdir(), "pideck-opening-"));
		try {
			await mkdir(join(root, "profile"), { recursive: true });
			const sessions = ["history", "empty", "failure", "unbound-failure"].map((outcome) => ({
				id: `opening-${outcome}`,
				projectId: project.id,
				title: `CodeBuddy ${outcome}`,
				titleOrigin: "fallback",
				titleLocked: true,
				backend: "acp",
				source: "pi",
				environment: "native",
				status: "active",
				acpToolId: tool.id,
				acpSessionId: `native-${outcome}`,
				acpOrigin: { namespace: "codebuddy", cwd: project.path },
				createdAt: Date.now(),
				updatedAt: Date.now(),
			}));
			await writeFile(join(root, "profile", "session-catalog.json"), JSON.stringify({ version: 1, sessions }));
			await use(root);
		} finally {
			await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
		}
	},
});

// 真实 Electron/React/布局，IPC 边界固定恢复时序；不连接外部 CLI 或网络。
test("ACP opening keeps discovered titles and places feedback inside its transcript through history, empty and failure outcomes", async ({ app, window }, testInfo) => {
	const diagnostics: string[] = [];
	window.on("pageerror", (error) => diagnostics.push(error.stack ?? error.message));
	window.on("console", (message) => {
		if (message.type() === "error") diagnostics.push(message.text());
	});
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await app.evaluate(() => {
		Object.assign(globalThis, { openingActivations: [] });
	});
	await app.evaluate(
		({ ipcMain, BrowserWindow }, { project, tool }) => {
			for (const channel of ["sessions:catalog-read-message-page", "sessions:catalog-read-outline", "sessions:runtime-activate"]) ipcMain.removeHandler(channel);
			ipcMain.handle("sessions:catalog-read-message-page", () => ({ messages: [], total: 0, nextBefore: null }));
			ipcMain.handle("sessions:catalog-read-outline", () => ({ entries: [] }));
			ipcMain.handle("sessions:runtime-activate", (_event, sessionId) => {
				(globalThis as typeof globalThis & { openingActivations: string[] }).openingActivations.push(sessionId);
				const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.webContents.getURL().includes("selection-tool"));
				// 覆盖尚无 agentId/activity 的早期 starting；不能依赖忙碌回合才显示加载。
				win?.webContents.send("sessions:runtime-event", { kind: "event", sessionId, agentId: "", runtimeGeneration: 0, sourceChannel: "agents:state", payload: { status: "starting" } });
				return new Promise(() => {});
			});
		},
		{ project, tool },
	);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	for (const outcome of ["history", "empty", "failure", "unbound-failure"]) {
		// 该用例验证布局而非原生输入投递；屏幕外窗口通过真实 DOM 事件进入 React 导航。
		await window
			.getByRole("button", { name: new RegExp(`CodeBuddy ${outcome}`) })
			.first()
			.dispatchEvent("click");
		const tab = window.locator('[role="tab"][aria-selected="true"][data-session-id]');
		await expect(tab).toContainText(`CodeBuddy ${outcome}`);
		const opening = window.getByTestId("session-timeline-opening");
		try {
			await expect(opening).toBeVisible();
		} catch (error) {
			const activations = await app.evaluate(() => (globalThis as typeof globalThis & { openingActivations: string[] }).openingActivations);
			throw new Error(`Opening feedback missing for ${outcome}; activations=${JSON.stringify(activations)}; rendererErrors=${JSON.stringify(diagnostics)}; cause=${String(error)}`);
		}
		const indicator = opening.locator(".responding-indicator");
		await expect(indicator).toBeVisible();
		const geometry = await indicator.evaluate((element) => {
			const viewport = element.closest(".message-timeline")!.getBoundingClientRect();
			const bounds = element.getBoundingClientRect();
			return { center: bounds.top + bounds.height / 2, viewportCenter: viewport.top + viewport.height / 2, top: viewport.top, bottom: viewport.bottom };
		});
		expect(geometry.center).toBeGreaterThan(geometry.top);
		expect(geometry.center).toBeLessThan(geometry.bottom);
		expect(Math.abs(geometry.center - geometry.viewportCenter)).toBeLessThan(40);
		const composer = await window.locator(".composer .rich-input").elementHandle();
		expect(composer).not.toBeNull();
		if (outcome === "history") await window.screenshot({ path: testInfo.outputPath("acp-opening.png") });
		if (outcome === "unbound-failure") {
			// Spawn/handshake failure never binds an agent or supplies a message snapshot.
			await app.evaluate(({ BrowserWindow }, outcome) => {
				const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.webContents.getURL().includes("selection-tool"));
				win?.webContents.send("sessions:runtime-event", { kind: "event", sessionId: `opening-${outcome}`, agentId: "", runtimeGeneration: 0, sourceChannel: "agents:state", payload: { status: "error" } });
			}, outcome);
			await expect(opening).toHaveCount(0);
			await expect(window.getByTestId("session-acp-restore-strip")).toBeVisible();
			await expect(window.getByTestId("session-acp-restore-strip").locator(".animate-pideck-spin")).toHaveCount(0);
			expect(await window.locator(".composer .rich-input").evaluate((element, original) => element === original, composer)).toBe(true);
			continue;
		}
		// coordinator publishes runtime-state after bind, before the replacement snapshot.
		// Assert the intermediate committed frame too; no timeout can hide a remount.
		await window.evaluate((outcome) => {
			const unsubscribe = window.piDesktop.sessions.onRuntimeEvent((event) => {
				if (event.sessionId !== `opening-${outcome}` || event.sourceChannel !== "agents:runtime-state") return;
				unsubscribe();
				requestAnimationFrame(() =>
					requestAnimationFrame(() => {
						document.documentElement.dataset.openingHandoff = outcome;
					}),
				);
			});
		}, outcome);
		await app.evaluate(({ BrowserWindow }, outcome) => {
			const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.webContents.getURL().includes("selection-tool"));
			win?.webContents.send("sessions:runtime-event", { kind: "event", sessionId: `opening-${outcome}`, agentId: `agent-${outcome}`, runtimeGeneration: 1, sourceChannel: "agents:runtime-state", payload: { state: { modelName: "Opening fixture model" } } });
		}, outcome);
		await expect(window.locator("html")).toHaveAttribute("data-opening-handoff", outcome);
		expect(await composer!.evaluate((element) => element.isConnected)).toBe(true);
		await expect(opening).toBeVisible();
		await app.evaluate(({ BrowserWindow }, outcome) => {
			const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.webContents.getURL().includes("selection-tool"));
			const sessionId = `opening-${outcome}`;
			const send = (sourceChannel: string, payload: unknown) => win?.webContents.send("sessions:runtime-event", { kind: "event", sessionId, agentId: `agent-${outcome}`, runtimeGeneration: 1, sourceChannel, payload });
			// terminal state is emitted after the replacement message snapshot below.
			const messages = outcome === "empty" ? [] : [{ id: `message-${outcome}`, agentId: `agent-${outcome}`, role: outcome === "failure" ? "error" : "user", text: outcome === "failure" ? "Opening restore failed" : "Restored history content", timestamp: 1 }];
			send("agents:message", { messages, totalLength: messages.length });
			send("agents:state", { status: outcome === "failure" ? "error" : "idle", backend: "acp" });
		}, outcome);
		await expect(opening).toHaveCount(0);
		await expect(tab).toContainText(`CodeBuddy ${outcome}`);
		if (outcome === "empty") await expect(window.locator(".session-start-surface")).toBeVisible();
		else {
			await expect(window.locator(".message-timeline")).toContainText(outcome === "failure" ? "Opening restore failed" : "Restored history content");
			expect(await window.locator(".composer .rich-input").evaluate((element, original) => element === original, composer)).toBe(true);
		}
	}
});
