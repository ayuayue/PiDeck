import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject, seedProjectsOption } from "./open-session";
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { join, resolve } from "node:path";

/**
 * 会话分组侧栏（三点改造的端到端验收）：
 * 1. 分组下面直接是会话（不再有「分组 → 项目文件夹 → 会话」三层）；
 * 2. 已入组的会话不再在下方项目列表里重复出现（并给出「会话都在分组里」提示）；
 * 3. 分组里的会话行右键复用项目树的会话菜单（重命名/置顶…）。
 *
 * 分组数据在宿主 store（<userData>/session-groups.json），写入方是会话分组插件页；
 * 这里用插件页同一条 `sessionGroups.save` IPC 建立分组（不驱动插件页拖拽 UI），
 * 插件包本身由 fixture 的 seedHostPlugins 落位 + 精确指纹授权。
 * 注意：扫描出来的会话 id 由主进程分配，无法在启动前预知，所以分组只能在拿到
 * catalog 之后建立 —— 这也顺带验证了 useSessionGroups 的 onChanged 实时刷新。
 */

const alpha = makeSeedProject("grp-alpha");
const beta = makeSeedProject("grp-beta");
const ALPHA_TITLE = "分组里的阿尔法会话";
const BETA_TITLE = "分组里的贝塔会话";
const GROUP_NAME = "专注组";

function sessionEntries(id: string, title: string, cwd: string, timestamp: string): unknown[] {
	return [
		{ type: "session", version: 3, id, parentId: null, name: title, cwd, timestamp },
		{ type: "message", id: `${id}-u`, parentId: id, message: { role: "user", content: [{ type: "text", text: title }] }, timestamp },
	];
}

test.use({
	seedProjects: seedProjectsOption([alpha, beta]),
	seedSessionFiles: async ({}, use) =>
		use([
			{ projectPath: alpha.path, fileName: "grp-alpha.jsonl", entries: sessionEntries("e2e-grp-alpha", ALPHA_TITLE, alpha.path, "2026-01-02T00:00:00Z") },
			{ projectPath: beta.path, fileName: "grp-beta.jsonl", entries: sessionEntries("e2e-grp-beta", BETA_TITLE, beta.path, "2026-01-02T00:00:01Z") },
		]),
	seedHostPlugins: async ({}, use) => use([{ id: "session-groups", source: resolve(__dirname, "../docs/examples/host-plugins/session-groups") }]),
});

/** 渲染层能用的宿主 API 子集（preload 暴露的 window.piDesktop）。 */
type GroupBridge = {
	sessions: { listCatalog: (projectId: string, options?: { scan?: boolean }) => Promise<Array<{ id: string }>> };
	sessionGroups: { save: (input: unknown) => Promise<unknown> };
};

/** 插件页同一入口：读两个项目的 catalog（含扫描）→ 拿真实会话 id → 建一个跨项目分组。 */
async function createCrossProjectGroup(window: Page): Promise<void> {
	await window.evaluate(
		async ({ alphaId, betaId, groupName }) => {
			const api = (globalThis as unknown as { piDesktop: GroupBridge }).piDesktop;
			const [alphaSessions, betaSessions] = await Promise.all([api.sessions.listCatalog(alphaId, { scan: true }), api.sessions.listCatalog(betaId, { scan: true })]);
			if (alphaSessions.length !== 1 || betaSessions.length !== 1) throw new Error(`unexpected catalog sizes: ${alphaSessions.length}/${betaSessions.length}`);
			await api.sessionGroups.save({ id: "e2e-group-focus", name: groupName, color: "purple", sessionIds: [alphaSessions[0].id, betaSessions[0].id] });
		},
		{ alphaId: alpha.id, betaId: beta.id, groupName: GROUP_NAME },
	);
}

