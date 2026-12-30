import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, openIsolatedDshSession, LOCAL_MODEL_TITLE } from "./dsh-runtime-fixture";

test.afterEach(async ({ app, window }, testInfo) => {
	if (testInfo.status === testInfo.expectedStatus || process.env.PIDECK_E2E_DSH_LOG_SUMMARY !== "1") return;
	const root = await app.evaluate(({ app }) => app.getPath("userData"));
	const logs = join(root, "logs");
	const files = (await readdir(logs).catch(() => [])).filter((file) => /^app-\d{4}-\d{2}-\d{2}\.log$/.test(file));
	const entries = (await Promise.all(files.map((file) => readFile(join(logs, file), "utf8"))))
		.join("\n")
		.split("\n")
		.flatMap((line) => {
			try {
				return [JSON.parse(line) as { scope?: string; level?: string; message?: string; detail?: unknown }];
			} catch {
				return [];
			}
		});
	const host = entries.filter((entry) => entry.scope && /dsh/i.test(entry.scope));
	const diagnostics = host.map((entry) => `${entry.message} ${JSON.stringify(entry.detail)}`).join("\n");
	const signals =
		diagnostics.match(
			/MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ENOENT|EACCES|EPERM|EAI_AGAIN|ECONNREFUSED|EADDRINUSE|ETIMEDOUT|host exited before ready|host-error|boot OK|timed out|spawn failed|forking host entry|host ready|boot start|host did not become ready|before ready|DSH_HOME 使用用户配置目录|dsh-bill 回填补丁/gi,
		) ?? [];
	console.log("DSH_E2E_BOOT_SUMMARY", JSON.stringify({ hostEvents: host.length, warnings: host.filter((entry) => entry.level === "warn" || entry.level === "error").length, signals: [...new Set(signals)] }));
	if (!window.isClosed()) {
		const state = await window
			.evaluate(async (expectedTitle) => {
				const sessions = window.piDesktop.sessions;
				const [records, runtimes] = await Promise.all([sessions.listCatalog("builtin-chat", { scan: false }), sessions.listRuntimes()]);
				const dsh = records.filter((row) => row.backend === "dsh");
				const runtime = runtimes.find((item) => item.agentId.startsWith("dsh:"));
				const active = runtime && (await sessions.getRuntimeState(runtime));
				return {
					catalogRows: dsh.length,
					hostBinding: dsh.some((row) => Boolean(row.dshSessionId)),
					catalogHasExpectedTitle: dsh.some((row) => row.title.includes(expectedTitle)),
					renderedTimelineCount: document.querySelectorAll("[data-session-timeline]").length,
					streaming: active?.ok ? (active.value.value?.isStreaming ?? null) : null,
				};
			}, LOCAL_MODEL_TITLE)
			.catch(() => null);
		console.log("DSH_E2E_FAILED_VIEW", JSON.stringify(state ?? { unavailable: true }));
	}
});
/**
 * DSH 重启会话回归：重启后原会话消息不能丢（用户 bug：「重启会话之后，
 * 原来的会话消息都没了」）。
 *
 * 根因历史：DshAgentManager.restart 曾新建 host 会话并把 catalog 换绑到新会话，
 * 旧 host 会话文件被丢弃——重启（应用内/应用级）后时间线只剩空会话。
 * 修复：restart 改为 attach 同一个 host 会话（$DSH_HOME 持久化数据不换），
 * 仅当 host 里已不存在该会话（DSH_HOME 被清/更换）才退回新建；
 * catalog 的 dshSessionId 保持不变，重启后 attach 路径重放历史投影。
 *
 * 隔离：固定种子 DSH_HOME 与已安装的隔离 runtime，启动前写入。
 */
