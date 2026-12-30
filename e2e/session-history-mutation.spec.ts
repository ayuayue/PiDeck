import assert from "node:assert/strict";
import { test, expect } from "./mock-pi-fixture";
import type { Page } from "@playwright/test";
import type { PiDesktopApi } from "../src/preload";

/**
 * 历史消息编辑/删除/重发 E2E（回归：2026-11 用户反馈「删除后消息没有删除、还重复了」）。
 *
 * 覆盖的决策矩阵（见 src/renderer/src/utils/sessionHistoryMutationPolicy.ts）：
 * - 有会话文件 + agent 运行中：删除/编辑/重发 → 弹「先停止 Agent」确认 → 停止 →
 *   改 JSONL → 立即从磁盘重载（force 覆盖缓存）→ 时间线即时刷新。
 * - 有会话文件 + agent 已停止：直接改 JSONL → 立即重载。
 * - 匿名会话：编辑/删除明确告知不支持（toast），不做无意义的 runtime 调用。
 *
 * 三个用例分别验证（已按两排精简契约更新入口）：
 * 1) 连续两次删除 AI 回复都即时生效（首次 live 停 Agent 后删最后一条，缓存切 disk 源；第二次在
 *    非 live 下删另一条 AI 回复是 revision 守卫回归点——修复前 force disk 重载被守卫吞掉，
 *    表现为「删了没反应」）；两次删除均保留用户提问且时间线无重复。
 * 2) AI 回复栏「分叉」（新契约）：包含本条回复分叉出新会话（不含下一轮提问、输入框留空、原会话保留）。
 * 3) 重发：fork 截断旧轮次后重发，最终只有一份回复（无重复）。
 */
async function startAgent(window: Page) {
	// UI 2.0 合成器优先欢迎页：不再有「启动 Agent」按钮，首次输入即激活 runtime
	//（ComposerArea 首键预热 activateRuntime）。这里只等合成器可用。
	const composer = window.locator(".composer .rich-input");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	return composer;
}

/** 发送一条消息并等待 mock 完整回复（含「流式渲染验证完成」收尾标记）。 */
async function sendTurn(window: Page, text: string) {
	const composer = window.locator(".composer .rich-input");
	await composer.click();
	await window.keyboard.type(text);
	await window.keyboard.press("Enter");
	const reply = `Mock 回复：「${text}」流式渲染验证完成。`;
	await expect(window.locator(".message-timeline")).toContainText(reply, { timeout: 30_000 });
	return reply;
}

/** 时间线中某段文本的出现次数（去重断言用）。 */
async function countOccurrences(window: Page, text: string): Promise<number> {
	const contents = await window.locator(".message-timeline:visible").allTextContents();
	return contents.join("\n").split(text).length - 1;
}

/** 等待 agent 空闲（操作栏按钮只在非运行态渲染；发送键 busy 时切换为「停止」）。 */
async function waitIdle(window: Page) {
	const sendControl = window.locator(".composer-send-primary:visible");
	await expect(sendControl).toHaveAttribute("aria-label", "发送", { timeout: 20_000 });
}

