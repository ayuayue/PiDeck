import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("TabHoverE2E");
const titles = ["这是一条足够长、必须截断显示的会话标题，用来检查鼠标悬停时文字不会滚动", "另一个会话"];
const seedSessionFiles = titles.map((title, index) => {
	const id = `tab-hover-${index}`;
	const timestamp = new Date().toISOString();
	return {
		projectPath: project.path,
		fileName: `${id}.jsonl`,
		entries: [
			{ type: "session", version: 3, id, name: title, cwd: project.path, timestamp },
			{ type: "message", id: "u1", parentId: id, timestamp, message: { role: "user", content: [{ type: "text", text: title }] } },
		],
	};
});
test.use({ seedProjects: [project], seedSessionFiles: async ({}, use) => use(seedSessionFiles), seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("session tab hover leaves the title and tab surface unchanged", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.locator(".conversation", { hasText: project.name }).first().click();
	for (const title of titles) {
		await window.locator(".history-session-row", { hasText: title }).dblclick();
	}

	const tab = window.locator('.session-tabs-bar [role="tab"]').filter({ hasText: titles[0] });
	await expect(tab).toHaveAttribute("aria-selected", "false");
	const title = tab.getByText(titles[0], { exact: true });
	const appearance = () =>
		tab.evaluate((el) => {
			const { color, backgroundColor, translate, transform } = getComputedStyle(el);
			return { color, backgroundColor, translate, transform };
		});
	await tab.focus();
	// 先等前一个会话取消选中后的颜色过渡结束，再拿非悬停基线。
	await tab.evaluate(async (el) => {
		await Promise.all(el.getAnimations().map((animation) => animation.finished));
	});
	const tooltip = window.locator('[data-slot="tooltip-content"]');
	await expect(tooltip).toHaveCount(0);
	const before = await appearance();
	const titleTransform = await title.evaluate((el) => getComputedStyle(el).transform);

	await title.hover();
	// 超过原来的 500ms 延迟，确认既不弹出提示，也不滚动标题。
	await window.waitForTimeout(750);
	await expect(tooltip).toHaveCount(0);
	expect(await appearance()).toEqual(before);
	expect(await title.evaluate((el) => getComputedStyle(el).transform)).toBe(titleTransform);

	await tab.click();
	await expect(tab).toHaveAttribute("aria-selected", "true");
	await tab.click({ button: "right" });
	await expect(window.locator('[data-slot="context-menu-content"]')).toBeVisible();
});
