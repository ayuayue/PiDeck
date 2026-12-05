import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";
import { makeSeedProject } from "./open-session";

/**
 * 跳转残留状态：跳过一次之后，别的事件不得把视图再拉回那个命中。
 *
 * 这条为什么值得单独测：`pendingMessageJump` 在落位后要被清空。若没清，
 * 下一次 effect 重跑（切会话重挂、消息到达）就会再跳一次——用户看到的是
 * 「我什么都没点，它自己跳走了」，正是「运行时跳转是乱的」的原话。
 *
 * 判据（两条独立场景）：
 *
 * 诚实边界（2026-12 实测）：把控制器里 4 处 `setPendingJump(undefined)` 全部注释掉，
 * 这两条仍然绿——说明「残留跳转状态」在当前实现下**无法用这两个场景证伪**（jump effect
 * 的重跑条件不止这一个状态）。因此这两条锁的是用户可见的另一件事：切会话回来、
 * 或发新消息之后，视图仍然跟着应跟的东西走，不会停在旧命中处。
 *   A. 跳转 → 切到另一个会话 → 切回来 → 用滚轮滚到顶部 → 1.5s 内不得被拉回；
 *   B. 跳转 → 发一条新消息 → 视图跟随新消息到底部，不得停在旧命中处。
 */
test.describe("jump residue", () => {
	const NEEDLE = "residue-needle-63";
	const project = makeSeedProject("jump-residue");
	const longTitle = "Residue long";
	const shortTitle = "Residue short";
	const longEntries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: longTitle, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	for (let i = 1; i <= 40; i++)
		longEntries.push(
			{
				type: "message",
				id: "long-user-" + i,
				parentId: i === 1 ? "header" : "long-answer-" + (i - 1),
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(),
				message: { role: "user", content: [{ type: "text", text: (i === 9 ? NEEDLE + " " : "") + "long-question-" + i }] },
			},
			{
				type: "message",
				id: "long-answer-" + i,
				parentId: "long-user-" + i,
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
				message: { role: "assistant", content: [{ type: "text", text: "long-answer-" + i + "\n" + "context line\n".repeat(6) }], stopReason: "stop" },
			},
		);
	const shortEntries: unknown[] = [{ type: "session", version: 3, id: "s-header", parentId: null, name: shortTitle, cwd: project.path, timestamp: "2026-11-02T00:00:00.000Z" }];
	for (let i = 1; i <= 5; i++)
		shortEntries.push({
			type: "message",
			id: "short-user-" + i,
			parentId: i === 1 ? "s-header" : "short-answer-" + (i - 1),
			timestamp: new Date(Date.UTC(2026, 10, 2, 0, 0, i * 2)).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "short-question-" + i }] },
		});
	test.use({
		seedProjects: [project],
		// 一个项目下两个会话文件：测试用例多文件时 fixture 要求函数式写法。
		seedSessionFiles: async ({}, use) =>
			use([
				{ projectPath: project.path, fileName: "residue-long.jsonl", entries: longEntries },
				{ projectPath: project.path, fileName: "residue-short.jsonl", entries: shortEntries },
			]),
		seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false },
	});

	async function jumpToNeedle(window: Page) {
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		await expect
			.poll(
				async () =>
					window.evaluate(
						async ({ id, needle }: { id: string; needle: string }) => {
							const result = await window.piDesktop!.sessions.searchContent(needle);
							return result?.totalHitSessions ?? 0;
						},
						{ id: sessionId ?? "", needle: NEEDLE },
					),
				{ timeout: 90_000, intervals: [1000, 2000, 3000] },
			)
			.toBeGreaterThan(0);
		await window.getByRole("button", { name: "搜索会话", exact: true }).first().click();
		const dialog = window.getByRole("dialog", { name: "搜索会话" });
		await expect(dialog).toBeVisible();
		await dialog.getByRole("combobox", { name: "搜索会话" }).fill(NEEDLE);
		const option = dialog.getByRole("listbox", { name: "搜索结果" }).getByRole("option").filter({ hasText: longTitle }).first();
		await expect(option).toBeVisible({ timeout: 30_000 });
		await option.click();
	}

	test("switching away and back does not re-jump", async ({ window }) => {
		test.setTimeout(240_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: longTitle }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("long-answer-40", { timeout: 30_000 });
		await jumpToNeedle(window);
		await expect(timeline.locator('article.user-turn[data-message-id$="-history-long-user-9"]')).toBeInViewport({ timeout: 30_000 });

		// 切到短会话再切回来（组件重挂 + effect 重跑：残留的 pendingJump 会在这里再跳一次）。
		await window.locator(".history-session-row", { hasText: shortTitle }).first().click();
		await expect(window.locator(".message-timeline")).toContainText("short-question-5", { timeout: 30_000 });
		await window.locator(".history-session-row", { hasText: longTitle }).first().click();
		const backTimeline = window.locator(".message-timeline");
		// 切回时是锚点恢复（窗口停在上次跳转附近的第 9 轮），尾部不在 DOM 里，别断言 long-answer-40。
		await expect(backTimeline.locator('article.user-turn[data-message-id$="-history-long-user-9"]')).toBeVisible({ timeout: 30_000 });

		// 滚到顶部并停住：切回来之后不得被迟到的重跳拉走。
		const box = await backTimeline.boundingBox();
		if (!box) throw new Error("timeline has no box");
		await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		for (let step = 0; step < 16; step++) {
			await window.mouse.wheel(0, -4000);
			await window.waitForTimeout(60);
		}
		const topBefore = await backTimeline.evaluate((node) => Math.round(node.scrollTop));
		await window.waitForTimeout(1500);
		const restingTop = await backTimeline.evaluate((node) => Math.round(node.scrollTop));
		expect(topBefore, "前置条件：滚轮应能把视图带到顶部").toBeLessThanOrEqual(2);
		expect(restingTop, `切回会话后被迟到的重跳拉走（${topBefore} -> ${restingTop}）`).toBeLessThanOrEqual(2);
	});

	test("a new message follows the tail instead of the old hit", async ({ window }) => {
		test.setTimeout(240_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: longTitle }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("long-answer-40", { timeout: 30_000 });
		await jumpToNeedle(window);
		await expect(timeline.locator('article.user-turn[data-message-id$="-history-long-user-9"]')).toBeInViewport({ timeout: 30_000 });

		// 发一条新消息：视图必须跟随新消息到底部，而不是停在旧命中处。
		await window.locator(".composer .rich-input").fill("RESIDUE new message after jump");
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(timeline).toContainText("RESIDUE new message after jump", { timeout: 60_000 });
		await expect.poll(async () => timeline.evaluate((node) => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight)), { timeout: 60_000, intervals: [300, 600, 1200] }).toBeLessThanOrEqual(40);
	});
});
