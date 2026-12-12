import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";

/**
 * 跳转到旧轮之后编辑那一轮：内容要换、旧文要消失、不能出现重复，视口还要留在这一轮。
 *
 * 为什么单独测：历史变更会改 JSONL 并从磁盘强制重载，时间线整段重建——原来的浏览钉、
 * 活动刻度、视口位置都可能指向已经被替换的消息。既有 e2e（session-history-mutation）
 * 只验证「编辑立即生效、无重复」，不验证**跳转之后**的落点。
 */
// 提问里带 LONG：mock-pi 会返回 120 行长回复（e2e/mock-pi.cjs 的长回复分支）。
// 这样三轮远超一屏——跳到第一轮后，视口里只可能有这一轮；若编辑把视口带走，判据才抓得住。
const FIRST = "跳转后编辑：第一问 LONG";
const SECOND = "跳转后编辑：第二问 LONG";
const THIRD = "跳转后编辑：第三问 LONG";

async function sendTurn(window: Page, text: string) {
	const composer = window.locator(".composer .rich-input");
	await composer.click();
	await window.keyboard.type(text);
	await window.keyboard.press("Enter");
	// 等 mock 把这一轮跑完：发送按钮回到「发送」状态即可再发下一条（不依赖具体回复文本，
	// LONG 分支与普通分支的文案不同）。
	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", { timeout: 60_000 });
}

const turnTicks = (window: Page) => window.locator('.outline-hover [data-slot="preview-rail-item"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? "").filter((title) => !title.includes("会话定位") && !/还有\s*\d+\s*条更早/.test(title)));

test("editing the turned-to turn keeps the edit visible in place", async ({ window }) => {
	test.setTimeout(240_000);
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	const timeline = window.locator(".message-timeline");
	await sendTurn(window, FIRST);
	await sendTurn(window, SECOND);
	await sendTurn(window, THIRD);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => (await turnTicks(window)).length, { timeout: 20_000 }).toBe(3);
	const ticksBefore = await turnTicks(window);

	// 跳到第一轮（第一根轮刻度），等收敛。
	// 刻度项本身没有可见文本（tick 是 aria-hidden 的线），只能按位置取：第 0 根是入口项，第 1 根是第一轮。
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBe(4);
	await ticks.nth(1).click();
	await expect
		.poll(
			async () => {
				const first = await timeline.evaluate((node) => Math.round(node.scrollTop));
				await window.waitForTimeout(250);
				const second = await timeline.evaluate((node) => Math.round(node.scrollTop));
				return first === second;
			},
			{ timeout: 20_000, intervals: [300, 500] },
		)
		.toBe(true);

	// 编辑该轮的回复而不是提问：user-turn 的操作按钮是 hover 才显形（opacity-0 + group-hover），
	// 在 headless 下点不稳；.turn-row 的「编辑」按钮是既有 e2e（session-history-mutation）验证过可点的。
	// LONG 长回复三轮都一样，没法按文本定位——跳到第一轮后按位置取第一行。
	const targetTurn = timeline.locator(".turn-row").first();
	await expect(targetTurn).toBeVisible({ timeout: 10_000 });
	await targetTurn.getByTitle("编辑", { exact: true }).click();
	const editArea = timeline.locator("textarea").first();
	await expect(editArea).toBeVisible({ timeout: 10_000 });
	// 替换文本也保持与原来相当的高度：这样「高度骤降把三轮挤进一屏」不会掩盖视口问题。
	const replacement = "跳转后编辑：第一问的回复（已改）\n" + Array.from({ length: 120 }, (_, i) => `改后第 ${i + 1} 行：维持高度的替换文本。`).join("\n");
	await editArea.fill(replacement);
	await timeline.getByRole("button", { name: "保存" }).click();
	const dialog = window.getByRole("alertdialog");
	if (await dialog.count()) await dialog.getByRole("button", { name: "停止", exact: true }).click();

	await expect(timeline).toContainText(replacement, { timeout: 45_000 });
	// 旧**回复**要消失；提问（FIRST）当然还在，不能拿它当「旧文本」。
	// 旧**回复**要消失：LONG 回复三轮同文，用「含长回答示例文本的轮行数」从 3 变 2 来判。
	await expect.poll(async () => timeline.locator(".turn-row").filter({ hasText: "长回答示例文本" }).count(), { timeout: 30_000 }).toBe(2);
	// 无重复：新文本在时间线纯文本里只出现一次。
	expect(await timeline.evaluate((node, text) => node.innerText.split(text).length - 1, replacement), "编辑后不得出现重复").toBe(1);
	// 编辑不改轮数（莫比乌斯：每一轮的贡献不变，增量为 0）。
	expect(await turnTicks(window), "编辑不应改变轮刻度集合").toEqual(ticksBefore.map((title) => (title.includes(FIRST) ? title : title)));
	// 编辑后的内容必须仍在视口内（不是被重载带回底部、也不是停在一片空白）。
	// 注意不能拿 user-turn 判：改的是**回复**，新文本不在 user-turn 里（第一次写成那样，假红）。
	expect(
		await timeline.evaluate((node, text) => {
			const view = node.getBoundingClientRect();
			const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				if (!(walker.currentNode.textContent ?? "").includes(text)) continue;
				const box = walker.currentNode.parentElement?.getBoundingClientRect();
				if (box && box.height > 0 && box.bottom > view.top && box.top < view.bottom) return true;
			}
			return false;
		}, replacement),
		"编辑后视口应仍能看到改后的内容",
	).toBe(true);
});

