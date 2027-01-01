import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";

/**
 * 过程组是时间线的**唯一**展示方式（平铺渲染已下线），以及「自动展开最新过程组」开关的**真实 DOM 验证**。
 *
 * 为什么必须有这一层：typecheck / 单测 / 源码正则断言全都证明不了「界面上真的长这样」。
 * 尤其这三件事只有真跑起来才知道：
 * 1. 组头宽度是否等于内容列宽度 —— 用户反复强调「hover 框要和流式输出同宽，不许按文字宽度收缩」，
 *    `inline-flex` 或 `self-start` 会让它退化成「文字多宽框多宽」；
 * 2. 组体限高、组内可滚、到边交回唯一主视口；
 * 3. 默认（不自动展开）必须真的保持折叠，且点组头能展开。
 *
 * mock pi 按 prompt 关键字分支：含 THINK 推 thinking_delta、含 TOOL 推 tool_execution_start/end，
 * 因此一条消息即可产出「思考 + bash 工具调用」→ 形成过程组。
 */

/**
 * 等待合成器可用（UI 2.0 合成器优先欢迎页）：不再有「启动 Agent」按钮，
 * 首次输入即预热并激活 runtime（ComposerArea 首键 activateRuntime）。
 * 与 agent-flow.spec.ts 保持同一份逻辑 —— 本文件早期版本还在点「启动 Agent」，
 * 那个按钮已被 UI 2.0 欢迎页移除，导致本 spec 在真机上一直无效。
 */
async function startAgent(window: Page) {
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	return composer;
}

/**
 * 发送一条同时触发思考与工具调用的消息。
 * 前置两步与既有 e2e（typewriter.spec.ts）一致：先等启动遮罩消失、再点 composer 取焦点，
 * 否则 `启动 Agent` 根本还没渲染出来（首帧只有窗口控制按钮）。
 */
async function runProcessTurn(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = await startAgent(window);
	await composer.click();
	// `SLOW` 是 mock 的既有节流标记（chunk 间隔 80ms → 220ms）。
	//
	// 为什么必须放慢：mock 的 jsonl 只落盘最终文本（appendSessionMessages），不落思考/工具块；
	// 本轮结束后 PiDeck 会重新读回会话文件，思考/工具连同整个折叠栏一起从 DOM 消失
	// （实测：结算后 `.execution-summary-toggle` 直接不存在了）。因此这两条用例只能在
	// 「流式进行中」断言——放慢后窗口从 ~0.4s 拉到 ~2.5s，断言才能稳定跑完。
	await window.keyboard.type("SLOW THINK TOOL 过程组验证");
	await window.keyboard.press("Enter");
}

/**
 * 把折叠栏开到展开态（幂等）。
 *
 * `expandInterimDuringStream` 默认开 → 流式中 `stepsVisible` 已经是 true，
 * 此时再 click 反而会把它关掉（旧实现就是直接 click，所以旧断言时好时坏）。
 */
