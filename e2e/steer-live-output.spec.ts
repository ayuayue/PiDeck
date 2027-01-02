import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";

test.use({ seedSettings: { expandLatestProcessGroup: true, busySendDelivery: "steer" } });
async function send(page: Page, text: string, action?: string) {
	const input = page.locator(".composer .rich-input").first();
	await input.fill(text);
	if (action) {
		await page.getByRole("button", { name: "选择运行中发送方式" }).first().click();
		await page.locator("[data-slot=dropdown-menu-content]").getByText(action, { exact: true }).click();
	} else await input.press("Enter");
}

test("mixed queue and repeated steer preserve the growing live answer until stop, then a new reply streams", async ({ window }) => {
	test.setTimeout(65000);
	const timeline = window.locator("[data-session-timeline]:visible").first();
	const live = timeline.locator("[data-live-answer]").last();
	const length = () => live.evaluate((el) => el.textContent?.length ?? 0);
	await send(window, "SLOWDRIP MDEMO text-a");
	await expect(live).toBeVisible({ timeout: 20000 });
	await expect.poll(length).toBeGreaterThan(2);
	const id = await timeline.getAttribute("data-live-run");
	expect(id).toBeTruthy();
	for (const [action, text] of [
		["加入当前回合", "alpha-one"],
		["排队到下一轮", "queued-two"],
		["加入当前回合", "alpha-three"],
	]) {
		await send(window, text, action);
		if (action === "加入当前回合") await expect(timeline).toContainText(text);
		await expect(timeline).toHaveAttribute("data-live-run", id!);
		const before = await length();
		await expect.poll(length, { timeout: 5000 }).toBeGreaterThan(before);
	}
	await window.locator(".composer").getByRole("button", { name: "停止", exact: true }).first().click();
	await send(window, "SLOW after-stop-41");
	await expect(timeline).toContainText("after-stop-41", { timeout: 15000 });
	await expect(timeline).not.toHaveAttribute("data-live-run", id!);
	await expect(live).toContainText("after-stop-41", { timeout: 15000 });
});

test("tool steps keep arriving after menu steer", async ({ window }) => {
	test.setTimeout(60000);
	const timeline = window.locator("[data-session-timeline]:visible").first();
	await send(window, "SLOWDRIP THINK TOOLMANY 42 tools-a");
	await expect(timeline).toContainText("step-4", { timeout: 20000 });
	const id = await timeline.getAttribute("data-live-run");
	expect(id).toBeTruthy();
	await send(window, "inline-tools", "加入当前回合");
	await expect(timeline).toContainText("inline-tools");
	await expect(timeline).toHaveAttribute("data-live-run", id!);
	await expect(timeline).toContainText("step-12", { timeout: 16000 });
	await expect(timeline).toHaveAttribute("data-live-run", id!);
});

test("keyboard steer inside a running turn hands off to its own live answer before the follow-up", async ({ window }) => {
	test.setTimeout(65000);
	const timeline = window.locator("[data-session-timeline]:visible").first();
	const live = timeline.locator("[data-live-answer]").last();
	await send(window, "SLOW first-01");
	await expect(live).toBeVisible({ timeout: 20000 });
	const first = await timeline.getAttribute("data-live-run");
	await send(window, "SLOW inserted-02");
	await expect(timeline).toContainText("inserted-02");
	await expect(timeline).toHaveAttribute("data-live-run", first!);
	await send(window, "SLOW follow-03", "排队到下一轮");
	await expect(live).toContainText("inserted-02", { timeout: 15000 });
	const second = await timeline.getAttribute("data-live-run");
	expect(second).not.toBe(first);
	await expect(live).toContainText("follow-03", { timeout: 20000 });
	expect(await timeline.getAttribute("data-live-run")).not.toBe(second);
	await expect(live).toHaveCount(0, { timeout: 15000 });
	const full = await timeline.innerText();
	for (const token of ["first-01", "inserted-02", "follow-03"]) expect(full.split(token).length - 1).toBe(2);
});

test("switch away and back during tool execution, stop, resend and insert again", async ({ window }) => {
	test.setTimeout(75000);
	const timeline = window.locator("[data-session-timeline]:visible").first();
	await send(window, "SLOWDRIP THINK TOOLMANY 42 tools-b");
	await expect(timeline).toContainText("step-3", { timeout: 20000 });
	await send(window, "switch-marker", "加入当前回合");
	await expect(timeline).toContainText("switch-marker");
	const id = await timeline.getAttribute("data-live-run");
	const session = await timeline.getAttribute("data-session-id");
	await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
	const source = window.locator('[role=tab][data-session-id="' + session + '"]');
	await expect(source).toHaveAttribute("aria-selected", "false");
	await expect(window.locator("[data-session-timeline]:visible").getByText("switch-marker")).toHaveCount(0);
	await source.click();
	await expect(timeline).toHaveAttribute("data-live-run", id!);
	await expect(timeline).toContainText("step-10", { timeout: 16000 });
	await window.locator(".composer").getByRole("button", { name: "停止", exact: true }).first().click();
	await send(window, "SLOW resumed-31");
	const live = timeline.locator("[data-live-answer]").last();
	await expect(live).toBeVisible({ timeout: 15000 });
	await send(window, "SLOW resumed-32", "加入当前回合");
	await expect(live).toContainText("resumed-31", { timeout: 12000 });
	await expect(live).toContainText("resumed-32", { timeout: 15000 });
});
