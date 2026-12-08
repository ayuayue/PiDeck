import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
import { detectBackwardsJump } from "../src/shared/timelineOrderGate";

const ROUNDS = 1200;
const project = makeSeedProject("mega-session");
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "mega session", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
// 每轮正文约 34 KB：1200 轮约 40 MB，接近「大会话」而不是玩具种子。
const PARAGRAPH = "这是一段用于压测的正文，重复出现以便把会话文件撑到真实量级。".repeat(40);
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：请继续" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20 + 5)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: PARAGRAPH }], stopReason: "stop" } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("1200 轮大会话：打开与翻屏都在预算内，且顺序不乱", async ({ window }) => {
	test.setTimeout(420_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });

	// 打开计时：从点会话到时间线可见。
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^mega session/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();

	const openedAt = Date.now();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	const openMs = Date.now() - openedAt;
	process.stdout.write("[mega] 打开耗时 " + openMs + "ms\n");
	expect(openMs, "打开 1200 轮会话应在一分钟内完成，实际 " + openMs + "ms").toBeLessThan(60_000);
	await window.waitForTimeout(2000);

	// 顺序：一路向上翻，逐屏验序号严格递增。
	let lastSeen = Number.POSITIVE_INFINITY;
	const violations: string[] = [];
	let worstStep = 0;
	for (let step = 0; step < 40; step += 1) {
		const shot = await timeline.evaluate((node) => {
			const box = (node as HTMLElement).getBoundingClientRect();
			const rows: { top: number; value: number }[] = [];
			for (const row of node.querySelectorAll("[data-run-kind='message'], .turn-row, .user-turn")) {
				const r = row.getBoundingClientRect();
				if (r.bottom < box.top || r.top > box.bottom) continue;
				const m = (row.textContent ?? "").match(/第\s*(\d+)\s*问/);
				if (!m) continue;
				rows.push({ top: r.top, value: Number(m[1]) });
			}
			rows.sort((a, b) => a.top - b.top);
			return { values: rows.map((r) => r.value), top: (node as HTMLElement).scrollTop };
		});
		if (shot.values.length > 1) {
			for (let i = 1; i < shot.values.length; i += 1) {
				if (shot.values[i] <= shot.values[i - 1]) {
					violations.push("屏内不是递增：" + shot.values.join(","));
					break;
				}
			}
		}
		// 向上翻：屏内首项应当比上一屏更小。若这一屏的首项比上一屏的**末项**还大，
		// 说明画面往新处跳了（用户会看到「翻上却到了更后面」）。
		const first = shot.values[0];
		const back = detectBackwardsJump(lastSeen === Number.POSITIVE_INFINITY ? undefined : lastSeen, first);
		if (back) violations.push(back);
		if (first !== undefined) lastSeen = first;

		const atTop = await timeline.evaluate((node) => (node as HTMLElement).scrollTop <= 2);
		if (atTop) break;

		const stepAt = Date.now();
		await timeline.evaluate((node) => {
			const el = node as HTMLElement;
			el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 1.2);
		});
		await window.waitForTimeout(120);
		const stepMs = Date.now() - stepAt;
		worstStep = Math.max(worstStep, stepMs);
	}

	process.stdout.write("[mega] 最慢一屏 " + worstStep + "ms，违规 " + violations.length + " 条，最后见到第 " + lastSeen + " 问\n");
	expect(violations, "顺序乱了：" + JSON.stringify(violations.slice(0, 3))).toHaveLength(0);
	expect(worstStep, "单次翻屏应在 3 秒内，最慢 " + worstStep + "ms").toBeLessThan(3000);
});