test("分组区是两层、项目列表不重复、分组会话可右键", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();

	// 前置：两个项目各有 1 条历史会话，展开项目时先按普通会话渲染（证明种子会话真实存在）。
	for (const project of [alpha, beta]) {
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("strong", { hasText: project.name }).click();
	}
	await expect(window.locator(".history-session-row", { hasText: ALPHA_TITLE })).toBeVisible({ timeout: 20_000 });
	await expect(window.locator(".history-session-row", { hasText: BETA_TITLE })).toBeVisible({ timeout: 20_000 });

	// 分组由插件侧写入，侧栏经 onChanged 实时收到；分组区内应是「分组 → 会话」两层。
	await createCrossProjectGroup(window);
	const groups = window.locator('section[aria-label="分组"]');
	await expect(groups.getByRole("button", { name: new RegExp(GROUP_NAME) })).toBeVisible({ timeout: 20_000 });
	const groupList = groups.locator("div.ml-3").first();
	await expect(groupList.locator(".group\\/row")).toHaveCount(2, { timeout: 20_000 });
	// 行内没有中间的文件夹层：会话行直接挂着标题（多项目分组才附项目名标签）。
	await expect(groupList.getByText(ALPHA_TITLE)).toHaveCount(1);
	await expect(groupList.getByText(BETA_TITLE)).toHaveCount(1);
	await expect(groupList.getByText(alpha.name)).toHaveCount(1);
	await expect(groupList.getByText(beta.name)).toHaveCount(1);

	// 项目列表不再重复显示已入组会话，只留「会话都在分组里」提示。
	await expect(window.getByTestId("sessions-in-groups-only")).toHaveCount(2, { timeout: 20_000 });
	await expect(window.locator(".history-session-row", { hasText: ALPHA_TITLE })).toHaveCount(0);
	await expect(window.locator(".history-session-row", { hasText: BETA_TITLE })).toHaveCount(0);

	// 分组会话行右键 = 项目树同一条会话菜单（不是空菜单，也不是浏览器默认菜单）。
	await groupList.locator(".group\\/row").filter({ hasText: ALPHA_TITLE }).locator("button").first().click({ button: "right" });
	await expect(window.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible();
	await expect(window.getByRole("menuitem", { name: "置顶会话", exact: true })).toBeVisible();
});

