import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Process geometry");
const title = "Long process history";

function history(count: number) {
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
	add("tail", { role: "assistant", content: [{ type: "text", text: "process end" }], stopReason: "stop" });
	return [{ projectPath: project.path, entries }];
}

const shortCount = 16;
test.use({ seedProjects: [project], seedSessionFiles: history(shortCount), seedSettings: { standbyRuntimeEnabled: false, showThinking: true, expandLatestProcessGroup: true } });

async function openGroup(window: Page) {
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
	return { source, timeline, group };
}

test("switch back to an open group and scroll through long reasoning", async ({ window }) => {
	const { source, timeline, group } = await openGroup(window);
	const thinking = group.locator("[data-thinking-step]").first();
	await expect(thinking).toBeVisible();
	await expect(group.locator(".tool-card")).toHaveCount(shortCount);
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
	await expect(group.locator(".tool-card")).toHaveCount(shortCount);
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

test.describe("virtualized process history", () => {
	test.use({ seedSessionFiles: history(120) });
	test("切回自动展开的长工具组时，首次跟底不能留下空窗", async ({ window }) => {
		const { source, timeline, group } = await openGroup(window);
		await expect(group).toContainText("step-119");
		await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
		await expect(timeline.getByText("process end")).toHaveCount(0);

		// 跟底在 ResizeObserver 内同步发生。只在 rAF 采样会恰好跳过写入 scrollTop 到 scroll 事件之间的空窗。
		const firstLayout = await window.evaluateHandle(() => {
			const result: { gap: number; scrollTop: number; atEnd: boolean }[] = [];
			const watch = () => {
				const body = document.querySelector("[data-process-group-scroller]");
				if (!body) return;
				mount.disconnect();
				const layout = new ResizeObserver(() => {
					if (!body.clientHeight) return;
					layout.disconnect();
					const top = body.getBoundingClientRect().top;
					const rows = Array.from(body.querySelectorAll("[data-process-entry-header]"), (row) => row.getBoundingClientRect());
					const first = rows.find((row) => row.bottom > top);
					result.push({ gap: first ? first.top - top : body.clientHeight, scrollTop: body.scrollTop, atEnd: body.scrollHeight - body.scrollTop - body.clientHeight <= 2 });
				});
				layout.observe(body);
			};
			const mount = new MutationObserver(watch);
			mount.observe(document.body, { childList: true, subtree: true });
			return result;
		});
		await source.click();
		await expect.poll(() => firstLayout.evaluate((value) => value.length)).toBe(1);
		const [frame] = await firstLayout.jsonValue();
		await firstLayout.dispose();
		expect(frame.scrollTop).toBeGreaterThan(0);
		expect(frame.atEnd).toBe(true);
		expect(frame.gap).toBeLessThanOrEqual(8);
		await expect(group).toContainText("step-119");

		// 同样的数据，手动重开应该从头读，不能强制所有打开方式都跟底。
		const toggle = timeline.locator("[data-process-group-head]").first();
		await toggle.click();
		await expect(group).toHaveCount(0);
		await toggle.click();
		await expect(group).toContainText("step-0");
		await expect.poll(() => group.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(2);
	});
});
