import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

process.env.PIDECK_MOCK_SESSION_PER_DECK = "1";

// 侧边任务（sideTask）与主工作区隔离 + 会话画布底色一致的真实链路 E2E：
// - 侧边任务里触发真实 ask_question（mock pi extension_ui_request）时，主区不出现第二张提问卡、不进主区 Tab；
// - 后台 Ask toast「前往会话」与左栏点击侧边任务都只展开右侧侧边任务面板；
// - SideTaskPanel 底板颜色 = 主聊天画布 bg-bg-page = 侧边提问 SideChatSplitPane 底板颜色。

const seedProject = makeSeedProject("SideTaskCanvasE2E");
test.use({
	seedProjects: [seedProject],
	seedSettings: { standbyRuntimeEnabled: false },
	mockSessionInProject: true,
});

test.afterAll(() => {
	try {
		rmSync(seedProject.path, { recursive: true, force: true });
	} catch {
		/* 临时目录清理由系统兜底 */
	}
});

const shotsDir = join(tmpdir(), "pideck-side-task-shots");

async function readBg(locator: ReturnType<Page["locator"]>): Promise<string> {
	return locator.evaluate((el) => getComputedStyle(el).backgroundColor);
}

/** 读取纯工具类 .bg-bg-page 在当前主题 token 下的计算色（即侧边提问根节点用的同一个 utility）。 */
async function readCanvasUtilityColor(window: Page): Promise<string> {
	return window.evaluate(() => {
		const probe = document.createElement("div");
		probe.className = "bg-bg-page";
		probe.style.position = "fixed";
		probe.style.visibility = "hidden";
		document.body.appendChild(probe);
		const color = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return color;
	});
}

async function snap(window: Page, name: string) {
	mkdirSync(shotsDir, { recursive: true });
	// 等字体/动效落定再截，避免半透明过渡帧
	await window.waitForTimeout(450);
	await window.screenshot({ path: join(shotsDir, name) });
}

/** 在主会话最近一条回复段落里建立真实文本选区并派发 pointerup（不依赖像素坐标命中文字行）。 */
async function selectMainAnswerText(window: Page): Promise<boolean> {
	return window.evaluate(() => {
		const containers = Array.from(document.querySelectorAll(".chat-pane .message-timeline [data-message-id]:has([data-final-answer])"));
		const messageEl = containers.at(-1);
		const paragraph = (messageEl?.querySelector("p") ?? messageEl) as HTMLElement | null;
		if (!paragraph) return false;
		paragraph.scrollIntoView({ block: "center" });
		const textNode = paragraph.firstChild;
		if (!textNode || textNode.nodeType !== Node.TEXT_NODE || !textNode.textContent) return false;
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, Math.min(textNode.textContent.length, 24));
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
		return Boolean(selection && !selection.isCollapsed);
	});
}

