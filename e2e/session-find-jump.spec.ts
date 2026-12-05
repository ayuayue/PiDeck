import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 会话内查找 → 跳到命中 → 落位（真实 sidecar 的 search-session 链路）。
 *
 * 与侧栏搜索不同，这里命中来自单文件检索（`sessions.searchInSession`），
 * 点击后由 SessionFindOverlay 调 sessionTimeline.jumpToMessage(messageId)。
 * 这条链此前只有 Go 协议层判据，界面层没人验证过。
 *
 * 判据：命中列表出现后可点、点击后目标行落在视口里；再用「下一条命中」按钮
 * 走到另一条命中，视图必须真的移动（不是只换高亮）。
 */
test.describe("in-session find jumps to hits", () => {
	const NEEDLE = "local-needle-77";
	const project = makeSeedProject("session-find");
	const title = "Session find";
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	for (let i = 1; i <= 40; i++)
		entries.push(
			{
				type: "message",
				id: "user-" + i,
				parentId: i === 1 ? "header" : "answer-" + (i - 1),
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(),
				message: { role: "user", content: [{ type: "text", text: (i === 5 || i === 31 ? NEEDLE + " " : "") + "question-" + i }] },
			},
			{
				type: "message",
				id: "answer-" + i,
				parentId: "user-" + i,
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
				message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "context line\n".repeat(5) }], stopReason: "stop" },
			},
		);
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	test("clicking a finder hit lands on that row and next moves the viewport", async ({ window }) => {
		test.setTimeout(180_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: title }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("answer-40", { timeout: 30_000 });
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		expect(sessionId).toBeTruthy();
		// 等真实 sidecar 就绪（会话内查找未就绪时浮层提示「暂时读不到会话内容」）。
		await expect
			.poll(
				async () =>
					window.evaluate(
						async ({ id, needle }) => {
							const result = await window.piDesktop!.sessions.searchInSession(id!, needle);
							return result?.totalHitSessions ?? 0;
						},
						{ id: sessionId, needle: NEEDLE },
					),
				{ timeout: 90_000, intervals: [1000, 2000, 3000] },
			)
			.toBeGreaterThan(0);

		await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
		const overlay = window.locator('[aria-label="在当前会话中查找"]').last();
		await expect(overlay).toBeVisible({ timeout: 20_000 });
		await window.keyboard.type(NEEDLE);
		const hits = window.locator("[data-find-index]");
		await expect(hits.first()).toBeVisible({ timeout: 30_000 });
		const hitCount = await hits.count();
		expect(hitCount, "两个命中都应列出").toBeGreaterThanOrEqual(2);

		// 点第二条命中（第 31 轮），目标行必须在视口里。
		await hits.nth(hitCount - 1).click();
		const row31 = timeline.locator('article.user-turn[data-message-id$="-history-user-31"]');
		await expect(row31).toBeInViewport({ timeout: 30_000 });
		const before = await timeline.evaluate((node) => node.scrollTop);

		// 「下一条命中」必须真的移动视图（不是只换高亮）。
		await window.getByRole("button", { name: "下一条命中", exact: true }).first().click();
		await expect.poll(async () => timeline.evaluate((node) => node.scrollTop), { timeout: 30_000 }).not.toBe(before);
		await expect(timeline.locator('article.user-turn[data-message-id$="-history-user-5"]')).toBeInViewport({ timeout: 30_000 });
	});
});