test("delete: repeated deletes apply immediately with no duplicates", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await startAgent(window);
	const timeline = window.locator(".message-timeline");

	const reply1 = await sendTurn(window, "第一轮问题");
	const reply2 = await sendTurn(window, "第二轮问题");
	await waitIdle(window);

	// ── 第一次删除：最后一条 assistant 回复。会话仍 live（但已 idle）→ 弹确认，
	//    文案用 idle 变体（historyStopToDeleteBodyIdle）：只有正在流式时才带「会话正在运行。」前缀，
	//    因为 idle 时并不需要真的打断什么。点「停止」→ 停止 → 改文件 → 立即重载。
	const lastTurn = timeline.locator(".turn-row").filter({ hasText: reply2 });
	await lastTurn.getByTitle("删除").click();
	const stopDialog = window.getByRole("alertdialog");
	await expect(stopDialog).toBeVisible({ timeout: 10_000 });
	await expect(stopDialog).toContainText("删除消息会先停止 Agent，再改会话文件");
	await stopDialog.getByRole("button", { name: "停止" }).click();

	// 删除立即生效：第二轮回复从时间线消失（不再需要手动重载会话）
	await expect(timeline).not.toContainText(reply2, { timeout: 30_000 });
	await expect(timeline).toContainText(reply1);

	// ── 第二次删除：第一条 AI 回复。agent 已在上次删除时停止 → 弹「删除后该消息将从会话中移除…」确认。
	//    修复前：缓存已切 disk 源但 revision 不清零，force disk 重载被 revision 守卫
	//    吞掉 → 文件已删、时间线不变（「删除没反应」）；修复后立即生效。
	const firstReplyTurn = timeline.locator(".turn-row").filter({ hasText: reply1 });
	await firstReplyTurn.hover();
	await firstReplyTurn.getByTitle("删除").click();
	await expect(stopDialog).toBeVisible({ timeout: 10_000 });
	await expect(stopDialog).toContainText("删除后该消息将从会话中移除");
	await stopDialog.getByRole("button", { name: "删除" }).click();

	// AI 删除只移出回答、保留用户提问；两次删除后两条回复均消失，两条用户气泡仍在且各一份
	await expect(timeline).not.toContainText(reply1, { timeout: 30_000 });
	await expect(window.locator(".message-timeline:visible .user-turn")).toHaveCount(2, { timeout: 10_000 });
	expect(await countOccurrences(window, "Mock 回复：「第一轮问题」流式渲染验证完成。")).toBe(0);
	expect(await countOccurrences(window, reply2)).toBe(0);
});

test("fork reply: includes this AI reply in the new branch, omits later turns, prefills next user prompt", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await startAgent(window);
	// 分叉后原会话 Tab 可能保留挂载，所有断言只针对当前可见时间线 / 输入框
	const timeline = window.locator(".message-timeline:visible");

	const reply1 = await sendTurn(window, "分叉测试第一问");
	const reply2 = await sendTurn(window, "分叉后续第二问");
	await waitIdle(window);
	const originSessionId = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	assert.ok(originSessionId, "Expected the active composer to expose its session ID");

	// 点第一轮 AI 回复左下角的「分叉」（非最后一轮 → fork 到下一条 user 的父节点 = 本轮回复末尾）
	const firstTurn = timeline.locator(".turn-row").filter({ hasText: reply1 });
	await firstTurn.hover();
	await firstTurn.locator('[data-turn-action="fork-reply"]').click();

	// 切到新的 fork 会话：包含第一条回复，不含下一轮提问；下一轮提问原话已预填进新窗口输入框但未自动发出
	await expect(window.locator(".composer[data-session-id]:visible")).not.toHaveAttribute("data-session-id", originSessionId ?? "", { timeout: 30_000 });
	await expect(timeline).toContainText(reply1, { timeout: 30_000 });
	await expect(timeline).not.toContainText(reply2, { timeout: 15_000 });
	const activeComposer = window.locator(".composer .rich-input:visible");
	await expect(activeComposer).toContainText("分叉后续第二问", { timeout: 15_000 });
	await expect(timeline.locator(".user-turn").filter({ hasText: "分叉后续第二问" })).toHaveCount(0);

	// 独立分叉（非换绑）：原会话记录与文件完整保留（原第 2 轮仍在原会话里），新会话是另一条独立会话。
	const originDiskTexts: string[] = await window.evaluate(async (sid) => {
		const page = await (globalThis as typeof globalThis & { piDesktop: PiDesktopApi }).piDesktop.sessions.readRecordMessagePage(sid, undefined, 50);
		return page.messages.map((m) => m.text ?? "");
	}, originSessionId);
	expect(originDiskTexts.some((t) => t.includes("分叉后续第二问"))).toBe(true);
	expect(originDiskTexts.some((t) => t.includes(reply2))).toBe(true);

	// 在新分支输入框写新方向直接发送：上下文基于第一条回复之后继续
	await activeComposer.fill("从第一条回复换个方向走");
	await window.locator(".composer-send-primary:visible").click();
	await expect(timeline).toContainText("Mock 回复：「从第一条回复换个方向走」流式渲染验证完成。", { timeout: 45_000 });
	await waitIdle(window);

	// 再测最后一轮 AI 回复上的「独立分叉」（后面没有下一条 user → 保留全部分支内容、不预填下一轮原话）：
	// 新分支保留全部已完成轮次（含本轮回复），输入框仍留空，sessionId 再次变化。
	const branchSessionId = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	const lastTurn = timeline.locator(".turn-row").last();
	await lastTurn.hover();
	await lastTurn.locator('[data-turn-action="fork-reply"]').click();
	await expect(window.locator(".composer[data-session-id]:visible")).not.toHaveAttribute("data-session-id", branchSessionId ?? "", { timeout: 30_000 });
	await expect(timeline).toContainText("从第一条回复换个方向走", { timeout: 30_000 });
	await expect(timeline).toContainText("Mock 回复：「从第一条回复换个方向走」流式渲染验证完成。", { timeout: 30_000 });
	await expect.poll(async () => (await window.locator(".composer .rich-input:visible").innerText()).trim(), { timeout: 15_000 }).toBe("");
});

