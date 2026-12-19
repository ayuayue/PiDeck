import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Process geometry");
const title = "Long process history";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function add(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}
add("user", { role: "user", content: [{ type: "text", text: "Review process" }] });
const calls = Array.from({ length: 16 }, (_, i) => ({ type: "toolCall", id: "call-" + i, name: "bash", arguments: { command: "echo step-" + i } }));
add("assistant", { role: "assistant", content: [{ type: "thinking", thinking: "Long reasoning for scrolling. ".repeat(600) }, ...calls], stopReason: "toolUse" });
for (const call of calls) add("result-" + call.id, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "output" }], isError: false });
add("tail", { role: "assistant", content: [{ type: "text", text: "process end" }], stopReason: "stop" });

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, showThinking: true, expandLatestProcessGroup: true } });

test("switch back to an open group and scroll through long reasoning", async ({ window }) => {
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
	for (const selector of [".execution-summary-toggle", "[data-process-group-head]"]) {
		const toggle = timeline.locator(selector).first();
		await expect(toggle).toBeVisible();
		if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
	}
	const group = timeline.locator("[data-process-group-scroller]").first();
	const thinking = group.locator("[data-thinking-step]").first();
	await expect(thinking).toBeVisible();
	await expect(group.locator(".tool-card")).toHaveCount(calls.length);
	await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
	await expect(timeline.getByText("process end")).toHaveCount(0);
	// 记录切回后首批有高度的帧。不能只检查外框，估高空盒也能有正确的高度。
	const firstFrames = await window.evaluateHandle(() => {
		const frames: number[] = [];
		const deadline = performance.now() + 10000;
		const sample = () => {
			const body = document.querySelector("[data-process-group-scroller]");
			if (body && body.clientHeight > 0) {
				const first = body.querySelector("[data-process-entry-header]");
				frames.push(first ? first.getBoundingClientRect().top - body.getBoundingClientRect().top : body.clientHeight);
			}
			if (frames.length < 15 && performance.now() < deadline) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
		return frames;
	});
	await source.click();
	await expect(timeline).toContainText("process end");
	await expect.poll(() => firstFrames.evaluate((v) => v.length)).toBe(15);
	const gaps = await firstFrames.jsonValue();
	await firstFrames.dispose();
	expect(Math.max(...gaps.map(Math.abs))).toBeLessThanOrEqual(8);
	await expect(group.locator(".tool-card")).toHaveCount(calls.length);
	await expect(thinking).toBeVisible();
	const header = thinking.locator("[data-process-entry-header]");
	await header.locator("button").first().click();
	await expect(thinking.locator(".markdown-body")).toBeVisible();
	await group.hover();
	await window.mouse.wheel(0, 240);
	await expect.poll(() => group.evaluate((el) => el.scrollTop)).toBeGreaterThan(80);
	await expect.poll(() => header.evaluate((el) => el.getBoundingClientRect().bottom - el.closest("[data-process-group-scroller]")!.getBoundingClientRect().top)).toBeLessThanOrEqual(0);
	await group.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await thinking.locator("[data-process-entry-return-to-start]").click({ timeout: 4000 });
	await expect.poll(() => group.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(2);
});
