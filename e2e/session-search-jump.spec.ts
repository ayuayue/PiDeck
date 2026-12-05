import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 侧栏正文搜索 → 跳转 → 落位（真实链路）。
 *
 * 为什么必须 e2e：这条链横跨三层——Go sidecar 产出 messageId、渲染层把命中挂到
 * pendingMessageJump、时间线按 entryId 解析并落位。任何一层口径漂移（索引收了
 * 已删除的消息、命中 id 空间不对、落位走错锚点）在各自的单测里都可能"正确"。
 *
 * 真实入口是命令面板（Ctrl+F）里那条带正文命中的会话项：正文片段参与匹配，
 * 选中时先挂 pendingMessageJump 再打开会话（sidebarSearchItems 的契约）。
 *
 * 前置：resources/session-index/bin/session-index.exe（npm run build:session-index）。
 * sidecar 后台预热，首次 IPC 可能返回 null（渲染层安静降级为标题过滤），
 * 所以先用 IPC 轮询到就绪，再走真实 UI。
 */
test.describe("command palette content hit jumps to the matched row", () => {
	const NEEDLE = "needle-42-unique";
	const project = makeSeedProject("search-jump");
	const title = "Search jump";
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	for (let i = 1; i <= 30; i++)
		entries.push(
			{
				type: "message",
				id: "user-" + i,
				parentId: i === 1 ? "header" : "answer-" + (i - 1),
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(),
				message: { role: "user", content: [{ type: "text", text: (i === 17 ? NEEDLE + " " : "") + "question-" + i }] },
			},
			{
				type: "message",
				id: "answer-" + i,
				parentId: "user-" + i,
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
				message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "context line\n".repeat(6) }], stopReason: "stop" },
			},
		);
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	test("selecting the hit opens the session on the matched row", async ({ window }) => {
		test.setTimeout(180_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		// 等真实 sidecar 就绪：未就绪时 IPC 返回 null，渲染层只做标题过滤。
		await expect
			.poll(
				async () =>
					window.evaluate(async (needle) => {
						const result = await window.piDesktop!.sessions.searchContent(needle);
						return result?.totalHitSessions ?? 0;
					}, NEEDLE),
				{ timeout: 90_000, intervals: [1000, 2000, 3000] },
			)
			.toBeGreaterThan(0);
		// 命中要映射到 SessionRecord 才会出现在面板里；先让会话进入 catalog。
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await expect(window.locator(".history-session-row", { hasText: title }).first()).toBeVisible({ timeout: 30_000 });

		await window.getByRole("button", { name: "搜索会话", exact: true }).first().click();
		const dialog = window.getByRole("dialog", { name: "搜索会话" });
		await expect(dialog).toBeVisible();
		await dialog.getByRole("combobox", { name: "搜索会话" }).fill(NEEDLE);
		const listbox = dialog.getByRole("listbox", { name: "搜索结果" });
		const option = listbox.getByRole("option").filter({ hasText: title }).first();
		await expect(option, "正文命中必须能在面板里选中（标题不含查询词）").toBeVisible({ timeout: 30_000 });
		// 信息条化：侧栏那块在面板遮罩下层，做成按钮就是死点击路径。这里锁住
		// 「它仍在（信息可见）但不含按钮」，避免有人把它改回可点。
		await expect(window.locator(".session-content-search-results")).toHaveCount(1);
		await expect(window.locator(".session-content-search-results button")).toHaveCount(0);
		await option.click();
		const timeline = window.locator(".message-timeline");
		const row = timeline.locator("article.user-turn", { hasText: NEEDLE });
		await expect(row).toBeInViewport({ timeout: 30_000 });
		// 同一命中重复点击必须落回同一位置（幂等）：跳转状态不能被"已经在这条消息上"
		// 短路成"什么都不做"，也不能漂一格。
		const offsetOf = () =>
			timeline.evaluate((node, needle) => {
				const view = node.getBoundingClientRect();
				const target = Array.from(node.querySelectorAll<HTMLElement>("article.user-turn")).find((item) => item.textContent?.includes(needle));
				return target ? target.getBoundingClientRect().top - view.top : null;
			}, NEEDLE);
		const firstOffset = await offsetOf();
		// 先把视口滚走：这样"目标已在视口就跳过"的实现会露馅（它不会把视图带回来）。
		await timeline.evaluate((node) => {
			node.scrollTop = 0;
		});
		await window.waitForTimeout(300);
		await window.getByRole("button", { name: "搜索会话", exact: true }).first().click();
		const again = window.getByRole("dialog", { name: "搜索会话" });
		await expect(again).toBeVisible();
		await again.getByRole("combobox", { name: "搜索会话" }).fill(NEEDLE);
		const againOption = again.getByRole("listbox", { name: "搜索结果" }).getByRole("option").filter({ hasText: title }).first();
		await expect(againOption).toBeVisible({ timeout: 30_000 });
		await againOption.click();
		await expect(row).toBeInViewport({ timeout: 30_000 });
		const secondOffset = await offsetOf();
		expect(firstOffset, "目标行必须可定位").not.toBeNull();
		expect(Math.abs((secondOffset ?? Infinity) - (firstOffset ?? 0)), `重复点击后落位漂移：${firstOffset} -> ${secondOffset}`).toBeLessThanOrEqual(2);
	});
});
