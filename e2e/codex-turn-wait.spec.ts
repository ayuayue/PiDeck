import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openFirstSession } from "./open-session";

test.use({ seedProjects: [makeSeedProject("codex-wait")] });

test("Codex wait notice counts down, withdraws on progress and responds only for the visible attempt", async ({ app, window }) => {
	const composer = await openFirstSession(window);
	await composer.fill("codex-wait");
	await composer.press("Enter");
	await expect(window.locator(".message-timeline")).toContainText("Mock 回复：「codex-wait」", { timeout: 20_000 });
	const sessionId = await window.locator(".composer").getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected a selected session");
	const runtime = await window.evaluate(async (id) => (await window.piDesktop.sessions.listRuntimes()).find((item) => item.sessionId === id), sessionId);
	if (!runtime) throw new Error("Missing session binding");
	const binding = { sessionId, agentId: runtime.agentId, runtimeGeneration: runtime.runtimeGeneration };
	await app.evaluate(({ ipcMain }) => {
		const responses: unknown[] = [];
		Object.assign(globalThis, { responses });
		ipcMain.removeHandler("sessions:ui-response");
		ipcMain.handle("sessions:ui-response", (_event, input) => {
			responses.push(input);
		});
	});
	const emitWaitState = async (requestId: string | null, actionable: boolean) => {
		await app.evaluate(
			({ BrowserWindow }, { binding, requestId, actionable, backend }) => {
				const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.webContents.getURL().includes("selection-tool"));
				if (!win || win.isDestroyed()) return;
				const send = (sourceChannel: string, payload: unknown) => win.webContents.send("sessions:runtime-event", { kind: "event", ...binding, sourceChannel, payload });
				send("agents:state", { status: "running", backend });
				const codexWait = requestId ? { requestId, actionable, phase: "model", deadline: Date.now() + 60_000, lastProgressAt: Date.now() - 540_000 } : null;
				send("agents:runtime-state", { state: { isTurnActive: true, isStreaming: true, codexWait } });
			},
			{ binding, requestId, actionable, backend: runtime.backend ?? "pi" },
		);
	};
	let activeNotice: { requestId: string; actionable: boolean } | undefined;
	let activeNoticePump: NodeJS.Timeout | undefined;
	const show = async (requestId: string | null, actionable = false) => {
		activeNotice = requestId ? { requestId, actionable } : undefined;
		clearInterval(activeNoticePump);
		activeNoticePump = undefined;
		await emitWaitState(requestId, actionable);
		// 真实 mock 的周期性 get_state 会把 synthetic turn 覆盖回 idle；本用例注入期间
		// 持续保持当前 attempt，测的是倒计时/撤回/响应，而不是 mock 的普通回合生命周期。
		if (activeNotice)
			activeNoticePump = setInterval(() => {
				const current = activeNotice;
				if (current) void emitWaitState(current.requestId, current.actionable).catch(() => {});
			}, 200);
	};
	const banner = window.getByRole("status").filter({ hasText: "等待模型回复" });
	await show("half");
	await expect(banner).toBeVisible();
	await expect(banner.getByRole("button")).toHaveCount(0);
	const timer = banner.getByRole("timer");
	await expect(timer).not.toHaveText((await timer.textContent())!);
	await show(null);
	await expect(banner).toHaveCount(0);
	for (const [id, label] of [
		["codex-wait-next", "继续等待"],
		["codex-wait-last", "保持原时限"],
	]) {
		await show(id, true);
		await banner.getByRole("button", { name: label }).click();
		await expect(banner).toHaveCount(0);
	}
	const responses = await app.evaluate(() => (globalThis as typeof globalThis & { responses: unknown[] }).responses);
	expect(responses).toEqual([
		{ ...binding, requestId: "codex-wait-next", response: { confirmed: true } },
		{ ...binding, requestId: "codex-wait-last", response: { confirmed: false } },
	]);
});
