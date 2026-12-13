import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";

/**
 * 回归：活动 run 的内容收缩（live→settled 交接 / 工具 / Markdown 重排）会让浏览器
 * clamp scrollTop 并派发 scroll；controller 旧逻辑仅凭 scrollTop 变小判「用户上滑」，
 * 误调 expandWindowBatched → escapeAutoScroll，导致：
 * 1) 运行中时间线自动脱离吸底；
 * 2) 回底按钮点击后窗口被立刻重新扩回（点击无效、手动下滑也难重锁）。
 *
 * 修复后断言：
 * - 回底后即使内容收缩（clamp 上移），窗口保持 3 轮、按钮不出现、视口贴底；
 * - 真实用户上滚仍能渐进扩窗（历史浏览不受影响）；
 * - 用户下滚到底能重锁，继续下滑（无位移）也不会掉开。
 *
 * 说明：Playwright dispatch 的合成 WheelEvent 不会产生原生滚动位移，
 * 与现有 steer-scroll-repro 一致：dispatch wheel（触发引擎意图/逃逸判定）后再
 * 手动调整 scrollTop（触发原生 scroll 事件），两者时序就是真实滚轮的时序。
 * wheel 必须打在正文节点（.turn-row），不能打在 .message-timeline 自己身上——
 * 真实滚轮的 target 是段落，只打 section 会漏掉 overflowY 回溯回归。
 */
async function sendPrompt(window: Page, text: string) {
	const composer = window.locator(".composer .rich-input");
	await composer.click();
	await composer.fill(text);
	await window.keyboard.press("Enter");
	const timeline = window.locator(".message-timeline");
	await expect(timeline).toContainText(text.slice(0, 10), { timeout: 15_000 });
	await expect(timeline).toContainText("流式渲染验证完成", { timeout: 15_000 });
	// 等本轮 run 完全结束（发送按钮回到空闲）——否则下一条 prompt 会被 mock 按
	// steer/排队语义合并进同一 run，造不出「超过 3 轮可扩窗」的历史。
	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", {
		timeout: 15_000,
	});
}

function bottomButton(window: Page) {
	return window.locator("button[aria-label='移动到最新'], button[aria-label='Scroll to bottom']");
}

async function geometry(window: Page) {
	return window.locator(".message-timeline").evaluate((timeline) => ({
		scrollTop: timeline.scrollTop,
		scrollHeight: timeline.scrollHeight,
		clientHeight: timeline.clientHeight,
		maxTop: Math.max(0, timeline.scrollHeight - timeline.clientHeight),
		expandThreshold: Math.max(120, Math.round(timeline.clientHeight * 0.4)),
		dist: timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
	}));
}

/** 注入一段临时内容再移除：模拟活动 run 中 live 段落挂载/卸载的高度往返。 */
async function pulseShrink(window: Page, pixels = 120) {
	return window.locator(".message-timeline").evaluate(async (timeline, height) => {
		const content = timeline.querySelector<HTMLElement>(":scope > [role='log']");
		if (!content) throw new Error("timeline content missing");
		const pulse = document.createElement("div");
		pulse.dataset.scrollProbe = "pulse";
		pulse.style.cssText = `height:${height}px;min-height:${height}px;flex:0 0 ${height}px`;
		content.append(pulse);
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		timeline.scrollTop = timeline.scrollHeight;
		await new Promise((resolve) => setTimeout(resolve, 60));
		pulse.remove();
		await new Promise((resolve) => setTimeout(resolve, 500));
		return {
			top: timeline.scrollTop,
			height: timeline.scrollHeight,
			client: timeline.clientHeight,
		};
	}, pixels);
}

/**
 * 让输入栏固有高度变大，模拟 todo / 修改文件 / 子代理卡在流式期间出现。
 * 消息内容高度保持不变；吸底必须响应 viewport 的 clientHeight 变化。
 */