test("侧边任务 Ask 只在侧边面板渲染、不进主区 Tab，且底板与侧边提问/主聊天画布同色", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });

	// 1. 主工作区打开种子项目的普通会话（与侧边提问 e2e 相同的前置路径）
	await window.getByRole("tab", { name: "项目" }).click();
	const projectRow = window.locator(".conversation", { hasText: "SideTaskCanvasE2E" }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	await projectRow.click();
	await projectRow.hover();
	await projectRow.getByRole("button", { name: "普通会话" }).first().click();
	const mainComposerReady = window.locator(".chat-pane .composer .rich-input");
	await expect(mainComposerReady).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	const mainTabs = window.locator('.session-tabs-bar [data-close-scope="session"]');
	await expect(mainTabs).toHaveCount(1);
	const activeMainTabId = await mainTabs.first().getAttribute("data-close-id");
	expect(activeMainTabId).toBeTruthy();

	// 2. 主会话 Tab 右键 →「新建侧边任务」：右侧抽屉打开侧边任务面板，主区 Tab 不增加
	await mainTabs.first().click({ button: "right" });
	await window.getByRole("menuitem", { name: "新建侧边任务" }).click();

	const sideTaskPanel = window.getByTestId("side-task-panel");
	await expect(sideTaskPanel).toBeVisible({ timeout: 15_000 });
	await expect(mainTabs).toHaveCount(1, "新建侧边任务不得往主区加 Tab");

	const chipTestId = await sideTaskPanel.locator('[data-testid^="side-task-chip-"]').first().getAttribute("data-testid");
	const sideTaskSessionId = chipTestId!.slice("side-task-chip-".length);
	expect(sideTaskSessionId).not.toBe(activeMainTabId);
	const mainSideTaskTabs = window.locator(`.session-tabs-bar [data-close-scope="session"][data-close-id="${sideTaskSessionId}"]`);

	// 3. 在侧边任务里发送 ASK_BATCH_ONE_SELECT，触发真实批量提问 extension_ui_request
	const sideComposer = sideTaskPanel.locator(".composer .rich-input");
	await expect(sideComposer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	await sideComposer.click();
	await window.keyboard.type("ASK_BATCH_ONE_SELECT 分支同步确认");
	await window.keyboard.press("Enter");

	const sideAskBar = sideTaskPanel.locator(".ask-inline-bar");
	await expect(sideAskBar).toBeVisible({ timeout: 20_000 });
	await expect(sideAskBar).toContainText("单选一题");

	// 核心回归：全页面只有这一张 Ask 卡，主区 chat-pane 下 0 张、主区 Tab 栏 0 个侧边任务 Tab
	await expect(window.locator(".ask-inline-bar")).toHaveCount(1);
	await expect(window.locator(".chat-pane .ask-inline-bar")).toHaveCount(0);

	// 在自定义输入框里输入文字，验证没有任何「同步镜像」出现在主区
	const customInput = sideAskBar.locator(".ask-batch-question-body input");
	await customInput.fill("就是跟进最新分支");
	await expect(window.locator(`.chat-pane input[value="就是跟进最新分支"]`)).toHaveCount(0);

	// 4. 后台 Ask toast「前往会话」：只落到侧边任务面板，不把侧边任务拽进主区
	const jumpBtn = window.getByRole("button", { name: "前往会话" });
	await expect(jumpBtn).toBeVisible({ timeout: 10_000 });
	await jumpBtn.click();
	await expect(jumpBtn).toHaveCount(0);
	await expect(sideAskBar).toBeVisible();
	await expect(customInput).toHaveValue("就是跟进最新分支");
	await expect(window.locator(".chat-pane .ask-inline-bar")).toHaveCount(0);
	await expect(mainSideTaskTabs).toHaveCount(0);
	await expect(mainTabs).toHaveCount(1);
	await expect(window.locator(`.session-tabs-bar [data-close-scope="session"][data-close-id="${activeMainTabId}"]`)).toHaveAttribute("aria-selected", "true");

	// 5. 左栏点击侧边任务会话行（带 data-side-task 徽标）：同样只打开侧边任务面板
	const sidebarBadge = window.locator(".chat-list-pane [data-side-task='true']").first();
	await expect(sidebarBadge).toBeVisible();
	await sidebarBadge.click();
	await expect(sideAskBar).toBeVisible();
	await expect(customInput).toHaveValue("就是跟进最新分支");
	await expect(window.locator(".chat-pane .ask-inline-bar")).toHaveCount(0);
	await expect(mainSideTaskTabs).toHaveCount(0);
	await expect(mainTabs).toHaveCount(1);

	// 6. 底板颜色：侧边任务根节点 == 主聊天画布 == .bg-bg-page utility
	const expectedCanvasBg = await readCanvasUtilityColor(window);
	const mainChatBg = await readBg(window.locator(".chat-pane"));
	expect(mainChatBg).toBe(expectedCanvasBg);
	expect(await readBg(sideTaskPanel)).toBe(expectedCanvasBg);
	// 顶部任务芯片条透明，透出同一画布色（与侧边提问顶行一致）
	expect(await readBg(sideTaskPanel.locator(".side-task-strip"))).toBe("rgba(0, 0, 0, 0)");

	// 窄容器下标题不得被右侧状态胶囊/按钮挤成逐字竖排：标题文本行框 ≤ 2 行，且宽度 ≥ 60px
	const titleLayout = await sideAskBar
		.locator("[role='banner'], .bg-muted\\/25")
		.first()
		.locator("div[tabindex='0']")
		.first()
		.evaluate((el) => {
			const range = document.createRange();
			range.selectNodeContents(el);
			const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
			const lines = new Set(rects.map((r) => Math.round(r.top)));
			return { lineCount: lines.size, width: el.getBoundingClientRect().width };
		});
	expect(titleLayout.width).toBeGreaterThan(60);
	expect(titleLayout.lineCount).toBeLessThanOrEqual(2);

	// 实拍 1：宽屏浅色 + 侧边任务 Ask 输入中
	await window.setViewportSize({ width: 1440, height: 900 });
	await snap(window, "01-wide-light-ask-side-task.png");

	// 实拍 2：宽屏暗色
	await window.evaluate(() => {
		document.documentElement.dataset.theme = "dark";
	});
	await expect.poll(() => readBg(sideTaskPanel)).toBe(await readBg(window.locator(".chat-pane")));
	await snap(window, "02-wide-dark-ask-side-task.png");

	// 实拍 3：terminal 样式 + tui 配色 + 绿色 accent（tui 下画布与抽屉 raised 色差最明显）
	await window.evaluate(() => {
		const root = document.documentElement;
		root.dataset.theme = "light";
		root.dataset.appearance = "terminal";
		root.dataset.palette = "tui";
		root.dataset.accent = "green";
	});
	await expect.poll(() => readBg(sideTaskPanel)).toBe("rgb(239, 238, 238)"); // #efeeee = --color-bg-page(tui)
	await expect.poll(() => readBg(window.locator(".chat-pane"))).toBe("rgb(239, 238, 238)");
	await snap(window, "03-tui-green-ask-side-task.png");

	// 实拍 4：窄窗口浅色，检查 Ask 卡不横向溢出侧边任务面板
	await window.evaluate(() => {
		const root = document.documentElement;
		root.dataset.theme = "light";
		delete root.dataset.appearance;
		delete root.dataset.palette;
		delete root.dataset.accent;
	});
	await window.setViewportSize({ width: 980, height: 800 });
	await expect.poll(() => readBg(sideTaskPanel)).toBe(expectedCanvasBg);
	const panelBox = await sideTaskPanel.boundingBox();
	const askBox = await sideAskBar.boundingBox();
	expect(panelBox).not.toBeNull();
	expect(askBox).not.toBeNull();
	expect(askBox!.x).toBeGreaterThanOrEqual(panelBox!.x - 1);
	expect(askBox!.x + askBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1);
	await snap(window, "04-narrow-light-ask-side-task.png");

	// 实拍 4b：壁纸开启（模拟 useAppAppearance 注入的 panelMix 半透明 token + data-bg-image=on）
	await window.setViewportSize({ width: 1440, height: 900 });
	await window.evaluate(() => {
		const root = document.documentElement;
		root.style.setProperty("--app-bg-image", "linear-gradient(135deg, #3b82f6, #a855f7)");
		root.dataset.bgImage = "on";
		const mix = "color-mix(in srgb, #ffffff 30%, transparent)";
		for (const k of ["--color-bg-app", "--color-bg-sidebar", "--color-bg-panel", "--color-bg-page", "--color-background", "--color-card"]) root.style.setProperty(k, mix);
	});
	await expect.poll(() => readBg(sideTaskPanel)).toBe(await readBg(window.locator(".chat-pane")));
	// 与侧边提问同一铺层契约：wallpaper 下两者根节点背景 utility 一致（bg-bg-page）
	expect(await sideTaskPanel.evaluate((el) => el.classList.contains("bg-bg-page"))).toBe(true);
	await snap(window, "04b-wallpaper-side-task.png");
	await window.evaluate(() => {
		const root = document.documentElement;
		delete root.dataset.bgImage;
		root.style.removeProperty("--app-bg-image");
		for (const k of ["--color-bg-app", "--color-bg-sidebar", "--color-bg-panel", "--color-bg-page", "--color-background", "--color-card"]) root.style.removeProperty(k);
	});
	await expect.poll(() => readBg(sideTaskPanel)).toBe(expectedCanvasBg);

	// 7. 提交侧边任务的 Ask（释放 mock pi 挂起），再让它落稳回答
	await window.setViewportSize({ width: 1440, height: 900 });
	await sideAskBar.locator(".ask-batch-question-body").getByRole("button", { name: "提交", exact: true }).click();
	await expect(sideAskBar).toHaveCount(0, { timeout: 20_000 });
	await expect(sideTaskPanel.locator(".message-timeline")).toContainText("就是跟进最新分支", { timeout: 20_000 });

	// 8. 在主会话里发一轮普通消息拿到回复，划选回复打开「侧边提问」面板，直接对比两者的真实渲染底色
	const mainComposer = window.locator(".chat-pane .composer .rich-input");
	await mainComposer.click();
	await window.keyboard.type("给一句普通回复");
	await window.keyboard.press("Enter");
	await expect.poll(() => selectMainAnswerText(window), { timeout: 20_000 }).toBe(true);
	const sideChatToolbarBtn = window.locator('[data-quote-toolbar="true"] [data-quote-action="side-chat"]');
	await expect(sideChatToolbarBtn).toBeVisible({ timeout: 5_000 });
	await sideChatToolbarBtn.click();

	const sideChatPanel = window.getByTestId("side-chat-split-pane");
	await expect(sideChatPanel).toBeVisible({ timeout: 15_000 });
	await expect.poll(() => readBg(sideChatPanel)).toBe(expectedCanvasBg);
	await snap(window, "05-sidechat-canvas-reference.png");
	const sideChatBg = await readBg(sideChatPanel);

	// 再点回侧边任务面板：两块面板的渲染底色必须完全一致
	await sidebarBadge.click();
	await expect(sideTaskPanel.locator(".composer .rich-input")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
	await expect(sideTaskPanel).toBeVisible();
	expect(await readBg(sideTaskPanel)).toBe(sideChatBg);
	await snap(window, "06-side-task-same-canvas-as-sidechat.png");
});
