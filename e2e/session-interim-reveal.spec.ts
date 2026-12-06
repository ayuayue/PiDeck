import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 命中落在「执行过程」折叠层里时，会话内查找的跳转必须先把这一轮的过程层展开，再把命中带进视口。
 *
 * 为什么不用真实会话样本：本机样本里定位到的 .execution-interim 正文不在跨会话索引覆盖范围内
 * （10/8/6/5 字前缀查索引全是 0 命中，见任务书「轮 6」），构造不出可用输入。
 * 这里用种子会话自己写 JSONL：SessionScanner + 索引都会收录，命中链是完整的。
 *
 * 条目形状照抄真实 pi 会话：一条 assistant 消息的 content 里放 thinking / toolCall，
 * 这样 buildTurnDisplay 才会把它折叠进执行过程，而「最后一条 assistant 正文」常驻显示。
 */
const project = makeSeedProject("InterimReveal");

const message = (id: string, parentId: string, role: string, content: unknown[]) => ({
	type: "message",
	id,
	parentId,
	message: { role, content },
});
const textBlock = (text: string) => ({ type: "text", text });
const toolBlock = (id: string) => ({ type: "toolCall", id: `call-${id}`, name: "codemode", arguments: { code: "1" } });

const entries: unknown[] = [{ id: "session", type: "session" }];
const INTERIM = "中间回答：先确认基础事实再继续，这一段应该被折叠进执行过程里";
let parent = "session";
for (let round = 1; round <= 3; round += 1) {
	const userId = `u${round}`;
	const interimId = `i${round}`;
	const toolId = `t${round}`;
	const finalId = `a${round}`;
	entries.push(message(userId, parent, "user", [textBlock(`第 ${round} 问：请核对这一轮的上下文`)]));
	entries.push(message(interimId, userId, "assistant", [textBlock(`${INTERIM}（第 ${round} 轮）`)]));
	entries.push(message(toolId, interimId, "assistant", [toolBlock(`${round}`)]));
	entries.push(message(finalId, toolId, "assistant", [textBlock(`最终回答：第 ${round} 轮核对完成，这一段必须常驻显示。`)]));
	parent = finalId;
}

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) => use([{ projectPath: project.path, fileName: "interim.jsonl", entries }]),
});

test("find in session opens the process layer that hides the hit", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	if ((await window.locator(".conversation", { hasText: "第 1 问" }).count()) === 0) await projectRow.click();
	await window.locator(".conversation", { hasText: "第 1 问" }).first().click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 30_000 });

	const needle = INTERIM;
	// 前提：第 1 轮在会话顶部、过程层收起，命中文本此刻既不在视口也不在 DOM 的可见文本里。
	expect(await timeline.evaluate((node, text) => node.innerText.includes(text), needle), "前提：跳转前命中不可见").toBe(false);
	const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	// 一次 IPC 确认这条正文在索引里（种子会话会被 SessionScanner 收录），别用长 poll 试。
	await expect.poll(async () => window.evaluate(async ({ id, query }) => ((await window.piDesktop?.sessions.searchInSession(id ?? "", query))?.totalHitSessions ?? 0) > 0, { id: sessionId, query: needle }), { timeout: 60_000, intervals: [1000, 2000, 3000] }).toBe(true);

	await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
	const findInput = window.locator('[role="dialog"][aria-label="在当前会话中查找"] input').first();
	await expect(findInput).toBeVisible({ timeout: 20_000 });
	await findInput.fill(needle);
	const hit = window.locator("[data-find-index]").first();
	await expect(hit).toBeVisible({ timeout: 30_000 });
	await hit.click();

	// 跳转后：过程层必须被展开（.execution-interim 出现），且命中进入视口。
	const interims = timeline.locator(".execution-interim");
	const inViewport = async () =>
		timeline.evaluate((node, text) => {
			const view = node.getBoundingClientRect();
			const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				if (!(walker.currentNode.textContent ?? "").includes(text)) continue;
				const box = walker.currentNode.parentElement?.getBoundingClientRect();
				if (box && box.height > 0 && box.bottom > view.top && box.top < view.bottom) return true;
			}
			return false;
		}, needle);
	await expect.poll(inViewport, { timeout: 30_000, intervals: [200, 400, 800] }).toBe(true);
	expect(await interims.count(), "过程层必须被展开：命中所在的中间回答要挂出来").toBeGreaterThan(0);
});
