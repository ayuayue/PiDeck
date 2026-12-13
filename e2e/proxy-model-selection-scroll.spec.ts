import { test, expect } from "./mock-pi-fixture";

/**
 * 模型名单第一次从空变为非空时，不能让代理设置面板插入局部 dirty 横幅或重排工具条，
 * 否则浏览器会调整滚动坐标，表现为点击「全选」后页面跳动。
 */
test("代理模型分组首次全选保持设置滚动位置", async ({ window }) => {
	test.setTimeout(90_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	await window.getByRole("button", { name: "设置" }).click();
	const modal = window.locator(".settings-modal");
	await expect(modal).toBeVisible();
	await modal.getByRole("tab", { name: "代理设置" }).click();

	const panel = modal.getByRole("tabpanel", { name: "代理设置" });
	// 「按模型走代理」是折叠的高级项：先展开再操作模型表格。
	const advancedTrigger = panel.getByRole("button", { name: /按模型走代理/ });
	await expect(advancedTrigger).toBeVisible({ timeout: 20_000 });
	await advancedTrigger.click();
	const providerRow = panel.locator('[data-proxy-model-provider="mock"]');
	await expect(providerRow).toBeVisible({ timeout: 20_000 });

	// 将目标组放到滚动面板中部，复现用户在长设置页中点全选的场景。
	await panel.evaluate((element) => {
		const row = element.querySelector<HTMLElement>('[data-proxy-model-provider="mock"]');
		if (!row) throw new Error("mock provider row was not rendered");
		const rowTop = row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
		const maxScrollTop = element.scrollHeight - element.clientHeight;
		element.scrollTop = Math.max(1, Math.min(maxScrollTop, rowTop - element.clientHeight / 2));
	});

	const selectAll = providerRow.getByRole("button", { name: "全选" });
	await expect(selectAll).toBeVisible();
	const before = await selectAll.evaluate((button) => {
		const panel = button.closest<HTMLElement>(".settings-panel");
		if (!panel) throw new Error("settings panel was not found");
		return {
			relativeTop: button.getBoundingClientRect().top - panel.getBoundingClientRect().top,
			scrollTop: panel.scrollTop,
		};
	});
	expect(before.scrollTop).toBeGreaterThan(0);

	await selectAll.click();
	await expect(providerRow.getByRole("button", { name: "取消全选" })).toBeVisible();
	const after = await providerRow.getByRole("button", { name: "取消全选" }).evaluate((button) => {
		const panel = button.closest<HTMLElement>(".settings-panel");
		if (!panel) throw new Error("settings panel was not found");
		return {
			relativeTop: button.getBoundingClientRect().top - panel.getBoundingClientRect().top,
			scrollTop: panel.scrollTop,
		};
	});

	// 判据是「滚动位置不动」，不是「控件像素不动」。实测（2026-12-07）：
	// 点全选后 scrollTop 前后都是 104（没跳），但提示文案从
	// 「启用 Pi agent 代理开启后所有 Pi 会…」换成「「按模型走代理」名单…」，
	// 卡片高度 538 → 592（+54px），控件 relativeTop 因此差 28px。
	// 文案随模式变化是设计，不是滚动跳动；所以量 scrollTop 与「这一行是否仍在视口内」。
	expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThan(1);
	const rowStillVisible = await providerRow.evaluate((row) => {
		const panel = row.closest<HTMLElement>(".settings-panel");
		if (!panel) throw new Error("settings panel was not found");
		const rowBox = row.getBoundingClientRect();
		const panelBox = panel.getBoundingClientRect();
		return rowBox.bottom > panelBox.top && rowBox.top < panelBox.bottom;
	});
	expect(rowStillVisible).toBe(true);
	// 模型名单已有明确的选中数和全局保存/取消反馈，不应再插入会改变布局的局部横幅。
	await expect(panel.locator(".setting-proxy-unsaved-bar")).toHaveCount(0);
});
