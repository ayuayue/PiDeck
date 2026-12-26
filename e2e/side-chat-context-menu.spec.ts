import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CDPSession, Locator, Page } from "@playwright/test";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

// 同项目里主会话与侧边会话要各自用独立的 mock 会话文件（见 mock-pi.cjs 的 deckSessionKey）。
process.env.PIDECK_MOCK_SESSION_PER_DECK = "1";

const seedProject = makeSeedProject("SideChatE2E");
writeFileSync(join(seedProject.path, "demo.ts"), ['export type State = "idle" | "run" | "done";', "export function nextState(s: State) {", '	if (s === "idle") return "run";', '	if (s === "run") return "done";', "	return s;", "}", ""].join("\n"), "utf8");

// standby 池化进程不带 PIDECK_SESSION_ID，会让两个 mock 会话撞同一个文件；关掉确保同项目双会话隔离。
// mockSessionInProject 让 RPC sessionFile 与历史扫描目录共享同一路径，保持左侧栏干净。
test.use({ seedProjects: [seedProject], seedSettings: { standbyRuntimeEnabled: false }, mockSessionInProject: true });

test.afterAll(() => {
	try {
		rmSync(seedProject.path, { recursive: true, force: true });
	} catch {
		/* 临时目录清理由系统兜底 */
	}
});

const slowDemo = process.env.PIDECK_DEMO_SLOW === "1";
const shotsDir = process.env.PIDECK_DEMO_SHOTS;

async function pause(window: Page, ms: number): Promise<void> {
	if (slowDemo) await window.waitForTimeout(ms);
}

async function snap(window: Page, name: string): Promise<void> {
	if (!shotsDir) return;
	mkdirSync(shotsDir, { recursive: true });
	await window.waitForTimeout(300);
	await window.screenshot({ path: join(shotsDir, `${name}.png`) });
}

async function dragSelect(window: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
	await window.mouse.move(from.x, from.y);
	await window.mouse.down();
	await window.mouse.move(to.x, to.y, { steps: 12 });
	await window.mouse.up();
}

async function answerParagraphRect(window: Page) {
	let latest: { x: number; y: number; width: number; height: number } | null = null;
	await expect
		.poll(
			async () => {
				latest = await window.evaluate(() => {
					const paragraph = document.querySelector(".message-timeline [data-final-answer] p");
					if (!(paragraph instanceof HTMLElement)) return null;
					paragraph.scrollIntoView({ block: "center" });
					const rect = paragraph.getBoundingClientRect();
					if (rect.width < 40 || rect.height <= 0) return null;
					if (rect.top < 8 || rect.bottom > window.innerHeight - 8) return null;
					return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
				});
				return latest;
			},
			{ timeout: 15_000 },
		)
		.not.toBeNull();
	if (!latest) throw new Error("final answer paragraph rect unavailable");
	return latest;
}

async function startProjectSession(window: Page): Promise<Locator> {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	const projectRow = window.locator(".conversation", { hasText: "SideChatE2E" }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	await projectRow.click();
	await projectRow.hover();
	await projectRow.getByRole("button", { name: "普通会话" }).first().click();
	const composer = window.locator(".composer .rich-input").first();
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	return composer;
}

async function encodeScreencastToWebm(window: Page, frames: Array<{ data: string; ts: number }>): Promise<Buffer> {
	const base64 = await window.evaluate(async (rawFrames) => {
		const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8") ? "video/webm;codecs=vp8" : "video/webm";
		const loadImg = (b64: string) =>
			new Promise<HTMLImageElement>((resolve, reject) => {
				const img = new Image();
				img.onload = () => resolve(img);
				img.onerror = reject;
				img.src = `data:image/jpeg;base64,${b64}`;
			});
		const firstImg = await loadImg(rawFrames[0].data);
		const canvas = document.createElement("canvas");
		canvas.width = firstImg.naturalWidth || 1280;
		canvas.height = firstImg.naturalHeight || 800;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("2d context unavailable");
		ctx.drawImage(firstImg, 0, 0);
		const stream = canvas.captureStream(30);
		const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 });
		const chunks: BlobPart[] = [];
		recorder.ondataavailable = (event) => {
			if (event.data.size > 0) chunks.push(event.data);
		};
		const stopped = new Promise<void>((resolve) => {
			recorder.onstop = () => resolve();
		});
		recorder.start(200);
		for (let i = 0; i < rawFrames.length; i += 1) {
			const img = i === 0 ? firstImg : await loadImg(rawFrames[i].data);
			ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
			const nextTs = i + 1 < rawFrames.length ? rawFrames[i + 1].ts : rawFrames[i].ts + 1000;
			const waitMs = Math.min(800, Math.max(40, nextTs - rawFrames[i].ts));
			await new Promise((r) => setTimeout(r, waitMs));
		}
		if (recorder.state === "recording") recorder.stop();
		await stopped;
		const blob = new Blob(chunks, { type: mimeType });
		const buf = new Uint8Array(await blob.arrayBuffer());
		let bin = "";
		for (let i = 0; i < buf.length; i += 0x8000) {
			bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
		}
		return btoa(bin);
	}, frames);
	return Buffer.from(base64, "base64");
}