test("busy undo & resend: enabled while running, confirm stop then rewind in place without changing sessionId", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await startAgent(window);
	const timeline = window.locator(".message-timeline:visible");
	await sendTurn(window, "运行前先发的基线第一句");
	await waitIdle(window);
	const originSessionId = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	const convBefore = await window.locator(".conversation").count();

	// ── 运行中点「撤销」：按钮不置灰可点，确认框提示先停止本轮；确认后原话回填、sessionId 不变、侧栏不增 ──
	await window.locator(".composer .rich-input:visible").fill("运行中撤销慢流目标 BURST");
	await window.locator(".composer-send-primary:visible").click();
	await expect(window.locator(".composer-send-primary:visible").first()).toHaveAttribute("aria-label", "停止", { timeout: 10_000 });
	const firstBubble = timeline.locator(".user-turn").filter({ hasText: "运行前先发的基线第一句" }).last();
	await firstBubble.hover();
	const undoBtn = firstBubble.locator('[data-user-action="undo"]');
	await expect(undoBtn).toBeEnabled();
	await undoBtn.click();
	const dlg = window.getByRole("dialog");
	await expect(dlg).toBeVisible({ timeout: 10_000 });
	await expect(dlg).toContainText("先停止本轮再继续");
	await dlg.getByRole("button", { name: "撤销", exact: true }).click();

	await expect.poll(async () => (await window.locator(".composer .rich-input:visible").innerText()).trim(), { timeout: 30_000 }).toBe("运行前先发的基线第一句");
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", originSessionId ?? "", { timeout: 15_000 });
	expect(await window.locator(".conversation").count()).toBe(convBefore);

	// ── 运行中点「重发」：不置灰不隐藏，弹「先停止本轮再重发」确认；确认后自动重发成功且 sessionId 不变 ──
	await window.locator(".composer .rich-input:visible").fill("运行中重发慢流目标 BURST");
	await window.locator(".composer-send-primary:visible").click();
	await expect(window.locator(".composer-send-primary:visible").first()).toHaveAttribute("aria-label", "停止", { timeout: 10_000 });
	const runningBubble = timeline.locator(".user-turn").filter({ hasText: "运行中重发慢流目标 BURST" }).last();
	await runningBubble.hover();
	const resendBtn = runningBubble.locator('[data-user-action="resend"]');
	await expect(resendBtn).toBeEnabled();
	await resendBtn.click();
	const resendDlg = window.getByRole("alertdialog").or(window.getByRole("dialog")).last();
	await expect(resendDlg).toContainText("先停止本轮再重发", { timeout: 10_000 });
	await resendDlg.getByRole("button", { name: "停止并重发", exact: true }).click();

	// 自动重发成功：原话只保留重发后的这一条用户消息，并拿到 1 份新回复，sessionId 始终不变
	await expect(timeline.locator(".user-turn").filter({ hasText: "运行中重发慢流目标 BURST" })).toHaveCount(1, { timeout: 45_000 });
	await expect(timeline.locator(".turn-row").filter({ hasText: "Mock 回复：「BURST」第一段缓慢吐字" })).toHaveCount(1, { timeout: 45_000 });
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", originSessionId ?? "", { timeout: 15_000 });
});

