import { expect, type Page, type TestInfo } from "@playwright/test";
import { assertRemoteMutationMatchesLocal, effectiveHistoryMessages, freshRemoteTurn, historyEntries, historyMessages } from "./remoteHistoryAssertions";
import { runRemoteCommand, openSessionRunMenu, test, type RemoteAcceptanceCredentials } from "./remote-fixtures";

/**
 * 仅操作当前 runId 的真实 pi 文件；本函数保留的写操作全部由桌面真实界面触发。
 *
 * 覆盖迁移说明（桌面两排操作栏精简）：桌面端已移除「AI 编辑正文」与「用户消息删除」入口，
 * 对应 UI 步骤随之退役；远端 `session.maintain` 的 edit / CAS 冲突 / delete user 写契约本身未退役
 * （Web 端与 API 仍在使用），由 `tests/remoteSessionMaintainScope.test.mjs`（与本地 SessionFileEditor
 * 逐字节对拍）与 `tests/remoteSessionHistoryWrite.test.mjs`（CAS 错误映射 / 不自动重放）持续覆盖。
 * 桌面仍在的真实 UI 写路径（重发墓碑截断、删除 AI 回复 context_edit）继续在这里做整份字节对拍。
 */
export async function verifyRemoteHistoryMutations(input: { window: Page; credentials: RemoteAcceptanceCredentials; evidenceFile: string; evidenceDirectory: string; prompt: string; timeoutMs: number; testInfo: TestInfo }): Promise<void> {
	const { window, credentials, evidenceFile, evidenceDirectory, prompt, timeoutMs, testInfo } = input;
	expect(evidenceFile.startsWith(evidenceDirectory + "/") && /^[A-Za-z0-9_./:-]+$/.test(evidenceFile), "写面验收只能操作本次运行生成的文件").toBe(true);
	const timeline = window.locator(".message-timeline");
	const sessionId = await window.locator(".composer[data-session-id]").getAttribute("data-session-id");
	expect(sessionId).toBeTruthy();
	// 只读佐证也设产品同级上界；超限直接失败，不把截断字节伪装成完整 JSONL。
	const readRemote = async () => {
		const result = await runRemoteCommand(credentials, "[ \"$(wc -c < '" + evidenceFile + "')\" -le 262144 ] && base64 < '" + evidenceFile + "'", 20_000);
		return Buffer.from(result.stdout.replace(/\s/g, ""), "base64").toString("utf8");
	};
	const readMode = async () => (await runRemoteCommand(credentials, "stat -c '%a' -- '" + evidenceFile + "'", 20_000)).stdout.trim();
	// 只收紧本次测试文件；保护原始用户会话，也避免依赖远端默认 umask。
	await runRemoteCommand(credentials, "chmod 600 -- '" + evidenceFile + "'", 20_000);
	await expect.poll(readMode).toBe("600");
	const preserve = async (operation: string, before: string, after: string) => {
		await expect.poll(readMode, { message: "每种改写都必须保留0600权限" }).toBe("600");
		await testInfo.attach("remote-history-" + operation + "-before", { body: before, contentType: "application/x-ndjson" });
		await testInfo.attach("remote-history-" + operation + "-after", { body: after, contentType: "application/x-ndjson" });
	};
	const assertSameSession = async () => {
		await expect(window.locator(".composer[data-session-id]")).toHaveAttribute("data-session-id", sessionId ?? "");
	};
	await test.step("远端重发：旧轮次全墓碑、新 entryId 真正追加到同一文件、UI 无重复", async () => {
		const before = await readRemote();
		const target = historyMessages(before, "user").find((message) => message.text === prompt);
		expect(target).toBeTruthy();
		if (!target) throw new Error("REMOTE_RESEND_TARGET_MISSING");
		const user = timeline.locator(".user-turn").filter({ hasText: prompt });
		await expect(user).toHaveCount(1);
		await user.hover();
		const startedAt = Date.now();
		await user.locator('[data-user-action="resend"]').click();
		await expect(timeline.locator(".assistant-text").filter({ hasText: "远端编辑验收_BEGIN" }), "旧回复必须立即消失").toHaveCount(0, { timeout: timeoutMs });
		let after = "";
		await expect
			.poll(
				async () => {
					after = await readRemote();
					return freshRemoteTurn(before, after, prompt) !== undefined;
				},
				{ timeout: timeoutMs, intervals: [1500], message: "不能用旧回复/错误卡片冒充重发成功，必须在同一远端文件看到新 user + 新 assistant entryId" },
			)
			.toBe(true);
		await expect(window.locator(".composer-send-primary")).toHaveAttribute("aria-label", "发送", { timeout: timeoutMs });
		after = await readRemote();
		await preserve("resend", before, after);
		await assertRemoteMutationMatchesLocal({ before, after, operation: "resend", target, startedAt });
		expect(historyMessages(after, "user").map((message) => message.text)).toEqual([prompt]);
		expect(historyMessages(after, "assistant")).toHaveLength(1);
		await expect(timeline.locator(".user-turn")).toHaveCount(1, { timeout: timeoutMs });
		await expect(timeline.locator(".assistant-text")).toHaveCount(1, { timeout: timeoutMs });
		await expect(timeline.locator(".assistant-text")).not.toHaveText("", { timeout: timeoutMs });
		await assertSameSession();
		console.log("[p45c-acceptance] resend: localByteParity=true newUserAndAssistantIds=true sameFile=true");
	});

	await test.step("远端删除 AI 回复：保留提问、context_edit 移出回复，文件与重载界面同步且逐字节对拍一致", async () => {
		const before = await readRemote();
		const answer = effectiveHistoryMessages(before, "assistant").at(-1);
		expect(answer).toBeTruthy();
		if (!answer) throw new Error("REMOTE_DELETE_TARGET_MISSING");
		const remainingReply = timeline.locator(".turn-row").filter({ hasText: answer.text });
		await remainingReply.hover();
		const startedAt = Date.now();
		await remainingReply.getByTitle("删除", { exact: true }).click();
		const dialog = window.getByRole("alertdialog");
		await expect(dialog).toBeVisible();
		// idle runtime 仍 live 时确认「先停止」；若 pi 已自动释放，则是「删除」。两者都须确认，不能跳过保护。
		await expect(dialog).toContainText(/先停止 Agent|删除后该消息将从会话中移除/);
		await dialog.getByRole("button", { name: /^(停止|删除)$/ }).click();
		await expect(timeline.locator(".assistant-text")).toHaveCount(0, { timeout: timeoutMs });
		const after = await readRemote();
		await preserve("delete-assistant", before, after);
		await assertRemoteMutationMatchesLocal({ before, after, operation: "delete", target: answer, startedAt });
		expect(effectiveHistoryMessages(after, "assistant")).toHaveLength(0);
		expect(effectiveHistoryMessages(after, "user").map((message) => message.text)).toEqual([prompt]);
		await expect(timeline.locator(".user-turn")).toHaveCount(1, { timeout: timeoutMs });
		await assertSameSession();

		await openSessionRunMenu(window);
		await window.getByRole("menuitem", { name: "从磁盘重新加载消息", exact: true }).click();
		await expect(timeline.locator(".user-turn")).toHaveCount(1, { timeout: timeoutMs });
		await expect(timeline.locator(".assistant-text")).toHaveCount(0, { timeout: timeoutMs });
		expect(await readRemote()).toBe(after);
		console.log("[p45c-acceptance] delete: assistantLocalByteParity=true promptPreserved=true reloadSynced=true");
	});
}
