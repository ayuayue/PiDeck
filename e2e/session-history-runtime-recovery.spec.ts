import { test, expect } from "./mock-pi-fixture";

test("Agent 崩溃后的历史编辑会激活新 runtime 再 fork", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = window.locator(".composer .rich-input:visible");
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	const send = async (text: string) => {
		await composer.click();
		await window.keyboard.type(text);
		await window.keyboard.press("Enter");
	};
	// fork 后原会话保活但隐藏；时间线和发送状态都应跟随当前 Tab。
	const timeline = window.locator(".message-timeline:visible");
	const sendControl = window.locator(".composer-send-primary:visible");
	const firstReply = "Mock 回复：「崩溃前完整轮」流式渲染验证完成。";
	await send("崩溃前完整轮");
	await expect(timeline).toContainText(firstReply, { timeout: 30_000 });
	await expect(sendControl).toHaveAttribute("aria-label", "发送", { timeout: 20_000 });
	await send("CRASH 崩溃触发");
	await expect(timeline).toContainText("崩溃前最后输出", { timeout: 30_000 });
	await expect(sendControl).toHaveAttribute("aria-label", "发送", { timeout: 20_000 });

	// 原地撤销契约（方案 A+）：确认框确认后在当前会话内原地退回（不分叉、sessionId 不变），原话回填输入框。
	const turn = timeline.locator(".user-turn").filter({ hasText: "崩溃前完整轮" });
	const sidBeforeUndo = await window.locator(".composer[data-session-id]:visible").getAttribute("data-session-id");
	await turn.locator('[data-user-action="undo"]').click();
	const undoDialog = window.getByRole("dialog");
	await expect(undoDialog).toBeVisible({ timeout: 10_000 });
	await expect(undoDialog).toContainText("原地回退");
	await undoDialog.getByRole("button", { name: "撤销", exact: true }).click();
	await expect(composer).toContainText("崩溃前完整轮", { timeout: 45_000 });
	await expect(window.locator(".composer[data-session-id]:visible")).toHaveAttribute("data-session-id", sidBeforeUndo ?? "", { timeout: 15_000 });
	await composer.fill("崩溃恢复后的编辑");
	await expect(sendControl).toHaveAttribute("aria-label", "发送", { timeout: 20_000 });
	await sendControl.click();

	await expect(timeline.locator(".user-turn").filter({ hasText: "崩溃恢复后的编辑" })).toBeVisible({ timeout: 45_000 });
	await expect(timeline).toContainText("Mock 回复：「崩溃恢复后的编辑」流式渲染验证完成。", { timeout: 30_000 });
	await expect(sendControl).toHaveAttribute("aria-label", "发送", { timeout: 20_000 });
	await expect(timeline).not.toContainText(firstReply);
});
