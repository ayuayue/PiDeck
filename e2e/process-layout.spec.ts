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

async function openTimeline(window: Page, engine: "flat" | "nested") {
	if (engine === "nested") {
		// 旧版内层滚动区专用守卫仍需独立通过。默认路径使用下方的扁平树用例。
		const url = new URL(window.url());
		url.searchParams.set("storedHistoryPilot", "0");
		await window.goto(url.href);
	} else expect(new URL(window.url()).searchParams.has("storedHistoryPilot")).toBe(false);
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
	const { source, timeline } = await openTimeline(window, "nested");
	for (const selector of [".execution-summary-toggle", "[data-process-group-head]"]) {
		const toggle = timeline.locator(selector).first();
		await expect(toggle).toBeVisible();
		if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
	}
	const group = timeline.locator("[data-process-group-scroller]").first();
	return { source, timeline, group };
}

test("opening the outer fold keeps the latest inner group collapsed", async ({ window }) => {
	const { timeline } = await openTimeline(window, "nested");
	const outer = timeline.locator(".execution-summary-toggle").first();
	const groupHead = timeline.locator("[data-process-group-head]").first();
	if ((await outer.getAttribute("aria-expanded")) === "true") await outer.click();
	await expect(outer).toHaveAttribute("aria-expanded", "false");
	await outer.click();
	await expect(outer).toHaveAttribute("aria-expanded", "true");
	await expect(groupHead).toHaveAttribute("aria-expanded", "false");
});

test("closing and reopening a middle process group resets its inner tool details", async ({ window }) => {
	const { timeline, group } = await openGroup(window);
	const groupHead = timeline.locator("[data-process-group-head]").first();
	const member = group.locator(".tool-card button[aria-expanded]").first();
	await expect(groupHead).toHaveAttribute("aria-expanded", "true");
	if ((await member.getAttribute("aria-expanded")) === "false") await member.click();
	await expect(member).toHaveAttribute("aria-expanded", "true");
	await groupHead.click();
	await expect(groupHead).toHaveAttribute("aria-expanded", "false");
	await groupHead.click();
	await expect(groupHead).toHaveAttribute("aria-expanded", "true");
	await expect(member).toHaveAttribute("aria-expanded", "false");
});

test.describe("sibling process groups", () => {
	test.use({ seedSessionFiles: history(2, true) });

	test("reopening one group leaves its offscreen sibling and tool details open", async ({ window }) => {
		const { timeline } = await openTimeline(window, "nested");
		const outer = timeline.locator(".execution-summary-toggle");
		await expect(outer).toHaveCount(2);
		for (const toggle of await outer.all()) {
			if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
		}
		const groups = timeline.locator("[data-process-group-id]");
		await expect(groups).toHaveCount(2);
		const openFirstTool = async (index: number) => {
			const group = groups.nth(index);
			const head = group.locator("[data-process-group-head]");
			if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
			const tool = group.locator(".tool-card button[aria-expanded]").first();
			if ((await tool.getAttribute("aria-expanded")) !== "true") await tool.click();
			await expect(tool).toHaveAttribute("aria-expanded", "true");
			return { head, tool };
		};
		const sibling = await openFirstTool(1);
		const target = await openFirstTool(0);
		await expect(sibling.head).not.toBeInViewport();
		await target.head.click();
		await target.head.click();
		await expect(target.tool).toHaveAttribute("aria-expanded", "false");

		await sibling.head.scrollIntoViewIfNeeded();
		await expect(sibling.head).toBeInViewport();
		await expect(sibling.head).toHaveAttribute("aria-expanded", "true");
		await expect(sibling.tool).toHaveAttribute("aria-expanded", "true");
	});
});

test("closing and reopening the execution fold resets its nested groups and tool details", async ({ window }) => {
	const { timeline, group } = await openGroup(window);
	const outer = timeline.locator(".execution-summary-toggle").first();
	const groupHead = timeline.locator("[data-process-group-head]").first();
	const member = group.locator(".tool-card button[aria-expanded]").first();
	await expect(outer).toHaveAttribute("aria-expanded", "true");
	await expect(groupHead).toHaveAttribute("aria-expanded", "true");
	if ((await member.getAttribute("aria-expanded")) === "false") await member.click();
	await expect(member).toHaveAttribute("aria-expanded", "true");
	await outer.click();
	await expect(outer).toHaveAttribute("aria-expanded", "false");
	await outer.click();
	await expect(outer).toHaveAttribute("aria-expanded", "true");
	await expect(groupHead).toHaveAttribute("aria-expanded", "false");
	await groupHead.click();
	await expect(member).toHaveAttribute("aria-expanded", "false");
});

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