test("deleting the turned-to turn removes exactly one rail tick and leaves no blank viewport", async ({ window }) => {
	test.setTimeout(240_000);
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	const timeline = window.locator(".message-timeline");
	await sendTurn(window, "删除测试：第一问");
	await sendTurn(window, "删除测试：第二问");
	await sendTurn(window, "删除测试：第三问");

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => (await turnTicks(window)).length, { timeout: 20_000 }).toBe(3);
	const before = await turnTicks(window);
	// 跳到第一轮，再把视口放到第一/二轮之间，随后删除第二轮。
	await ticks.nth(1).click();
	await window.waitForTimeout(1200);

	const doomed = timeline.locator(".user-turn").filter({ hasText: "删除测试：第二问" }).first();
	await expect(doomed).toBeVisible({ timeout: 10_000 });
	await doomed.hover();
	await doomed.locator(".user-turn-actions").getByTitle("删除", { exact: true }).click({ force: true });
	// 删除会先停 Agent：确认框可能晚一拍才出现，必须等它而不是「有就点」。
	const dialog = window.getByRole("alertdialog");
	await expect(dialog).toBeVisible({ timeout: 10_000 });
	await dialog.getByRole("button", { name: "停止", exact: true }).click();
	// 删除的是 user 条目；assistant 消息是独立条目，会作为孤立内容留在时间线（这是产品语义，
	// 不是缺陷——第一版判据拿「时间线不含该文本」断言，等于把产品语义当 bug）。要判的是：
	// ① 该轮的用户提问气泡消失；② 轮刻度恰好 -1；③ 视口不空白。
	await expect(timeline.locator("article.user-turn").filter({ hasText: "删除测试：第二问" })).toHaveCount(0, { timeout: 45_000 });

	// 增量必须恰好是 -1（莫比乌斯：被删那一项的贡献消失，其余不变）。
	await expect.poll(async () => (await turnTicks(window)).length, { timeout: 20_000 }).toBe(2);
	const after = await turnTicks(window);
	expect(after, "只应少掉被删的那一根").toEqual(before.filter((title) => !title.includes("删除测试：第二问")));

	// 视口不能停在一片空白：仍要能读到某一轮的提问。
	expect(
		await timeline.evaluate((node) => {
			const view = node.getBoundingClientRect();
			return Array.from(node.querySelectorAll<HTMLElement>("article.user-turn")).some((element) => {
				const box = element.getBoundingClientRect();
				return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
			});
		}),
		"删除后视口不得停留在空白处",
	).toBe(true);
});
