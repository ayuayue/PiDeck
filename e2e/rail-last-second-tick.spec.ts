import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 定位条最后两根刻度必须各自落到它命名的那一轮。
 *
 * 为什么单独一条：用户反馈「倒数第二个刻度，时间线混乱」。定位条是累积视图
 * （每根刻度 = 一次提问），时间线是逐项列表；两者必须一对一，否则点倒数第二根
 * 会落到最新那轮或落到空处。
 *
 * 场景刻意做成最难的：40 轮，其中第 33–36 轮文本完全相同、时间相邻——这时候
 * 「按时间戳配」「按标题配」都容易错配到相邻那轮。
 *
 * 判据用几何数字：点击后，该刻度 label 命名的那一轮必须落在「视口顶 ~ 视口底」之间。
 */
const project = makeSeedProject("rail-last-second");
const ROUNDS = 40;
const SAME_TEXT = "总结一下，之前为什么一轮任务，花费时间这么长。";

const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "rail last second", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
for (let i = 1; i <= ROUNDS; i += 1) {
	const duplicated = i >= 33 && i <= 36;
	const text = duplicated ? SAME_TEXT : "第 " + i + " 问：说明一下当前进展";
	entries.push({
		type: "message",
		id: "user-" + i,
		parentId: i === 1 ? "header" : "answer-" + (i - 1),
		timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 30)).toISOString(),
		message: { role: "user", content: [{ type: "text", text }] },
	});
	entries.push({
		type: "message",
		id: "answer-" + i,
		parentId: "user-" + i,
		timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 30 + 10)).toISOString(),
		message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "line\n".repeat(8) }], stopReason: "stop" },
	});
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("the last two rail ticks each land on the turn they name", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^rail last second/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 30_000 }).toBeGreaterThan(3);
	await timeline.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await window.waitForTimeout(800);

	const count = await ticks.count();
	const problems: string[] = [];
	// 倒数第二根与最后一根都要验：这两根是「新消息刚到达」时最容易错位的位置。
	for (const offset of [2, 1]) {
		const index = count - offset;
		const label = (await ticks.nth(index).getAttribute("aria-label")) ?? "";
		const title = label
			.split(/\s+\d{2}\/\d{2}/)[0]
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 12);
		await ticks.nth(index).click();
		const result = await expect
			.poll(
				async () =>
					timeline.evaluate((node, needle) => {
						const rows = Array.from(node.querySelectorAll("article.user-turn"));
						const hit = rows.find((row) => (row.textContent ?? "").replace(/\s+/g, " ").includes(needle));
						if (!hit) return "missing-row:" + needle;
						const box = hit.getBoundingClientRect();
						const view = node.getBoundingClientRect();
						return box.top >= view.top - 8 && box.bottom <= view.bottom + 8 ? "ok" : "offset:" + Math.round(box.top - view.top);
					}, title),
				{ timeout: 20_000, intervals: [300, 600, 1200] },
			)
			.toBe("ok")
			.then(
				() => undefined,
				(error: unknown) => {
					problems.push("tick#" + index + " (" + title + "): " + String(error).slice(0, 200));
				},
			);
	}

	expect(problems, problems.join(" | ")).toEqual([]);
});
