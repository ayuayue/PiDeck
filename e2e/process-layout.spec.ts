import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Process geometry");
const title = "Long process history";

function history(count: number, withSibling = false) {
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	let parentId = "header";
	function add(id: string, message: object) {
		entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
		parentId = id;
	}
	add("user", { role: "user", content: [{ type: "text", text: "Review process" }] });
	const calls = Array.from({ length: count }, (_, i) => ({ type: "toolCall", id: "call-" + i, name: "bash", arguments: { command: "echo step-" + i } }));
	add("assistant", { role: "assistant", content: [{ type: "thinking", thinking: "Long reasoning for scrolling. ".repeat(600) }, ...calls], stopReason: "toolUse" });
	for (const call of calls) add("result-" + call.id, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "output" }], isError: false });
	if (withSibling) {
		const separator = Array.from({ length: 100 }, (_, i) => "Interim checkpoint " + i).join("\n\n");
		add("interim", { role: "assistant", content: [{ type: "text", text: separator }], stopReason: "stop" });
		const call = { type: "toolCall", id: "adjacent-call", name: "bash", arguments: { command: "echo adjacent" } };
		add("adjacent-assistant", { role: "assistant", content: [call], stopReason: "toolUse" });
		add("adjacent-result", { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "adjacent output" }], isError: false });
	}
	add("tail", { role: "assistant", content: [{ type: "text", text: "process end" }], stopReason: "stop" });
	return [{ projectPath: project.path, entries }];
}

const shortCount = 16;
test.use({ seedProjects: [project], seedSessionFiles: history(shortCount), seedSettings: { standbyRuntimeEnabled: false, showThinking: true, expandLatestProcessGroup: true } });

async function openTimeline(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	const source = window.locator(".conversation", { hasText: title }).first();
	await source.click();
	const timeline = window.locator(".message-timeline");
	await expect(timeline).toContainText("process end");
	return { source, timeline };
}

async function openGroup(window: Page) {
	const { source, timeline } = await openTimeline(window);
	for (const selector of [".execution-summary-toggle", "[data-process-group-head]"]) {
		const toggle = timeline.locator(selector).first();
		await expect(toggle).toBeVisible();
		if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
	}
	const viewport = window.locator("[data-flat-timeline-viewport]");
	await expect(viewport).toHaveCount(1);
	return { source, timeline, viewport };
}

function toolDetail(viewport: ReturnType<Page["locator"]>, command: string) {
	return viewport.locator(".tool-card", { hasText: command }).first().locator("button[aria-expanded]").first();
}

test("opening the outer fold keeps the latest inner group collapsed", async ({ window }) => {
	const { timeline } = await openTimeline(window);
	const outer = timeline.locator(".execution-summary-toggle").first();
	const groupHead = timeline.locator("[data-process-group-head]").first();
	if ((await outer.getAttribute("aria-expanded")) === "true") await outer.click();
	await expect(outer).toHaveAttribute("aria-expanded", "false");
	await outer.click();
	await expect(outer).toHaveAttribute("aria-expanded", "true");
	await expect(groupHead).toHaveAttribute("aria-expanded", "false");
	const viewport = window.locator("[data-flat-timeline-viewport]");
	await expect(viewport).toHaveCount(1);
	const tools = viewport.locator(".tool-card button[aria-expanded]").filter({ hasText: /echo step-\d+/ });
	await expect(tools).toHaveCount(0);
	await groupHead.click();
	await expect(tools.first()).toBeVisible();
	await groupHead.click();
	await expect(tools).toHaveCount(0);
});

test("keyboard disclosure keeps the history anchor in the mounted session viewport", async ({ window }) => {
	const { timeline } = await openTimeline(window);
	const viewport = window.locator("[data-flat-timeline-viewport]");
	await expect(viewport).toHaveCount(1);
	const toggle = timeline.locator("[data-timeline-row-id] .execution-summary-toggle").first();
	await toggle.focus();
	if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.press("Enter");
	const initial = await toggle.boundingBox();
	expect(initial).not.toBeNull();
	await toggle.press("Enter");
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
	await expect(timeline.locator("[data-process-group-head]").first()).toBeVisible();
	await expect
		.poll(async () => {
			const opened = await toggle.boundingBox();
			return opened && initial ? Math.abs(opened.y - initial.y) : Infinity;
		})
		.toBeLessThan(1);
	await expect(timeline).toContainText("process end");
});
test("closing and reopening disclosures resets the contained tool details", async ({ window }) => {
	const { timeline, viewport } = await openGroup(window);
	const outer = timeline.locator(".execution-summary-toggle").first();
	const head = viewport.locator("[data-process-group-head]").first();
	const tool = toolDetail(viewport, "echo step-0");
	for (const toggle of [head, outer]) {
		await tool.scrollIntoViewIfNeeded();
		if ((await tool.getAttribute("aria-expanded")) === "false") await tool.click();
		await expect(tool).toHaveAttribute("aria-expanded", "true");
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(tool).toHaveCount(0);
		await toggle.click();
		if (toggle === outer) {
			await expect(head).toHaveAttribute("aria-expanded", "false");
			await head.click();
		}
		await expect(tool).toHaveAttribute("aria-expanded", "false");
	}
});