// 首次展开应直接显示末尾。再用真实滚轮往返，验证读者主动离开并回到底部后，切回仍保留位置。
async function readToEnd(group: import("@playwright/test").Locator) {
	await expect.poll(() => group.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(2);
	await group.hover();
	await group.page().mouse.wheel(0, -100000);
	await expect.poll(() => group.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(2);
	await group.page().mouse.wheel(0, 100000);
	await expect.poll(() => group.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(2);
}
test.describe("virtualized process history", () => {
	test.use({ seedSessionFiles: history(120) });
	test("切回已读到末尾的长工具组时，首次跟底不能留下空窗", async ({ window }) => {
		const { source, timeline, group } = await openGroup(window);
		await readToEnd(group);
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

		// 同样的数据，手动重开也直接落底到最新内容，不能退回顶部。
		const toggle = timeline.locator("[data-process-group-head]").first();
		await toggle.click();
		await expect(group).toHaveCount(0);
		await toggle.click();
		await expect(group).toContainText("step-119");
		await expect.poll(() => group.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(2);
	});
});

// 与新建空会话不同，两个已打开的标签会保留同一个 DOM；隐藏时没有布局盒，但不是行高变成了零。
for (const count of [22, 320]) {
	test.describe(`retained session with ${count} tools`, () => {
		test.use({
			seedSessionFiles: async ({}, use) => {
				const second = { type: "session", version: 3, id: "second", name: "Other history", cwd: project.path, timestamp: "2026-11-02T00:00:00.000Z" };
				const user = { type: "message", id: "other-user", parentId: second.id, timestamp: "2026-11-02T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "other" }] } };
				await use([...history(count), { projectPath: project.path, fileName: "second.jsonl", entries: [second, user] }]);
			},
		});
		test("保留标签切回首帧覆盖视口，跟底与上滚阅读互不干扰", async ({ window }) => {
			const { group } = await openGroup(window);
			const active = window.locator("[role=tab][data-session-id][aria-selected=true]");
			const source = window.locator(`[role=tab][data-session-id="${await active.getAttribute("data-session-id")}"]`);
			await source.dblclick(); // 固定预览标签，防止第二个会话直接替换第一个。
			await readToEnd(group);
			await expect(group).toContainText(`step-${count - 1}`);
			const body = await group.elementHandle();
			if (!body) throw new Error("missing process group");
			const frames = () => window.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
			const other = window.locator(".conversation", { hasText: "Other history" }).first();
			for (const readHistory of [false, true]) {
				if (readHistory) {
					await group.hover();
					await window.mouse.wheel(0, -300);
					await expect.poll(() => group.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(80);
				}
				await frames();
				const before = await body.evaluate((el) => {
					const y = el.getBoundingClientRect().top;
					const row = Array.from(el.querySelectorAll("[data-process-entry-header]")).find((h) => h.getBoundingClientRect().bottom > y);
					if (!row) throw new Error("missing reading row before switching tabs");
					return { top: el.scrollTop, height: el.clientHeight, label: row.textContent, gap: row.getBoundingClientRect().top - y };
				});
				await other.click();
				await expect(source).toHaveAttribute("aria-selected", "false");
				await frames();
				expect(await body.evaluate((el) => el.isConnected && !el.getClientRects().length)).toBe(true);
				// 首次有盒即采样，不能等到有高度或滚动后才检查：空栈可能一直是 0px。
				const first = await body.evaluateHandle((el) => {
					const samples: { top: number; height: number; label: string | null | undefined; gap: number }[] = [];
					const observer = new ResizeObserver(() => {
						if (!el.getClientRects().length) return;
						observer.disconnect();
						const y = el.getBoundingClientRect().top;
						const row = Array.from(el.querySelectorAll("[data-process-entry-header]")).find((h) => h.getBoundingClientRect().bottom > y);
						samples.push({ top: el.scrollTop, height: el.clientHeight, label: row?.textContent, gap: row ? row.getBoundingClientRect().top - y : Infinity });
					});
					observer.observe(el);
					return samples;
				});
				await source.click();
				await expect.poll(() => first.evaluate((samples) => samples.length)).toBe(1);
				const [frame] = await first.jsonValue();
				await first.dispose();
				expect(frame.height).toBe(before.height);
				// 裁剪线可落在原有 4px 行距内。既检查首帧没有空洞，又检查同一行没有额外位移。
				expect(frame.label).toBe(before.label);
				expect(frame.gap).toBeLessThanOrEqual(4);
				expect(Math.abs(frame.gap - before.gap)).toBeLessThan(1);
				expect(Math.abs(frame.top - before.top)).toBeLessThan(1);
				await frames();
				expect(Math.abs((await body.evaluate((el) => el.scrollTop)) - before.top)).toBeLessThan(1);
				await expect(group.locator("[data-process-entry-header]").first()).toBeVisible();
			}
		});
	});
}

test("默认单视口：重开只重置所收起分支，工具计数和正文不变", async ({ window }) => {
	const { timeline } = await openTimeline(window, "flat");
	const outer = timeline.locator("[data-stored-execution]");
	const group = timeline.locator('[data-stored-timeline-row="group"] button').first();
	const member = timeline.locator('[data-stored-timeline-row="header"] button').first();
	await expect(outer).toContainText(shortCount + " 次工具调用");
	await outer.click();
	await expect(group).toHaveAttribute("aria-expanded", "false");
	await group.click();
	for (const fold of [group, outer]) {
		await expect(member).toHaveAttribute("aria-expanded", "false");
		await member.click();
		await expect(timeline.getByText("output", { exact: true })).toBeVisible();
		await fold.click();
		await expect(member).toHaveCount(0);
		await fold.click();
		if (fold === outer) {
			await expect(group).toHaveAttribute("aria-expanded", "false");
			await group.click();
		}
		await expect(member).toHaveAttribute("aria-expanded", "false");
		await expect(outer).toContainText(shortCount + " 次工具调用");
	}
	await expect(timeline.locator("[data-process-group-scroller]")).toHaveCount(0);
	await expect(timeline).toContainText("process end");
});
