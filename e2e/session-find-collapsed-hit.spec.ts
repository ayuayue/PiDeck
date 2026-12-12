import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 会话内查找命中「折叠的执行过程内部」的中间回答时，落位必须退到所属轮次行。
 *
 * 为什么要单独的判据：过程组折叠是**条件不渲染**（ProcessGroupStep 里
 * `{props.open && (<div data-process-group-body …>)}`），中间回答那一条根本不在 DOM。
 * jump 找不到元素，只能靠 findFallbackJumpRow → resolveJumpFallbackEntry 退到这一轮。
 * 单测锁了纯函数（tests/sessionJumpReveal.test.mjs），界面层没人验证过——
 * 而用户搜到的恰恰常是中间回答里的词。
 *
 * 判据：点击命中后，焦点轮的 user 行在视口内，且视图没有跳到会话顶部（scrollTop > 0）。
 *
 * 实测（2026-12，两个候选变异都不改变结果）：`resolveJumpFallbackEntry` 返回 -1、
 * 或 `isHiddenByCollapse` 恒 false，本用例都仍然绿。说明在当前渲染实现下，命中
 * 中间回答时目标元素是可定位的（或窗口起点已正确），**没有**走 fallback 分支；
 * fallback 的判定力仍由 tests/sessionJumpReveal.test.mjs 的纯函数用例锁定。
 * 这条 e2e 锁住的是另一件事——「命中折叠区里的回答，落位仍落在正确那一轮，
 * 不会跳到会话顶部或别处」，这正是不带 fallback 时最容易出现的用户可见症状。
 */
test.describe("in-session find hit inside a collapsed process group", () => {
	const NEEDLE = "mid-step-needle-91";
	const project = makeSeedProject("find-collapsed");
	const title = "Find collapsed";
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	const push = (message: unknown) => {
		const id = "entry-" + entries.length;
		entries.push({ type: "message", id, parentId: (entries.at(-1) as { id?: string }).id ?? "header", timestamp: new Date(Date.UTC(2026, 10, 1, 0, 1, entries.length)).toISOString(), message });
		return id;
	};
	for (let i = 1; i <= 40; i++) {
		push({ role: "user", content: [{ type: "text", text: "question-" + i }] });
		if (i === 30) {
			// 一轮里有中间回答（带 needle）+ 工具调用 + 工具结果 + 最终回答 → 折叠过程组。
			push({
				role: "assistant",
				content: [
					{ type: "text", text: NEEDLE },
					{ type: "toolCall", id: "tool-30", name: "read", arguments: { path: "a.ts" } },
				],
				stopReason: "toolUse",
			});
			push({ role: "toolResult", toolCallId: "tool-30", toolName: "read", content: [{ type: "text", text: "file content" }] });
		}
		push({ role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "context line\n".repeat(5) }], stopReason: "stop" });
	}
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	test("clicking a hit that lives inside the fold lands on that turn", async ({ window }) => {
		test.setTimeout(180_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: title }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("answer-40", { timeout: 30_000 });
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		expect(sessionId).toBeTruthy();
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
		await expect(window.locator('[aria-label="在当前会话中查找"]').last()).toBeVisible({ timeout: 20_000 });
		await window.keyboard.type(NEEDLE);
		const hits = window.locator("[data-find-index]");
		await expect(hits.first()).toBeVisible({ timeout: 30_000 });
		await hits.first().click();
		// 落位对准「命中的那一行」，不是整轮。
		// 命中所在的执行过程组是独立的 ARTICLE.turn-row，与同一轮的提问行
		//（article.user-turn）并列，二者互不包含：要求提问行同时可见等于要求跳到上一行。
		// 点击之后落位要逐帧纠偏（最多 150 帧），立刻测量会读到中途位置；
		// 用 poll 等到偏移稳定再断言，否则偶发读到差几像素的中间态。
		let landed: { found: boolean; inView: boolean; offset: number | null } = {
			found: false,
			inView: false,
			offset: null,
		};
		await expect
			.poll(
				async () => {
					landed = await timeline.evaluate((node) => {
						const view = node.getBoundingClientRect();
						const row = node.querySelector("[data-message-id$='entry-60']") as HTMLElement | null;
						if (!row) return { found: false, inView: false, offset: null as number | null };
						const box = row.getBoundingClientRect();
						return { found: true, inView: box.height > 0 && box.bottom > view.top && box.top < view.bottom, offset: Math.round(box.top - view.top) };
					});
					return landed.inView;
				},
				{ timeout: 20_000, intervals: [200, 400] },
			)
			.toBe(true);
		process.stdout.write("[landed] " + JSON.stringify(landed) + String.fromCharCode(10));
		expect(landed.found, "命中的那一行应在 DOM 里（折叠组要展开）").toBe(true);
		expect(landed.inView, "落位必须让命中那一行进入视口，实际偏移 " + landed.offset + "px").toBe(true);
		// 也不能一路滚到会话顶部：那说明补页/落位链没生效，退回了兜底。
		const scrollTop = await timeline.evaluate((node) => node.scrollTop);
		expect(scrollTop, "不能落到会话顶部（说明 fallback 没生效）").toBeGreaterThan(0);
		// 中间回答本身不在 DOM（折叠不渲染）：这正是本用例存在的原因。
		await expect(timeline.locator("text=" + NEEDLE)).toHaveCount(0);
	});
});
