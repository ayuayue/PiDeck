import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("body-scroll");
const title = "Reading through mixed blocks";
const timestamp = "2026-11-01T00:00:00.000Z";
const question = Array.from({ length: 960 }, (_, i) => "Reading line " + i + " 文字与数字 0123456789").join("\n");
const answer = Array.from({ length: 120 }, (_, i) => ["## Reading " + i, "", "**Row** " + i, "", "| id | value |", "|---|---|", "| " + i + " | content |", "", "~~~js", "const row = " + i + ";", "~~~", ""].join("\n")).join("\n");
test.use({
	seedProjects: [project],
	seedSessionFiles: [
		{
			projectPath: project.path,
			entries: [
				{ type: "session", version: 3, id: "body", name: title, cwd: project.path, timestamp },
				{ type: "message", id: "q", parentId: "body", timestamp, message: { role: "user", content: [{ type: "text", text: question }] } },
				{ type: "message", id: "a", parentId: "q", timestamp, message: { role: "assistant", content: [{ type: "text", text: answer }], stopReason: "stop" } },
			],
		},
	],
	seedSettings: { standbyRuntimeEnabled: false },
});

test("阅读长正文不会把已排版的表格和代码换回占位或抢走滚动", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window.locator(".conversation", { hasText: title }).first().click();
	const timeline = window.locator(".message-timeline");
	const bubble = timeline.locator(".user-turn-text");
	const expand = timeline.locator(".user-turn-bubble button[aria-expanded]");
	// 先确认新会话已提交尾部，而不是滚动切换过程中临时的空视口。
	await expect(timeline.getByRole("heading", { name: "Reading 119", exact: true })).toBeAttached();
	await timeline.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expand.click();
	await expect(expand).toHaveAttribute("aria-expanded", "true");
	await expect.poll(() => bubble.evaluate((el) => el.clientHeight)).toBeGreaterThan(10000);
	expect(await bubble.textContent()).toBe(question);
	expect(
		await bubble.evaluate((el) => {
			const range = document.createRange();
			range.selectNodeContents(el);
			const selection = document.getSelection()!;
			selection.removeAllRanges();
			selection.addRange(range);
			const text = selection.toString();
			selection.removeAllRanges();
			return text;
		}),
	).toBe(question);
	const reply = timeline.locator(".assistant-text");
	await timeline.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await expect(reply.locator("table")).toHaveCount(120);
	await expect(reply.locator("pre")).toHaveCount(120);
	await timeline.hover();
	await window.mouse.wheel(0, -320);
	for (const body of [bubble, reply]) {
		await timeline.evaluate((el, first) => {
			el.scrollTop = first ? 0 : el.scrollHeight;
		}, body === bubble);
		const result = await body.evaluate(async (el) => {
			const view = el.closest(".message-timeline")!;
			const center = el.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop + el.clientHeight / 2;
			view.scrollTop = center;
			await new Promise(requestAnimationFrame);
			const height = view.scrollHeight;
			let error = 0;
			for (const dir of [1, -1, -1, 1]) {
				for (let i = 0; i < 12; i++) {
					const target = view.scrollTop + dir * 360;
					view.scrollTop = target;
					await new Promise(requestAnimationFrame);
					error = Math.max(error, Math.abs(view.scrollTop - target));
				}
			}
			return { error, drift: Math.abs(view.scrollHeight - height) };
		});
		expect(result.error).toBeLessThan(1);
		expect(result.drift).toBeLessThan(1);
	}
	await timeline.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expand.click();
	await timeline.evaluate((el) => {
		el.scrollTop = 0;
	});
	await expect(expand).toHaveAttribute("aria-expanded", "false");
	await expect.poll(() => bubble.evaluate((el) => el.clientHeight)).toBeLessThan(400);
});
