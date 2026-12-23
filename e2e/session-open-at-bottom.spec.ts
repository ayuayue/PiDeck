import type { ElectronApplication, Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";

/**
 * 打开会话必须停在实时尾部（回归）。
 *
 * 背景（v0.14.2 起）：时间线把**整个已加载历史**交给 VirtualRunList，不再按「贴底 3 轮」裁窗口。
 * 于是恢复完成那一帧会同时把布局从 solid（整表真实渲染）切成虚拟区：总高从实测值换成
 * 未挂载行的估值，底部跟着移动。钉底写在切换之前，下一帧必然“不在底部”——旧实现把它
 * 判成恢复失败，直接退出跟流并露出回底按钮，用户看到的就是「先到底、随即被上面推走、
 * 还得再点一次到底」。
 *
 * 这条用例锁住的是用户可见的结局，不是实现：打开后既要在底部，也要保持跟流。
 */
const TURN_COUNT = 15;
const turnLabel = (index: number) => `落位-${String(index).padStart(2, "0")}`;

async function constrainTimelineViewport(app: ElectronApplication) {
	await app.evaluate(({ BrowserWindow }) => {
		const target = BrowserWindow.getAllWindows()[0];
		if (!target) return;
		if (target.isMinimized()) target.restore();
		if (target.isMaximized()) target.unmaximize();
		target.setBounds({ width: 1000, height: 560 });
	});
}

async function openFreshSession(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const newSession = window.getByRole("button", { name: "新建会话", exact: true }).first();
	await expect(newSession).toBeVisible({ timeout: 15_000 });
	await newSession.click();
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	return composer;
}

/** 发一轮 LONG（120 行正文）：单轮高度远超虚拟化的 900px 估值，才能暴露总高换算法的问题。 */
async function sendLongTurn(window: Page, index: number) {
	const composer = window.locator(".composer .rich-input");
	await composer.click();
	await composer.fill(`LONG ${turnLabel(index)}`);
	await window.keyboard.press("Enter");
	await expect(window.locator(".message-timeline")).toContainText(turnLabel(index), { timeout: 20_000 });
	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", { timeout: 30_000 });
}

interface ViewportState {
	distanceFromBottom: number;
	scrollTop: number;
	scrollHeight: number;
	viewport: number;
}

function readViewport(window: Page): Promise<ViewportState> {
	return window.getByRole("region", { name: "Conversation" }).evaluate((timeline) => {
		const element = timeline as HTMLElement;
		return {
			scrollTop: Math.round(element.scrollTop),
			scrollHeight: Math.round(element.scrollHeight),
			viewport: Math.round(element.clientHeight),
			distanceFromBottom: Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
		};
	});
}

/**
 * 落位容差 70px 与既有虚拟化用例同口径：虚拟区按估值撑高，实测回填后允许小幅收敛。
 * 关键判据是「不会停在几千 px 之外」——缺陷状态下实测是 3782px 与 9138px。
 */
const BOTTOM_TOLERANCE = 70;

test("opening a session that was at the live edge lands at the bottom and keeps following", async ({ app, window }) => {
	test.setTimeout(300_000);
	await constrainTimelineViewport(app);

	const composer = await openFreshSession(window);
	await expect(composer).toHaveAttribute("contenteditable", "true");
	for (let index = 1; index <= TURN_COUNT; index += 1) await sendLongTurn(window, index);

	// 发送结束自然停在尾部：先确认基线，否则后面「不在底部」可能本来就是这样。
	await expect.poll(async () => (await readViewport(window)).distanceFromBottom, { timeout: 15_000 }).toBeLessThanOrEqual(BOTTOM_TOLERANCE);

	// 切到新会话，再通过 Tab 切回 —— 等同用户重新打开一个原本停在底部的会话。
	await openFreshSession(window);
	await window.waitForTimeout(400);
	const sourceTab = window.locator('.session-tab[aria-selected="false"]').first();
	await expect(sourceTab).toBeVisible({ timeout: 10_000 });
	await sourceTab.click();

	await expect(window.getByRole("region", { name: "Conversation" })).toContainText(turnLabel(TURN_COUNT), { timeout: 15_000 });
	await expect.poll(async () => (await readViewport(window)).distanceFromBottom, { timeout: 20_000 }).toBeLessThanOrEqual(BOTTOM_TOLERANCE);
	// 保持跟流：布局切换收敛完成后不能把视口留在历史位置，也不能露出回底按钮。
	await window.waitForTimeout(1200);
	const settled = await readViewport(window);
	expect(settled.distanceFromBottom).toBeLessThanOrEqual(BOTTOM_TOLERANCE);
	await expect(window.getByRole("button", { name: /移动到最新|Scroll to bottom/ })).toHaveCount(0);

	// 从侧栏再打开一次：旧实现在这里会继续向上漂（3782px → 9138px）。
	const sidebar = window.locator('[aria-label="搜索"]');
	await expect(sidebar).toBeVisible();
	const sessionRow = sidebar
		.locator("button")
		.filter({ hasText: turnLabel(1) })
		.first();
	if (await sessionRow.count()) {
		await sessionRow.click();
		await expect.poll(async () => (await readViewport(window)).distanceFromBottom, { timeout: 20_000 }).toBeLessThanOrEqual(BOTTOM_TOLERANCE);
		await window.waitForTimeout(800);
		expect((await readViewport(window)).distanceFromBottom).toBeLessThanOrEqual(BOTTOM_TOLERANCE);
		await expect(window.getByRole("button", { name: /移动到最新|Scroll to bottom/ })).toHaveCount(0);
	}
});