async function ensureFoldOpen(window: Page) {
	const toggle = window.locator(".execution-summary-toggle").first();
	await expect(toggle).toBeVisible({ timeout: 30_000 });
	if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

/**
 * 读取一行内**所有**文本项的文字基线（0×0 inline-block 探针：其 top 即该行基线）。
 *
 * 只取 `[data-row-text]` 文本段的**直接子元素**，且跳过盒子类元素
 * （徽章 / chevron / 状态 pill 由 `self-center` 单独居中，基线与文字没有同一性要求）。
 *
 * 为什么把字体族分组是**错的**：本 bug 恰恰是「等宽详情 vs 正文」的**跨字体**基线差，
 * 按字体族分组后 mono 组只剩 1 项 → 极差恒为 0，断言退化成空气断言（2026-09 踩过）。
 * 所以这里必须把同组所有文本放在**同一个极差**里比。
 */
function readRowTextBaselines(row: import("@playwright/test").Locator) {
	return row.locator("[data-row-text] > *").evaluateAll((els) =>
		els
			.filter((el) => (el.textContent ?? "").trim().length > 0)
			.filter((el) => getComputedStyle(el).alignSelf !== "center")
			.filter((el) => {
				const d = getComputedStyle(el).display;
				return d !== "flex" && !d.startsWith("inline-flex");
			})
			.map((el) => {
				const probe = document.createElement("span");
				probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline;";
				el.appendChild(probe);
				const top = probe.getBoundingClientRect().top;
				probe.remove();
				return top;
			}),
	);
}

/**
 * 断言「同一行的文本共基线」：极差 ≤0.75px，且至少 `minItems` 项参与。
 *
 * `minItems` 是防退化门槛：工具行必须同时量到「14px 工具名 + 12px 耗时 + 12px 等宽命令」
 * 三项，少一项说明详情还没落地，不能算通过。
 */
async function expectSharedTextBaseline(row: import("@playwright/test").Locator, minItems: number) {
	// 先等文本段真的渲染出来（过程行只在流式窗口内存在，错过窗口就永远等不到），
	// 再量基线；否则 poll 会在窗口关闭后一直拿到空数组，把「真回归」掩盖成 NaN 超时。
	await expect(row.locator("[data-row-text]").first()).toBeAttached({ timeout: 30_000 });
	await expect
		.poll(
			async () => {
				const baselines = await readRowTextBaselines(row);
				if (baselines.length < minItems) return Number.NaN;
				return Math.max(...baselines) - Math.min(...baselines);
			},
			{ timeout: 10_000 },
		)
		.toBeLessThanOrEqual(0.75);
}

test.describe("自动展开最新过程组（seed expandLatestProcessGroup: true）", () => {
	test.use({ seedSettings: { expandLatestProcessGroup: true } });

	test("组头与内容列同宽，组体限高且不重复绘制滚动条", async ({ window }) => {
		test.setTimeout(90_000);
		await runProcessTurn(window);

		// 折叠栏头有可折叠内容时常驻。
		await ensureFoldOpen(window);

		const head = window.locator("[data-process-group-head]").first();
		await expect(head).toBeVisible({ timeout: 15_000 });

		// ① 组头必须占满内容列（w-full）。inline-flex / self-start / 内在宽度收缩都会让这里失败。
		const headMetrics = await head.evaluate((el) => {
			const self = el.getBoundingClientRect();
			const parent = el.parentElement?.getBoundingClientRect();
			const style = getComputedStyle(el);
			return { selfWidth: self.width, parentWidth: parent?.width ?? 0, display: style.display };
		});
		expect(headMetrics.display).toBe("flex");
		expect(headMetrics.parentWidth).toBeGreaterThan(0);
		expect(headMetrics.selfWidth).toBeGreaterThan(headMetrics.parentWidth - 2);
		await expect(window.locator("[data-flat-timeline-viewport]")).toHaveCount(1);
		// ② 组体是限高视口：≈ min(640px,60vh)（行高 28px ≈ 22 行）、滚动条隐藏、到边不切断滚动链。
		//    限高只在这一层，内容盒必须保持自然高度（否则就是双层滚动条）。
		const scroller = window.locator("[data-process-group-scroller]").first();
		await expect(scroller).toBeVisible({ timeout: 10_000 });
		const scrollerStyle = await scroller.evaluate((el) => {
			const style = getComputedStyle(el);
			return { maxHeight: Number.parseFloat(style.maxHeight), overflowY: style.overflowY, scrollbarWidth: style.scrollbarWidth, overscrollY: style.overscrollBehaviorY };
		});
		expect(scrollerStyle.overflowY).toBe("auto");
		expect(scrollerStyle.scrollbarWidth).toBe("none");
		expect(scrollerStyle.maxHeight).toBeGreaterThan(200);
		expect(scrollerStyle.maxHeight).toBeLessThanOrEqual(640);
		expect(scrollerStyle.overscrollY).toBe("auto");
		const contentStyle = await window
			.locator("[data-process-group-content]")
			.first()
			.evaluate((el) => {
				const style = getComputedStyle(el);
				return { maxHeight: style.maxHeight, overflowY: style.overflowY };
			});
		expect(contentStyle.overflowY).toBe("visible");
		expect(contentStyle.maxHeight).toBe("none");

		// ③ 组体里必须是**既有的**工具行（复用 ToolCard，不新造行样）
		await expect(window.locator("[data-process-group-body] .tool-card").first()).toBeVisible({ timeout: 15_000 });
	});

	test("同行文本共基线：等宽详情不得比主文本高", async ({ window }) => {
		test.setTimeout(120_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		const composer = await startAgent(window);
		await composer.fill("SLOWDRIP THINK TOOLMANY 10 过程组基线验证");
		await window.keyboard.press("Enter");

		// 实时详情只在运行中且组体收起时显示；持续工具流为两次开合留出真实运行窗口。
		const head = window.locator("[data-process-group-head]").first();
		await expect(head).toBeVisible({ timeout: 20_000 });
		const toolRow = window.locator("[data-flat-timeline-viewport]:visible .tool-card").first();
		await expect(toolRow).toBeVisible({ timeout: 20_000 });
		await head.click();
		await expect(head).toHaveAttribute("aria-expanded", "false");
		await expectSharedTextBaseline(head, 3);
		await head.click();
		await expect(head).toHaveAttribute("aria-expanded", "true");

		// 成员行（ToolCard）：工具名 14px + 耗时 12px + 等宽命令 12px 三项必须共基线。
		// 修复前真机实测极差 2.23–3.00px（等宽详情整体偏上），修复后 0。
		await expect(toolRow).toBeVisible({ timeout: 20_000 });
		await expectSharedTextBaseline(toolRow, 3);
	});

	test("组内先滚组体，到顶后上滚交给会话，回底入口恢复最新内容", async ({ app, window }) => {
		test.setTimeout(90_000);
		await app.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows()[0];
			if (win?.isMaximized()) win.unmaximize();
			win?.setBounds({ width: 1000, height: 560 });
		});
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		const composer = await startAgent(window);
		// Keep the reply running through Home/End. Completion intentionally
		// collapses the group and is covered by the completion tests.
		await composer.fill("HOLD_STREAM SLOW TOOLMANY 45 unified-scroll");
		await window.keyboard.press("Enter");
		const timeline = window.locator(".message-timeline").first();
		await expect(window.locator("[data-flat-timeline-viewport]:visible")).toHaveCount(1);
		const body = window.locator("[data-process-group-scroller]").first();
		await expect(body).toContainText("step-29", { timeout: 45_000 });
		await expect
			.poll(() =>
				timeline.evaluate((el) => {
					const native = getComputedStyle(el).scrollbarWidth !== "none" && el.scrollHeight > el.clientHeight;
					const bound = Array.from(document.querySelectorAll("input.turn-scrollbar[data-bound]")).filter((track) => getComputedStyle(track).visibility === "visible");
					return Number(native) + bound.length;
				}),
			)
			.toBe(1);

		await expect(body.locator("[data-flat-timeline-rows]")).toHaveCount(1);
		expect(await body.locator(".tool-card").count()).toBeLessThan(24);
		const bottomGap = () => timeline.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
		const innerGap = () => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
		// 运行中的最新组自动展开并贴底（外层时间线收不到增高通知，跟底在组体内部）。
		await expect.poll(innerGap, { timeout: 20_000 }).toBeLessThanOrEqual(4);

		// 不用 locator.hover：组体比视口高时 Playwright 会先把组体顶滚进视口，那一下就把
		// 会话位置改掉了，测的就不是「滚轮归属」。这里只把鼠标移到组体可见区域内。
		const pointInsideBody = () =>
			body.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				const top = Math.max(rect.top, 0);
				const bottom = Math.min(rect.bottom, window.innerHeight);
				return { x: rect.left + 60, y: (top + bottom) / 2 };
			});

		// ① 组内还有余量：上滚只动组体，会话一像素不动，跟随态不变（没有“幽灵解锁”）。
		const inside = await pointInsideBody();
		await window.mouse.move(inside.x, inside.y);
		await expect.poll(bottomGap).toBeLessThan(3);
		const timelineBefore = await timeline.evaluate((element) => element.scrollTop);
		await window.mouse.wheel(0, -180);
		await expect.poll(innerGap).toBeGreaterThan(80);
		expect(await timeline.evaluate((element) => element.scrollTop)).toBe(timelineBefore);
		expect(await bottomGap()).toBeLessThanOrEqual(28);

		// ② 组体到顶后继续上滚：手势交还会话，回底入口出现。
		await window.mouse.wheel(0, -1250);
		await expect.poll(() => body.evaluate((e) => e.scrollTop)).toBeLessThan(1);
		await expect(body).toContainText("step-0");
		await expect(body.getByText("echo step-29", { exact: true })).toHaveCount(0);
		await body.hover({ position: { x: 60, y: 60 }, force: true });
		await window.mouse.wheel(0, -200);
		await expect.poll(bottomGap).toBeGreaterThan(80);
		await expect(window.locator("[data-scroll-to-bottom]")).toBeVisible();
		await window.locator("[data-scroll-to-bottom]").click();
		await expect.poll(bottomGap).toBeLessThanOrEqual(28);
		const first = body.locator(".tool-card").filter({ hasText: "echo step-0" }).locator("button[aria-expanded]").first();
		await first.click();
		await expect(first).toHaveAttribute("aria-expanded", "true");
		// The first text delta follows the last tool. End must run after step-44 exists.
		await expect(timeline).toContainText("Mock 回复", { timeout: 15_000 });
		await body.focus();
		await window.keyboard.press("End");
		await expect(body).toContainText("step-44", { timeout: 15000 });
		await window.keyboard.press("Home");
		await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeLessThan(1);
		await expect(first).toHaveAttribute("aria-expanded", "true");
		await expect(first).toBeInViewport();
		const outerTop = () => timeline.evaluate((el) => el.scrollTop);
		const anchor = await outerTop();
		await first.click();
		await expect(first).toHaveAttribute("aria-expanded", "false");
		await expect.poll(outerTop).toBeCloseTo(anchor, 0);
		await first.click();
		await expect(first).toHaveAttribute("aria-expanded", "true");
		await window.waitForTimeout(300);
		expect(await outerTop()).toBeCloseTo(anchor, 0);
		await first.click();
		await expect(first).toHaveAttribute("aria-expanded", "false");
		await body.focus();
		await expect.poll(() => body.evaluate((el) => getComputedStyle(el).maskImage)).toContain("linear-gradient");
		await window.keyboard.press("PageDown");
		await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(40);
		expect(await outerTop()).toBeCloseTo(anchor, 0);
		await window.keyboard.press("Home");
		await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeLessThan(1);
		// Start a new touch gesture at the inner top. Chromium should chain
		// the downward finger movement to the conversation.
		const cdp = await window.context().newCDPSession(window);
		try {
			const point = await body.evaluate((el) => {
				const box = el.getBoundingClientRect(),
					parent = el.closest(".message-timeline")!.getBoundingClientRect();
				return { x: box.left + 40, y: Math.max(box.top, parent.top) + 20, room: Math.min(box.bottom, parent.bottom) - Math.max(box.top, parent.top) };
			});
			expect(point.room).toBeGreaterThan(80);
			await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
			const beforeTouch = await outerTop();
			expect(beforeTouch).toBeGreaterThan(20);
			for (let i = 0; i <= 7; i++) {
				await cdp.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: [{ x: point.x, y: point.y + i * Math.min(15, (point.room - 30) / 7) }] });
				await window.waitForTimeout(18);
			}
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await expect.poll(outerTop).toBeLessThan(beforeTouch - 10);
			expect(await body.evaluate((el) => el.scrollTop)).toBeLessThan(1);
		} finally {
			await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
			await cdp.detach();
		}
		const head = timeline.locator("[data-process-group-head]").first();
		await head.click();
		await expect(body).toHaveCount(0);
		await head.click();
		await expect(first).toBeInViewport();
		await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeLessThan(1);
		await expect(first).toHaveAttribute("aria-expanded", "false");
		await expect(first).toHaveAttribute("aria-expanded", "false");
	});
});

test.describe("默认（不自动展开最新过程组）", () => {
	// 默认值就是关的：组体要等用户点组头才展开，期间过程不能把结论顶出屏幕。
	test("组体保持折叠，点组头才展开", async ({ window }) => {
		test.setTimeout(90_000);
		await runProcessTurn(window);
		// 大折叠栏要先展开才挂出组头（流式中 expandInterimDuringStream 已自动展开，这里幂等）。
		await ensureFoldOpen(window);

		const head = window.locator("[data-process-group-head]").first();
		await expect(head).toBeVisible({ timeout: 30_000 });
		await expect(head).toHaveAttribute("aria-expanded", "false");
		await expect(window.locator("[data-flat-timeline-viewport]:visible .tool-card")).toHaveCount(0);

		await head.click();
		await expect(head).toHaveAttribute("aria-expanded", "true");
		await expect(window.locator("[data-flat-timeline-viewport]:visible .tool-card").first()).toBeVisible({ timeout: 15_000 });
	});
});
