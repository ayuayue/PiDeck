import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 会话分组里的父会话子项回归（用户反馈）：
 * 1. 入组父会话行右侧的「关联子会话 / 子智能体」计数胶囊与项目树一致，不能消失；
 * 2. 展开计数后，分组下面能看到关联子会话与 pi 子代理（入组前挂在项目树的子项，入组后跟随父会话进分组）；
 * 3. 子项既不在项目列表重复平铺，也不在两处同时出现（自身已入组的子项归分组顶层行，不重复挂在父行下）。
 *
 * 真实链路：种子历史会话 + mock-pi `LINKED_START user_asked` 开出真实关联子会话（落 linked-sessions.json），
 * 再向项目 `.pi/sessions` 写入带 `parentSession` 头的两个 pi 子会话文件并触发真实 catalog scan。
 */

process.env.PIDECK_MOCK_SESSION_PER_DECK = "1";

const alpha = makeSeedProject("grp-children-alpha", "e2e-grp-children-alpha");
const now = new Date().toISOString();

const SIBLING_A_TITLE = "修复定时任务空态文字竖排与裁切";
const SIBLING_B_TITLE = "技能模板沉淀与归档";
const PARENT_PROMPT = "LINKED_START user_asked 并行处理登录页改造";
const PI_SUBAGENT_NAMES = ["Explore#aaaa1111", "Review#bbbb2222"];

test.use({
	seedProjects: [alpha],
	mockSessionInProject: true,
	seedSettings: { standbyRuntimeEnabled: false },
	seedSessionFiles: async ({}, use) =>
		use([
			{
				projectPath: alpha.path,
				fileName: "grp-sibling-a.jsonl",
				entries: [
					{ type: "session", version: 3, id: "grp-child-sibling-a", parentId: null, name: SIBLING_A_TITLE, cwd: alpha.path, timestamp: now },
					{ type: "message", id: "grp-child-sibling-a-u", parentId: "grp-child-sibling-a", message: { role: "user", content: [{ type: "text", text: SIBLING_A_TITLE }] }, timestamp: now },
				],
			},
			{
				projectPath: alpha.path,
				fileName: "grp-sibling-b.jsonl",
				entries: [
					{ type: "session", version: 3, id: "grp-child-sibling-b", parentId: null, name: SIBLING_B_TITLE, cwd: alpha.path, timestamp: now },
					{ type: "message", id: "grp-child-sibling-b-u", parentId: "grp-child-sibling-b", message: { role: "user", content: [{ type: "text", text: SIBLING_B_TITLE }] }, timestamp: now },
				],
			},
		]),
	seedHostPlugins: async ({}, use) => use([{ id: "session-groups", source: join(__dirname, "../docs/examples/host-plugins/session-groups") }]),
});

type CatalogRow = { id: string; title?: string; filePath?: string; parentSessionPath?: string; parentSessionId?: string; mergedSessionIds?: string[] };
type GroupBridge = {
	sessions: { listCatalog: (projectId: string, options?: { scan?: boolean }) => Promise<CatalogRow[]> };

	sessionGroups: { save: (input: unknown) => Promise<unknown> };
	linkedSessions: { snapshot: () => Promise<{ links: Array<{ childSessionId: string; parentSessionId: string }> }> };
};

const OUT_DIR = join(__dirname, "..", "test-results", "visual", "group-children");
mkdirSync(OUT_DIR, { recursive: true });

const draftText = (composer: ReturnType<Page["locator"]>): Promise<string> => composer.evaluate((el) => el.textContent ?? "");

async function send(window: Page, text: string): Promise<void> {
	const composer = window.locator(".composer .rich-input");
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
		await composer.click();
		await window.keyboard.press("Control+a");
		await window.keyboard.press("Delete");
		await window.keyboard.insertText(text);
		if ((await draftText(composer)) !== text) continue;
		await window.keyboard.press("Enter");
		try {
			await expect(composer).toHaveText("", { timeout: 5_000 });
			return;
		} catch {
			// 冷启动抢焦点：草稿仍在，重试不会重复发送（与 linked-sessions.spec.ts 同一 send）。
		}
	}
	throw new Error(`未能发送：${text}`);
}

