import type { Page } from "@playwright/test";
import { expect } from "./mock-pi-fixture";

/** 发一轮 LONG（120 行正文）：mock 流完 + 发送按钮回到空闲才算本轮结束。 */
export async function sendLongTurn(window: Page, label: string, trigger: "click" | "enter" = "click") {
	const composer = window.locator(".composer .rich-input");
	await composer.click();
	await composer.fill(`LONG ${label}`);
	// 长回答可能在下一次 Playwright 轮询前就把本轮提问推出挂载窗口。
	// 发送前订阅实际 DOM，既不能漏挂，也不能同时出现两份；再独立核对大纲中的逻辑条目。
	const mounted = await window.evaluateHandle((target) => {
		let peak = 0;
		const observer = new MutationObserver(() => {
			const turns = Array.from(document.querySelectorAll("article.user-turn"));
			peak = Math.max(peak, turns.filter((turn) => turn.textContent?.includes(target)).length);
		});
		observer.observe(document.body, { childList: true, subtree: true, characterData: true });
		return { peak: () => peak, disconnect: () => observer.disconnect() };
	}, label);
	try {
		if (trigger === "enter") await window.keyboard.press("Enter");
		else await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect.poll(() => mounted.evaluate((probe) => probe.peak()), { timeout: 20_000 }).toBe(1);
		await expect(window.getByRole("button", { name: `LONG ${label}`, exact: true })).toHaveCount(1);
		expect(await mounted.evaluate((probe) => probe.peak())).toBe(1);
	} finally {
		await mounted.evaluate((probe) => probe.disconnect());
		await mounted.dispose();
	}
	// 首次握手期间发送按钮也可能显示空闲。不能把上一轮的回复当作本轮已完成。
	await expect(window.locator("[data-flat-timeline-viewport] .assistant-text").last()).toContainText("第 120 行", { timeout: 30000 });
	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", { timeout: 30_000 });
}
