import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, openIsolatedDshSession, LOCAL_MODEL_TITLE } from "./dsh-runtime-fixture";

/**
 * DSH 标题同步回归（用户 bug：「新建会话之后，发送消息标题没有同步的更改」）。
 *
 * 根因：DSH tab 带 sessionPath 后，coordinator 的 attachRuntime 走了「文件配对」
 * 分支只写 filePath/piSessionId，从不写 dshSessionId——标题同步依赖的
 * findByDshSessionId 查不到记录，侧栏标题一直停留占位名。
 * 修复：attach/restart 三处 + 事件桥为 DSH tab 补写 dshSessionId；catalog 加载
 * 时把 backend=dsh 且缺 dshSessionId 的旧记录回填 piSessionId。
 */
test("DSH 标题同步诊断", async ({ window, userDataRoot }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = await openIsolatedDshSession(window);
	await composer.click();
	await composer.fill("帮我看看这个报错");
	await expect(composer).toHaveText("帮我看看这个报错");
	await window.keyboard.press("Enter");
	await expect.poll(async () => await window.evaluate(async () => (await window.piDesktop.sessions.listRuntimes()).some((runtime) => runtime.agentId.startsWith("dsh:"))), { timeout: 30_000 }).toBe(true);

	// host 生成标题（本地确定性模型标题），侧栏行与 catalog 都应同步
	await expect(window.locator(".chat-list-pane")).toContainText(LOCAL_MODEL_TITLE, { timeout: 30_000 });

	const dump = await window.evaluate(async () => {
		const pi = (window as unknown as { piDesktop: { sessions: { listCatalog: (projectId: string, opts?: unknown) => Promise<Array<{ id: string; title: string; dshSessionId?: string; backend?: string }>> } } }).piDesktop;
		try {
			const records = await pi.sessions.listCatalog("builtin-chat", { scan: false });
			return records.map((r) => ({ id: r.id, title: r.title, dsh: r.dshSessionId, backend: r.backend }));
		} catch (error) {
			return { __error: String(error) };
		}
	});
	console.log("[title-diag] records =>", JSON.stringify(dump, null, 1));
	expect(Array.isArray(dump) && dump.length === 1).toBe(true);
	const record = Array.isArray(dump) ? dump[0] : undefined;
	expect(record?.backend).toBe("dsh");
	expect(record?.title).toBe(LOCAL_MODEL_TITLE);
	// 核心断言：dshSessionId 已持久化（标题同步 + 重启后 attach 恢复依赖它）
	expect(record?.dsh).toBeTruthy();

	// 持久化文件同样带 dshSessionId（attachRuntime flush 后）
	const catalogPath = join(userDataRoot, "profile", "session-catalog.json");
	if (existsSync(catalogPath)) {
		const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as {
			sessions?: Array<{ dshSessionId?: string }>;
		};
		expect(catalog.sessions?.some((item) => item.dshSessionId === record?.dsh)).toBe(true);
	}
});
