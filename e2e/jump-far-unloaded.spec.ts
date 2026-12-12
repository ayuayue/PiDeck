import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 用户报的第 2 个 bug：轮次很多的会话里，跳到**还没加载**的更早轮次跳不过去。
 *
 * 判据：200 轮会话 → 会话内查找命中「第 1 问」→ 点命中 → 第 1 问那行必须真的落在视口里，
 * 且不出现「继续向上翻 / 还在更早的历史里」这类无效指引。
 */
const project = makeSeedProject("far-find");
const ROUNDS = 200;
const NEEDLE = "第 1 问：这是第 1 个问题。";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "far find", cwd: project.path, timestamp: new Date(Date.UTC(2026, 0, 1)).toISOString() }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：这是第 " + i + " 个问题。" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i, 30)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 答：回答内容。" }] } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("200 轮会话：跳到没加载的第 1 问必须真的落位", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^far find/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await expect(timeline).toContainText("第 200 答", { timeout: 60_000 });
	const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	expect(sessionId).toBeTruthy();
	// sidecar 就绪：会话内查找未就绪时浮层提示「暂时读不到会话内容」。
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
	await hits.first().click();
	await window.waitForTimeout(6000);

	// 判据纠正：目标行在视口外时根本不会被虚拟列表挂载，locator 拿不到 box，
	// 拿 box 判「落位」会把「成功但目标行在视口下方」误判成失败。
	// 真正要证的是：跳完之后，视口里出现了第 1 问那一轮。
	const visible = await timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const found: number[] = [];
		for (const row of Array.from(node.querySelectorAll("article.user-turn"))) {
			const box = row.getBoundingClientRect();
			if (box.height <= 0) continue;
			if (box.bottom <= view.top + 1 || box.top >= view.bottom - 1) continue;
			const match = /第\s*(\d+)\s*问/.exec((row.textContent ?? "").replace(/\s+/g, " "));
			if (match) found.push(Number(match[1]));
		}
		return found;
	});
	const hint = await window.getByText(/继续向上翻|还在更早的历史里/).count();
	console.log("[far-find] visible=", JSON.stringify(visible), "hint=", hint);
	expect(hint, "不该出现「继续向上翻」这种无效指引").toBe(0);
	expect(visible, "点命中的第 1 问后，视口里应看到第 1 问，实际 " + JSON.stringify(visible)).toContain(1);
});
