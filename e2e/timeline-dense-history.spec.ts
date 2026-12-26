import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Dense History");
const title = "Two turns across the history budget";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}

const toolOutput = "sample output ".repeat(11_250);
const denseAssistantText = "Context line.\n\n".repeat(2_500);
for (const turn of [1, 2]) {
	addMessage(`question-${turn}`, { role: "user", content: [{ type: "text", text: `dense question ${turn}` }] });
	for (let step = 1; step <= 108; step += 1) {
		const id = `${turn}-${step}`;
		const calls = (step <= 12 ? [1, 2] : [1]).map((part) => ({ type: "toolCall", id: `call-${id}-${part}`, name: "read", arguments: { path: `sample-${id}-${part}.txt` } }));
		addMessage(`assistant-${id}`, { role: "assistant", content: [{ type: "text", text: `section-${id}\n\n${denseAssistantText}` }, ...calls], stopReason: "toolUse" });
		for (const call of calls) addMessage(`result-${call.id}`, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: toolOutput }], isError: false });
	}
	addMessage(`tail-${turn}`, { role: "assistant", content: [{ type: "text", text: `end-of-dense-turn-${turn}` }], stopReason: "stop" });
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, expandLatestProcessGroup: false } });

test("a 35 MB two-turn session pages forward without jumping to the latest turn", async ({ app, window }) => {
	test.setTimeout(120_000);
	// This regression targets the #780 fallback DOM. The default scrolling
	// path has its own disk/runtime matrix in timeline-live-scale.spec.ts.
	const legacy = new URL(window.url());
	legacy.searchParams.set("storedHistoryPilot", "0");
	const handle = await app.browserWindow(window);
	await handle.evaluate((win, url) => win.loadURL(url), legacy.href);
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
	const timeline = window.locator(".message-timeline");
	const newer = timeline.getByTestId("timeline-load-newer");
	const tail = "end-of-dense-turn-2";
	await expect(timeline).toContainText(tail, { timeout: 30_000 });
	await expect(newer).toHaveCount(0);
	await timeline
		.getByRole("button", { name: /执行过程/ })
		.last()
		.click();
	await expect(timeline.locator(".execution-summary-details").last()).toHaveAttribute("data-state", "open");
	const bounds = await timeline.boundingBox();
	if (!bounds) throw new Error("Timeline viewport is missing");
	await window.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);
	await window.mouse.wheel(0, -100_000);
	await expect(newer).toBeAttached({ timeout: 20_000 });
	// A viewport-preserving prepend can retain a suffix almost at the file tail.
	// Move the window farther back so one forward page cannot already end at EOF.
	for (let step = 0; step < 4; step += 1) {
		await window.mouse.wheel(0, -100_000);
		await window.waitForTimeout(250);
	}
	await expect(timeline).not.toContainText(tail);
	const latestRenderedMessage = () => timeline.locator(".message-list").evaluate((list) => Array.from(list.querySelectorAll<HTMLElement>("[data-message-id]"), (node) => node.dataset.messageId).at(-1));
	const previousMessage = await latestRenderedMessage();
	expect(previousMessage).toBeDefined();
	expect(await timeline.locator(".message-list").evaluate((list) => Boolean(list.nextElementSibling?.matches('[data-testid="timeline-load-newer"]') || list.parentElement?.lastElementChild?.matches('[data-testid="timeline-load-newer"]')))).toBe(true);
	await newer.click();
	await expect.poll(latestRenderedMessage, { timeout: 20_000 }).not.toBe(previousMessage);
	await expect(newer).toBeEnabled();
	// Both completed replies own 120 tool results, even when the page only
	// retained a fragment. This is a real wheel event, not a scrollTop write.
	const snapshotToolLabels = () => timeline.getByRole("button", { name: /执行过程/ }).evaluateAll((buttons) => buttons.map((button) => button.textContent?.match(/(\d+)\s*次工具调用/)?.[1]).filter(Boolean));
	for (const delta of [12, -12, 7, -7, 21, -21, 9, -9]) {
		await window.mouse.wheel(0, delta);
		await timeline.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
		const labels = await snapshotToolLabels();
		expect(labels.length, "a dense retained page must still show a process header").toBeGreaterThan(0);
		expect(
			labels.every((count) => count === "120"),
			`tool totals changed after wheel delta ${delta}: ${labels.join(", ")}`,
		).toBe(true);
	}
	await expect(timeline).not.toContainText(tail);
	// The latest turn must remain unloaded after a forward page. This is the
	// regression guard; virtualization may legitimately report no residual
	// scroll range when the newly retained window is shorter than the viewport.
	expect(await timeline.locator(".message-list").textContent()).not.toContain(tail);
});
