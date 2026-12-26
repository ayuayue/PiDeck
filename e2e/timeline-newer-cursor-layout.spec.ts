import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Short history cursor");
const title = "Short history cursor layout";
const entries: object[] = [{ type: "session", id: "head", version: 3, cwd: project.path, name: title }];
let parentId = "head";
for (let i = 0; i < 240; i++) {
	for (const [kind, role] of [
		["question", "user"],
		["answer", "assistant"],
	] as const) {
		const id = kind + i;
		entries.push({
			type: "message",
			id,
			parentId,
			timestamp: new Date(1760000000000 + entries.length * 1000).toISOString(),
			message: { role, content: [{ type: "text", text: kind === "question" ? "Short question " + i : "Short answer " + i }], ...(role === "assistant" ? { stopReason: "stop" } : {}) },
		});
		parentId = id;
	}
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false } });

test("a short historical page puts its load-newer cursor at the viewport edge", async ({ app, window }) => {
	test.setTimeout(120_000);
	// This regression targets the #780 fallback DOM. The default scrolling
	// path has its own disk/runtime matrix in timeline-live-scale.spec.ts.
	const legacy = new URL(window.url());
	legacy.searchParams.set("storedHistoryPilot", "0");
	const handle = await app.browserWindow(window);
	await handle.evaluate((win, url) => win.loadURL(url), legacy.href);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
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
	const bounds = await timeline.boundingBox();
	if (!bounds) throw new Error("Timeline viewport is missing");
	await window.mouse.move(bounds.x + bounds.width * 0.27, bounds.y + bounds.height * 0.48);
	const newer = timeline.getByTestId("timeline-load-newer");
	for (let step = 0; step < 120 && (await newer.count()) === 0; step += 1) {
		await window.mouse.wheel(0, -470);
		await window.waitForTimeout(70);
	}
	await expect(newer).toBeAttached();
	// Preserve the real history cursor and message-list hierarchy, but set the retained page's
	// content to a deterministic short-page size; the production stylesheet remains untouched.
	await timeline.locator(".message-list").evaluate((list: HTMLElement) => {
		list.style.height = "120px";
		list.style.flex = "none";
	});

	await expect.poll(() => timeline.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(2);
	const gapBelow = await timeline.evaluate((node) => {
		const button = node.querySelector<HTMLElement>('[data-testid="timeline-load-newer"]');
		if (!button) throw new Error("The newer-page cursor disappeared");
		return node.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom;
	});
	expect(gapBelow, "a short historical page leaves the forward cursor above an empty lower half of the timeline").toBeLessThanOrEqual(64);
});