test("侧栏分组：项目会话可拖入、分组内可添加会话、悬停加号可新建分组", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();

	// 展开两个项目，确保 catalog 已加载、两条历史会话都在项目列表里。
	for (const project of [alpha, beta]) {
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("strong", { hasText: project.name }).click();
	}
	await expect(window.locator(".history-session-row", { hasText: ALPHA_TITLE })).toBeVisible({ timeout: 20_000 });
	await expect(window.locator(".history-session-row", { hasText: BETA_TITLE })).toBeVisible({ timeout: 20_000 });

	// 先建一个空分组（空分组也会显示在侧栏，供后续添加/拖入）。
	await window.evaluate(async () => {
		const api = (globalThis as unknown as { piDesktop: { sessionGroups: { save: (input: unknown) => Promise<unknown> } } }).piDesktop;
		await api.sessionGroups.save({ id: "e2e-sidebar-group", name: "侧栏组", color: "blue", sessionIds: [], dirs: [] });
	});
	const groups = window.locator('section[aria-label="分组"]');
	await expect(groups.getByRole("button", { name: /侧栏组/ })).toBeVisible({ timeout: 20_000 });

	// 项目列表会话直接拖进分组：分组里出现、项目列表里隐藏。
	const source = window.locator(".history-session-row", { hasText: ALPHA_TITLE });
	const groupHeader = groups.getByRole("button", { name: /侧栏组/ });
	const dataTransfer = await window.evaluateHandle(() => new DataTransfer());
	await source.dispatchEvent("dragstart", { dataTransfer });
	await groupHeader.dispatchEvent("dragover", { dataTransfer });
	await groupHeader.dispatchEvent("drop", { dataTransfer });
	await expect(groups.getByText(ALPHA_TITLE)).toHaveCount(1, { timeout: 20_000 });
	await expect(window.locator(".history-session-row", { hasText: ALPHA_TITLE })).toHaveCount(0, { timeout: 20_000 });

	// 分组内「+ 新建会话」：选择所属项目（beta），创建新 Agent 会话并直接加入该组。
	await groupHeader.hover();
	await groups.getByRole("button", { name: "新建会话" }).click();
	const newSessionDialog = window.getByRole("dialog");
	await expect(newSessionDialog.getByRole("heading", { name: /在「侧栏组」中新建会话/ })).toBeVisible();
	await newSessionDialog.getByRole("button", { name: new RegExp(beta.name) }).click();
	await expect(newSessionDialog).toHaveCount(0, { timeout: 20_000 });
	await expect(groups.getByText(new RegExp(`${beta.name} (agent|DSH)`))).toHaveCount(1, { timeout: 20_000 });
	await expect(window.locator(".history-session-row", { hasText: BETA_TITLE })).toHaveCount(1);
	// 新会话确实写入分组引用，且归在所选项目（beta）下。
	const groupState = await window.evaluate(async () => {
		const api = (globalThis as unknown as { piDesktop: { sessionGroups: { list: () => Promise<Array<{ id: string; sessionIds: string[] }>> }; sessions: { listCatalog: (projectId: string, options?: { scan?: boolean }) => Promise<Array<{ id: string }>> } } }).piDesktop;
		const groups = await api.sessionGroups.list();
		const betaSessions = await api.sessions.listCatalog("e2e-grp-beta", { scan: true });
		return { target: groups.find((group) => group.id === "e2e-sidebar-group") ?? null, betaIds: betaSessions.map((session) => session.id) };
	});
	expect(groupState.target?.sessionIds.length).toBe(2);
	expect(groupState.betaIds.some((id) => groupState.target?.sessionIds.includes(id))).toBe(true);

	// 分组标题右侧悬停「+」：填写名称直接新建第二个分组。
	await groups.hover();
	await groups.getByRole("button", { name: "新建分组" }).click();
	const createDialog = window.getByRole("dialog");
	await expect(createDialog.getByRole("heading", { name: "新建分组" })).toBeVisible();
	await createDialog.getByPlaceholder("输入分组名称").fill("新增分组");
	await createDialog.getByRole("button", { name: "创建", exact: true }).click();
	await expect(createDialog).toHaveCount(0, { timeout: 20_000 });
	await expect(groups.getByRole("button", { name: /新增分组/ })).toBeVisible({ timeout: 20_000 });

	// 在项目栏目创建的空分组只显示在项目栏目；切到聊天栏目看不到，但可以在聊天栏目另建一个。
	await window.getByRole("tab", { name: "聊天", exact: true }).click();
	const chatGroups = window.locator('section[aria-label="分组"]');
	await expect(chatGroups.getByRole("button", { name: /新增分组/ })).toHaveCount(0);
	await expect(chatGroups.getByRole("button", { name: /侧栏组/ })).toHaveCount(0);
	await chatGroups.hover();
	await chatGroups.getByRole("button", { name: "新建分组" }).click();
	const createChatDialog = window.getByRole("dialog");
	await expect(createChatDialog.getByRole("heading", { name: "新建分组" })).toBeVisible();
	await createChatDialog.getByPlaceholder("输入分组名称").fill("聊天分组");
	await createChatDialog.getByRole("button", { name: "创建", exact: true }).click();
	await expect(createChatDialog).toHaveCount(0, { timeout: 20_000 });
	await expect(chatGroups.getByRole("button", { name: /聊天分组/ })).toBeVisible({ timeout: 20_000 });
	await expect(chatGroups.getByRole("button", { name: /新增分组/ })).toHaveCount(0);

	// 切回项目栏目：聊天分组不出现，项目空分组仍在。
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectGroups = window.locator('section[aria-label="分组"]');
	await expect(projectGroups.getByRole("button", { name: /聊天分组/ })).toHaveCount(0);
	await expect(projectGroups.getByRole("button", { name: /新增分组/ })).toBeVisible();
});

