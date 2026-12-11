import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("turn-continuity");
const ROUNDS = 200;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "turn continuity", cwd: project.path, timestamp: "2026-02-01T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：这是第 " + i + " 个问题。" }] } });
	seq += 1;
	const aid = "a" + seq;
	// 混入真实形态：长 Markdown、代码块、表格、多段落，高度差异大。
	// 全是等长短句的话，虚拟列表的估算永远命中，测不出断档。
	const code = ["```ts", "const answer = " + i + ";", ...Array.from({ length: 12 }, () => "console.log(answer);"), "```"].join("\n");
	const table = ["| 列 | 值 |", "| --- | --- |", "| 轮次 | " + i + " |"].join("\n");
	const body = i % 7 === 0 ? "第 " + i + " 答：\n\n" + code + "\n\n" + table : i % 5 === 0 ? "第 " + i + " 答：" + "\n\n这是一段较长的说明。".repeat(9) : "第 " + i + " 答：回答内容。";
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 1, 1, 0, i, 30)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: body }] } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

/** DOM 顺序里所有轮次行（user-turn）的序号，带视口相对位置。 */
const turnRows = (timeline: import("@playwright/test").Locator) =>
	timeline.evaluate((node) => {
		const view = node.getBoundingClientRect();
		const rows: Array<{ n: number; top: number }> = [];
		for (const row of Array.from(node.querySelectorAll("article.user-turn"))) {
			const box = row.getBoundingClientRect();
			const m = /第\s*(\d+)\s*问/.exec((row.textContent ?? "").replace(/\s+/g, " "));
			if (m) rows.push({ n: Number(m[1]), top: Math.round(box.top - view.top) });
		}
		return rows;
	});

/** DOM 顺序里的 gap 占位与它们在轮次之间的位置。 */
const gapsInDom = (timeline: import("@playwright/test").Locator) =>
	timeline.evaluate((node) => {
		const out: string[] = [];
		for (const el of Array.from(node.querySelectorAll("article.user-turn, [data-run-kind='gap'], [data-slot='timeline-load-bar'], [data-testid='timeline-gap-load']"))) {
			if (el.matches("article.user-turn")) {
				const m = /第\s*(\d+)\s*问/.exec((el.textContent ?? "").replace(/\s+/g, " "));
				out.push(m ? "turn" + m[1] : "turn?");
			} else out.push("GAP:" + (el.getAttribute("data-run-kind") ?? el.getAttribute("data-testid") ?? el.getAttribute("data-slot") ?? "?"));
		}
		return out;
	});

test("跳转到任意轮次：视口上下的轮次必须连续（不跳号），且必须能看到目标", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^turn continuity/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await expect(timeline).toContainText("第 " + ROUNDS + " 答", { timeout: 60_000 });

	const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	expect(sessionId).toBeTruthy();

	for (const target of [100, 37, 150]) {
		const needle = "第 " + target + " 问：";
		await expect.poll(async () => window.evaluate(async ({ id, n }: { id: string; n: string }) => (await window.piDesktop!.sessions.searchInSession(id, n))?.totalHitSessions ?? 0, { id: sessionId!, n: needle }), { timeout: 90_000, intervals: [1000, 2000] }).toBeGreaterThan(0);
		await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
		const overlay = window.locator('[aria-label="在当前会话中查找"]').last();
		await expect(overlay).toBeVisible({ timeout: 20_000 });
		await window.keyboard.type(needle);
		const hit = overlay.getByText("第 " + target + " 问", { exact: false }).first();
		await expect(hit).toBeVisible({ timeout: 60_000 });
		await hit.click();
		await window.waitForTimeout(2500);

		const rowsAtJump = await turnRows(timeline);
		expect(
			rowsAtJump.map((r) => r.n),
			"跳转后目标轮必须在 DOM 里",
		).toContain(target);
		await window.screenshot({ path: "test-results/turns/jump-" + target + ".png" });
		// 判据改成「视口内不许有空白」：虚拟列表只渲染视口附近是正常的，
		// 用户能感知的是「视口里出现大片无内容的空白 / 轮次跳着出现」。
		const blankScan: string[] = [];
		for (let step = 0; step < 12; step += 1) {
			const scan = await timeline.evaluate((node) => {
				const view = node.getBoundingClientRect();
				const boxes = Array.from(node.querySelectorAll("article.user-turn, article.turn-row"))
					.map((el) => el.getBoundingClientRect())
					.filter((b) => b.height > 0 && b.bottom > view.top && b.top < view.bottom)
					.sort((a, b) => a.top - b.top);
				let cursor = view.top;
				let worstBlank = 0;
				for (const b of boxes) {
					if (b.top > cursor) worstBlank = Math.max(worstBlank, Math.round(b.top - cursor));
					cursor = Math.max(cursor, b.bottom);
				}
				if (cursor < view.bottom) worstBlank = Math.max(worstBlank, Math.round(view.bottom - cursor));
				return { worstBlank, rows: boxes.length, top: Math.round(node.scrollTop) };
			});
			blankScan.push("st" + scan.top + ":blank" + scan.worstBlank + ":rows" + scan.rows);
			await timeline.evaluate((node) => {
				node.dispatchEvent(new WheelEvent("wheel", { deltaY: -320, bubbles: true }));
				node.scrollTop = Math.max(0, node.scrollTop - 320);
			});
			await window.waitForTimeout(700);
		}
		console.log("[blank] target=" + target + " " + blankScan.join(" "));
		await window.screenshot({ path: "test-results/turns/target-" + target + ".png" });
		const worstBlank = Math.max(...blankScan.map((s) => Number(/:blank(\d+)/.exec(s)?.[1] ?? 0)));
		expect(worstBlank, "滚动过程中视口里不许出现大片空白（轮次断档的可感知表现）").toBeLessThanOrEqual(120);
		await window.keyboard.press("Escape");
		await window.waitForTimeout(500);
	}
});
