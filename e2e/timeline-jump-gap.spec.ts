import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 跳到很旧的轮之后，上下都要连续：相邻两轮的序号必须差 1，中间不能跳号。
 *
 * 现场（用户 2026-12-06）：跳到 12/05 13:45 那轮，下面直接接上 12/06 20:20 的提问，
 * 中间一百多轮没加载 —— 上下文根本不连续。
 *
 * 判据：跳转后、向上再加载一次、向下再加载一次，三个时刻的可见轮序号都必须**首尾相接**。
 */
const project = makeSeedProject("jump-gap");
const ROUNDS = 60;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "jump gap", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：继续" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20 + 5)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 轮回答\n" + "line\n".repeat(10) }], stopReason: "stop" } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

const readNumbers = (timeline: import("@playwright/test").Locator) =>
	timeline.locator("article.user-turn").evaluateAll((nodes) =>
		nodes
			.map((node) => {
				const match = /第\s*(\d+)\s*问/.exec((node.textContent ?? "").replace(/\s+/g, " "));
				return match ? Number(match[1]) : -1;
			})
			.filter((value) => value > 0),
	);

const assertContiguous = (numbers: number[], where: string) => {
	const sorted = [...numbers].sort((left, right) => left - right);
	for (let index = 1; index < sorted.length; index += 1) {
		expect(sorted[index] - sorted[index - 1], where + " 出现跳号：" + JSON.stringify(sorted)).toBe(1);
	}
};

// 已知缺陷（2026-12-06 实测，未修）：跳到第 31-33 轮后向上加载，拿到的是**最开头**的一页
// [2,3,4]，拼接后得到 [2,3,4,31,32,33]，跳号 4→31。原因定位到游标空间：
// 渲染层用「窗口首条消息的 message.id」当 beforeEntryId，而主进程的索引按 jsonl 行的
// entryId 对齐（sessionDisplayPaging.ts 的 resolveMessageBoundary）。两个空间对不上就退回
// 字节游标，而字节游标还停在首页那条链上。修法需要两侧统一 id 空间（或主进程直接按
// messageId 反查），不是渲染层能单独补的，所以先留成会红的判据。
test.fixme("after jumping to an old turn the visible turns stay contiguous both ways", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^jump gap/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(4);
	await ticks.nth(3).click();
	await window.waitForTimeout(2000);
	const afterJump = await readNumbers(timeline);
	expect(afterJump.length, "跳转后应渲染出若干轮，实际 " + JSON.stringify(afterJump)).toBeGreaterThan(1);
	assertContiguous(afterJump, "跳转后");

	// 向上：滚到顶触发加载更早。
	await timeline.evaluate((node) => {
		node.scrollTop = 0;
	});
	await window.waitForTimeout(2000);
	assertContiguous(await readNumbers(timeline), "向上加载后");

	// 向下：滚到底触发加载更新。
	await timeline.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await window.waitForTimeout(2000);
	assertContiguous(await readNumbers(timeline), "向下加载后");
});