test("分组只出现在对应栏目：活动不挂分组、项目分组不进聊天栏目", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();

	// 先展开两个项目：catalog 未加载的项目不参与扫描，建组需要真实会话 id。
	for (const project of [alpha, beta]) {
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("strong", { hasText: project.name }).click();
	}
	await expect(window.locator(".history-session-row", { hasText: ALPHA_TITLE })).toBeVisible({ timeout: 20_000 });
	await expect(window.locator(".history-session-row", { hasText: BETA_TITLE })).toBeVisible({ timeout: 20_000 });

	// 建一个只含工作区项目会话的分组（聊天项目在本用例里没有会话）。
	await createCrossProjectGroup(window);
	const groups = window.locator('section[aria-label="分组"]');
	await expect(groups).toHaveCount(1, { timeout: 20_000 });
	await expect(groups.getByRole("button", { name: new RegExp(GROUP_NAME) })).toBeVisible();

	// 活动栏目：不挂分组（活动 / 最近会话本来就是跨项目的实时视图）。
	await window.getByRole("tab", { name: "活动", exact: true }).click();
	await expect(groups).toHaveCount(0);

	// 聊天栏目：分组里全是工作区项目的会话，按栏目裁剪后整组不出现在这里（仍保留空标题行的新建入口）。
	await window.getByRole("tab", { name: "聊天", exact: true }).click();
	await expect(groups.getByRole("button", { name: new RegExp(GROUP_NAME) })).toHaveCount(0);

	// 回到项目栏目：分组仍在（范围裁剪只影响别的栏目，不删数据）。
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await expect(groups).toHaveCount(1);
});

/** 定位某个分组的外层块（含标题行与组内会话列表）。 */
function groupBlock(window: Page, groupName: string) {
	const groups = window.locator('section[aria-label="分组"]');
	return groups.locator("div.-mx-3").filter({ has: window.getByRole("button", { name: groupName, exact: true }) });
}

async function saveEmptyGroup(window: Page, id: string, name: string): Promise<void> {
	await window.evaluate(
		async ({ groupId, groupName }) => {
			const api = (globalThis as unknown as { piDesktop: { sessionGroups: { save: (input: unknown) => Promise<unknown> } } }).piDesktop;
			await api.sessionGroups.save({ id: groupId, name: groupName, color: "blue", sessionIds: [], dirs: [] });
		},
		{ groupId: id, groupName: name },
	);
}

/** 在指定分组点「+」→ 选项目，新建一个草稿 Agent 并等它出现在组内。返回该草稿的会话记录 id。 */
async function createGroupDraft(window: Page, groupName: string, project: { id: string; name: string }, excludeIds: readonly string[] = []): Promise<string> {
	const block = groupBlock(window, groupName);
	const beforeIds = new Set(await block.locator("[data-group-session-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-group-session-id") ?? "")));
	const excluded = new Set([...beforeIds, ...excludeIds]);
	await block.getByRole("button", { name: groupName, exact: true }).hover();
	await block.getByRole("button", { name: "新建会话", exact: true }).click();
	const dialog = window.getByRole("dialog");
	await expect(dialog.getByRole("heading", { name: new RegExp(groupName) })).toBeVisible();
	await dialog.getByRole("button", { name: new RegExp(project.name) }).click();
	await expect(dialog).toHaveCount(0, { timeout: 20_000 });

	await expect(async () => {
		const ids = await block.locator("[data-group-session-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-group-session-id") ?? ""));
		const created = ids.find((id) => id && !excluded.has(id));
		if (!created) throw new Error("group draft row not mounted yet");
	}).toPass({ timeout: 20_000 });
	const afterIds = await block.locator("[data-group-session-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-group-session-id") ?? ""));
	const createdId = afterIds.find((id) => id && !excluded.has(id));
	if (!createdId) throw new Error("group draft id missing");
	return createdId;
}

