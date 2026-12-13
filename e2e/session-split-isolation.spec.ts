import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 分屏隔离：在一栏里跳转，另一栏的视口不得移动。
 *
 * 入口不是菜单——是把会话 Tab 拖到聊天区边缘（见 SessionSplitStage.tsx:27 的拖拽判定与
 * utils/sessionSplitEdge.ts:186 的 canAcceptSplitDrop）。所以这个用例不模拟鼠标拖拽，
 * 而是按实现读取的同一份数据构造 drop：DataTransfer 里放 SESSION_TAB_DRAG_MIME + 被拖会话 id，
 * 落在目标栏的右边缘（单栏时必须给 edge，否则 canAcceptSplitDrop 直接拒绝）。
 */
const project = makeSeedProject("SplitIsolation");

const message = (id: string, parentId: string, role: string, text: string) => ({
	id,
	parentId,
	type: "message",
	message: { role, content: [{ type: "text", text }] },
});

/** 造一段够长的会话：内容必须超过视口高度，否则「另一栏没动」可能只是因为它根本滚不动。 */
const buildEntries = (prefix: string, question: string, rounds: number) => {
	const rows: unknown[] = [{ id: `${prefix}-session`, type: "session" }];
	let parent = `${prefix}-session`;
	for (let round = 1; round <= rounds; round += 1) {
		const userId = `${prefix}-u${round}`;
		const assistantId = `${prefix}-a${round}`;
		rows.push(message(userId, parent, "user", `${question}，第 ${round} 个问题`));
		rows.push(message(assistantId, userId, "assistant", `${question}，第 ${round} 个回答：` + "这一段用来把这一轮撑到超过一屏，方便检查滚动位置。".repeat(18)));
		parent = assistantId;
	}
	return rows;
};

const fileA = { projectPath: project.path, fileName: "split-a.jsonl", entries: buildEntries("a", "会话甲", 8) };
const fileB = { projectPath: project.path, fileName: "split-b.jsonl", entries: buildEntries("b", "会话乙", 12) };

test.use({
	seedProjects: [project],
	// ≥2 个元素会被 test.use 当成元组截断，必须用函数式覆盖。
	seedSessionFiles: async ({}, use) => use([fileA, fileB]),
});

const openSeededSession = async (window: import("@playwright/test").Page, title: string) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	if ((await window.locator(".conversation", { hasText: title }).count()) === 0) await projectRow.click();
	const sessionRow = window.locator(".conversation", { hasText: title }).first();
	await expect(sessionRow).toBeVisible({ timeout: 30_000 });
	await sessionRow.click();
	await expect(window.locator(".message-timeline").first()).toBeVisible({ timeout: 30_000 });
};

