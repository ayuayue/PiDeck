import { test, expect, openIsolatedDshSession } from "./dsh-runtime-fixture";
import { openConfigPane } from "./open-session";

/**
 * DSH 安全与 plan 模式端到端验证（真实 DSH host + host 侧 slash 命令桥）：
 * 1. 权限预设：底栏安全位显示 DSH 预设（而非 PiDeck 内置安全），切换 read-only
 *    → host /permission 命令执行 → runtime state 反映（permission/preset 事件折叠）；
 * 2. plan 模式：模式选择器「计划」→ /plan 命令 → 下一条消息的步骤生效
 *    （plan/mode 事件）→ runtime state planModeActive=true → 底栏模式按钮变「计划」；
 *    再切「普通」→ /plan off 生效；
 * 3. 配置管理页分区：预设设置 / 插件 / 安全 三个分区渲染（dsh-web 形态）。
 *
 * 隔离：固定种子 DSH_HOME 与已安装的隔离 runtime，启动前写入。
 */

test("DSH 权限预设切换、plan 模式与配置页分区", async ({ window }) => {
	test.setTimeout(300_000);

	// ── 2. 新建 DSH 会话草稿 ─────────────────────────────────────────────
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const composer = await openIsolatedDshSession(window);

	// 首发后切换权限，验证已激活会话的记录和运行时同步。
	const configured = await window.evaluate(async () => window.piDesktop.sessions.describeDshCredentials(["OPENCODE_GO_API_KEY", "DEEPSEEK_API_KEY"]));
	expect(configured.OPENCODE_GO_API_KEY?.configured).toBe(true);
	expect(configured.DEEPSEEK_API_KEY?.configured).toBe(true);
	await composer.fill("建立 DSH 草稿");
	await composer.press("Enter");
	const activeComposer = window.locator(".session-v-composer .rich-input");
	await expect(activeComposer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
	const securityBtn = window.locator(".session-v-composer .composer-bar-btn.security.dsh");
	await expect(securityBtn).toBeVisible();
	// 初始展示 settings permission.defaultPreset（workspace-write）
	await expect(securityBtn).toHaveAttribute("title", /Workspace Write/, { timeout: 10_000 });
	await securityBtn.click();
	const permissionPicker = window.locator(".dsh-permission-menu");
	await expect(permissionPicker).toBeVisible();
	await expect(permissionPicker.locator('[data-picker-value="read-only"]')).toBeVisible();
	await expect(permissionPicker.locator('[data-picker-value="workspace-write"]')).toBeVisible();
	await expect(permissionPicker.locator('[data-picker-value="danger-full-access"]')).toBeVisible();
	// 选项必须可交互（disabled 状态即旧 bug 的灰态）
	await expect(permissionPicker.locator('[data-picker-value="read-only"]')).toBeEnabled();
	await permissionPicker.locator('[data-picker-value="read-only"]').click();
	await expect(permissionPicker).toHaveCount(0, { timeout: 5_000 });
	// 权限选择持久化到会话记录
	const readDraftRecord = async () =>
		window.evaluate(async () => {
			const pi = (window as unknown as { piDesktop: { sessions: { listCatalog: (projectId: string, opts?: unknown) => Promise<Array<{ id: string; title: string; permissionPreset?: string; backend?: string }>> } } }).piDesktop;
			try {
				const records = await pi.sessions.listCatalog("builtin-chat", { scan: false });
				const dsh = records.find((r) => r.backend === "dsh");
				return dsh ? { id: dsh.id, permissionPreset: dsh.permissionPreset } : null;
			} catch {
				return null;
			}
		});
	await expect.poll(async () => (await readDraftRecord())?.permissionPreset, { timeout: 10_000 }).toBe("read-only");

	await expect(securityBtn).toHaveAttribute("title", /Read Only/, { timeout: 10_000 });

	const readDshRuntimeState = () =>
		window.evaluate(async () => {
			const pi = (
				window as unknown as {
					piDesktop: {
						sessions: {
							listRuntimes: () => Promise<Array<{ sessionId: string; agentId: string; runtimeGeneration: number }>>;
							getRuntimeState: (target: unknown) => Promise<{ ok: boolean; value: { value?: { permissionPreset?: string; planModeActive?: boolean; modelId?: string; isStreaming?: boolean } } }>;
						};
					};
				}
			).piDesktop;
			const runtimes = await pi.sessions.listRuntimes();
			const dsh = runtimes.find((runtime) => runtime.agentId.startsWith("dsh:"));
			if (!dsh) return null;
			const result = await pi.sessions.getRuntimeState(dsh);
			return result.ok ? (result.value.value ?? null) : null;
		});
	const waitForState = async (predicate: (state: NonNullable<Awaited<ReturnType<typeof readDshRuntimeState>>>) => boolean, attempts = 30) => {
		for (let i = 0; i < attempts; i += 1) {
			const state = await readDshRuntimeState();
			if (state && predicate(state)) return state;
			await new Promise((resolve) => setTimeout(resolve, 2000));
		}
		return readDshRuntimeState();
	};
	await expect.poll(readDshRuntimeState, { timeout: 30_000 }).toMatchObject({ permissionPreset: "read-only", isStreaming: false });
	await activeComposer.fill("启动会话");
	await activeComposer.press("Enter");
	await expect(window.locator(".message-timeline")).toContainText("启动会话");
	const send = window.locator(".composer-send-primary");
	await expect(send).toHaveAttribute("aria-label", "发送");

	await securityBtn.click();
	await expect(permissionPicker).toBeVisible();
	await expect(permissionPicker.locator('[data-picker-value="read-only"]')).toBeVisible();
	await expect(permissionPicker.locator('[data-picker-value="workspace-write"]')).toBeVisible();
	await expect(permissionPicker.locator('[data-picker-value="danger-full-access"]')).toBeVisible();
	await permissionPicker.locator('[data-picker-value="workspace-write"]').click();
	await expect(permissionPicker).toHaveCount(0, { timeout: 5_000 });

	// host /permission 命令执行：permission/preset 事件折叠进 runtime state
	const readWrite = await waitForState((state) => state.permissionPreset === "workspace-write", 20);
	expect(readWrite?.permissionPreset).toBe("workspace-write");
	await expect(securityBtn).toHaveAttribute("title", /Workspace Write/, { timeout: 10_000 });
	await expect.poll(async () => (await readDshRuntimeState())?.isStreaming, { timeout: 30_000 }).toBe(false);

	// ── 4. plan 模式：「+」菜单 → 模式分组「计划」→ 下一条消息生效 ────────────
	// 2026-10 改版：模式入口收进「+」菜单（普通模式不列项），底栏用可退出的 chip 显示当前模式。
	const modeChip = window.locator("[data-composer-mode='plan']");
	// Radix 关闭动画结束时会归还焦点，避免全局 Enter 再次打开菜单。
	const sendAfterModeChange = async (message: string) => {
		await expect(window.locator('[data-picker-value="plan"]')).toHaveCount(0);
		await expect.poll(async () => (await readDshRuntimeState())?.isStreaming).toBe(false);
		await activeComposer.fill(message);
		await expect(activeComposer).toHaveText(message);
		await expect(send).toHaveAttribute("aria-label", "发送");
		await send.click();
		await expect(window.locator(".message-timeline")).toContainText(message);
	};
	await window.locator('[data-testid="composer-add-menu"]').click();
	await window.locator('[data-picker-value="plan"]').click();
	await expect(window.getByText("计划模式将在下一条消息生效", { exact: false })).toBeVisible();

	// 计划模式待生效：发一条消息让 plan/mode 在 pre-step 落地
	await sendAfterModeChange("按计划执行");
	const planned = await waitForState((state) => state.planModeActive === true && state.isStreaming === false, 30);
	expect(planned?.planModeActive).toBe(true);
	// 底栏 chip 显示短名「计划」（不再带「模式」二字）
	await expect(modeChip).toHaveText("计划", { timeout: 10_000 });

	// 退出计划模式：鼠标移到 chip 上（图标变 ×）后点击——整枚 chip 就是退出按钮
	await modeChip.hover();
	await modeChip.click();
	await sendAfterModeChange("恢复正常");
	const normal = await waitForState((state) => state.planModeActive === false && state.isStreaming === false, 30);
	expect(normal?.planModeActive).toBe(false);
	await expect(modeChip).toHaveCount(0, { timeout: 10_000 });

	// ── 5. 配置管理页：预设设置 / 插件 / 安全 分区 ───────────────────────────
	await openConfigPane(window);
	const modal = window.locator(".settings-modal");
	await expect(modal).toBeVisible({ timeout: 10_000 });
	const dshTab = modal.getByRole("tab", { name: "DSH 配置管理" });
	await expect(dshTab).toBeVisible();
	await dshTab.click();

	// 预设设置：分区渲染（当前部署未装配 agent 预设目录 → 空态提示；装配后列出 roster）
	const presetsNav = modal.getByRole("button", { name: "Agent 预设", exact: true });
	await expect(presetsNav).toBeVisible();
	await presetsNav.click();
	await expect(modal.getByText("Agent 预设", { exact: false }).first()).toBeVisible({ timeout: 15_000 });

	// 插件：agent-loop / shell / web-search-deepseek 分区
	await modal.getByRole("button", { name: "插件", exact: true }).click();
	const dshContent = modal.locator('nav[aria-label="DSH 配置管理"] + div');
	await expect(dshContent.getByRole("button", { name: /Agent 循环/ }).first()).toBeVisible({ timeout: 15_000 });
	// 插件区列出 host 实际注册的动态命名空间；当前版本终端沙箱为 pwsh-sandbox。
	await expect(dshContent.getByRole("button", { name: "pwsh-sandbox" }).first()).toBeVisible();
	await expect(dshContent.getByRole("button", { name: /网页搜索/ }).first()).toBeVisible();

	// 安全：默认预设选择器（workspace-write 当前值）
	await modal.getByRole("button", { name: "安全", exact: true }).click();
	await expect(modal.getByText("新会话默认权限预设", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
	await expect(modal.getByText("Workspace Write", { exact: false }).first()).toBeVisible();
});