async function resizeComposerSibling(window: Page, growBy: number) {
	return window.locator(".session-v-composer").evaluate(async (composer, delta) => {
		const timeline = document.querySelector<HTMLElement>(".message-timeline");
		if (!timeline) throw new Error("timeline missing");
		const previousMinHeight = composer.style.minHeight;
		const before = {
			clientHeight: timeline.clientHeight,
			scrollHeight: timeline.scrollHeight,
		};
		composer.style.minHeight = `${composer.getBoundingClientRect().height + delta}px`;
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		await new Promise((resolve) => setTimeout(resolve, 120));
		const result = {
			before,
			after: {
				clientHeight: timeline.clientHeight,
				scrollHeight: timeline.scrollHeight,
				dist: timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
			},
			buttonVisible: Boolean(document.querySelector<HTMLElement>("button[aria-label='移动到最新'], button[aria-label='Scroll to bottom']")?.offsetParent),
		};
		composer.style.minHeight = previousMinHeight;
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		return result;
	}, growBy);
}

/**
 * 普通点击只会留下 collapsed selection，并不表示用户正在拖选正文。
 * 若此时刚好收到布局 scroll 事件，引擎不得把这次点击误判成上滚逃逸。
 */
async function dispatchCollapsedSelectionScroll(window: Page) {
	await window.locator(".message-timeline").evaluate(async (timeline) => {
		const target = timeline.querySelector<HTMLElement>(".turn-row") ?? timeline;
		const selection = window.getSelection();
		if (!selection) throw new Error("selection unavailable");
		const range = document.createRange();
		range.selectNodeContents(target);
		range.collapse(true);
		selection.removeAllRanges();
		selection.addRange(range);

		// 先消费可能由前一次回底留下的 ignoreScrollToTop，再模拟点击与布局 scroll 重合。
		timeline.dispatchEvent(new Event("scroll"));
		await new Promise((resolve) => setTimeout(resolve, 20));
		target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		timeline.dispatchEvent(new Event("scroll"));
		await new Promise((resolve) => setTimeout(resolve, 20));
		document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		selection.removeAllRanges();
	});
}

/**
 * 模拟流式弹簧欠账后再来一次 1px 上滚：布局位移本身不得改跟随态，
 * 读者自身位移也未过带宽，按钮必须继续隐藏。
 */
async function onePixelNudgeDuringLag(window: Page, lagPx = 36) {
	return window.locator(".message-timeline").evaluate(async (timeline, lag) => {
		const maxTop = Math.max(0, timeline.scrollHeight - timeline.clientHeight);
		timeline.scrollTop = Math.max(0, maxTop - lag);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const content = timeline.querySelector(".turn-row") ?? timeline.querySelector("p") ?? timeline;
		content.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: true }));
		timeline.scrollTop = Math.max(0, timeline.scrollTop - 1);
		await new Promise((resolve) => setTimeout(resolve, 80));
		const buttonVisible = Boolean(document.querySelector<HTMLElement>("button[aria-label='移动到最新'], button[aria-label='Scroll to bottom']")?.offsetParent);
		timeline.scrollTop = Math.max(0, timeline.scrollHeight - timeline.clientHeight);
		await new Promise((resolve) => setTimeout(resolve, 20));
		return {
			dist: timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
			buttonVisible,
		};
	}, lagPx);
}