test("a jump in one pane must not move the other pane", async ({ window }) => {
	test.setTimeout(180_000);
	// 侧栏点历史会话是「在当前 Tab 打开」，不会新增 Tab；而 canAcceptSplitDrop 在单栏时
	// 只要求「拖的会话 ≠ 目标会话」（sessionSplitEdge.ts:197-200）。所以先打开乙拿到它的
	// session id，再打开甲，然后把这个 id 当作被拖会话 drop 到甲上——与真实拖拽读的是同一份数据。
	await openSeededSession(window, "会话乙");
	const draggedSessionId = await window.locator('[role="tab"][data-session-id]').first().getAttribute("data-session-id");
	expect(draggedSessionId, "被拖会话必须有稳定 id（drop 处理读的是 dataTransfer 里的这个值）").toBeTruthy();
	await openSeededSession(window, "会话甲");

	const soloPane = window.locator("[data-split-session-id]").first();
	await expect(soloPane).toBeVisible({ timeout: 20_000 });
	const paneAId = await soloPane.getAttribute("data-split-session-id");
	expect(paneAId, "单栏也带 data-split-session-id（SessionSplitStage.tsx:244），drop 目标就靠它").toBeTruthy();
	expect(draggedSessionId, "拖的会话必须不是目标会话，否则单栏门控要求 tabCount>1").not.toBe(paneAId);

	await soloPane.evaluate((node, dragged) => {
		const rect = node.getBoundingClientRect();
		const dataTransfer = new DataTransfer();
		// 必须与 utils/sessionSplitEdge.ts:47 的 SESSION_TAB_DRAG_MIME 完全一致，否则 isSessionTabDrag 判 false。
		dataTransfer.setData("text/pideck-session-tab", dragged);
		node.dispatchEvent(
			new DragEvent("drop", {
				bubbles: true,
				cancelable: true,
				clientX: rect.right - 8,
				clientY: rect.top + rect.height / 2,
				dataTransfer,
			}),
		);
	}, draggedSessionId ?? "");

	await expect(window.locator(".session-split-panel")).toHaveCount(2, { timeout: 20_000 });
	const paneOf = (id: string) => window.locator(`[data-split-session-id="${id}"] .message-timeline`).first();
	const timelines = window.locator("[data-split-session-id] .message-timeline");
	await expect(timelines).toHaveCount(2, { timeout: 20_000 });

	const otherPane = window.locator(`[data-split-session-id]:not([data-split-session-id="${paneAId}"]) .message-timeline`).first();
	// 乙栏必须有可滚动空间，否则「没动」可能只是滚不动。
	await expect.poll(async () => otherPane.evaluate((node) => node.scrollHeight - node.clientHeight), { timeout: 30_000 }).toBeGreaterThan(200);
	const otherBefore = await otherPane.evaluate((node) => Math.round(node.scrollTop));

	// A 栏跳转：点它自己的大纲刻度（真实跳转链路，不是改 scrollTop）。
	// 取靠前的刻度而不是第一根：第一根可能是「最新一轮」，会话本来就在底部，跳了也不动。
	const tickA = window.locator(`[data-split-session-id="${paneAId}"] .outline-hover [data-slot="preview-rail-item"]`);
	const paneATimeline = paneOf(paneAId ?? "");
	await expect.poll(async () => tickA.count(), { timeout: 20_000 }).toBeGreaterThan(2);
	await expect.poll(async () => paneATimeline.evaluate((node) => node.scrollHeight - node.clientHeight), { timeout: 30_000 }).toBeGreaterThan(400);
	const aBefore = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
	await tickA.nth(1).click();
	await expect.poll(async () => Math.abs((await paneATimeline.evaluate((node) => node.scrollTop)) - aBefore) > 40, { timeout: 30_000 }).toBe(true);

	const otherAfter = await otherPane.evaluate((node) => Math.round(node.scrollTop));
	expect(otherAfter, "另一栏视口不得被带动：前 " + otherBefore + " 后 " + otherAfter).toBe(otherBefore);

	// 「跳转是乱的」的另一种形态：连续点两根刻度后，视口在收敛完之后还在慢慢漂。
	// 判据：第二次点击 → 等收敛（连续两帧 scrollTop 相同）→ 再等 1.5s，scrollTop 必须一字不变。
	const waitSettled = async () =>
		expect
			.poll(
				async () => {
					const first = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
					await window.waitForTimeout(300);
					const second = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
					return first === second;
				},
				{ timeout: 20_000, intervals: [300, 500, 800] },
			)
			.toBe(true);
	const beforeSecond = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
	await tickA.nth(2).click();
	await expect.poll(async () => Math.abs((await paneATimeline.evaluate((node) => node.scrollTop)) - beforeSecond) > 40, { timeout: 30_000 }).toBe(true);
	await waitSettled();
	const settled = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
	await window.waitForTimeout(1500);
	expect(await paneATimeline.evaluate((node) => Math.round(node.scrollTop)), "收敛后不得再漂：上一次 settle 循环必须被下一次跳转取消").toBe(settled);
	expect(await otherPane.evaluate((node) => Math.round(node.scrollTop)), "第二次跳转同样不得带动另一栏").toBe(otherBefore);

	// 换入口：会话内查找（命中走 jumpToMessage 的 focusText 分支，与刻度不是同一条路径）。
	// 同一条隔离性质必须在两个入口上都成立，否则「分屏不串栏」只对刻度成立。
	const findButtonA = window.locator(`[data-split-session-id="${paneAId}"] button[aria-label="在当前会话中查找"]`).first();
	await expect(findButtonA).toBeVisible({ timeout: 20_000 });
	await findButtonA.click();
	const findInput = window.locator('[role="dialog"][aria-label="在当前会话中查找"] input').first();
	await expect(findInput).toBeVisible({ timeout: 20_000 });
	// sidecar 首次调用是预热期（返回 0），所以填词后要 poll 到命中列表出现。
	await findInput.fill("会话甲，第 3 个问题");
	await expect.poll(async () => window.locator("[data-find-index]").count(), { timeout: 90_000, intervals: [500, 1000, 2000] }).toBeGreaterThan(0);
	const beforeFind = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
	await window.locator("[data-find-index]").first().click();
	await expect.poll(async () => Math.abs((await paneATimeline.evaluate((node) => node.scrollTop)) - beforeFind) > 40, { timeout: 30_000 }).toBe(true);
	expect(await otherPane.evaluate((node) => Math.round(node.scrollTop)), "会话内查找跳转同样不得带动另一栏").toBe(otherBefore);

	// 反方向：在**非焦点**的那一栏点刻度跳转，焦点栏同样不得被动。
	// 只测一个方向（甲→乙）会漏掉「只有焦点栏才正确」的实现。
	const tickOther = window.locator(`[data-split-session-id]:not([data-split-session-id="${paneAId}"]) .outline-hover [data-slot="preview-rail-item"]`);
	await expect.poll(async () => tickOther.count(), { timeout: 20_000 }).toBeGreaterThan(2);
	const aBeforeReverse = await paneATimeline.evaluate((node) => Math.round(node.scrollTop));
	const otherBeforeReverse = await otherPane.evaluate((node) => Math.round(node.scrollTop));
	await tickOther.nth(1).click();
	await expect.poll(async () => Math.abs((await otherPane.evaluate((node) => node.scrollTop)) - otherBeforeReverse) > 40, { timeout: 30_000 }).toBe(true);
	expect(await paneATimeline.evaluate((node) => Math.round(node.scrollTop)), "在另一栏跳转，焦点栏视口不得移动").toBe(aBeforeReverse);
});
// 分屏下两栏各自有刻度：滚动一栏不得改写另一栏的「当前活动刻度」。
// 依赖类型视角：活动态必须来自各自时间线的 run 列表；若读同一个全局 atom，
// 两栏就会互相改写——这条判据专门抓那种「两处写一份真值」的实现。
test("scroll in one pane must not change the other pane's active tick", async ({ window }) => {
	test.setTimeout(180_000);
	await openSeededSession(window, "会话乙");
	const draggedSessionId = await window.locator('[role="tab"][data-session-id]').first().getAttribute("data-session-id");
	expect(draggedSessionId, "被拖会话必须有稳定 id").toBeTruthy();
	await openSeededSession(window, "会话甲");
	const soloPane = window.locator("[data-split-session-id]").first();
	await expect(soloPane).toBeVisible({ timeout: 20_000 });
	const paneAId = await soloPane.getAttribute("data-split-session-id");
	await soloPane.evaluate((node, dragged) => {
		const rect = node.getBoundingClientRect();
		const dataTransfer = new DataTransfer();
		dataTransfer.setData("text/pideck-session-tab", dragged);
		node.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: rect.right - 8, clientY: rect.top + rect.height / 2, dataTransfer }));
	}, draggedSessionId ?? "");
	await expect(window.locator(".session-split-panel")).toHaveCount(2, { timeout: 20_000 });

	const paneSelector = '[data-split-session-id="' + paneAId + '"]';
	const otherPaneSelector = '[data-split-session-id]:not([data-split-session-id="' + paneAId + '"]) ';
	const activeTickOf = async (selector: string) => {
		const tick = window.locator(selector + '[data-slot="preview-rail-item"][aria-current]').first();
		return (await tick.count()) === 0 ? null : tick.getAttribute("aria-label");
	};
	await expect.poll(async () => (await activeTickOf(paneSelector + " ")) !== null, { timeout: 20_000 }).toBe(true);
	const aBefore = await activeTickOf(paneSelector + " ");
	const otherBefore = await activeTickOf(otherPaneSelector);

	const otherTimeline = window.locator(otherPaneSelector + ".message-timeline").first();
	await expect.poll(async () => otherTimeline.evaluate((node) => node.scrollHeight - node.clientHeight), { timeout: 30_000 }).toBeGreaterThan(200);
	const otherTopBefore = await otherTimeline.evaluate((node) => Math.round(node.scrollTop));
	await otherTimeline.hover();
	await window.mouse.wheel(0, -800);
	await expect.poll(async () => Math.abs((await otherTimeline.evaluate((node) => node.scrollTop)) - otherTopBefore) > 100, { timeout: 10_000 }).toBe(true);
	await window.waitForTimeout(800);

	expect(await activeTickOf(paneSelector + " "), "甲栏的活动刻度不得因乙栏滚动而改变").toBe(aBefore);
	// 乙栏自己的活动刻度允许改变（它跟随自己的滚动）；这里只断言甲栏不受影响。
});