test("DSH 重启会话保留原消息并可续聊", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = await openIsolatedDshSession(window);
	const timeline = window.locator(".message-timeline");
	const FIRST = "重启前会话消息";
	await composer.click();
	await composer.fill(FIRST);
	await expect(composer).toHaveText(FIRST);
	await window.keyboard.press("Enter");
	await expect.poll(async () => await window.evaluate(async () => (await window.piDesktop.sessions.listRuntimes()).some((runtime) => runtime.agentId.startsWith("dsh:"))), { timeout: 135_000 }).toBe(true);
	// 本地确定性宿主按生成的模型标题同步侧栏，而不是固定占位标题。
	await expect(window.locator(".chat-list-pane")).toContainText(LOCAL_MODEL_TITLE, { timeout: 30_000 });
	await expect(timeline).toContainText(FIRST, { timeout: 15_000 });

	const readDshRecords = () =>
		window.evaluate(async () => {
			const pi = (window as unknown as { piDesktop: { sessions: { listCatalog: (projectId: string, opts?: unknown) => Promise<Array<{ id: string; title: string; dshSessionId?: string; backend?: string }>> } } }).piDesktop;
			try {
				const records = await pi.sessions.listCatalog("builtin-chat", { scan: false });
				return records.filter((r) => r.backend === "dsh").map((r) => ({ id: r.id, title: r.title, dsh: r.dshSessionId }));
			} catch (error) {
				return { __error: String(error) };
			}
		});
	const before = await readDshRecords();
	const readDshIsStreaming = () =>
		window.evaluate(async () => {
			const runtime = (await window.piDesktop.sessions.listRuntimes()).find((item) => item.agentId.startsWith("dsh:"));
			if (!runtime) return undefined;
			const result = await window.piDesktop.sessions.getRuntimeState(runtime);
			return result.ok ? result.value.value?.isStreaming : undefined;
		});
	await expect.poll(readDshIsStreaming, { timeout: 30_000 }).toBe(false);
	await expect
		.poll(
			async () => {
				const current = await readDshRecords();
				return Array.isArray(current) ? current[0]?.title : undefined;
			},
			{ timeout: 30_000 },
		)
		.toBe(LOCAL_MODEL_TITLE);
	const records = Array.isArray(before) ? before : [];
	expect(records.length).toBe(1);
	const hostSessionBefore = records[0]?.dsh;
	expect(hostSessionBefore).toBeTruthy();

	// ── 3. 会话头部「更多运行操作」→ 重启 ─────────────────────────────────────
	await window.getByRole("button", { name: "更多运行操作", exact: true }).click();
	await window.getByRole("menuitem", { name: "重启", exact: true }).click();
	const restartDialog = window.getByRole("alertdialog", { name: "重启会话进程" });
	await expect(restartDialog).toBeVisible({ timeout: 10_000 });
	await restartDialog.getByRole("button", { name: "重启", exact: true }).click();
	// 重启完成信号：toast（同 pi 链路；过早操作会撞 replacement reservation）
	await expect(window.getByText("Agent 已重启")).toBeVisible({ timeout: 30_000 });
	await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });

	// ── 4. 重启后：catalog 换绑不变 + 原消息还在时间线 ───────────────────────
	const after = await readDshRecords();
	const afterRecords = Array.isArray(after) ? after : [];
	expect(afterRecords.length).toBe(1);
	// 核心断言：重启后仍 attach 同一 host 会话（dshSessionId 不变），
	// 而不是新建空会话换绑（旧实现会让历史「消失」）
	expect(afterRecords[0]?.dsh).toBe(hostSessionBefore);
	// 时间线保留原用户消息（投影重放 / 渲染层缓存）
	await expect(timeline).toContainText(FIRST, { timeout: 15_000 });

	// ── 5. 重启后续聊：新消息能正常进会话 ────────────────────────────────────
	// 注意：会话标题只在首条消息时回退/生成（host session-title 语义），
	// 续聊消息不再改标题，因此这里断言时间线而不是侧栏标题。
	const SECOND = "重启后继续";
	await composer.click();
	await composer.fill(SECOND);
	await expect(composer).toHaveText(SECOND);
	await window.keyboard.press("Enter");
	await expect(timeline).toContainText(SECOND, { timeout: 30_000 });
	// 时间线同时保留两轮消息（重启前 + 重启后）
	await expect(timeline).toContainText(FIRST, { timeout: 5_000 });
	// 同一 host 会话文件里应同时含两轮消息
	const finalRecords = await readDshRecords();
	const finalList = Array.isArray(finalRecords) ? finalRecords : [];
	expect(finalList.length).toBe(1);
	expect(finalList[0]?.dsh).toBe(hostSessionBefore);
	expect(finalList[0]?.title).toBe(LOCAL_MODEL_TITLE);
	const viewport = window.locator("[data-flat-timeline-viewport]:visible");
	await expect(viewport).toHaveCount(1);
	await expect(viewport.locator(".user-turn")).toHaveCount(2);
	await expect(viewport.locator(".user-turn").first()).toContainText(FIRST);
	await expect(viewport.locator(".user-turn").last()).toContainText(SECOND);
	console.log("DSH_SHARED_TIMELINE", JSON.stringify({ runtime: "installed-dsh", ownHostSessionRetained: true, viewportCount: 1, turnsAfterRestart: 2, modelEndpoint: "loopback" }));
});
