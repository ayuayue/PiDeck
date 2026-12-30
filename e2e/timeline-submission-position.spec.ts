import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Submission position");
const title = "Submission position history";
const prompt = "Keep the submitted message at its reading position";

function history() {
	const entries: object[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	let parentId = "header";
	for (let i = 0; i < 36; i += 1) {
		const id = "seed-" + i;
		const role = i % 2 === 0 ? "user" : "assistant";
		const text = role === "user" ? "History question " + i : Array.from({ length: 20 }, (_, line) => "History answer " + i + ", line " + line).join("\n\n");
		entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(), message: { role, content: [{ type: "text", text }], ...(role === "assistant" && { stopReason: "stop" }) } });
		parentId = id;
	}
	return [{ projectPath: project.path, entries }];
}

async function openReadingPosition(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window.locator(".conversation", { hasText: title }).first().click();
	const viewport = window.locator("[data-flat-timeline-viewport]:visible");
	await expect(viewport).toHaveCount(1);
	await expect(viewport).toContainText("History answer 35, line 19");
	await viewport.hover();
	await window.mouse.wheel(0, -450);
	await expect(window.locator("[data-scroll-to-bottom]:visible")).toBeVisible();
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true");
	return { viewport, composer };
}

test.describe("send positioning through the shared viewport", () => {
	test.use({ seedProjects: [project], seedSessionFiles: history(), seedSettings: { standbyRuntimeEnabled: false, scrollToLatestOnSend: true } });
	test("a confirmed submission is positioned 24 px from the viewport top", async ({ window }) => {
		const { viewport, composer } = await openReadingPosition(window);
		await composer.fill(prompt);
		await window.getByRole("button", { name: "发送", exact: true }).click();
		const submitted = viewport.locator(".user-turn", { hasText: prompt });
		await expect(submitted).toHaveCount(1);
		await expect
			.poll(
				async () => {
					const [pane, item] = await Promise.all([viewport.boundingBox(), submitted.boundingBox()]);
					return pane && item ? Math.abs(item.y - pane.y - 24) : Infinity;
				},
				{ timeout: 15_000 },
			)
			.toBeLessThan(1);
		await expect(viewport).toHaveCount(1);
		// Returning to the real tail must clear any space reserved for send positioning.
		await viewport.hover();
		await window.mouse.wheel(0, -160);
		const goToEnd = window.locator("[data-scroll-to-bottom]:visible");
		await expect(goToEnd).toBeVisible();
		await goToEnd.click();
		await expect(viewport).toHaveAttribute("data-timeline-following", "true");
		await expect.poll(() => viewport.evaluate((pane) => Math.abs(pane.scrollHeight - pane.clientHeight - pane.scrollTop))).toBeLessThan(1);
		await expect(goToEnd).toHaveCount(0);
	});
});

test.describe("send positioning disabled", () => {
	test.use({ seedProjects: [project], seedSessionFiles: history(), seedSettings: { standbyRuntimeEnabled: false, scrollToLatestOnSend: false } });
	test("the same history reader is not taken to the submitted message", async ({ window }) => {
		const { viewport, composer } = await openReadingPosition(window);
		const reading = await viewport.evaluate((pane) => {
			const top = pane.getBoundingClientRect().top;
			const row = Array.from(pane.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((item) => {
				const rect = item.getBoundingClientRect();
				return rect.top >= top && rect.top < top + pane.clientHeight;
			});
			return row ? { id: row.dataset.timelineRowId, offset: row.getBoundingClientRect().top - top } : null;
		});
		expect(reading?.id).toBeTruthy();
		await composer.fill(prompt);
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(window.getByRole("button", { name: "发送", exact: true })).toBeVisible({ timeout: 30_000 });
		await expect(window.locator("[data-scroll-to-bottom]:visible")).toBeVisible();
		const difference = await viewport.evaluate((pane, anchor) => {
			const row = Array.from(pane.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((item) => item.dataset.timelineRowId === anchor?.id);
			return row && anchor ? Math.abs(row.getBoundingClientRect().top - pane.getBoundingClientRect().top - anchor.offset) : Infinity;
		}, reading);
		expect(difference).toBeLessThan(1);
	});
});
