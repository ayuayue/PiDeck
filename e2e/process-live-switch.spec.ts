import { test, expect } from "./mock-pi-fixture";
test.use({ seedSettings: { expandLatestProcessGroup: true } });
for (const engine of ["flat", "nested"])
	test(engine + ": ongoing tools remain gap-free after returning to a growing session", async ({ window }) => {
		if (engine === "nested") {
			const url = new URL(window.url());
			url.searchParams.set("storedHistoryPilot", "0");
			await window.goto(url.href);
		}
		test.setTimeout(65000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20000 });
		const create = window.getByRole("button", { name: "新建会话", exact: true }).first();
		await create.click();
		const composer = window.locator(".composer .rich-input");
		await composer.fill("SLOWDRIP THINK TOOLMANY 42 switch-back");
		await window.keyboard.press("Enter");
		const scroller = window.locator(engine === "nested" ? "[data-process-group-scroller]" : "[data-flat-timeline-viewport]:visible").first();
		await expect(scroller).toContainText("step-5", { timeout: 20000 });
		const tab = window.locator("[role=tab][data-session-id][aria-selected=true]");
		const id = await tab.getAttribute("data-session-id");
		const source = window.locator('[role=tab][data-session-id="' + id + '"]');
		for (const count of [8, 15, 26]) {
			await create.click();
			await expect(source).toHaveAttribute("aria-selected", "false");
			if (engine === "nested") await expect(scroller).toHaveCount(0);
			else await expect(window.locator("[data-runtime-tool]:visible")).toHaveCount(0);
			await source.click();
			await expect(source).toHaveAttribute("aria-selected", "true");
			await expect(scroller).toBeVisible();
			// 负偏移表示可见区域从半行开始；正偏移才是首行前的空白。不能等下一批工具到达再检查。
			const gap = () =>
				scroller.evaluate((el) => {
					const y = el.getBoundingClientRect().top;
					const rows = Array.from(el.querySelectorAll(el.matches("[data-flat-timeline-viewport]") ? "[data-timeline-row-id]" : "[data-process-entry-header]"), (h) => h.getBoundingClientRect()).filter((b) => b.height > 0 && b.bottom > y);
					return rows.length ? Math.min(...rows.map((b) => b.top)) - y : el.clientHeight;
				});
			expect(await gap()).toBeLessThanOrEqual(8);
			await expect(scroller).toContainText("step-" + count, { timeout: 18000 });
			expect(await gap()).toBeLessThanOrEqual(8);
		}
	});