async function catalogIdsForProject(window: Page, projectId: string): Promise<string[]> {
	return window.evaluate(async (pid) => {
		const api = (globalThis as unknown as { piDesktop: { sessions: { listCatalog: (projectId: string, options?: { scan?: boolean }) => Promise<Array<{ id: string }>> } } }).piDesktop;
		const rows = await api.sessions.listCatalog(pid, { scan: true });
		return rows.map((row) => row.id);
	}, projectId);
}

test("分组内点 + 新建的 Agent 可直接在组内删除：行内删除按钮与右键草稿菜单", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	for (const project of [alpha, beta]) {
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("strong", { hasText: project.name }).click();
	}
	await expect(window.locator(".history-session-row", { hasText: BETA_TITLE })).toBeVisible({ timeout: 20_000 });

	await saveEmptyGroup(window, "e2e-group-delete", "可删组");
	const block = groupBlock(window, "可删组");
	await expect(block).toBeVisible({ timeout: 20_000 });

	// 反闪烁探针：删掉组内最后一个会话的整个过程中，分组标题 DOM 节点一旦曾从文档移除就记 true
	// （toBeVisible 自带重试抓不到「先消失再挂载回来」的瞬时闪烁）。
	const groupBlockName = "可删组";
	const installDetachWatcher = async () => {
		await window.evaluate((name) => {
			const state = globalThis as unknown as { __groupHeaderDetached: boolean };
			state.__groupHeaderDetached = false;
			const section = document.querySelector('section[aria-label="分组"]');
			if (!section) throw new Error("groups section missing");
			const header = Array.from(section.querySelectorAll("button")).find((btn) => (btn.textContent ?? "").trim() === name);
			if (!header) throw new Error(`group header not found: ${name}`);
			const target = header;
			const observer = new MutationObserver(() => {
				if (!target.isConnected) {
					state.__groupHeaderDetached = true;
					observer.disconnect();
				}
			});
			observer.observe(document.body, { childList: true, subtree: true });
			setTimeout(() => observer.disconnect(), 20_000);
		}, groupBlockName);
	};
	const wasDetached = () => window.evaluate(() => (globalThis as unknown as { __groupHeaderDetached: boolean }).__groupHeaderDetached);
	await installDetachWatcher();

	// 1. 行内悬停垃圾桶按钮直接删除：不依赖项目列表下面那条同名草稿。
	const draftId1 = await createGroupDraft(window, "可删组", beta);
	const row1 = block.locator(`[data-group-session-id="${draftId1}"]`);
	const deleteBtn1 = row1.locator(`[data-group-session-delete="${draftId1}"]`);
	await expect(deleteBtn1).toHaveCount(1);
	await row1.locator(`[data-group-session-trigger="${draftId1}"]`).hover();
	await expect(deleteBtn1).toBeVisible();
	// 命中测试：按钮中心点确实落在删除按钮上，不被标题/时间文本遮挡。
	const hitOk = await deleteBtn1.evaluate((el) => {
		const rect = el.getBoundingClientRect();
		return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
	});
	expect(hitOk).toBe(true);
	await deleteBtn1.click();
	await expect(row1).toHaveCount(0, { timeout: 20_000 });
	await expect(block.getByText("组内没有可用会话")).toBeVisible();
	expect(await wasDetached()).toBe(false);
	expect(await catalogIdsForProject(window, beta.id)).not.toContain(draftId1);

	// 2. 右键组内草稿行：弹出草稿菜单（含「删除」、无「重命名」），点击「删除」同样删除记录且分组不闪没。
	const draftId2 = await createGroupDraft(window, "可删组", beta);
	const row2 = block.locator(`[data-group-session-id="${draftId2}"]`);
	await row2.locator(`[data-group-session-trigger="${draftId2}"]`).click({ button: "right" });
	await expect(window.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible({ timeout: 10_000 });
	await expect(window.getByRole("menuitem", { name: "重命名", exact: true })).toHaveCount(0);
	await window.getByRole("menuitem", { name: "删除", exact: true }).click();
	await expect(row2).toHaveCount(0, { timeout: 20_000 });
	// 右键删除后分组自身仍留在侧栏（引用同步摘除后变为空组，不会因「引用全失效」整组消失）。
	await expect(block.getByText("组内没有可用会话")).toBeVisible();
	expect(await wasDetached()).toBe(false);
	expect(await catalogIdsForProject(window, beta.id)).not.toContain(draftId2);

	// 2b. 从下面项目列表里的草稿垃圾桶删掉同一个分组草稿（用户截图里的「下面那个」）：
	// 同样清理分组引用并保留空组，不闪没。
	await installDetachWatcher();
	const draftId3 = await createGroupDraft(window, "可删组", beta);
	await expect(block.locator(`[data-group-session-id="${draftId3}"]`)).toBeVisible();
	const projectDraftRow = window.locator(".draft-session-row", { hasText: `${beta.name} agent` });
	await expect(projectDraftRow).toHaveCount(1);
	await projectDraftRow.hover();
	await projectDraftRow.locator(".draft-session-delete").click();
	await expect(block.locator(`[data-group-session-id="${draftId3}"]`)).toHaveCount(0, { timeout: 20_000 });
	await expect(projectDraftRow).toHaveCount(0, { timeout: 20_000 });
	await expect(block.getByText("组内没有可用会话")).toBeVisible();
	expect(await wasDetached()).toBe(false);
	expect(await catalogIdsForProject(window, beta.id)).not.toContain(draftId3);

	// 3. 非草稿会话在组内仍保留「⋯」与原有会话菜单（重命名 / 归档 / 删除入口齐全）。
	await window.evaluate(
		async ({ sessionTitle, alphaProjectId }) => {
			const api = (
				globalThis as unknown as {
					piDesktop: {
						sessions: { listCatalog: (projectId: string, options?: { scan?: boolean }) => Promise<Array<{ id: string; title?: string }>> };
						sessionGroups: { save: (input: unknown) => Promise<unknown> };
					};
				}
			).piDesktop;
			const rows = await api.sessions.listCatalog(alphaProjectId, { scan: true });
			const target = rows.find((r) => r.title === sessionTitle);
			if (!target) throw new Error("alpha seed session not found");
			await api.sessionGroups.save({ id: "e2e-group-delete", name: "可删组", color: "blue", sessionIds: [target.id], dirs: [] });
		},
		{ sessionTitle: ALPHA_TITLE, alphaProjectId: alpha.id },
	);
	const historyRow = block.locator("[data-group-session-id]").filter({ hasText: ALPHA_TITLE });
	await expect(historyRow).toHaveCount(1);
	await expect(historyRow.locator("[data-group-session-delete]")).toHaveCount(0);
	await historyRow.locator("[data-group-session-trigger]").click({ button: "right" });
	await expect(window.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible();
	await expect(window.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
	await window.keyboard.press("Escape");
});

test("分组内草稿删除入口视觉矩阵（宽窄/明暗/terminal/壁纸/菜单）", async ({ window }) => {
	test.setTimeout(180_000);
	const outDir = join(__dirname, "..", "test-results", "visual", "group-delete");
	mkdirSync(outDir, { recursive: true });
	const cleanToasts = async () => {
		for (let i = 0; i < 4; i += 1) {
			const close = window.locator('[data-sonner-toast] button[aria-label="关闭"]').first();
			if (!(await close.isVisible().catch(() => false))) break;
			await close.click().catch(() => undefined);
		}
	};
	// 不在截图前关 toast：那会把鼠标移向 toast 导致行 hover 态丢失，影响删除按钮/悬停态实拍。
	const shot = async (name: string) => {
		await window.screenshot({ path: join(outDir, `${name}.png`), animations: "disabled" });
	};
	// 垃圾桶 hover 计算色必须与语义 token --color-danger-soft / --color-danger 完全一致（覆盖暗色 dark:hover 变体优先级）。
	const expectDangerHoverColors = async (target: ReturnType<Page["locator"]>) => {
		await expect
			.poll(async () =>
				target.evaluate((el) => {
					const probeBg = document.createElement("div");
					probeBg.style.backgroundColor = "var(--color-danger-soft)";
					const probeFg = document.createElement("div");
					probeFg.style.color = "var(--color-danger)";
					document.body.append(probeBg, probeFg);
					const cs = getComputedStyle(el);
					const bg = getComputedStyle(probeBg).backgroundColor;
					const fg = getComputedStyle(probeFg).color;
					probeBg.remove();
					probeFg.remove();
					return cs.backgroundColor === bg && cs.color === fg;
				}),
			)
			.toBe(true);
	};
	const applyVisualDataset = async (value: { theme?: string; palette?: string; appearance?: string; accent?: string; bgImage?: string }) => {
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
	};

	await window.setViewportSize({ width: 1360, height: 860 });
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	for (const project of [alpha, beta]) {
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("strong", { hasText: project.name }).click();
	}
	await expect(window.locator(".history-session-row", { hasText: ALPHA_TITLE })).toBeVisible({ timeout: 20_000 });

	// 组里放一条历史会话 + 一条分组新建草稿 + 一个「分组里已有会话时」的状态，贴近真实使用。
	await saveEmptyGroup(window, "e2e-group-visual", "自动任务重构");
	await createGroupDraft(window, "自动任务重构", beta);
	await window.evaluate(
		async ({ sessionTitle, alphaProjectId }) => {
			const api = (
				globalThis as unknown as {
					piDesktop: {
						sessions: { listCatalog: (projectId: string, options?: { scan?: boolean }) => Promise<Array<{ id: string; title?: string }>> };
						sessionGroups: { list: () => Promise<Array<{ id: string; name: string; color: string; createdAt: number; sessionIds: string[]; dirs: string[] }>>; save: (input: unknown) => Promise<unknown> };
					};
				}
			).piDesktop;
			const rows = await api.sessions.listCatalog(alphaProjectId, { scan: true });
			const target = rows.find((r) => r.title === sessionTitle);
			const groups = await api.sessionGroups.list();
			const g = groups.find((item) => item.id === "e2e-group-visual")!;
			await api.sessionGroups.save({ ...g, sessionIds: [...(target ? [target.id] : []), ...g.sessionIds] });
		},
		{ sessionTitle: ALPHA_TITLE, alphaProjectId: alpha.id },
	);

	const block = groupBlock(window, "自动任务重构");
	const draftDelete = block.locator("[data-group-session-delete]");
	const draftRow = block.locator("[data-group-session-id]").filter({ has: window.locator("[data-group-session-delete]") });
	await expect(draftDelete).toHaveCount(1, { timeout: 20_000 });
	await expect(block.getByText(ALPHA_TITLE)).toBeVisible();
	await cleanToasts();

	// 默认态（无 hover）：显示时间，不露出垃圾桶。
	await window.mouse.move(700, 400);
	await expect(draftDelete).toHaveCSS("opacity", "0");
	await shot("10-wide-light-default");

	// hover 草稿行：垃圾桶显现，标题让位不重叠。
	await draftRow.locator("[data-group-session-trigger]").hover();
	await expect(draftDelete).toHaveCSS("opacity", "1");
	await window.waitForTimeout(200);
	await shot("11-wide-light-draft-hover");

	// hover 垃圾桶本身：danger soft 底 + danger 图标。
	await draftDelete.hover();
	await expectDangerHoverColors(draftDelete);
	await shot("12-wide-light-delete-hover");

	// 右键草稿行：草稿菜单展开（运行控制 + 删除）。
	await draftRow.locator("[data-group-session-trigger]").click({ button: "right" });
	await expect(window.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
	await shot("13-wide-light-draft-menu");
	await window.keyboard.press("Escape");
	await expect(window.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);

	// 窄侧栏：拖分隔条到最小附近，hover 时删除按钮仍可命中且标题不压住按钮。
	const separators = window.getByRole("separator");
	const sepBox = await separators.first().boundingBox();
	if (sepBox) {
		await window.mouse.move(sepBox.x + sepBox.width / 2, sepBox.y + 200);
		await window.mouse.down();
		await window.mouse.move(sepBox.x - 80, sepBox.y + 200, { steps: 12 });
		await window.mouse.up();
	}
	await window.waitForTimeout(300);
	await draftRow.locator("[data-group-session-trigger]").hover();
	await expect(draftDelete).toHaveCSS("opacity", "1");
	await window.waitForTimeout(200);
	const narrowGeometry = await draftRow.evaluate((row) => {
		const btn = row.querySelector<HTMLElement>("[data-group-session-delete]")!;
		const title = row.querySelector<HTMLElement>(".conversation-title")!;
		const btnRect = btn.getBoundingClientRect();
		const titleRect = title.getBoundingClientRect();
		return {
			hitButton: btn.contains(document.elementFromPoint(btnRect.left + btnRect.width / 2, btnRect.top + btnRect.height / 2)),
			// body 是 border-box（padding-right 28px 是内部让位），真正不能压住按钮的是内容盒里的标题行。
			bodyClearsButton: titleRect.right <= btnRect.left + 1,
		};
	});
	expect(narrowGeometry.hitButton).toBe(true);
	expect(narrowGeometry.bodyClearsButton).toBe(true);
	await shot("14-narrow-light-draft-hover");

	// 拖回正常宽度继续暗色 / terminal+tui / 彩色 accent / 壁纸检查。
	const currentSep = await window.getByRole("separator").first().boundingBox();
	if (currentSep) {
		await window.mouse.move(currentSep.x + currentSep.width / 2, currentSep.y + 200);
		await window.mouse.down();
		await window.mouse.move(currentSep.x + 120, currentSep.y + 200, { steps: 10 });
		await window.mouse.up();
	}
	await window.waitForTimeout(300);

	await applyVisualDataset({ theme: "dark" });
	await draftRow.locator("[data-group-session-trigger]").hover();
	await expect(draftDelete).toHaveCSS("opacity", "1");
	await shot("20-dark-draft-hover");
	// 暗色下垃圾桶本体 hover 不能被 ghost 按钮的 dark:hover:bg-accent/50 覆盖。
	await draftDelete.hover();
	await expectDangerHoverColors(draftDelete);
	await shot("22-dark-delete-hover");
	await draftRow.locator("[data-group-session-trigger]").click({ button: "right" });
	await expect(window.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
	await shot("21-dark-draft-menu");
	await window.keyboard.press("Escape");

	await applyVisualDataset({ theme: "dark", palette: "tui", appearance: "terminal" });
	await draftRow.locator("[data-group-session-trigger]").hover();
	await expect(draftDelete).toHaveCSS("opacity", "1");
	await shot("30-terminal-tui-dark-draft-hover");

	await applyVisualDataset({ theme: "light", palette: "fresh-green", appearance: "classic", accent: "purple" });
	await draftRow.locator("[data-group-session-trigger]").hover();
	await expect(draftDelete).toHaveCSS("opacity", "1");
	await shot("40-light-purple-accent-draft-hover");

	await applyVisualDataset({ theme: "light", bgImage: "on" });
	await draftRow.locator("[data-group-session-trigger]").hover();
	await expect(draftDelete).toHaveCSS("opacity", "1");
	await shot("50-light-wallpaper-draft-hover");
	await applyVisualDataset({});
});