/** dispatch wheel（引擎意图判定）+ 手动位移（原生 scroll 事件），模拟真实滚轮。 */
async function wheel(window: Page, deltaY: number, steps = 14, stepPx = 160) {
	return window.locator(".message-timeline").evaluate(
		async (timeline, { delta, n, px }) => {
			const maxTop = () => Math.max(0, timeline.scrollHeight - timeline.clientHeight);
			for (let i = 0; i < n; i += 1) {
				const content = timeline.querySelector(".turn-row") ?? timeline.querySelector("p") ?? timeline;
				content.dispatchEvent(new WheelEvent("wheel", { deltaY: delta, bubbles: true, cancelable: true }));
				const next = timeline.scrollTop + (delta > 0 ? px : -px);
				timeline.scrollTop = delta > 0 ? Math.min(maxTop(), next) : Math.max(0, next);
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			await new Promise((resolve) => setTimeout(resolve, 250));
			return {
				top: timeline.scrollTop,
				height: timeline.scrollHeight,
				client: timeline.clientHeight,
			};
		},
		{ delta: deltaY, n: steps, px: stepPx },
	);
}

test("go-bottom relocks after shrink; real browsing still expands the tail window", async ({ app, window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	// 9 轮：一次持续上滚必须跨过两个 cohort（贴底窗口 3 + 扩窗步长 6）。这条只验扩窗与回底，不做几何断言。
	for (let i = 1; i <= 9; i += 1) {
		await sendPrompt(window, `滚动回归前置第 ${i} 轮：制造超过三轮的隐藏历史。`);
	}
	await window.waitForTimeout(2000);

	if (await bottomButton(window).count()) await bottomButton(window).click();
	await expect(bottomButton(window)).toHaveCount(0);
	await window.waitForTimeout(400);
	expect(await window.locator("[data-solid-run-id] .turn-row").count(), "tail window is 3 turns; overscan lives in the virtual region").toBe(3);

	await wheel(window, -160, 20, 160);
	// 窗口从 3 扩到 9（> VIRTUAL_MIN_TURNS=8）才会出现虚拟区；DOM 行数取决于视口，不能当窗口轮数。
	await expect.poll(async () => window.locator("[data-virtual-run-id]").count(), { timeout: 5_000 }).toBeGreaterThan(0);
	expect(await window.locator("[data-solid-run-id] .turn-row").count(), "solid tail keeps 3 turns while the window expands").toBe(3);
	await expect(bottomButton(window)).toHaveCount(1);

	await bottomButton(window).click();
	await expect(bottomButton(window)).toHaveCount(0);
	await window.waitForTimeout(400);
	expect(await window.locator("[data-solid-run-id] .turn-row").count(), "go-bottom must remain at 3 turns across later scroll events").toBe(3);
	await expect.poll(async () => Math.abs((await geometry(window)).dist), { timeout: 1_200 }).toBeLessThanOrEqual(2);

	const secondUpResult = await wheel(window, -160, 20, 160);
	const secondUpButtons = await bottomButton(window).count();
	await expect.poll(async () => window.locator("[data-virtual-run-id]").count(), { timeout: 5_000 }).toBeGreaterThan(0);
	expect(await window.locator("[data-solid-run-id] .turn-row").count(), `a second up-scroll must expand the window again; geometry=${JSON.stringify(secondUpResult)} buttons=${secondUpButtons}`).toBe(3);

	await wheel(window, 160, 20, 160);
	await window.waitForTimeout(200);
	await expect(bottomButton(window)).toHaveCount(1);
	expect(Math.abs((await geometry(window)).dist), "manual scrolling reaches the physical bottom without relocking").toBeLessThanOrEqual(2);
	await expect.poll(() => window.locator("[data-virtual-run-id]").count()).toBeGreaterThan(0);

	await bottomButton(window).click();
	await expect(bottomButton(window)).toHaveCount(0);
	// 缓冲行可以继续存在；主动回底必须恢复物理底部和后续跟随。
	await expect.poll(async () => Math.abs((await geometry(window)).dist)).toBeLessThanOrEqual(2);
});

test("go-bottom survives a shrink clamp when the viewport is smaller than the content", async ({ app, window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = window.locator(".composer .rich-input");

	// 3 轮：不触发虚拟化（VIRTUAL_MIN_TURNS=8），内容约 1070px，可以稳定压到「溢出一屏」。
	for (let i = 1; i <= 3; i += 1) {
		await sendPrompt(window, `收缩回归前置第 ${i} 轮：制造可滚动的一屏内容。`);
	}
	await window.waitForTimeout(1500);
	if (await bottomButton(window).count()) await bottomButton(window).click();
	await expect(bottomButton(window)).toHaveCount(0);

	// 把窗口压到 700px 高：clientHeight 约 420，内容约 1070，只需要「确实溢出」这一条前提。
	await app.evaluate(({ BrowserWindow }) => {
		const target = BrowserWindow.getAllWindows()[0];
		if (!target) return;
		if (target.isMinimized()) target.restore();
		if (target.isMaximized()) target.unmaximize();
		target.webContents.setZoomFactor(1);
		target.setBounds({ width: 900, height: 700 });
	});
	await window.waitForTimeout(300);
	const fitted = await geometry(window);
	expect(fitted.scrollHeight, `content must overflow the viewport: ${JSON.stringify(fitted)}`).toBeGreaterThan(fitted.clientHeight + 2);

	await window.locator(".message-timeline").evaluate((timeline) => {
		timeline.scrollTop = timeline.scrollHeight;
	});
	await window.waitForTimeout(150);
	expect((await geometry(window)).dist, "after go-bottom viewport should be at the physical bottom").toBeLessThanOrEqual(2);

	await dispatchCollapsedSelectionScroll(window);
	await expect(bottomButton(window), "a plain click overlapping layout scroll must not show the go-bottom button").toHaveCount(0);

	const composerResize = await resizeComposerSibling(window, 72);
	expect(composerResize.after.clientHeight, "composer growth must shrink the timeline viewport").toBeLessThan(composerResize.before.clientHeight);
	expect(Math.abs(composerResize.after.scrollHeight - composerResize.before.scrollHeight), "the regression requires unchanged message content height").toBeLessThanOrEqual(2);
	expect(composerResize.after.dist, "viewport-only resize must stay physically pinned to the bottom").toBeLessThanOrEqual(2);
	expect(composerResize.buttonVisible, "viewport-only resize must not escape follow mode").toBe(false);

	await composer.click();
	await composer.fill("SLOWDRIP THINK TOOL 活动运行中的收缩回归");
	await window.keyboard.press("Enter");
	await expect(window.getByRole("button", { name: "停止", exact: true }).first()).toBeVisible({ timeout: 10_000 });
	await expect(window.locator(".message-timeline")).toContainText("Mock 回复：「SLOW", { timeout: 10_000 });
	await pulseShrink(window, 180);
	await expect(window.getByRole("button", { name: "停止", exact: true }).first()).toBeVisible();
	// 本条只有 4 轮，窗口轮数（3 与 4）区分不出「是否误扩」；clamp 误判的可见后果是脱离底部/弹按钮，只断这两条。
	expect((await geometry(window)).dist, "active shrink clamp must stay pinned to the bottom").toBeLessThanOrEqual(2);
	await expect(bottomButton(window), "active shrink clamp must not escape follow").toHaveCount(0);

	const nudge = await onePixelNudgeDuringLag(window, 36);
	expect(nudge.buttonVisible, "even a small explicit upward wheel input releases follow").toBe(true);
	await bottomButton(window).click();
	await expect(bottomButton(window)).toHaveCount(0);
	await expect.poll(async () => Math.abs((await geometry(window)).dist)).toBeLessThanOrEqual(2);
	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", { timeout: 35_000 });
	await expect(window.locator(".message-timeline")).toContainText("Mock 回复：「SLOWDRIP THINK TOOL 活动运行中的收缩回归」");
	const timeline = window.locator(".message-timeline");
	await expect(timeline.locator('[role="log"]')).toHaveAttribute("aria-busy", "false");
	// 隐藏窗口可能一秒才绘制一帧。等最终正文绘制后，连续两帧都必须贴底。
	const distances = await timeline.evaluate(async (node) => {
		await new Promise(requestAnimationFrame);
		const samples: number[] = [];
		for (let frame = 0; frame < 2; frame++) {
			await new Promise(requestAnimationFrame);
			samples.push(Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop));
		}
		return samples;
	});
	expect(Math.max(...distances), "live-to-settled handoff must stay pinned to the bottom").toBeLessThanOrEqual(2);
	await expect(bottomButton(window), "live-to-settled handoff must keep following").toHaveCount(0);
});
