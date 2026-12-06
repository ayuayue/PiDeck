import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openFirstSession } from "./open-session";

/**
 * 导轨刻度不能重复：一个提问一个刻度。
 *
 * 为什么单独一条：r14 轮 5 在新建会话里连发 8 条提问，实测刻度列表是
 * `["会话定位","第1问","第2问","第3问","第1问","第2问","第3问","第4问",…,"第8问"]`
 * —— 前 3 条各出现两次（1 + 11 项，应为 1 + 8）。点到重复那根会跳到同一轮的另一份
 * 刻度上，用户看到的就是「刻度乱了 / 跳转会乱」。
 *
 * 已知（实跑数据，未修）：`mergeOutlineRailItems` 用 **毫秒精确相等** 把「目录项」与
 * 「实时条目」配成同一条；两侧时间戳只要差几毫秒就不配对，于是同一条消息被算成两条。
 * 试过两种修法都会破坏既有保守语义（`outlineRailDuplicate` / `outlineTurnCountParity`
 * 里的「同一秒两条真实消息必须保持两条」），所以先 fixme 记录，下一轮先量时间戳精度再改。
 *
 * 判据：除「会话定位」占位项外，刻度的 aria-label 必须互不相同，且数量 = 已发提问数。
 */
const project = makeSeedProject("RailDupProbe");
test.use({ seedProjects: [project] });

const tickTitles = (window: import("@playwright/test").Page) =>
	window
		.locator('.outline-hover [data-slot="preview-rail-item"]')
		.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? ""));

test.fixme("eight sent questions produce exactly eight distinct rail ticks", async ({ window }) => {
	test.setTimeout(300_000);
	const composer = await openFirstSession(window);
	const prompts = Array.from({ length: 8 }, (_, index) => "去重第" + (index + 1) + "问：一句话回答");
	for (const prompt of prompts) {
		await composer.click();
		await composer.fill(prompt);
		await window.keyboard.press("Enter");
		await expect(window.locator(".message-timeline").first()).toContainText(prompt.slice(0, 4), { timeout: 30_000 });
	}
	await window.waitForTimeout(1500);
	const labels = (await tickTitles(window)).filter((label) => !label.includes("会话定位") && !/还有\s*\d+\s*条更早/.test(label));
	console.log("TEMP rail labels " + JSON.stringify(labels));
	expect(new Set(labels).size, "刻度不能有重复项：" + JSON.stringify(labels)).toBe(labels.length);
	expect(labels.length, "8 条提问应恰好 8 个刻度：" + JSON.stringify(labels)).toBe(8);
});
