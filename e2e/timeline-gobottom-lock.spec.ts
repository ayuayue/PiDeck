import { test, expect } from "./mock-pi-fixture";
import type { ElectronApplication, Page } from "@playwright/test";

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
 * 先用短会话验证近顶几何，再追加到虚拟化阈值以上，验证真实滚轮往返。
 */
async function sendPrompt(window: Page, text: string) {
	const composer = window.locator(".composer .rich-input");
	await composer.click();
	await composer.fill(text);
	await window.keyboard.press("Enter");
	const timeline = window.locator(".message-timeline");
	await expect(timeline).toContainText(text.slice(0, 10), { timeout: 40_000 });
	await expect(timeline).toContainText("流式渲染验证完成", { timeout: 40_000 });
	// 等本轮 run 完全结束（发送按钮回到空闲）——否则下一条 prompt 会被 mock 按
	// steer/排队语义合并进同一 run，造不出「超过 3 轮可扩窗」的历史。
	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", {
		timeout: 40_000,
	});
}

async function fitNearTopBottom(app: ElectronApplication, window: Page) {
	// 前置：窗口可能被环境干扰最小化（并发 e2e / OS 行为）。Windows 上最小化/隐藏
	// 窗口的 setBounds 会被忽略（实测 bounds 恒为初始值），几何永远不达标；先恢复可见。
	await app.evaluate(({ BrowserWindow }) => {
		const target = BrowserWindow.getAllWindows()[0];
		if (!target) return;
		if (target.isMinimized()) target.restore();
		if (!target.isVisible()) target.showInactive();
		if (target.isMaximized()) target.unmaximize();
	});
	const measure = async () => {
		await window.locator(".message-timeline").evaluate((timeline) => {
			timeline.scrollTop = timeline.scrollHeight;
		});
		await window.waitForTimeout(80);
		return geometry(window);
	};
	const inBand = (current: Awaited<ReturnType<typeof geometry>>) => current.maxTop > 40 && current.maxTop < current.expandThreshold - 20;
	// 1）先只调 zoom：zoom 不依赖窗口可见性/可调整性（窗口被最小化时 setBounds
	//    无效但 setZoomFactor 始终生效），CSS 视口随 zoom 缩小即可得到「内容可滚动
	//    且底部落在自动扩窗阈值内」的几何。
	for (const zoomFactor of [0.65, 0.75, 0.85, 1, 1.15, 1.25, 1.4, 1.5]) {
		await app.evaluate(({ BrowserWindow }, z) => {
			const target = BrowserWindow.getAllWindows()[0];
			if (!target) return;
			target.webContents.setZoomFactor(z);
		}, zoomFactor);
		await window.waitForTimeout(120);
		const current = await measure();
		if (inBand(current)) return current;
	}
	// 2）兜底：窗口可见时再扫窗口高度（原有策略，保留以兼容不同内容高度）。
	for (const zoomFactor of [1, 0.95, 0.9, 0.85]) {
		for (const height of [700, 760, 820, 880, 940, 1020, 1120, 1220]) {
			await app.evaluate(
				({ BrowserWindow }, next) => {
					const target = BrowserWindow.getAllWindows()[0];
					if (!target) return;
					if (target.isMinimized()) target.restore();
					if (!target.isVisible()) target.showInactive();
					if (target.isMaximized()) target.unmaximize();
					target.webContents.setZoomFactor(next.zoomFactor);
					target.setBounds({ width: 900, height: next.height });
				},
				{ height, zoomFactor },
			);
			await window.waitForTimeout(120);
			const current = await measure();
			if (inBand(current)) return current;
		}
	}
	throw new Error(`Could not fit near-top bottom geometry: ${JSON.stringify(await geometry(window))}`);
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
		const selection = globalThis.getSelection();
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
async function wheel(window: Page, deltaY: number, steps = 24) {
	const timeline = window.locator(".message-timeline");
	const rect = (await timeline.boundingBox())!;
	await window.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
	for (let i = 0; i < steps; i++) {
		await window.mouse.wheel(0, deltaY);
		await window.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
	}
}
async function expectTail(window: Page, fixture: "short" | "long") {
	const turns = window.locator("[data-flat-timeline-rows] [data-timeline-row-id] article.user-turn");
	// A short session fits all three user turns. A long session only needs to
	// paint its latest turn at the tail; assistant fragments do not count as turns.
	if (fixture === "short") {
		await expect(turns).toHaveText([/滚动回归前置第 1 轮/, /滚动回归前置第 2 轮/, /活动运行中的收缩回归/]);
	} else {
		await expect(turns.last()).toHaveText(/滚动回归前置第 10 轮：构造长历史。/);
	}
	await expect.poll(async () => Math.abs((await geometry(window)).dist)).toBeLessThanOrEqual(2);
}

test("go-bottom survives shrink clamp; real browsing still expands and relocks", async ({ app, window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });

	// 近顶收缩用例不插入虚拟历史占位；长会话覆盖见下半段。
	for (let i = 1; i <= 2; i += 1) {
		await sendPrompt(window, `滚动回归前置第 ${i} 轮：验证内容收缩。`);
	}
	// 留出「最新轮安静收起」的 1.5s 窗口，避免它干扰后续断言。
	await window.waitForTimeout(2000);

	// ── 短会话回底并贴底 ──
	if (await bottomButton(window).count()) {
		await bottomButton(window).click();
	}
	await expect(bottomButton(window)).toHaveCount(0);
	await window.waitForTimeout(400);
	await expect(window.locator(".turn-row")).toHaveCount(2);
	const fitted = await fitNearTopBottom(app, window);
	expect(fitted.maxTop).toBeLessThan(fitted.expandThreshold);
	const bottom = await geometry(window);
	expect(bottom.dist, "after go-bottom viewport should be at the physical bottom").toBeLessThanOrEqual(2);

	await dispatchCollapsedSelectionScroll(window);
	await expect(bottomButton(window), "a plain click overlapping layout scroll must not show the go-bottom button").toHaveCount(0);

	// 输入栏兄弟增高只会压缩 timeline viewport，不改变消息 content 高度。旧引擎只观察
	// contentRef，因此 clientHeight 变小后 scrollTop 留在旧值，视觉上脱离吸底。
	const composerResize = await resizeComposerSibling(window, 72);
	expect(composerResize.after.clientHeight, "composer growth must shrink the timeline viewport").toBeLessThan(composerResize.before.clientHeight);
	expect(Math.abs(composerResize.after.scrollHeight - composerResize.before.scrollHeight), "the regression requires unchanged message content height").toBeLessThanOrEqual(2);
	expect(composerResize.after.dist, "viewport-only resize must stay physically pinned to the bottom").toBeLessThanOrEqual(2);
	expect(composerResize.buttonVisible, "viewport-only resize must not escape follow mode").toBe(false);

	// ── 活动 run 内容收缩（clamp scrollTop 上移）：不得误扩窗或弹出按钮 ──
	await composer.click();
	await composer.fill("SLOWDRIP THINK TOOL 活动运行中的收缩回归");
	await window.keyboard.press("Enter");
	await expect(window.getByRole("button", { name: "停止", exact: true })).toBeVisible({ timeout: 10_000 });
	await expect(window.locator(".message-timeline")).toContainText("Mock 回复：「SLOWDRIP", {
		timeout: 25_000,
	});
	// 不追加 steer：当前版本将它作为新一轮，改变了收缩样本。
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setBounds({ width: 1280, height: 1170 }));
	const activeFitted = await fitNearTopBottom(app, window);
	await expect(window.getByRole("button", { name: "停止", exact: true })).toBeVisible();
	expect(activeFitted.maxTop).toBeLessThan(activeFitted.expandThreshold);
	await pulseShrink(window, 180);
	await expect(window.getByRole("button", { name: "停止", exact: true })).toBeVisible();
	await expectTail(window, "short");
	await expect(bottomButton(window), "active shrink clamp must not re-show the go-bottom button").toHaveCount(0);
	const afterShrink = await geometry(window);
	expect(afterShrink.dist, "viewport stays at the bottom after active shrink").toBeLessThanOrEqual(2);

	// 流式弹簧滞后 ~36px 时，1px 触控板抖动不得逃逸（commit 56dc1d90 回归）。
	const jitter = await onePixelNudgeDuringLag(window, 36);
	expect(jitter.buttonVisible, "1px up-nudge during stream lag must not escape follow").toBe(false);
	await expect(window.getByRole("button", { name: "停止", exact: true })).toBeVisible();

	await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", {
		timeout: 40_000,
	});
	// 等 live→settled 交接收束，再验证明确的历史浏览手势。
	await window.waitForTimeout(400);
	await expectTail(window, "short");
	await expect(bottomButton(window), "live-to-settled handoff must keep following").toHaveCount(0);

	await app.evaluate(({ BrowserWindow }) => {
		const w = BrowserWindow.getAllWindows()[0];
		w.webContents.setZoomFactor(1);
		w.setBounds({ width: 1280, height: 800 });
	});
	for (let i = 4; i <= 10; i++) await sendPrompt(window, `滚动回归前置第 ${i} 轮：构造长历史。`);
	await expectTail(window, "long");
	await wheel(window, -240);
	await expect(window.locator(".turn-row").filter({ hasText: "滚动回归前置第 1 轮" }).first()).toBeInViewport();
	await expect(bottomButton(window)).toHaveCount(1);

	// ── 按钮回底必须原子收回 3 轮，不得被收缩 clamp 重新扩回 ──
	await bottomButton(window).click();
	await expect(bottomButton(window)).toHaveCount(0);
	await window.waitForTimeout(400);
	await expectTail(window, "long");
	await expect.poll(async () => Math.abs((await geometry(window)).dist), { timeout: 1_200 }).toBeLessThanOrEqual(2);

	// ── 回底后再次上滚仍须上报新的 up 意图；方向去重不能吞掉新浏览周期 ──
	await wheel(window, -240);
	await expect(window.locator(".turn-row").filter({ hasText: "滚动回归前置第 1 轮" }).first()).toBeInViewport();
	await expect(bottomButton(window)).toHaveCount(1);

	// ── 用户下滚回底部：重锁 + 窗口收回 3 轮 + 按钮消失 ──
	await wheel(window, 240);
	await window.waitForTimeout(200);
	await expect(bottomButton(window)).toHaveCount(0);
	const back = await geometry(window);
	expect(back.dist, "after scrolling down to the bottom viewport must be at the physical bottom").toBeLessThanOrEqual(2);
	await expectTail(window, "long");

	// ── 已到底后继续下滑（无位移）：不得掉开 / 弹出按钮 ──
	await wheel(window, 160, 6);
	await window.waitForTimeout(150);
	await expect(bottomButton(window)).toHaveCount(0);
	await expectTail(window, "long");
});
