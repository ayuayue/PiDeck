import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Timeline parity");
const title = "Process and scrollbar";
function history(mixed: boolean, long: boolean) {
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	let parentId = "header";
	function add(message: object) {
		const id = "m" + entries.length;
		entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
		parentId = id;
	}
	const text = (text: string) => ({ type: "text", text });
	for (let i = 0; i < (long ? 26 : 1); i++) {
		add({ role: "user", content: [text("Review request " + i)] });
		add({ role: "assistant", content: [text("Earlier response " + i + " · " + "Plain history text. ".repeat(long ? 20 : 1))], stopReason: "stop" });
	}
	add({ role: "user", content: [text("Review process")] });
	for (let j = 0; j < 2; j++) {
		const calls = [0, 1].map((i) => ({ type: "toolCall", id: "call-" + j + "-" + i, name: "bash", arguments: { command: "echo step-" + j + "-" + i } }));
		const explanation = mixed ? [{ type: "thinking", thinking: "Visible thought " + j }, text("Progress note " + j)] : [];
		add({ role: "assistant", content: [...explanation, ...calls], stopReason: "toolUse" });
		for (const c of calls) add({ role: "toolResult", toolCallId: c.id, toolName: c.name, content: [text("Result " + c.id)], isError: false });
	}
	add({ role: "assistant", content: [text("Final conclusion")], stopReason: "stop" });
	return [{ projectPath: project.path, entries }];
}
test.use({ seedProjects: [project], seedSessionFiles: history(true, true), seedSettings: { standbyRuntimeEnabled: false, showThinking: true, expandLatestProcessGroup: false } });
async function openHistory(w: Page) {
	await expect(w.locator("#boot-overlay")).toHaveCount(0, { timeout: 25000 });
	await w.getByRole("tab", { name: "项目", exact: true }).click();
	await w
		.getByRole("button", { name: /Timeline parity/ })
		.first()
		.press("Enter");
	await w.locator(".conversation", { hasText: title }).first().click();
	const timeline = w.locator(".message-timeline:visible");
	await expect(timeline).toContainText("Final conclusion", { timeout: 25000 });
	return timeline;
}

test.describe("folds across virtual unmounts", () => {
	test.use({ seedSettings: { standbyRuntimeEnabled: false, showThinking: true, expandLatestProcessGroup: false, webServiceEnabled: true, webServiceHost: "127.0.0.1", webServicePort: 28987, webServiceRequiresAuth: false } });

	for (const web of [false, true]) {
		test("recursive collapse preserves siblings offscreen on " + (web ? "Web" : "desktop"), async ({ window: w }) => {
			const view = await openHistory(w);
			if (web) {
				const id = await w.evaluate(async (projectId) => (await window.piDesktop.sessions.listCatalog(projectId, { scan: false })).find((entry) => entry.locator?.kind === "local")?.id, project.id);
				expect(id).toBeTruthy();
				await w.goto("http://127.0.0.1:28987/s/" + encodeURIComponent(id!));
				await expect(view).toContainText("Final conclusion", { timeout: 24000 });
			}
			const toggle = view.locator(web ? ".execution-fold > button" : ".execution-summary-toggle").last();
			const heads = view.locator("[data-process-group-head]");
			const card = view.locator(".tool-card").last().locator("button[aria-expanded]").first();
			const leaveAndReturn = async () => {
				await view.hover({ position: { x: 6, y: 85 } });
				await w.mouse.wheel(0, -9000);
				await expect(toggle).toHaveCount(0);
				await w.mouse.wheel(0, 18000);
				await expect(toggle).toBeVisible();
			};
			if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
			await expect(heads).toHaveCount(3);
			await heads.first().click();
			await heads.last().click();
			await card.click();
			await expect(card).toHaveAttribute("aria-expanded", "true");
			await heads.last().click();
			await leaveAndReturn();
			await expect(toggle).toHaveAttribute("aria-expanded", "true");
			await expect(heads.first()).toHaveAttribute("aria-expanded", "true");
			await heads.last().click();
			await expect(card).toHaveAttribute("aria-expanded", "false");
			await card.click();
			await toggle.click();
			await leaveAndReturn();
			await expect(toggle).toHaveAttribute("aria-expanded", "false");
			await toggle.click();
			await expect(heads).toHaveCount(3);
			await expect(view.locator("[data-process-group-head][aria-expanded=true]")).toHaveCount(0);
			await heads.last().click();
			await expect(card).toHaveAttribute("aria-expanded", "false");
			await expect(view.getByText("Final conclusion", { exact: true })).toHaveCount(1);
		});
	}
});

test.describe("plain history", () => {
	test.use({ seedSessionFiles: history(false, false) });
	test("plain answers have a single gap below the author", async ({ window: w }) => {
		const view = await openHistory(w);
		const answer = view.locator(".assistant-text").filter({ hasText: "Earlier response 0" });
		await expect(answer).toBeVisible();
		const header = await view.locator("[data-turn-author]").first().boundingBox();
		const body = await answer.boundingBox();
		expect(header).not.toBeNull();
		expect(body).not.toBeNull();
		// The original turn uses gap-3 plus the author's mb-1.
		expect(Math.abs(body!.y - header!.y - header!.height - 16)).toBeLessThan(1);
	});
});