test("in-place undo: rewinds current session without forking, keeps sessionId, disk reload does not resurrect", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await startAgent(window);
	const timeline = window.locator(".message-timeline:visible");

	await sendTurn(window, "更早的基线轮");
	const targetReply = await sendTurn(window, "原地撤销测试问题");
	await waitIdle(window);

	const originSessionId = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	assert.ok(originSessionId, "Expected the active composer to expose its session ID");
	const sessionIds = () => window.evaluate(async () => (await (globalThis as typeof globalThis & { piDesktop: PiDesktopApi }).piDesktop.sessions.list()).map(({ id }) => id).sort());
	const sessionIdsBefore = await sessionIds();

	const userBubble = timeline.locator(".user-turn").filter({ hasText: "原地撤销测试问题" }).last();
	await userBubble.hover();
	await userBubble.locator('[data-user-action="undo"]').click();

	// 反重力式确认框：说明「原地回退」，含默认未勾选的「同时回滚代码文件」复选框
	const dialog = window.getByRole("dialog");
	await expect(dialog).toBeVisible({ timeout: 10_000 });
	await expect(dialog).toContainText("原地回退");
	await expect(dialog.getByRole("checkbox")).not.toBeChecked();
	await dialog.screenshot({ path: ".tmp/undo-dialog-inplace-real.png" });
	await dialog.getByRole("button", { name: "撤销", exact: true }).click();

	// 1) 原话回填当前输入框、旧问答从当前界面消失
	const composer = window.locator(".composer .rich-input:visible");
	await expect(composer).toContainText("原地撤销测试问题", { timeout: 30_000 });
	await expect(timeline).not.toContainText(targetReply, { timeout: 30_000 });
	await expect(timeline.locator(".user-turn").filter({ hasText: "原地撤销测试问题" })).toHaveCount(0, { timeout: 10_000 });
	// 更早的基线轮保留
	await expect(timeline).toContainText("Mock 回复：「更早的基线轮」流式渲染验证完成。", { timeout: 10_000 });

	// 2) 不分叉：当前会话和实际会话列表都不变，不计侧栏重复展示。
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", originSessionId ?? "", { timeout: 10_000 });
	expect(await sessionIds()).toEqual(sessionIdsBefore);

	// 3) 持久化不回弹：直接调只读磁盘投影接口重读会话，被撤销的轮次也不会复活
	const diskTexts: string[] = await window.evaluate(async (sid) => {
		const page = await (globalThis as typeof globalThis & { piDesktop: PiDesktopApi }).piDesktop.sessions.readRecordMessagePage(sid, undefined, 50);
		return page.messages.map((m) => m.text ?? "");
	}, originSessionId);
	expect(diskTexts.some((t) => t.includes("原地撤销测试问题"))).toBe(false);

	// 4) 继续在当前会话把输入框里的原话发出去 → 正常拿到新回复且仍是同一个 sessionId
	await window.locator(".composer-send-primary:visible").click();
	await expect(timeline.locator(".turn-row").filter({ hasText: "Mock 回复：「原地撤销测试问题」流式渲染验证完成。" })).toHaveCount(1, { timeout: 45_000 });
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", originSessionId ?? "", { timeout: 15_000 });
});

test("resend: truncates the old turn and re-sends without duplicates", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await startAgent(window);
	// fork 后源 Tab 保留旧回复，截断和去重都只针对当前可见分支。
	const timeline = window.locator(".message-timeline:visible");

	await sendTurn(window, "重发第一段");
	const reply2 = await sendTurn(window, "重发目标消息");
	await waitIdle(window);

	// 原地重发（新契约）：先在本会话内原地退到这句之前再自动投递原话，不换 sessionId、不分叉。
	const sidBeforeResend = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	const lastUser = timeline.locator(".user-turn").filter({ hasText: "重发目标消息" });
	await lastUser.locator('[data-user-action="resend"]').click();

	// 截断旧轮次后重发：旧回复先消失（截断生效），随后重新流式输出新回复 → 恰好一份
	//（若截断未生效，时间线始终保留旧回复，下面的「先消失」断言会失败——防止假绿）。
	await expect(timeline).not.toContainText(reply2, { timeout: 30_000 });
	await expect(timeline).toContainText(reply2, { timeout: 45_000 });
	await window.waitForTimeout(1500);
	expect(await countOccurrences(window, reply2)).toBe(1);
	// 第一段不受影响
	expect(await countOccurrences(window, "Mock 回复：「重发第一段」流式渲染验证完成。")).toBe(1);
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", sidBeforeResend ?? "", { timeout: 15_000 });
});
