import { test, expect, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
	server = await createServer({
		configFile: false,
		root: process.cwd(),
		cacheDir: "node_modules/.vite-process-scroll",
		plugins: [tailwindcss()],
		esbuild: { jsx: "automatic" },
		resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": resolve("src/shared") } },
		define: { __PIDECK_DEV_BUILD__: "false" },
		optimizeDeps: { entries: ["e2e/fixtures/process-scroll.html"] },
		server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
	});
	await server.listen();
	const address = server.httpServer?.address();
	if (!address || typeof address === "string") throw new Error("Missing fixture server port");
	baseUrl = `http://127.0.0.1:${address.port}/e2e/fixtures/process-scroll.html`;
});

test.afterAll(async () => {
	await server?.close();
});

async function openOutput(page: Page) {
	const card = page.locator(".tool-card").first();
	const trigger = card.locator("button[aria-expanded]").first();
	await trigger.click();
	await expect(card.locator('[role="log"]')).toBeVisible();
	return card;
}

const groupBody = (page: Page) => page.locator("[data-process-group-scroller]").first();
async function finishGroupMotion(page: Page) {
	await groupBody(page).evaluate(async (body) => {
		const group = body.closest(".execution-summary") ?? body;
		// 入场过渡可能在首次布局之后才创建。等内外层有限动画结束，不等待转圈等循环动画。
		await new Promise(requestAnimationFrame);
		await new Promise(requestAnimationFrame);
		const animations = group.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime));
		await Promise.allSettled(animations.map((a) => a.finished));
		await new Promise(requestAnimationFrame);
	});
}
test("短组增长为虚拟列表时保留已经展开的工具和阅读位置", async ({ page }) => {
	await page.setViewportSize({ width: 1000, height: 760 });
	await page.goto(baseUrl + "?live&count=20&height=500");
	const body = groupBody(page);
	await expect(body.locator(".tool-card")).toHaveCount(20);
	const card = body.locator('.tool-card[data-message-id="tool-18"]');
	await card.locator("button[aria-expanded]").first().click();
	const log = card.locator('[role="log"]');
	await expect(log).toBeVisible();
	const offset = () => card.evaluate((el) => el.getBoundingClientRect().top - el.closest("[data-process-group-scroller]")!.getBoundingClientRect().top);
	const y = await offset();
	await page.getByTestId("grow").click();
	await expect(body.locator("[data-virtual-stack]")).toBeAttached();
	await expect(log).toBeVisible();
	// 等尺寸观察器提交，而不是在旧坐标尚未刷新时得到假绿。
	await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	expect(Math.abs((await offset()) - y)).toBeLessThanOrEqual(3);
});
for (const viewport of [
	{ width: 1000, height: 760 },
	{ width: 560, height: 600 },
]) {
	test(`组体是唯一的内层滚轮：先滚组体，到边后交给会话，${viewport.width}px 窗口`, async ({ page }) => {
		await page.setViewportSize(viewport);
		await page.goto(`${baseUrl}?height=400`);
		const timeline = page.locator(".message-timeline");
		const body = groupBody(page);
		await expect(body).toBeVisible();

		// ① 组体限高 = min(640px, 60vh)（行高 28px ≈ 22 行；小窗口按 60vh 收缩）、滚动条隐藏、
		//    到边不切断滚动链。overscroll contain 是旧版「组体到底、会话一像素不动」的死区，禁止回归。
		await expect
			.poll(() =>
				body.evaluate((element) => {
					const style = window.getComputedStyle(element);
					return {
						maxHeight: Number.parseFloat(style.maxHeight),
						expected: Math.min(640, window.innerHeight * 0.6),
						overflowY: style.overflowY,
						scrollbarWidth: style.scrollbarWidth,
						overscrollY: style.overscrollBehaviorY,
					};
				}),
			)
			.toEqual({ maxHeight: Math.min(640, viewport.height * 0.6), expected: Math.min(640, viewport.height * 0.6), overflowY: "auto", scrollbarWidth: "none", overscrollY: "auto" });

		// ② 长工具输出在组内让位（不限高、不自转纵向滚轮）→ 整条会话只有组体这一个内层滚动容器。
		const card = await openOutput(page);
		const log = card.locator('[role="log"]');
		await expect.poll(() => log.evaluate((element) => element.clientHeight)).toBeGreaterThan(500);
		expect(await log.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(2);
		const nested = await timeline.evaluate((element) =>
			Array.from(element.querySelectorAll<HTMLElement>("*"))
				.filter((child) => {
					const style = window.getComputedStyle(child);
					return /auto|scroll/.test(style.overflowY) && child.scrollHeight - child.clientHeight > 2;
				})
				.map((child) => ({ tag: child.tagName, className: child.className, scroller: child.hasAttribute("data-process-group-scroller") })),
		);
		expect(nested).toHaveLength(1);
		expect(nested[0]?.scroller).toBe(true);

		// ③ 点组内成员会暂停会话跟随（与折叠区同语义），先回底恢复；
		//    之后在组内上滚：只滚组体，会话一像素不动、跟随态也不变。
		await page.getByTestId("bottom").click();
		await expect(page.getByTestId("following")).toHaveText("true");
		// 先让回底和组体展开的布局稳定，避免把仍在进行的外层滚动计入本次滚轮。
		await body.hover({ position: { x: 40, y: 40 } });
		await body.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		const bodyBottom = await body.evaluate((element) => element.scrollTop);
		expect(bodyBottom).toBeGreaterThan(0);
		await timeline.evaluate(async (el) => {
			let last = el.scrollTop;
			for (let stable = 0; stable < 12; ) {
				await new Promise(requestAnimationFrame);
				stable = last === el.scrollTop ? stable + 1 : 0;
				last = el.scrollTop;
			}
		});
		const outerBefore = await timeline.evaluate((element) => element.scrollTop);
		await page.mouse.wheel(0, -160);
		await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeLessThan(bodyBottom);
		expect(await timeline.evaluate((element) => element.scrollTop)).toBe(outerBefore);
		await expect(page.getByTestId("following")).toHaveText("true");

		// ④ 组体到顶后继续上滚：手势交还会话（没有死区），跟随态按会话的真实位移翻转。
		await body.evaluate((element) => {
			element.scrollTop = 0;
		});
		await body.hover({ position: { x: 40, y: 40 } });
		const outerTopBeforeEdge = await timeline.evaluate((element) => element.scrollTop);
		await page.mouse.wheel(0, -200);
		await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeLessThan(outerTopBeforeEdge);
		await expect(page.getByTestId("following")).toHaveText("false");
	});
}

test("隐藏滚动条时用左侧竖线的上下提示表示还有内容", async ({ page }) => {
	await page.goto(`${baseUrl}?height=360`);
	const body = groupBody(page);
	await openOutput(page);
	// 输出挂载不等于高度已稳定。停在过渡中的旧底部仍应提示下方有内容。
	await finishGroupMotion(page);
	const up = page.locator('[data-process-group-overflow="up"]');
	const down = page.locator('[data-process-group-overflow="down"]');
	await expect.poll(() => body.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(50);

	// 到底：只提示上方还有内容（自动贴底时也是这个形态）。
	await body.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	await expect(up).toHaveCount(1);
	await expect(down).toHaveCount(0);

	// 到顶：只提示下方还有内容。
	await body.evaluate((element) => {
		element.scrollTop = 0;
	});
	await expect(down).toHaveCount(1);
	await expect(up).toHaveCount(0);

	// 短组（内容装得下）两条都不画，也不占 Tab 位。
	await page.goto(`${baseUrl}?height=360&count=2`);
	const shortBody = groupBody(page);
	await expect(shortBody).toBeVisible();
	await expect(page.locator('[data-process-group-overflow="up"], [data-process-group-overflow="down"]')).toHaveCount(0);
	await expect(shortBody).not.toHaveAttribute("tabindex", "0");
});

test("跳转落位：被组体裁掉的目标先由内层重新露出来", async ({ page }) => {
	await page.goto(`${baseUrl}?height=400&count=20`);
	const body = groupBody(page);
	await expect(body).toBeVisible();
	const row = page.locator('.tool-card[data-message-id="tool-5"]');
	// 目标在组体窗口里的可见高度：被裁掉时是 0（矩形仍在、getClientRects 非空，
	// 所以会话跳转不会退到轮次行——旧实现就停在这样一条「空白」上）。
	const visibleInBody = () =>
		row.evaluate((element) => {
			const line = element.getBoundingClientRect();
			const group = document.querySelector("[data-process-group-scroller]")?.getBoundingClientRect();
			if (!group) return -1;
			return Math.max(0, Math.min(line.bottom, group.bottom) - Math.max(line.top, group.top));
		});

	await body.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	expect(await visibleInBody()).toBe(0);

	await page.getByTestId("reveal").click();
	await expect.poll(visibleInBody).toBeGreaterThan(0);
	// 露出之后组体停在目标处，而不是被引擎拽回底部。
	expect(await body.evaluate((element) => element.scrollTop)).toBeLessThan(await body.evaluate((element) => element.scrollHeight - element.clientHeight));
});

test("运行中的组体自己贴底：新增成员可见，上滚后的阅读位置不被增长抢走", async ({ page }) => {
	await page.goto(`${baseUrl}?live&count=30&height=360`);
	const body = groupBody(page);
	await expect(body).toBeVisible();
	const gap = () => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);

	// 自动展开的最新组：落底跟随，新增成员后仍贴底（外层时间线收不到增高通知，由组体自己跟）。
	await expect.poll(gap).toBeLessThanOrEqual(2);
	await page.getByTestId("grow").click();
	await expect(body.locator(".tool-card").last()).toHaveAttribute("data-message-id", "tool-30");
	await expect.poll(gap).toBeLessThanOrEqual(2);

	// 组内上滚阅读：只有组体脱锁，外层时间线跟随态不变；随后增长不得把组体拽回底部。
	await page.locator(".tool-card").last().hover();
	await page.mouse.wheel(0, -180);
	await expect.poll(gap).toBeGreaterThan(100);
	await expect(page.getByTestId("following")).toHaveText("true");
	const readingPosition = await body.evaluate((element) => element.scrollTop);
	await page.getByTestId("grow").click();
	await expect(page.getByTestId("grow")).toHaveAttribute("data-row-count", "32");
	await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(readingPosition);
});

test("成员窗口替换时保持跟底，主动上滚后保留阅读位置", async ({ page }) => {
	await page.setViewportSize({ width: 1000, height: 760 });
	await page.goto(`${baseUrl}?live&count=33&height=360`);
	const body = groupBody(page);
	const gap = () => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
	await expect.poll(gap).toBeLessThanOrEqual(2);

	// 预算为 32：同时移除最早成员、追加等高成员时内容总高度不变，不能依赖 ResizeObserver。
	for (let count = 34; count <= 37; count++) {
		await page.getByTestId("grow").click();
		await expect(body.locator(".tool-card").last()).toHaveAttribute("data-message-id", `tool-${count - 1}`);
		await expect.poll(gap).toBeLessThanOrEqual(2);
	}

	// 主动上滚后，窗口继续替换早期成员时应保持正在阅读的行，而不是拉回末尾。
	await body.locator(".tool-card").last().hover();
	await page.mouse.wheel(0, -180);
	await expect.poll(gap).toBeGreaterThan(100);
	const readingRow = body.locator('.tool-card[data-message-id="tool-20"]');
	const rowOffset = () => readingRow.evaluate((element) => element.getBoundingClientRect().top - element.closest("[data-process-group-scroller]")!.getBoundingClientRect().top);
	const before = await rowOffset();
	await page.getByTestId("grow").click();
	await expect(page.getByTestId("grow")).toHaveAttribute("data-row-count", "38");
	await expect.poll(rowOffset).toBeCloseTo(before, 0);
	await expect.poll(gap).toBeGreaterThan(100);

	// 用户滚回组底后重新跟随，后续窗口替换仍不能再次脱底。
	await body.hover({ position: { x: 40, y: 40 } });
	await page.mouse.wheel(0, 1000);
	await expect.poll(gap).toBeLessThanOrEqual(2);
	await page.getByTestId("grow").click();
	await expect(body.locator(".tool-card").last()).toHaveAttribute("data-message-id", "tool-38");
	await expect.poll(gap).toBeLessThanOrEqual(2);
});

test("新成员比移除的成员短时仍保持跟底", async ({ page }) => {
	await page.goto(`${baseUrl}?live&count=33&height=360`);
	const body = groupBody(page);
	const gap = () => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
	await expect.poll(gap).toBeLessThanOrEqual(2);
	// 首个成员高于新成员：替换后总高度缩小，也不能让浏览器把视口留在旧内容上。
	await body.focus();
	await page.keyboard.press("Home");
	await body.locator('.tool-card[data-message-id="tool-1"]').evaluate((element) => {
		element.style.minHeight = "100px";
	});
	await expect(body.locator('.tool-card[data-message-id="tool-1"]')).toHaveCSS("min-height", "100px");
	await body.hover({ position: { x: 40, y: 40 } });
	await page.mouse.wheel(0, 2000);
	await expect.poll(gap).toBeLessThanOrEqual(2);
	await page.getByTestId("grow").click();
	await expect(body.locator(".tool-card").last()).toHaveAttribute("data-message-id", "tool-33");
	await expect.poll(gap).toBeLessThanOrEqual(2);
});

test("手动重开过程组直接定位到最新内容，并把组底露在会话视口内（跟底保持）", async ({ page }) => {
	await page.goto(`${baseUrl}?live&count=20&height=360`);
	const timeline = page.locator(".message-timeline");
	const head = page.locator("[data-process-group-head]");
	const body = groupBody(page);
	await head.click();
	await expect(body).toHaveCount(0); // aria-expanded 在退场开始时即为 false，组体此时还在收缩。
	await expect(head).toHaveAttribute("aria-expanded", "false");
	await page.getByTestId("bottom").click();
	await expect(page.getByTestId("following")).toHaveText("true");
	await head.click();
	await expect(head).toHaveAttribute("aria-expanded", "true");
	await finishGroupMotion(page);
	// 手动点开与自动展开一致：直接落到底部最新内容，不再从头读。
	await expect.poll(() => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(2);
	// 最新条目不仅要落在组体自己的视口里，还必须落在**外层会话视口**里（输入框上方），不能藏在视口下方。
	await expect
		.poll(() =>
			page.evaluate(() => {
				const viewport = document.querySelector(".message-timeline")?.getBoundingClientRect();
				const last = document.querySelector('.tool-card[data-message-id="tool-19"]')?.getBoundingClientRect();
				return Boolean(viewport && last && last.top >= viewport.top - 1 && last.bottom <= viewport.bottom + 1);
			}),
		)
		.toBe(true);
	await expect(page.getByTestId("following")).toHaveText("true");
	await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(2);
});

test("非跟底读者展开过程组：只把组底露进视口，不重新锁底", async ({ page }) => {
	await page.goto(`${baseUrl}?live&count=20&height=360`);
	const timeline = page.locator(".message-timeline");
	const head = page.locator("[data-process-group-head]");
	const body = groupBody(page);
	await head.click();
	await expect(body).toHaveCount(0);
	await expect(head).toHaveAttribute("aria-expanded", "false");

	// 滚轮上滚解锁跟底，但组头仍在视口内。
	await timeline.hover({ position: { x: 80, y: 120 } });
	await page.mouse.wheel(0, -60);
	await expect(page.getByTestId("following")).toHaveText("false");
	const before = await timeline.evaluate((element) => element.scrollTop);

	await head.click();
	await expect(head).toHaveAttribute("aria-expanded", "true");
	await finishGroupMotion(page);
	await expect
		.poll(() =>
			page.evaluate(() => {
				const viewport = document.querySelector(".message-timeline")?.getBoundingClientRect();
				const last = document.querySelector('.tool-card[data-message-id="tool-19"]')?.getBoundingClientRect();
				return Boolean(viewport && last && last.top >= viewport.top - 1 && last.bottom <= viewport.bottom + 1);
			}),
		)
		.toBe(true);
	// 只向下露底，不把读者重新锁回底部，也不把组头以上滚走。
	await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
	await expect(page.getByTestId("following")).toHaveText("false");
});

test("展开中间多条工具后，标题与本条输出一起滚动，不在顶部或底部悬浮", async ({ page }) => {
	await page.setViewportSize({ width: 1050, height: 900 });
	await page.goto(baseUrl + "?height=700&count=10");
	const body = groupBody(page);
	const cards = body.locator(".tool-card");
	for (const index of [5, 4, 3]) {
		const card = body.locator('.tool-card[data-message-id="tool-' + index + '"]');
		await card.locator("button[aria-expanded]").first().click();
		await expect(card.locator('[role="log"]')).toBeVisible();
	}
	await expect(cards.locator('[data-process-entry-header] button[aria-expanded="true"]')).toHaveCount(3);
	const offset = () =>
		cards.evaluateAll((nodes) =>
			Math.max(
				...nodes.map((card) => {
					const header = card.querySelector("[data-process-entry-header]")!;
					return Math.abs(header.getBoundingClientRect().top - card.getBoundingClientRect().top);
				}),
			),
		);
	await body.hover({ position: { x: 180, y: 240 } });
	const before = await body.evaluate((el) => el.scrollTop);
	await page.mouse.wheel(0, 240);
	await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 150);
	expect(await offset()).toBeLessThan(2);
	for (const edge of ["top", "bottom"]) {
		await body.evaluate((el, edge) => {
			const next = el.querySelector('.tool-card[data-message-id="tool-4"]')!;
			el.scrollTop += next.getBoundingClientRect().top - el.getBoundingClientRect().top - (edge === "bottom" ? el.clientHeight - 40 : 30);
		}, edge);
		const start = await body.evaluate((el) => el.scrollTop);
		const delta = edge === "bottom" ? -100 : 100;
		await page.mouse.wheel(0, delta);
		await expect.poll(() => body.evaluate((el) => el.scrollTop)).not.toBe(start);
		expect(await offset()).toBeLessThan(2);
	}
});

test("展开工具输出时组体不被增长拽到末尾，从标题开始读", async ({ page }) => {
	await page.goto(`${baseUrl}?live&height=360`);
	const body = groupBody(page);
	const card = page.locator(".tool-card").last();
	await expect(card).toBeInViewport();
	// 自动展开可能仍在从 -4px 入场。比较两个稳定落点，而非过渡中的变换坐标。
	await finishGroupMotion(page);
	const innerBefore = await body.evaluate((element) => element.scrollTop);
	const before = await card.evaluate((element) => element.getBoundingClientRect().top);
	await card.locator("button[aria-expanded]").first().click();
	await expect(card.locator('[role="log"]')).toBeVisible();
	await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(innerBefore);
	await expect.poll(() => card.evaluate((element) => element.getBoundingClientRect().top)).toBeCloseTo(before, 0);
});

test("组内长 diff 保留横向滚动，纵向滚轮先滚组体", async ({ page }) => {
	await page.goto(`${baseUrl}?diff&count=2&height=360`);
	const body = groupBody(page);
	const card = await openOutput(page);
	await card.getByRole("button", { name: /result-0\.ts .*Changes/ }).click();
	const diff = card.locator('[data-slot="file-diff-viewport"]');
	await expect.poll(() => diff.evaluate((element) => element.clientHeight)).toBeGreaterThan(800);
	// 组内让位：diff 不自转纵向滚轮，横向照旧可滚。
	expect(await diff.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(2);
	expect(await diff.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(100);
	const before = await body.evaluate((element) => element.scrollTop);
	await diff.hover({ position: { x: 60, y: 80 } });
	await page.mouse.wheel(0, 160);
	await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
});