async function listCatalog(window: Page, scan = false, projectId = alpha.id): Promise<CatalogRow[]> {
	return window.evaluate(
		async ({ pid, shouldScan }) => {
			const api = (globalThis as unknown as { piDesktop: GroupBridge }).piDesktop;
			return api.sessions.listCatalog(pid, { scan: shouldScan });
		},
		{ pid: projectId, shouldScan: scan },
	);
}

async function saveGroup(window: Page, group: { id: string; name: string; color: string; sessionIds: string[] }): Promise<void> {
	await window.evaluate(async (input) => {
		const api = (globalThis as unknown as { piDesktop: GroupBridge }).piDesktop;
		await api.sessionGroups.save({ ...input, dirs: [] });
	}, group);
}

async function cleanOverlays(window: Page): Promise<void> {
	const ack = window.getByRole("button", { name: "知道了", exact: true });
	if (await ack.isVisible().catch(() => false)) await ack.click().catch(() => undefined);
	for (let i = 0; i < 5; i += 1) {
		const close = window.locator('[data-sonner-toast] button[aria-label="关闭"]').first();
		if (!(await close.isVisible().catch(() => false))) break;
		await close.click().catch(() => undefined);
		await window.waitForTimeout(100);
	}
}

async function shot(window: Page, name: string): Promise<void> {
	await cleanOverlays(window);
	await window.screenshot({ path: join(OUT_DIR, `${name}.png`), animations: "disabled" });
}