test.describe("sibling process groups", () => {
	test.use({ seedSessionFiles: history(2, true) });
	test("toggling one shared branch does not reset another branch", async ({ window }) => {
		const { timeline, viewport } = await openGroup(window);
		const peer = toolDetail(viewport, "echo adjacent");
		await expect(peer).toBeVisible();
		if ((await peer.getAttribute("aria-expanded")) !== "true") await peer.click();
		await expect(peer).toHaveAttribute("aria-expanded", "true");
		// The long interim answer keeps the two groups outside each other's paint window.
		await viewport.hover();
		await window.mouse.wheel(0, -10000);
		await expect(timeline.getByText("Review process", { exact: true })).toBeInViewport();
		const summary = timeline.locator(".execution-summary-toggle").first();
		if ((await summary.getAttribute("aria-expanded")) !== "true") await summary.click();
		const first = viewport.locator("[data-process-group-head]").first();
		if ((await first.getAttribute("aria-expanded")) !== "true") await first.click();
		await expect(toolDetail(viewport, "echo step-0")).toBeVisible();
		await first.click();
		await expect(first).toHaveAttribute("aria-expanded", "false");
		await first.click();
		await expect(toolDetail(viewport, "echo step-0")).toBeVisible();
		await window.mouse.wheel(0, 10000);
		await expect(peer).toBeInViewport();
		await expect(viewport.locator("[data-process-group-head]").last()).toHaveAttribute("aria-expanded", "true");
		await expect(peer).toHaveAttribute("aria-expanded", "true");
	});
});

test("reading expanded reasoning uses the shared viewport and returns to its heading", async ({ window }) => {
	const { viewport } = await openGroup(window);
	const thinking = viewport.locator("[data-thinking-step]").first();
	const header = thinking.locator("[data-process-entry-header] button[aria-expanded]").first();
	await header.scrollIntoViewIfNeeded();
	if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
	const markdown = thinking.locator(".markdown-body");
	await expect(markdown).toBeVisible();
	// Wait for indexed Markdown to arrive, not just for its loading container.
	await expect(markdown).toContainText("Long reasoning for scrolling.");
	const footer = thinking.getByRole("button", { name: "收起思考", exact: true });
	await footer.scrollIntoViewIfNeeded();
	await expect(footer).toBeInViewport();
	await expect(header).not.toBeInViewport();
	const back = thinking.locator("[data-process-entry-return-to-start]");
	await expect(back).toBeInViewport();
	await back.click();
	await expect(header).toBeInViewport();
	await expect(header).toBeFocused();
});

test.describe("retained long process history", () => {
	test.use({ seedSessionFiles: history(120) });
	test("following and reopening retain a covered single timeline viewport", async ({ window }) => {
		const { source, timeline, viewport } = await openGroup(window);
		await expect(viewport).toHaveCount(1);
		await viewport.hover();
		await window.mouse.wheel(0, 9600);
		const outcome = viewport.getByText("process end", { exact: true });
		await expect(outcome).toBeInViewport();
		await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
		await expect(timeline.getByText("process end")).toHaveCount(0);
		await source.click();
		await expect(viewport).toHaveCount(1);
		await expect(outcome).toBeInViewport();
	});
});

test.describe("manual process group expansion from the timeline tail", () => {
	test.use({ seedSettings: { standbyRuntimeEnabled: false, showThinking: true, expandLatestProcessGroup: false } });
	test("the newest entry is visible above the composer without a second wheel gesture", async ({ window }) => {
		const { timeline } = await openTimeline(window);
		const viewport = window.locator("[data-flat-timeline-viewport]");
		const summary = timeline.locator(".execution-summary-toggle").first();
		if ((await summary.getAttribute("aria-expanded")) !== "true") await summary.click();
		const head = viewport.locator("[data-process-group-head]").first();
		await expect(head).toHaveAttribute("aria-expanded", "false");
		await head.click();
		await expect(head).toHaveAttribute("aria-expanded", "true");
		await expect(toolDetail(viewport, `echo step-${shortCount - 1}`)).toBeInViewport();
	});
});