test("精简发送菜单 + 划选浮条弹出中间栏一次性侧边提问 + 编辑器划选 + 带回主线", async ({ window }) => {
	test.setTimeout(180_000);
	const videoOutPath = process.env.PIDECK_DEMO_VIDEO;
	const frames: Array<{ data: string; ts: number }> = [];
	let cdp: CDPSession | null = null;
	if (videoOutPath) {
		let lastTs = 0;
		cdp = await window.context().newCDPSession(window);
		cdp.on("Page.screencastFrame", (ev) => {
			const now = Date.now();
			// 限流到 ≤10fps 且封顶 360 帧，避免高频动画帧拖慢末尾编码
			if (now - lastTs >= 100 && frames.length < 360) {
				lastTs = now;
				frames.push({ data: ev.data, ts: now });
			}
			void cdp?.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => undefined);
		});
		await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: 1280, maxHeight: 800, everyNthFrame: 3 });
	}

	const mainComposer = await startProjectSession(window);
	const sendControls = window.locator(".composer-send-controls").first();
	const splitTrigger = sendControls.getByRole("button", { name: "选择运行中发送方式" });

	// 1. 空闲态：空白时拆分箭头禁用；有输入即可展开两种发送方式，无「并行发送」
	await expect(splitTrigger).toBeVisible();
	await expect(splitTrigger).toBeDisabled();
	await mainComposer.click();
	await window.keyboard.insertText("测试空闲态");
	await expect(splitTrigger).toBeEnabled();
	await splitTrigger.click();
	const idleSendMenu = window.locator("[data-slot='dropdown-menu-content']");
	await expect(idleSendMenu.getByText("加入当前回合")).toBeVisible();
	await expect(idleSendMenu.getByText("排队到下一轮")).toBeVisible();
	await expect(idleSendMenu.getByText("并行发送")).toHaveCount(0);
	await window.keyboard.press("Escape");
	await pause(window, 400);
	await mainComposer.click();
	await window.keyboard.press("Control+a");
	await window.keyboard.press("Delete");

	// 2. 忙碌态且有输入内容：仅保留「加入当前回合」与「排队到下一轮」，无「并行发送」
	await mainComposer.click();
	await window.keyboard.insertText("SLOW 帮我分析一下状态流转");
	await window.keyboard.press("Enter");
	await expect(window.locator(".message-timeline [data-live-answer]")).toBeVisible({ timeout: 20_000 });
	await mainComposer.click();
	await window.keyboard.insertText("补充一点");
	await expect(splitTrigger).toBeVisible({ timeout: 10_000 });
	await splitTrigger.click();
	const sendMenu = window.locator("[data-slot='dropdown-menu-content']");
	await expect(sendMenu.getByText("加入当前回合")).toBeVisible();
	await expect(sendMenu.getByText("排队到下一轮")).toBeVisible();
	await expect(sendMenu.getByText("并行发送")).toHaveCount(0);
	await pause(window, 700);
	await snap(window, "1-busy-split-menu");
	await window.keyboard.press("Escape");
	await mainComposer.click();
	await window.keyboard.press("Control+a");
	await window.keyboard.press("Delete");

	// 等待主回答落稳
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline.locator(".turn-row--complete")).toHaveCount(1, { timeout: 60_000 });
	await expect(timeline.locator("[data-live-answer]")).toHaveCount(0, { timeout: 30_000 });
	await pause(window, 600);

	// 3. 划选主回答文字 → 直接弹出划选浮条（含「侧边提问」），不走右键
	const rectForSelect = await answerParagraphRect(window);
	const selectY = rectForSelect.y + rectForSelect.height / 2;
	await dragSelect(window, { x: rectForSelect.x + 12, y: selectY }, { x: rectForSelect.x + Math.min(180, rectForSelect.width - 8), y: selectY });
	const selectionToolbar = window.locator('[data-quote-toolbar="true"]');
	await expect(selectionToolbar).toBeVisible({ timeout: 5_000 });
	const sideChatToolbarBtn = selectionToolbar.locator('[data-quote-action="side-chat"]');
	await expect(sideChatToolbarBtn).toBeVisible();
	await pause(window, 700);
	await snap(window, "2-selection-toolbar");

	// 点击浮条「侧边提问」→ 统一右侧边栏平滑弹出并打开「侧边提问」Tab
	await sideChatToolbarBtn.click();
	const drawer = window.locator(".detail-drawer");
	await expect(drawer).toHaveAttribute("data-open", "true", { timeout: 15_000 });
	const sideSplit = window.getByTestId("side-chat-split-pane");
	await expect(sideSplit).toBeVisible({ timeout: 15_000 });
	await expect(window.getByTestId("side-task-panel")).toHaveCount(0);
	await expect(sideSplit.getByText("在不打断主会话的情况下发起侧边提问")).toBeVisible({ timeout: 5_000 });
	const sideComposer = sideSplit.locator(".composer .rich-input");
	await expect(sideComposer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	await expect(sideSplit.locator(".composer .input-chip--quote")).toHaveCount(1, { timeout: 5_000 });

	// 同一条未发出的草稿期间再次划选主回答 → 仍复用同一个 Tab，并将第 2 段引用追加进输入框
	const rectForSelect2 = await answerParagraphRect(window);
	const secondFromX = rectForSelect2.x + Math.round(rectForSelect2.width * 0.35);
	const secondToX = rectForSelect2.x + Math.max(Math.round(rectForSelect2.width * 0.35) + 48, rectForSelect2.width - 12);
	await dragSelect(window, { x: secondFromX, y: rectForSelect2.y + Math.min(10, rectForSelect2.height / 2) }, { x: secondToX, y: rectForSelect2.y + Math.min(10, rectForSelect2.height / 2) });
	await expect(selectionToolbar).toBeVisible({ timeout: 5_000 });
	await sideChatToolbarBtn.click();
	await expect(drawer.locator('[data-testid^="side-chat-tab-"]')).toHaveCount(1, { timeout: 5_000 });
	await expect(sideSplit.locator(".composer .input-chip--quote")).toHaveCount(2, { timeout: 5_000 });
	await expect(sideComposer).toBeFocused({ timeout: 5_000 });
	// 左栏保持干净：没有为侧边提问新增会话行
	await expect(window.locator(".conversation")).toHaveCount(2, { timeout: 5_000 });
	await pause(window, 700);
	await snap(window, "3-side-split-empty");

	// 4. 在侧边分栏第 1 轮追问并点「带回主线」→ 主输入框插入第 1 轮引用 chip、按钮锁成「已带回」、侧边不自动关闭；
	//    继续在侧边聊第 2 轮 → 按钮自动重新亮出「带回新增 1 轮」，再点只追加第 2 轮引用 chip（不重复第 1 轮）。
	await window.keyboard.insertText("展开解释一下");
	await window.keyboard.press("Enter");
	const sideAnswer = sideSplit.locator(".message-timeline [data-final-answer]").last();
	await expect(sideAnswer).toContainText("Mock 回复", { timeout: 30_000 });
	await expect(sideSplit.locator(".turn-row--complete")).toHaveCount(1, { timeout: 60_000 });
	await expect(drawer.locator('[data-testid^="side-chat-tab-"]').first()).toContainText("展开解释一下", { timeout: 5_000 });
	await expect(sideSplit.getByTestId("side-chat-promote")).toBeVisible({ timeout: 5_000 });
	await expect(sideSplit.getByTestId("side-chat-delete")).toBeVisible({ timeout: 5_000 });
	const firstSideUserTurn = sideSplit.locator("article.user-turn").first();
	await expect(firstSideUserTurn).toContainText("展开解释一下");
	await expect(firstSideUserTurn).not.toContainText("主会话上下文");
	await expect(firstSideUserTurn).not.toContainText("<pideck_side_context");
	await expect(window.locator("text=<pideck_side_context")).toHaveCount(0);
	await expect(window.locator(".conversation", { hasText: "<quoted_context" })).toHaveCount(0);

	const insertBtn = window.getByTestId("side-chat-insert-origin");
	await expect(insertBtn).toBeEnabled({ timeout: 10_000 });
	await expect(insertBtn).toContainText("带回主线", { timeout: 10_000 });
	await insertBtn.click();
	const mainQuotes = mainComposer.locator(".input-chip--quote");
	await expect(mainQuotes).toHaveCount(1, { timeout: 5_000 });
	await expect(mainQuotes.nth(0)).toContainText("侧边讨论（第1轮）");
	await expect(insertBtn).toBeDisabled({ timeout: 5_000 });
	await expect(insertBtn).toContainText("已带回");
	await expect(sideSplit).toBeVisible();

	// 继续在侧边分栏追问第 2 轮 → 游标增量解锁「带回新增 1 轮」
	await sideComposer.click();
	await window.keyboard.insertText("再补充一下边界情况");
	await window.keyboard.press("Enter");
	await expect(sideSplit.locator(".turn-row--complete")).toHaveCount(2, { timeout: 60_000 });
	await expect(sideSplit.locator("[data-live-answer]")).toHaveCount(0, { timeout: 30_000 });
	await expect(insertBtn).toBeEnabled({ timeout: 10_000 });
	await expect(insertBtn).toContainText("带回新增 1 轮");
	await insertBtn.click();
	await expect(mainQuotes).toHaveCount(2, { timeout: 5_000 });
	await expect(mainQuotes.nth(1)).toContainText("侧边讨论（第2轮）");
	await expect(insertBtn).toBeDisabled({ timeout: 5_000 });
	await expect(insertBtn).toContainText("已带回");
	await pause(window, 800);
	await snap(window, "4-side-split-replied");

	// 在主线发送这两颗增量引用 chip，校验气泡里的 chip 分别只含各自轮次问答（不漏不重）
	await mainComposer.click();
	await window.keyboard.insertText("结合侧边讨论继续");
	await window.keyboard.press("Enter");
	const mainSecondUserTurn = timeline.locator("article.user-turn").nth(1);
	await expect(mainSecondUserTurn).toBeVisible({ timeout: 15_000 });
	const sentMainQuotes = mainSecondUserTurn.locator(".input-chip--quote");
	await expect(sentMainQuotes).toHaveCount(2, { timeout: 5_000 });
	const firstQuoteTitle = await sentMainQuotes.nth(0).getAttribute("title");
	const secondQuoteTitle = await sentMainQuotes.nth(1).getAttribute("title");
	expect(firstQuoteTitle).toContain("展开解释一下");
	expect(firstQuoteTitle).toContain("Mock 回复");
	expect(firstQuoteTitle).not.toContain("再补充一下边界情况");
	expect(secondQuoteTitle).toContain("再补充一下边界情况");
	expect(secondQuoteTitle).toContain("Mock 回复");
	expect(secondQuoteTitle).not.toContain("展开解释一下");
	await expect(timeline.locator(".turn-row--complete")).toHaveCount(2, { timeout: 60_000 });
	await expect(timeline.locator("[data-live-answer]")).toHaveCount(0, { timeout: 30_000 });

	// 5. 通过右侧边栏「+」启动台打开文件面板，打开 demo.ts，选中第 2-4 行 → 弹出编辑器划选浮条
	await window.getByTestId("drawer-rail-add").click();
	await window.getByTestId("drawer-launcher-files").click();
	await drawer
		.getByRole("button", { name: /刷新/ })
		.first()
		.click()
		.catch(() => undefined);
	const demoRow = drawer.locator(".file-node-row", { hasText: "demo.ts" }).first();
	await expect(demoRow).toBeVisible({ timeout: 15_000 });
	await demoRow.click();

	const cmContent = window.locator(".file-diff-body .cm-content").first();
	await expect(cmContent).toBeVisible({ timeout: 15_000 });
	// 窄分栏下代码行会软折行，按逻辑 .cm-line 元素起止拖选确保稳定命中第 2-4 行（也更贴近真实划选）。
	const cmLines = cmContent.locator(".cm-line");
	await expect(cmLines.nth(3)).toBeVisible({ timeout: 10_000 });
	const line2Box = await cmLines.nth(1).boundingBox();
	const line4Box = await cmLines.nth(3).boundingBox();
	if (!line2Box || !line4Box) throw new Error("demo.ts .cm-line boundingBox unavailable");
	await dragSelect(window, { x: line2Box.x + 2, y: line2Box.y + 6 }, { x: line4Box.x + Math.max(20, line4Box.width - 4), y: line4Box.y + line4Box.height - 6 });

	const editorToolbar = window.locator('[data-editor-selection-toolbar="true"]');
	await expect(editorToolbar).toBeVisible({ timeout: 5_000 });
	const editorSideBtn = editorToolbar.locator('[data-editor-action="side-chat"]');
	await expect(editorSideBtn).toContainText("侧边提问（第 2-4 行）");
	await pause(window, 700);
	await snap(window, "5-editor-selection-pill");

	// 6. Tab 1 已有对话 → 点击编辑器「侧边提问（第 2-4 行）」自动新开第 2 个侧边 Tab 并填入 @demo.ts:2-4
	await editorSideBtn.click();
	await expect(drawer.locator('[data-testid^="side-chat-tab-"]')).toHaveCount(2, { timeout: 5_000 });
	await expect(sideSplit.locator(".composer")).toContainText("demo.ts:2-4", { timeout: 5_000 });
	await pause(window, 800);
	await snap(window, "6-multi-tab-and-editor-ref");

	// 转正会切换主会话；另一条临时提问仍属于原会话，不能串到新主线。
	const origin = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	if (!origin) throw new Error("未找到侧边提问的来源会话");
	await drawer.locator('[data-testid^="side-chat-tab-"]', { hasText: "展开解释一下" }).first().click();
	await expect(sideSplit.getByTestId("side-chat-promote")).toBeVisible({ timeout: 5_000 });
	await sideSplit.getByTestId("side-chat-promote").click();
	await expect(drawer.locator('[data-testid^="side-chat-tab-"]')).toHaveCount(0, { timeout: 5_000 });
	await expect(window.locator(".conversation")).toHaveCount(3, { timeout: 10_000 });
	await expect(window.locator(".conversation", { hasText: "展开解释一下" })).toHaveCount(1, { timeout: 5_000 });
	await expect(window.locator(".conversation", { hasText: "<quoted_context" })).toHaveCount(0);
	await expect(timeline).toContainText("展开解释一下", { timeout: 10_000 });
	await pause(window, 800);
	await snap(window, "7-promoted-to-sidebar");

	// 切回原会话后，编辑器引用及唯一剩余的临时提问应同时恢复。
	await window.locator(`[data-sidebar-removal-id="${origin}"] .history-session-row`).click();
	await expect(drawer.locator('[data-testid^="side-chat-tab-"]')).toHaveCount(1, { timeout: 5_000 });
	// 切回时不抢走当前文件页焦点，点回原提问才显示它的草稿。
	await expect(drawer.getByTestId("drawer-rail-files")).toHaveAttribute("aria-selected", "true");
	await drawer.locator('[data-testid^="side-chat-tab-"]').click();
	await expect(sideSplit.locator(".composer")).toContainText("demo.ts:2-4");
	await sideSplit.getByTestId("side-chat-delete").click();
	await expect(drawer.locator('[data-testid^="side-chat-tab-"]')).toHaveCount(0, { timeout: 10_000 });
	await expect(window.locator(".conversation")).toHaveCount(3, { timeout: 5_000 });

	if (cdp && videoOutPath) {
		await cdp.send("Page.stopScreencast").catch(() => undefined);
		const tailShot = await window.screenshot({ type: "jpeg", quality: 88 });
		frames.push({ data: tailShot.toString("base64"), ts: Date.now() });
		const webm = await encodeScreencastToWebm(window, frames);
		mkdirSync(dirname(videoOutPath), { recursive: true });
		writeFileSync(videoOutPath, webm);
	}
});
