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
	const LONG_ANSWER = Array.from({ length: 160 }, (_, index) => "Long context sentence " + index + ".").join(" ");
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
				message: { role: "user", content: [{ type: "text", text: "question-" + i }] },
			},
			{
				type: "message",
				id: "answer-" + i,
				parentId: "user-" + i,
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
				message: { role: "assistant", content: [{ type: "text", text: i === 17 ? LONG_ANSWER + " " + NEEDLE + " final matched line." : "answer-" + i + "\n" + "context line\n".repeat(6) }], stopReason: "stop" },
			},
		);
	test.use({ e2eWindowMode: "hidden", seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	test("selecting the hit opens the session on the matched row", async ({ window }) => {
		test.setTimeout(180_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		// 等真实 sidecar 就绪：未就绪时 IPC 返回 null，渲染层只做标题过滤。
		await expect
			.poll(
				async () =>
					window.evaluate(async (needle) => {
						const result = await window.piDesktop!.sessions.searchContent(needle);
						return result?.sessions.flatMap((session) => session.matches.map((match) => match.messageId)) ?? [];
					}, NEEDLE),
				{ timeout: 90_000, intervals: [1000, 2000, 3000] },
			)
			.toEqual(["answer-17"]);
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
		// 侧栏信息条现在每条命中都是可点按钮（#610：点开即定位到首个命中消息）。
		// 这里只锁「它仍在（信息可见）」与「确有可点命中」，不锁死具体条数。
		await expect(window.locator(".session-content-search-results")).toHaveCount(1);
		await expect(window.locator(".session-content-search-results button").first()).toBeVisible();
		await option.click();
		const timeline = window.locator(".message-timeline");
		const row = timeline.locator('[data-final-answer$="-history-answer-17"]', { hasText: NEEDLE });
		await expect(row).toBeAttached({ timeout: 30_000 });
		await expect
			.poll(() =>
				row.evaluate((el) => {
					const viewport = el.closest(".message-timeline");
					return viewport !== null && el.getBoundingClientRect().height > viewport.clientHeight;
				}),
			)
			.toBe(true);

		const measureMatchOffset = () =>
			row.evaluate((element, needle) => {
				const timeline = element.closest(".message-timeline");
				if (!timeline) return null;
				const view = timeline.getBoundingClientRect();
				const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
				while (walker.nextNode()) {
					const node = walker.currentNode;
					const start = node.textContent?.indexOf(needle) ?? -1;
					if (start < 0) continue;
					const range = document.createRange();
					range.setStart(node, start);
					range.setEnd(node, start + needle.length);
					const rect = range.getBoundingClientRect();
					return rect.height > 0 && rect.top >= view.top - 1 && rect.bottom <= view.bottom + 1 ? rect.top - view.top : null;
				}
				return null;
			}, NEEDLE);
		await expect.poll(measureMatchOffset, { timeout: 15_000 }).not.toBeNull();
		await window.waitForTimeout(500);
		const firstOffset = await measureMatchOffset();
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
		await expect.poll(measureMatchOffset, { timeout: 15000 }).not.toBeNull();
		await window.waitForTimeout(500);
		const secondOffset = await measureMatchOffset();
		console.log("[answer-17]", { firstOffset, secondOffset });
		expect(firstOffset, "目标行必须可定位").not.toBeNull();
		expect(Math.abs((secondOffset ?? Infinity) - (firstOffset ?? 0)), `重复点击后落位漂移：${firstOffset} -> ${secondOffset}`).toBeLessThanOrEqual(2);

		// 滚轮滚到顶后 1.5s 内不得被拉回（视图自漂移的回归）。
		// 诚实边界（2026-12 实测）：把 `setPendingJump(undefined)` 注释掉，本断言**仍然绿**——
		// 因为滚轮不触发 jump effect 重跑，所以它并不是「残留跳转状态」的判据；
		// 残留状态的可证伪场景（切走会话再回来 / 收到新消息后仍被拉走）尚未覆盖，见 Notes。
		// 位置必须仍然在顶部。残留的 pendingJump 会在后续 effect 重跑时把视图再拉回
		// 命中处——用户看到的就是「我没动它，它自己跳了」。
		// 注：直接赋 scrollTop 会被滚动引擎的同步逻辑立刻覆盖，测的就不是用户行为。
		const box = await timeline.boundingBox();
		if (!box) throw new Error("timeline has no box");
		await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		for (let step = 0; step < 12; step++) {
			await window.mouse.wheel(0, -4000);
			await window.waitForTimeout(60);
		}
		const topBefore = await timeline.evaluate((node) => Math.round(node.scrollTop));
		await window.waitForTimeout(1500);
		const restingTop = await timeline.evaluate((node) => Math.round(node.scrollTop));
		expect(topBefore, "前置条件：滚轮应能把视图带到顶部").toBeLessThanOrEqual(2);
		expect(restingTop, `跳转状态残留把视图迟到地拉了回来（${topBefore} -> ${restingTop}）`).toBeLessThanOrEqual(2);
	});
});
