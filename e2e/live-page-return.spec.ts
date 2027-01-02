import { test, expect } from "./mock-pi-fixture";
import { openSettings } from "./open-session";
import type { Page } from "@playwright/test";

// Same-project parallel sessions must have distinct backend identities and JSONL files.
process.env.PIDECK_MOCK_SESSION_PER_DECK = "1";
test.use({ seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, busySendDelivery: "steer" } });
const timeline = (page: Page) => page.locator("[data-session-timeline]:visible").first();
const live = (page: Page) => timeline(page).locator("[data-live-answer]").last();
const tab = (page: Page, id: string) => page.locator('[role=tab][data-session-id="' + id + '"]');
async function send(page: Page, text: string) {
	const input = page.locator(".composer .rich-input:visible").first();
	await input.fill(text);
	await input.press("Enter");
}
async function current(page: Page) {
	const id = await timeline(page).getAttribute("data-session-id");
	expect(id).toBeTruthy();
	return id!;
}
async function back(page: Page, id: string) {
	await expect(tab(page, id)).toHaveAttribute("aria-selected", "false");
	await tab(page, id).click({ position: { x: 10, y: 12 } });
	await expect(timeline(page)).toHaveAttribute("data-session-id", id);
}
async function stop(page: Page) {
	await page.locator(".composer").getByRole("button", { name: "停止", exact: true }).first().click();
}
async function grow(page: Page, run: string) {
	await expect(timeline(page)).toHaveAttribute("data-live-run", run);
	const size = () => live(page).evaluate((el) => el.textContent?.length ?? 0);
	const before = await size();
	await expect.poll(size, { timeout: 6000 }).toBeGreaterThan(before);
	await expect(timeline(page)).toHaveAttribute("data-live-run", run);
}

test("stream through settings, search and sidebar tabs with steer before and after navigation", async ({ window }) => {
	test.setTimeout(65000);
	await send(window, "SLOWDRIP MDEMO nav-source");
	await expect(live(window)).toBeVisible({ timeout: 20000 });
	const id = await current(window);
	const run = (await timeline(window).getAttribute("data-live-run"))!;
	await send(window, "nav-join-A");
	await expect(timeline(window)).toContainText("nav-join-A");
	await openSettings(window);
	await back(window, id);
	await grow(window, run);
	await window.getByRole("button", { name: "搜索会话", exact: true }).first().click();
	const search = window.getByRole("dialog", { name: "搜索会话" });
	await expect(search).toBeVisible();
	await search.getByRole("combobox").press("Escape");
	await expect(search).toBeHidden();
	await grow(window, run);
	for (const name of ["项目", "聊天", "活动"]) {
		const section = window.getByRole("tab", { name, exact: true }).first();
		await section.click();
		await expect(section).toHaveAttribute("aria-selected", "true");
		await expect(timeline(window)).toHaveAttribute("data-session-id", id);
	}
	await send(window, "nav-join-B");
	await expect(timeline(window)).toContainText("nav-join-B");
	await grow(window, run);
	await stop(window);
	await send(window, "SLOW nav-recovered");
	await expect(live(window)).toContainText("nav-recovered", { timeout: 15000 });
});

test("two active sessions keep distinct text, tools and stops through repeated tab switches", async ({ window }) => {
	test.setTimeout(75000);
	await send(window, "SLOWDRIP MDEMO source-one");
	await expect(live(window)).toBeVisible({ timeout: 20000 });
	const a = await current(window);
	const run = (await timeline(window).getAttribute("data-live-run"))!;
	await send(window, "private-A");
	await expect(timeline(window)).toContainText("private-A");
	await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
	await send(window, "SLOWDRIP THINK TOOLMANY 42 source-two");
	await expect(timeline(window)).toContainText("step-3", { timeout: 18000 });
	const b = await current(window);
	expect(b).not.toBe(a);
	await send(window, "private-B");
	await expect(timeline(window)).toContainText("private-B");
	for (const step of [7, 11]) {
		await back(window, a);
		await expect(timeline(window)).not.toContainText("private-B");
		await expect(timeline(window)).not.toContainText("step-");
		await grow(window, run);
		await back(window, b);
		await expect(timeline(window)).not.toContainText("private-A");
		await expect(timeline(window)).toContainText("step-" + step, { timeout: 12000 });
	}
	await stop(window);
	await back(window, a);
	await grow(window, run);
	await back(window, b);
	await send(window, "SLOW only-B");
	await expect(live(window)).toContainText("only-B", { timeout: 15000 });
	await expect(timeline(window)).not.toContainText("private-A");
});

test("background turn settles while away and reopening does not replay or suppress the next send", async ({ window }) => {
	test.setTimeout(60000);
	await send(window, "SLOW settle-before");
	await expect(live(window)).toBeVisible({ timeout: 20000 });
	const a = await current(window);
	await send(window, "settle-insert");
	await expect(timeline(window)).toContainText("settle-insert");
	await openSettings(window);
	await expect(tab(window, a)).toHaveAttribute("aria-selected", "false");
	// Mock finishes the current 18 chunks and one short insert while this page is hidden.
	await window.waitForTimeout(7500);
	await back(window, a);
	await expect(timeline(window)).toContainText("Mock 回复：「settle-insert」", { timeout: 10000 });
	await expect(live(window)).toHaveCount(0);
	for (const token of ["settle-before", "settle-insert"]) expect((await timeline(window).innerText()).split(token).length - 1).toBe(2);
	await send(window, "SLOW settle-after");
	await expect(live(window)).toContainText("settle-after", { timeout: 15000 });
});

for (const order of ["IPQ", "IQP", "PIQ", "PQI", "QIP", "QPI"]) {
	test("return, insert and queue in order " + order + " with stop and resend", async ({ window }) => {
		test.setTimeout(65000);
		await send(window, "SLOWDRIP MDEMO start-" + order);
		await expect(live(window)).toBeVisible({ timeout: 20000 });
		const id = await current(window);
		const run = (await timeline(window).getAttribute("data-live-run"))!;
		for (const op of order) {
			if (op === "P") {
				await openSettings(window);
				await back(window, id);
			} else {
				const input = window.locator(".composer .rich-input:visible").first();
				await input.fill(op + "-" + order);
				await window.getByRole("button", { name: "选择运行中发送方式" }).first().click();
				await window
					.locator("[data-slot=dropdown-menu-content]")
					.getByText(op === "I" ? "加入当前回合" : "排队到下一轮", { exact: true })
					.click();
				if (op === "I") await expect(timeline(window)).toContainText("I-" + order);
			}
			await grow(window, run);
		}
		await stop(window);
		if (order.indexOf("I") < order.indexOf("Q")) {
			await openSettings(window);
			await back(window, id);
		}
		await send(window, "SLOW again-" + order);
		if (order.indexOf("I") > order.indexOf("Q")) {
			await openSettings(window);
			await back(window, id);
		}
		await expect(live(window)).toContainText("again-" + order, { timeout: 18000 });
		await expect(timeline(window)).not.toHaveAttribute("data-live-run", run);
	});
}
