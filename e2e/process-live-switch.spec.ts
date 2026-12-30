import { test, expect } from "./mock-pi-fixture";
test.use({ seedSettings: { expandLatestProcessGroup: true } });
test("ongoing tools remain gap-free after returning to a growing session", async ({ window }) => {
	test.setTimeout(65000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
	const create = window.getByRole("button", { name: "新建会话", exact: true }).first();
	await create.click();
	const composer = window.locator(".composer .rich-input");
	await composer.fill("SLOWDRIP THINK TOOLMANY 42 switch-back");
	await window.keyboard.press("Enter");
	const scroller = window.locator("[data-flat-timeline-viewport]:visible");
	await expect(scroller).toContainText("step-5", { timeout: 20000 });
	const tab = window.locator("[role=tab][data-session-id][aria-selected=true]");
	const id = await tab.getAttribute("data-session-id");
	const source = window.locator('[role=tab][data-session-id="' + id + '"]');
	for (const count of [8, 15, 26]) {
		await create.click();
		await expect(source).toHaveAttribute("aria-selected", "false");
		await expect(scroller.getByText("step-5", { exact: false })).toHaveCount(0);
		await source.click();
		await expect(source).toHaveAttribute("aria-selected", "true");
		await expect(scroller).toBeVisible();
		// 负偏移表示可见区域从半行开始；正偏移才是首行前的空白。不能等下一批工具到达再检查。
		const gap = () =>
			scroller.evaluate((el) => {
				const y = el.getBoundingClientRect().top;
				const row = Array.from(el.querySelectorAll("[data-timeline-row-id]"), (h) => h.getBoundingClientRect()).find((b) => b.bottom > y);
				return row ? row.top - y : el.clientHeight;
			});
		expect(await gap()).toBeLessThanOrEqual(8);
		await expect(scroller).toContainText("step-" + count, { timeout: 18000 });
		expect(await gap()).toBeLessThanOrEqual(8);
	}
});