test("interim text separates reasoning and command groups through reopen", async ({ window: w }) => {
	const view = await openHistory(w);
	const summary = view.locator(".execution-summary-toggle");
	await expect(summary).toContainText("4 次工具调用");
	const heads = view.locator("[data-process-group-head]");
	for (let pass = 0; pass < 2; pass++) {
		await summary.click();
		await expect(heads).toHaveText(["已完成分析", "执行了命令", "执行了命令"]);
		await expect(view).toContainText(/已完成分析\s*Progress note 0\s*执行了命令\s*Progress note 1\s*执行了命令/);
		await expect(view.locator(".tool-card")).toHaveCount(0);
		for (const head of await heads.all()) await head.click();
		await expect(view).toContainText(/Visible thought 0[\s\S]*Progress note 0[\s\S]*echo step-0-1[\s\S]*Visible thought 1[\s\S]*Progress note 1[\s\S]*echo step-1-1/, { useInnerText: true });
		await expect(view.locator(".tool-card")).toHaveCount(4);
		const tool = view.locator(".tool-card").last();
		if (pass === 1) await expect(view.locator(".tool-card button[aria-expanded=true]")).toHaveCount(0);
		await tool.locator("button[aria-expanded]").first().click();
		await expect(tool).toContainText(/工具：bash\s*状态：完成\s*命令：echo step-1-1\s*结果：\s*Result call-1-1/);
		await expect(view.getByText("Final conclusion", { exact: true })).toHaveCount(1);
		if (pass === 0) {
			const sibling = view.locator(".tool-card").first().locator("button[aria-expanded]").first();
			await sibling.click();
			await heads.last().click();
			await expect(sibling).toHaveAttribute("aria-expanded", "true");
			await expect(summary).toHaveAttribute("aria-expanded", "true");
			await heads.last().click();
			await expect(view.locator(".tool-card").last().locator("button[aria-expanded]").first()).toHaveAttribute("aria-expanded", "false");
			await expect(sibling).toHaveAttribute("aria-expanded", "true");
		}
		await summary.click();
		await expect(heads).toHaveCount(0);
		await expect(view).not.toContainText("Progress note");
	}
});

test.describe("tool-only history", () => {
	test.use({ seedSessionFiles: history(false, false) });
	test("does not invent prose or a reasoning group", async ({ window: w }) => {
		const view = await openHistory(w);
		const rail = w.locator("input.turn-scrollbar");
		await expect(rail).toBeHidden();
		await view.locator(".execution-summary-toggle").click();
		const head = view.locator("[data-process-group-head]");
		await expect(head).toHaveCount(1);
		await head.click();
		await expect(view.locator(".tool-card")).toHaveCount(4);
		await expect(view).not.toContainText(/已完成分析|Progress note/);
	});
});

test("only the bound rail paints a thumb and drives the session viewport", async ({ window: w }) => {
	const view = await openHistory(w);
	const rail = w.locator("input.turn-scrollbar:visible");
	await expect(rail).toHaveCount(1);
	const read = () => view.evaluate((el) => el.scrollTop);
	const top = await read();
	expect(top).toBeGreaterThan(220);
	const checkTrack = async () => {
		expect(await view.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe("none");
		expect(
			await rail.evaluate((el) => {
				const { left, right, top, height } = el.getBoundingClientRect();
				return [0.1, 0.5, 0.9].flatMap((ratio) =>
					Array.from({ length: Math.min(innerWidth, Math.ceil(right)) - Math.ceil(left) }, (_, i) => {
						const x = Math.ceil(left) + i;
						const target = document.elementFromPoint(x, top + height * ratio);
						return target === el ? [] : [{ ratio, x, right, viewport: innerWidth, target: target?.tagName, className: target?.className }];
					}).flat(),
				);
			}),
		).toEqual([]);
	};
	await checkTrack();
	const box = await rail.boundingBox();
	if (!box) throw new Error("Missing rail");
	await rail.hover();
	await checkTrack();
	// Measuring or prepending rows above the viewport changes scrollTop even
	// when the reader stays put. Track a painted row across the wheel event.
	const landmark = await view.evaluate((el) => {
		const rect = el.getBoundingClientRect();
		const row = Array.from(el.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((node) => {
			const y = node.getBoundingClientRect().top - rect.top;
			return y >= 0 && y < rect.height / 2;
		});
		if (!row) throw new Error("Missing visible reading anchor");
		return { id: row.dataset.timelineRowId, y: row.getBoundingClientRect().top - rect.top };
	});
	await w.mouse.wheel(0, -200);
	await expect
		.poll(() =>
			view.evaluate((el, anchor) => {
				const row = Array.from(el.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((node) => node.dataset.timelineRowId === anchor.id);
				return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.y : 0;
			}, landmark),
		)
		.toBeGreaterThan(80);
	const afterWheel = await read();
	const ratio = await rail.evaluate((el: HTMLInputElement) => el.valueAsNumber / Number(el.max));
	const x = box.x + box.width / 2;
	await w.mouse.move(x, box.y + box.height * (0.065 + ratio * 0.87));
	await w.mouse.down();
	await w.mouse.move(x, box.y + box.height * 0.25, { steps: 12 });
	await w.mouse.up();
	await expect.poll(read).toBeLessThan(afterWheel - 100);
	const afterDrag = await read();
	await rail.focus();
	await w.keyboard.press("PageDown");
	await expect.poll(read).toBeGreaterThan(afterDrag + 100);
	await w.keyboard.press("End");
	await expect.poll(() => view.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(1);
	await expect(view.getByText("Final conclusion", { exact: true })).toBeInViewport();
});
