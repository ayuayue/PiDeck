import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Navigation source");
const title = "Navigation fixture";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}
for (let i = 1; i <= 90; i++) {
	addMessage("q" + i, { role: "user", content: [{ type: "text", text: "question-" + i + "!" }] });
	if (i === 88)
		for (let j = 0; j < 76; j++) {
			const call = { type: "toolCall", id: "call" + j, name: "read", arguments: { path: "sample-" + j + ".txt" } };
			addMessage("req" + j, { role: "assistant", content: [call], stopReason: "toolUse" });
			addMessage("out" + j, { role: "toolResult", toolCallId: call.id, toolName: "read", content: [{ type: "text", text: "detail-" + j }], isError: false });
		}
	addMessage("a" + i, { role: "assistant", content: [{ type: "text", text: "answer-" + i + "!" }], stopReason: "stop" });
}
test.use({ mockSessionInProject: true, seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, expandLatestProcessGroup: false } });
test("one outline entry per acknowledged submission, including repeated identical sends", async ({ window }, info) => {
	test.setTimeout(120000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window
		.getByRole("button", { name: new RegExp(title) })
		.first()
		.click();
	const timeline = window.locator("[data-flat-timeline-viewport]");
	const rail = window.locator('.outline-hover [data-slot="preview-rail-item"]');

	const prompt = "SLOWDRIP OUTLINE_ACK";
	const count = window.locator(".turn-scrollbar").first();
	await expect(count).toHaveAttribute("data-count", "90", { timeout: 20000 });
	const compose = window.locator(".composer .rich-input").first();
	for (const round of [1, 2]) {
		await compose.fill(prompt);
		await compose.press("Enter");
		await expect(timeline.locator("article.user-turn").filter({ hasText: prompt }).last()).toBeInViewport({ timeout: 16000 });
		await expect(rail.last()).toHaveAttribute("aria-label", new RegExp(prompt), { timeout: 12000 });
		await window.waitForTimeout(1600);
		await expect(count).toHaveAttribute("data-count", String(90 + round), { timeout: 1500 });
		await rail.first().click();
		const panel = window.locator(".session-outline-panel");
		await panel.locator("input").fill(prompt);
		await expect(panel.getByRole("button").filter({ hasText: prompt })).toHaveCount(round);
		await panel.getByRole("button").filter({ hasText: prompt }).last().click();
		await expect(timeline.locator("article.user-turn").filter({ hasText: prompt }).last()).toBeInViewport();
		await expect(window.locator(".composer .rich-input").first()).toBeVisible();
		await window.waitForTimeout(25000);
		await expect(count).toHaveAttribute("data-count", String(90 + round));
	}
});

test("jump to a live multiline prompt keeps the same bubble, count and stream without paging", async ({ window, app }) => {
	test.setTimeout(65000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window
		.getByRole("button", { name: new RegExp(title) })
		.first()
		.click();
	const count = window.locator(".turn-scrollbar").first();
	await expect(count).toHaveAttribute("data-count", "90", { timeout: 20000 });
	const input = window.locator(".composer .rich-input").first();
	await input.fill("SLOWDRIP OUTLINE_ACK\n\n\n\n\nphase\tvalue\nrepeat");
	await input.press("Enter");
	const live = window.locator("[data-session-timeline]:visible [data-live-answer]").last();
	await expect(live).toBeVisible({ timeout: 15000 });
	const bubble = window.locator("article.user-turn").filter({ hasText: "OUTLINE_ACK" });
	await expect(bubble).toHaveCount(1);
	await expect(count).toHaveAttribute("data-count", "91");
	const marker = await app.evaluate(({ ipcMain }) => {
		const channel = "sessions:catalog-read-message-page";
		const handlers = Reflect.get(ipcMain, "_invokeHandlers") as Map<string, (...args: unknown[]) => unknown>;
		const read = handlers.get(channel)!;
		const state = { reads: 0 };
		Reflect.set(globalThis, "outlineJumpReads", state);
		ipcMain.removeHandler(channel);
		ipcMain.handle(channel, (...args) => {
			state.reads++;
			return read(...args);
		});
		return state.reads;
	});
	const rail = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	const before = (await live.innerText()).length;
	await rail.last().click();
	await expect(bubble).toBeInViewport();
	await expect.poll(async () => (await live.innerText()).length).toBeGreaterThan(before);
	await expect(count).toHaveAttribute("data-count", "91");
	await expect(bubble).toHaveCount(1);
	expect(await app.evaluate(() => Reflect.get(globalThis, "outlineJumpReads").reads)).toBe(marker);
});