async function ensureExpanded(toggle: ReturnType<Page["getByRole"]>): Promise<void> {
	if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

async function applyVisualDataset(window: Page, value: { theme?: string; palette?: string; appearance?: string; accent?: string; bgImage?: string }): Promise<void> {
	await window.evaluate((next) => {
		const root = document.documentElement;
		if (next.theme) root.dataset.theme = next.theme;
		else delete root.dataset.theme;
		if (next.palette) root.dataset.palette = next.palette;
		else delete root.dataset.palette;
		if (next.appearance) root.dataset.appearance = next.appearance;
		else delete root.dataset.appearance;
		if (next.accent) root.dataset.accent = next.accent;
		else delete root.dataset.accent;
		if (next.bgImage) root.dataset.bgImage = next.bgImage;
		else delete root.dataset.bgImage;
	}, value);
}

test("分组内的父会话保留子项计数与展开树，子项不丢也不重复", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	// 选中 alpha 项目本身（只切「项目」分段不改变 activeProjectId，默认可能还是内置 Chat）。
	await window.locator(`[data-project-row-id="${alpha.id}"]`).locator("strong", { hasText: alpha.name }).click();

	// ── 1. 在 alpha 项目里开一个父会话并真实调 start_session 开出关联子会话 ──
	await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
	await send(window, PARENT_PROMPT);
	// user_asked 回合结束后 start_session 工具行会被过程折叠卸载 DOM，不依赖时间线卡片选择器；
	// 直接等主进程关联关系落库、子会话跑完至少一轮回报，再等父会话自动续跑收尾。
	await expect
		.poll(
			async () => {
				const links = await window.evaluate(async () => (await window.piDesktop.linkedSessions.snapshot()).links);
				return links.some((link) => link.turnCount >= 1);
			},
			{ timeout: 30_000 },
		)
		.toBe(true);
	await window.waitForTimeout(4000);
	const links = await window.evaluate(async () => (await window.piDesktop.linkedSessions.snapshot()).links.filter((item) => item.turnCount >= 1));
	expect(links.length, `应至少有 1 条已回报的关联子会话，实际：${JSON.stringify(links)}`).toBeGreaterThanOrEqual(1);
	// 若此前重试/续跑产生多条关联，取最新一条父会话所在链路（按 link.projectId 定位真实归属项目）。
	const link = links[links.length - 1];
	const ownerProjectId = link.projectId || alpha.id;

	// ── 2. 写入两个 pi 子代理会话文件并重新扫描 catalog ──
	let catalog = await listCatalog(window, true, ownerProjectId);
	// 草稿期 id 在文件落盘后可能被 catalog 归并进 mergedSessionIds；统一解析到存活会话 id。
	const byAlias = (id: string) => catalog.find((row) => row.id === id || row.mergedSessionIds?.includes(id));
	const parentRecord = byAlias(link.parentSessionId);
	const parentId = parentRecord?.id ?? link.parentSessionId;
	const linkedChildRecord = byAlias(link.childSessionId);
	const linkedChildId = linkedChildRecord?.id ?? link.childSessionId;
	expect(parentRecord?.filePath, "父会话应已落盘且有 catalog 记录").toBeTruthy();
	const parentFilePath = parentRecord!.filePath!;
	const sessionsDir = join(alpha.path, ".pi", "sessions");
	mkdirSync(sessionsDir, { recursive: true });
	expect(ownerProjectId, "父会话应归属 alpha 工作区项目").toBe(alpha.id);
	PI_SUBAGENT_NAMES.forEach((title, index) => {
		const id = `grp-pi-subagent-${index + 1}`;
		const fileName = `${id}.jsonl`;
		const ts = new Date(Date.parse(now) + (index + 1) * 1000).toISOString();
		const entries = [
			{ type: "session", version: 3, id, parentId: null, parentSession: parentFilePath, cwd: alpha.path, timestamp: ts },
			{ type: "session_info", id: `${id}-info`, parentId: id, name: title, timestamp: ts },
			{ type: "message", id: `${id}-u`, parentId: `${id}-info`, message: { role: "user", content: [{ type: "text", text: `执行 ${title} 子任务` }] }, timestamp: ts },
		];
		writeFileSync(join(sessionsDir, fileName), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	});

	const normPath = (value?: string) => (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
	await listCatalog(window, true, ownerProjectId);
	let matchedSubs: CatalogRow[] = [];
	const subDeadline = Date.now() + 20_000;
	while (Date.now() < subDeadline) {
		catalog = await listCatalog(window, false, ownerProjectId);
		matchedSubs = catalog.filter((row) => row.parentSessionPath && normPath(row.parentSessionPath) === normPath(parentFilePath));
		if (matchedSubs.length === 2) break;
		await window.waitForTimeout(500);
	}
	expect(
		matchedSubs.length,
		JSON.stringify({
			parentFilePath,
			rows: catalog.map((r) => ({ id: r.id, title: r.title, filePath: r.filePath, psp: r.parentSessionPath, psid: r.parentSessionId })),
		}),
	).toBe(2);

	const siblingRecords = catalog.filter((row) => !row.parentSessionPath && row.id !== parentId && row.id !== linkedChildId && (row.filePath?.endsWith("grp-sibling-a.jsonl") || row.filePath?.endsWith("grp-sibling-b.jsonl")));
	const siblingA = siblingRecords.find((row) => row.filePath?.endsWith("grp-sibling-a.jsonl"))!;
	const siblingB = siblingRecords.find((row) => row.filePath?.endsWith("grp-sibling-b.jsonl"))!;
	expect(siblingA && siblingB, "两个普通兄弟会话应已在 catalog 中").toBeTruthy();
	const parentTitle = parentRecord!.title || "父会话";
	const linkedChildTitle = catalog.find((row) => row.id === linkedChildId)?.title || "子会话";
	const parentAliasIds = new Set([link.parentSessionId, parentId, ...(parentRecord!.mergedSessionIds ?? [])]);
	const linkedCount = new Set(links.filter((item) => !item.archived && parentAliasIds.has(item.parentSessionId)).map((item) => byAlias(item.childSessionId)?.id ?? item.childSessionId)).size;
	expect(linkedCount).toBeGreaterThanOrEqual(1);
	const linkedToggleName = `展开或收起关联会话（${linkedCount}）`;
	const agentsToggleName = `展开或收起子智能体（2）`;

	// 前置：未入组时，项目树父行本来就有两个计数胶囊（证明不是数据没扫到）。
	const projectSection = window.locator('section[aria-label="项目"]');
	await expect(projectSection.locator(`[data-sidebar-removal-id="${parentId}"]`)).toHaveCount(1, { timeout: 20_000 });
	const projectParentContainer = projectSection.locator(`[data-sidebar-removal-id="${parentId}"]`).first();
	await expect(projectParentContainer.getByRole("button", { name: linkedToggleName, exact: true })).toBeVisible();
	await expect(projectParentContainer.getByRole("button", { name: agentsToggleName, exact: true })).toBeVisible();

	// ── 3. 把父会话与两个兄弟会话分别放进三个分组 ──
	await saveGroup(window, { id: "e2e-grp-auto", name: "自动化开发", color: "purple", sessionIds: [parentId] });
	await saveGroup(window, { id: "e2e-grp-refactor", name: "自动任务重构", color: "orange", sessionIds: [siblingA.id] });
	await saveGroup(window, { id: "e2e-grp-skills", name: "skills沉淀", color: "green", sessionIds: [siblingB.id] });

	const groups = window.locator('section[aria-label="分组"]');
	await expect(groups.getByRole("button", { name: /自动化开发/ })).toBeVisible({ timeout: 20_000 });
	await expect(groups.getByText(parentTitle, { exact: true }).first()).toBeVisible({ timeout: 20_000 });

	// 问题 1 复现：入组后父会话标签右侧的两个计数胶囊消失。
	const linkedToggle = groups.getByRole("button", { name: linkedToggleName, exact: true });
	const agentsToggle = groups.getByRole("button", { name: agentsToggleName, exact: true });
	await expect(linkedToggle).toBeVisible({ timeout: 5_000 });
	await expect(agentsToggle).toBeVisible();

	// 项目列表不再平铺已入组的父会话/兄弟会话（按稳定会话 id 断言）。
	await expect(projectSection.locator(`[data-sidebar-removal-id="${parentId}"]`)).toHaveCount(0);
	await expect(projectSection.locator(`[data-sidebar-removal-id="${siblingA.id}"]`)).toHaveCount(0);
	// 子项也不作为孤儿行平铺到项目顶层。
	await expect(projectSection.locator(`[data-sidebar-removal-id="${linkedChildId}"]`)).toHaveCount(0);

	const parentGroupNode = groups.locator(`[data-group-session-id="${parentId}"]`);
	await shot(window, "00-wide-light-collapsed-badges");

	// 锚点占位与真实浮层按钮几何重合，且未被「⋯」按钮遮挡。
	const alignment = await parentGroupNode.evaluate((node) => {
		const row = node.querySelector(".session-toggle-row");
		const slot = row?.querySelector('.child-toggle-slot[data-kind="agents"]')?.getBoundingClientRect();
		const button = row?.querySelector('.child-toggle-button[data-kind="agents"]')?.getBoundingClientRect();
		if (!slot || !button) return null;
		return { dx: Math.abs(slot.left - button.left), dy: Math.abs(slot.top - button.top), width: button.width, height: button.height };
	});
	expect(alignment, "分组行应具备 session-toggle-row 锚点作用域").not.toBeNull();
	expect(alignment!.dx).toBeLessThan(2);
	expect(alignment!.dy).toBeLessThan(2);

	// 问题 2 复现：展开关联子会话与子智能体后，子项行必须出现在分组下面。
	await linkedToggle.click();
	await expect(linkedToggle).toHaveAttribute("aria-expanded", "true");
	const linkedChildRow = parentGroupNode.locator("[data-linked-state]").filter({ hasText: linkedChildTitle });
	await expect(linkedChildRow).toBeVisible({ timeout: 10_000 });

	await agentsToggle.click();
	await expect(agentsToggle).toHaveAttribute("aria-expanded", "true");
	await expect(parentGroupNode.getByText("Explore", { exact: false }).first()).toBeVisible();
	await expect(parentGroupNode.getByText("Review", { exact: false }).first()).toBeVisible();
	await shot(window, "01-wide-light-both-expanded");

	// 子项行仍不能被嵌进父会话 button 内，键盘顺序为：主按钮 → 关联计数 → 子智能体计数；且键盘可折叠/展开。
	// 注意用 window.keyboard.press：locator.press 每次会先重新 focus 该 locator，连写两次会退回第一个 Tab。
	const mainSessionButton = parentGroupNode.locator("button[data-group-session-trigger]");
	await expect(mainSessionButton.locator("button")).toHaveCount(0);
	await mainSessionButton.focus();
	await window.keyboard.press("Tab");
	await expect(linkedToggle).toBeFocused();
	await window.keyboard.press("Tab");
	await expect(agentsToggle).toBeFocused();
	await agentsToggle.press("Enter");
	await expect(agentsToggle).toHaveAttribute("aria-expanded", "false");
	await agentsToggle.press("Space");
	await expect(agentsToggle).toHaveAttribute("aria-expanded", "true");

	// 点击分组下的关联子会话能直接打开对应会话。
	await linkedChildRow.locator("button.session-row").first().click();
	await expect(window.locator('.session-tab[aria-selected="true"]').first()).toContainText(linkedChildTitle.slice(0, 6), { timeout: 20_000 });
	// 回到父会话行并恢复展开态供后续视觉巡检。
	await mainSessionButton.click();
	await expect(linkedToggle).toHaveAttribute("aria-expanded", "true");
	await expect(agentsToggle).toHaveAttribute("aria-expanded", "true");

	// 收起父会话所在分组再展开：子项计数仍在（覆盖用户「进入/回来」路径）。
	await groups.getByRole("button", { name: /自动化开发/ }).click();
	await expect(agentsToggle).toHaveCount(0);
	await groups.getByRole("button", { name: /自动化开发/ }).click();
	await expect(linkedToggle).toBeVisible({ timeout: 10_000 });
	await expect(agentsToggle).toBeVisible();
	await ensureExpanded(linkedToggle);
	await ensureExpanded(agentsToggle);
	await expect(linkedChildRow).toBeVisible();

	// ── 4. 视觉矩阵实拍：宽/窄侧栏、亮/暗、terminal+tui、彩色 accent、hover、壁纸 ──
	await window.setViewportSize({ width: 1360, height: 860 });
	await applyVisualDataset(window, { theme: "light" });
	await expect(window.locator("html")).toHaveAttribute("data-theme", "light");
	await window.mouse.move(5, 300);
	await shot(window, "10-wide-light-default");

	await mainSessionButton.hover({ position: { x: 24, y: 16 } });
	await window.waitForTimeout(250);
	await shot(window, "11-wide-light-hover");

	// 把左侧列表拖窄到最小宽度附近（真实拖分隔条，走 AppShell 面板宽度状态）。
	const separators = window.getByRole("separator");
	const sepBox = await separators.first().boundingBox();
	if (sepBox) {
		await window.mouse.move(sepBox.x + sepBox.width / 2, sepBox.y + 200);
		await window.mouse.down();
		await window.mouse.move(sepBox.x - 80, sepBox.y + 200, { steps: 12 });
		await window.mouse.up();
	}
	await window.waitForTimeout(300);
	await applyVisualDataset(window, { theme: "light" });
	await shot(window, "12-narrow-sidebar-light");

	// 窄侧栏下锚点计数与「⋯」仍不重叠。
	await mainSessionButton.hover({ position: { x: 24, y: 16 } });
	await window.waitForTimeout(250);
	const narrowHitTest = await parentGroupNode.evaluate((node) => {
		const agentsBtn = node.querySelector<HTMLElement>('.child-toggle-button[data-kind="agents"]');
		const more = node.querySelector<HTMLElement>(".row-more-actions");
		if (!agentsBtn || !more) return null;
		const rect = agentsBtn.getBoundingClientRect();
		return {
			clickable: agentsBtn.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
			gapToMore: more.getBoundingClientRect().left - rect.right,
			viewportLeft: rect.left,
			rowLeft: node.getBoundingClientRect().left,
		};
	});
	expect(narrowHitTest?.clickable).toBe(true);
	expect(narrowHitTest!.gapToMore).toBeGreaterThanOrEqual(-1);
	expect(narrowHitTest!.viewportLeft).toBeGreaterThan(narrowHitTest!.rowLeft - 1);
	await shot(window, "13-narrow-sidebar-light-hover");

	// 窄侧栏拖回宽一些，继续深色 / terminal / accent 检查。
	if (sepBox) {
		await window.mouse.move(sepBox.x - 60, sepBox.y + 200);
		// 以当前分隔条位置重新取坐标拖回默认宽度附近
		const currentSep = await window.getByRole("separator").first().boundingBox();
		if (currentSep) {
			await window.mouse.move(currentSep.x + currentSep.width / 2, currentSep.y + 200);
			await window.mouse.down();
			await window.mouse.move(currentSep.x + 30, currentSep.y + 200, { steps: 10 });
			await window.mouse.up();
		}
	}
	await applyVisualDataset(window, { theme: "dark" });
	await expect(window.locator("html")).toHaveAttribute("data-theme", "dark");
	await shot(window, "20-medium-dark-expanded");

	await applyVisualDataset(window, { theme: "dark", palette: "tui", appearance: "terminal" });
	await shot(window, "21-medium-dark-terminal-tui");

	await applyVisualDataset(window, { theme: "light", palette: "fresh-green", appearance: "classic", accent: "purple" });
	await shot(window, "22-light-purple-accent");

	await applyVisualDataset(window, { theme: "light", bgImage: "on" });
	await shot(window, "23-light-wallpaper-on");
	await applyVisualDataset(window, {});
});
