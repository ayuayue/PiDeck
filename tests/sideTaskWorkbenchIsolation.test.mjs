// 侧边任务与主工作区隔离的行为回归：
// 侧边任务会话（sideTask: true）的归属宿主是右侧「侧边任务」面板；
// 任何打开/选中/Ask 跳转都不得把它写进主区 Tab 或主区 currentSessionId，
// 否则主区与侧边任务面板同时挂载两份 ChatSessionPane，共享同一 requestId 的
// Ask 草稿 atom，出现「主界面也弹出提问卡且两边输入同步」的缺陷。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { createTreeRenderer, quickMessageHookHost, walkTree } from "./helpers/quickMessageHookHost.mjs";

function loadSessionTabs() {
	return loadTsCommonJs("src/renderer/src/utils/sessionTabs.ts");
}

function loadRuntimeNotification() {
	return loadTsCommonJs("src/renderer/src/utils/runtimeNotification.ts", {
		stubs: {
			"./askUi": { formatAskTitle: (title) => title },
		},
	});
}

function useSessionActionsFactory(records) {
	const selectedSessions = [];
	const selectedProjects = [];
	const sideTaskOpens = [];
	const { useSessionActions } = loadTsCommonJs("src/renderer/src/hooks/useSessionActions.ts", {
		stubs: {
			jotai: { useSetAtom: () => () => {} },
			"../atoms/session-export-atoms": { sessionExportRequestAtom: {} },
			"../i18n": { t: (key) => key },
			"../agentListDisplay": { isSameSessionPath: (a, b) => a === b },
		},
	});
	const actions = useSessionActions({
		openSessionRequestRef: { current: 0 },
		creatingSessionDraftRef: { current: new Set() },
		activeProjectId: "project-a",
		sessionsProjectId: "project-a",
		projects: [{ id: "project-a", name: "A" }],
		setActiveProjectId: (value) => selectedProjects.push(value),
		setCurrentSessionId: (value) => selectedSessions.push(value),
		getSessionRecord: (sessionId) => records[sessionId],
		getProjectSessionRecords: (projectId) => Object.values(records).filter((record) => record.projectId === projectId),
		upsertSession: () => {},
		removeSessionState: () => {},
		removeSessionComposerState: () => {},
		closeTabs: () => {},
		refreshProjectSessions: async () => [],
		api: { sessions: {} },
		showToast: () => {},
		onOpenSideTask: (sessionId) => sideTaskOpens.push(sessionId),
	});
	return { actions, selectedSessions, selectedProjects, sideTaskOpens };
}

test("侧边任务隔离纯逻辑：标记识别、主区残留筛选、Ask 跳转路由", () => {
	const { isSideTaskSession, excludeSideTaskSessionIds } = loadSessionTabs();
	assert.equal(isSideTaskSession({ sideTask: true }), true);
	assert.equal(isSideTaskSession({ sideTask: false }), false);
	assert.equal(isSideTaskSession({}), false);
	assert.equal(isSideTaskSession(undefined), false);

	const records = { "main-1": {}, "st-1": { sideTask: true }, "st-2": { sideTask: true } };
	const unchanged = ["main-1"];
	assert.equal(excludeSideTaskSessionIds(unchanged, records), unchanged, "无侧边任务时保持原数组引用，避免触发无意义的 atom 写入");
	assert.deepEqual([...excludeSideTaskSessionIds(["main-1", "st-1"], records)], ["main-1"]);

	const { runAskJumpAction } = loadRuntimeNotification();
	const sideTaskJumps = [];
	const mainJumps = [];
	const openSideTask = (id) => sideTaskJumps.push(id);
	const openMainSession = (projectId, id) => mainJumps.push(`${projectId}:${id}`);
	// 侧边任务会话的后台 Ask「前往会话」：只打开侧边任务面板，不登记主区 Tab、不抢主区焦点
	runAskJumpAction({ sessionId: "st-1", record: { projectId: "project-a", sideTask: true }, openSideTask, openMainSession });
	assert.deepEqual(sideTaskJumps, ["st-1"]);
	assert.deepEqual(mainJumps, []);

	// 普通会话保持既有「前往会话」主区跳转
	runAskJumpAction({ sessionId: "main-1", record: { projectId: "project-a" }, openSideTask, openMainSession });
	assert.deepEqual(sideTaskJumps, ["st-1"]);
	assert.deepEqual(mainJumps, ["project-a:main-1"]);

	// 记录不存在时不产生任何跳转
	runAskJumpAction({ sessionId: "missing", record: undefined, openSideTask, openMainSession });
	assert.deepEqual(sideTaskJumps, ["st-1"]);
	assert.deepEqual(mainJumps, ["project-a:main-1"]);
});

test("useSessionActions：selectSession / openSidebarSessionById 对 sideTask 会话改走侧边面板，不改主区选中", async () => {
	const records = {
		"main-1": { id: "main-1", projectId: "project-a", title: "主会话" },
		"st-1": { id: "st-1", projectId: "project-a", sideTask: true, title: "侧边任务" },
		"st-other-project": { id: "st-other-project", projectId: "project-b", sideTask: true, title: "跨项目侧边任务" },
	};
	const { actions, selectedSessions, selectedProjects, sideTaskOpens } = useSessionActionsFactory(records);

	actions.selectSession("project-b", "st-other-project");
	assert.deepEqual(selectedSessions, [], "点选侧边任务不得改写主区 currentSessionId");
	assert.deepEqual(selectedProjects, [], "点选跨项目侧边任务不得改写主区 activeProjectId");
	assert.deepEqual(sideTaskOpens, ["st-other-project"]);

	const openedId = await actions.openSidebarSessionById("project-a", "st-1");
	assert.equal(openedId, "st-1");
	assert.deepEqual(selectedSessions, [], "按 id 打开侧边任务同样不得改写主区 currentSessionId");
	assert.deepEqual(sideTaskOpens, ["st-other-project", "st-1"]);

	actions.selectSession("project-a", "main-1");
	assert.deepEqual(selectedSessions, ["main-1"], "普通会话仍正常写主区 currentSessionId");
	assert.deepEqual(sideTaskOpens, ["st-other-project", "st-1"]);
});

test("useSideTasks：reveal 选中目标芯片并打开侧边任务面板，不触碰主区会话", async () => {
	const host = quickMessageHookHost();
	const activeAtom = { key: "active" };
	const idsAtom = { key: "ids" };
	const upsertAtom = { key: "upsert" };
	const atomState = new Map([
		[activeAtom, null],
		[idsAtom, ["st-1", "st-2"]],
	]);
	const openPanelCalls = [];
	const { useSideTasks } = loadTsCommonJs("src/renderer/src/hooks/useSideTasks.ts", {
		stubs: {
			react: host.react,
			jotai: {
				useAtomValue: (atom) => atomState.get(atom),
				useSetAtom: (atom) => (value) => atomState.set(atom, typeof value === "function" ? value(atomState.get(atom)) : value),
			},
			"../atoms": { sideTaskActiveIdAtom: activeAtom, sideTaskIdsAtom: idsAtom, upsertSessionAtom: upsertAtom },
			"../../desktopApi": {
				desktopApi: {
					sessions: {
						createDraft: async (input) => ({ id: "st-new", projectId: input.projectId, sideTask: input.sideTask, title: input.title ?? "" }),
						updateRecord: async (id) => ({ id, title: "" }),
					},
				},
			},
		},
	});
	let controller;
	const render = () => host.render(() => (controller = useSideTasks({ backend: "pi", showToast: () => {}, onOpenPanel: () => openPanelCalls.push("open") })));
	render();

	controller.reveal("st-2");
	render();
	assert.equal(atomState.get(activeAtom), "st-2");
	assert.deepEqual(openPanelCalls, ["open"]);
	assert.equal(atomState.get(idsAtom).length, 2);

	await controller.release("st-2");
	render();
	// release 回退到列表里的另一个任务，不触碰主区会话状态
	assert.equal(atomState.get(activeAtom), "st-1");
	host.unmount();
});

test("useSessionWorkspaceChrome：registerOpenSession 拒绝把 sideTask 登记进主区 Tab，并路由回侧边任务面板", () => {
	const host = quickMessageHookHost();
	const atoms = {
		current: { key: "current" },
		projects: { key: "projects" },
		records: { key: "records" },
		tabs: { key: "tabs" },
	};
	const state = {
		current: undefined,
		records: {
			"main-1": { id: "main-1", projectId: "project-a", title: "主会话" },
			"st-1": { id: "st-1", projectId: "project-a", sideTask: true, title: "侧边任务" },
		},
		tabs: ["main-1"],
		pinned: [],
	};
	const getAtom = (atom) => {
		if (atom === atoms.current) return state.current;
		if (atom === atoms.records) return state.records;
		if (atom === atoms.tabs) return state.tabs;
		if (atom === atoms.projects) return { "project-a": { id: "project-a", name: "A" } };
		if (typeof atom === "object" && atom && atom.type === "record") return state.records[atom.id];
		return undefined;
	};
	const setAtom = (atom, value) => {
		const next = typeof value === "function" ? value(getAtom(atom)) : value;
		if (atom === atoms.current) state.current = next;
		else if (atom === atoms.tabs) state.tabs = next;
		else if (atom === atoms.pinned) state.pinned = next;
	};
	const onOpenSideTask = [];

	const { useSessionWorkspaceChrome } = loadTsCommonJs("src/renderer/src/hooks/useSessionWorkspaceChrome.ts", {
		globals: {
			localStorage: { getItem: () => null, setItem: () => {} },
			window: {
				piDesktop: { pet: { onFocusTarget: () => () => {}, getPendingFocusTarget: async () => null } },
				setTimeout: () => 0,
				clearTimeout: () => {},
			},
		},
		stubs: {
			react: host.react,
			jotai: {
				useStore: () => ({ get: getAtom, set: setAtom }),
				useAtomValue: (atom) => getAtom(atom),
				useSetAtom: (atom) => (value) => setAtom(atom, value),
			},
			"../atoms": {
				currentSessionIdAtom: atoms.current,
				projectInventoryByIdAtom: atoms.projects,
				sessionRecordByIdAtomFamily: (id) => ({ type: "record", id }),
				sessionRecordsAtom: atoms.records,
				sessionTabIdsAtom: atoms.tabs,
			},
			"../utils/chatSessionBootstrap": { GUIDE_BOOTSTRAP_SESSION_ID: "__guide__" },
			"../utils/sessionTabGroups": {
				buildSessionTabBarEntries: () => [],
				flattenSessionTabBarEntries: () => [],
				reorderSessionTabsByDisplayOrder: () => null,
				GROUP_COLOR_VALUES: ["blue"],
			},
			"../utils/sessionSplitEdge": {
				buildSplitLayoutFromDrop: () => null,
				edgeToOrientation: () => "horizontal",
				insertRootPaneFromDrop: () => null,
				nestSplitPaneFromDrop: () => null,
				replaceSplitPaneFromDrop: () => null,
				resolveSplitAfterClose: () => null,
				resolveSplitHostSessionId: () => null,
				splitLayoutSessionIds: () => [],
			},
			"../desktopApi": { desktopApi: { app: { onShortcutTriggered: () => () => {} } } },
			"../../../shared/sessionIdAliases": { buildSessionIdAliasMap: () => new Map(), remapSessionIds: (ids) => ids },
			"../../../shared/rendererVirtualSessionId": { isRendererVirtualSessionId: () => false },
		},
	});

	let chrome;
	const render = () => host.render(() => (chrome = useSessionWorkspaceChrome({ currentSessionId: state.current, activeProjectId: "project-a", onOpenSideTask: (id) => onOpenSideTask.push(id) })));
	render();

	// 1. 任何调用 registerOpenSession 想登记侧边任务会话，都不会进入主区 Tab 列表
	chrome.registerOpenSession("st-1", "permanent");
	render();
	assert.deepEqual([...state.tabs], ["main-1"]);
	assert.deepEqual(onOpenSideTask, ["st-1"], "试图把侧边任务登记进主区 Tab 时，路由回侧边任务面板");

	// 2. 普通会话照常登记主区 Tab
	chrome.registerOpenSession("main-1", "permanent");
	render();
	assert.deepEqual([...state.tabs], ["main-1"]);
	assert.deepEqual(onOpenSideTask, ["st-1"]);

	host.unmount();
});

test("状态层硬不变量：任何直写 currentSessionIdAtom / sessionTabIdsAtom 都写不进侧边任务，释放标记后恢复普通会话", () => {
	const req = createRequire(import.meta.url);
	const { createStore } = req("jotai");
	const atoms = loadTsCommonJs("src/renderer/src/atoms/session-state-atoms.ts");
	const store = createStore();

	store.set(atoms.sessionRecordsAtom, {
		"main-1": { id: "main-1", projectId: "project-a", title: "主会话", updatedAt: 1 },
		"st-1": { id: "st-1", projectId: "project-a", sideTask: true, title: "侧边任务", updatedAt: 2 },
	});

	// 1. 直接 store.set(currentSessionIdAtom, sideTaskId) 也不生效，同步改道侧边任务状态
	const openRequestBefore = store.get(atoms.sideTaskPanelOpenRequestAtom);
	store.set(atoms.currentSessionIdAtom, "st-1");
	assert.equal(store.get(atoms.currentSessionIdAtom), undefined, "currentSessionIdAtom 在任何时刻都不能读出侧边任务会话");
	assert.equal(store.get(atoms.sideTaskActiveIdAtom), "st-1", "改道后选中侧边任务面板的对应任务芯片");
	assert.equal(store.get(atoms.sideTaskPanelOpenRequestAtom), openRequestBefore + 1, "发一次打开侧边任务面板的请求信号");

	// 2. 函数式 updater 直写同样被状态层拦截
	store.set(atoms.currentSessionIdAtom, "main-1");
	assert.equal(store.get(atoms.currentSessionIdAtom), "main-1");
	store.set(atoms.currentSessionIdAtom, () => "st-1");
	assert.equal(store.get(atoms.currentSessionIdAtom), "main-1", "函数式 updater 也不能把主区焦点改成侧边任务");
	assert.equal(store.get(atoms.sideTaskActiveIdAtom), "st-1");
	assert.equal(store.get(atoms.sideTaskPanelOpenRequestAtom), openRequestBefore + 2);

	// 3. sessionTabIdsAtom 直接写（含绕过 hook 的拖拽/轨迹面板写）同步剔除侧边任务
	store.set(atoms.sessionTabIdsAtom, ["main-1", "st-1"]);
	assert.deepEqual([...store.get(atoms.sessionTabIdsAtom)], ["main-1"]);
	store.set(atoms.sessionTabIdsAtom, (prev) => [...prev, "st-1"]);
	assert.deepEqual([...store.get(atoms.sessionTabIdsAtom)], ["main-1"]);

	// 4. release 清掉 sideTask 标记后恢复普通会话，正常进主区 Tab 与焦点
	store.set(atoms.sessionRecordsAtom, {
		"main-1": { id: "main-1", projectId: "project-a", title: "主会话", updatedAt: 1 },
		"st-1": { id: "st-1", projectId: "project-a", title: "已释放的普通会话", updatedAt: 3 },
	});
	store.set(atoms.currentSessionIdAtom, "st-1");
	store.set(atoms.sessionTabIdsAtom, ["st-1"]);
	assert.equal(store.get(atoms.currentSessionIdAtom), "st-1", "释放侧边任务标记后恢复普通会话可选中");
	assert.deepEqual([...store.get(atoms.sessionTabIdsAtom)], ["st-1"]);
});

test("useSideTasks：收到状态层打开面板请求信号（sideTaskPanelOpenRequestAtom 递增）时展开抽屉面板", () => {
	const host = quickMessageHookHost();
	const activeAtom = { key: "active" };
	const idsAtom = { key: "ids" };
	const upsertAtom = { key: "upsert" };
	const openReqAtom = { key: "openReq" };
	const atomState = new Map([
		[activeAtom, null],
		[idsAtom, ["st-1"]],
		[openReqAtom, 0],
	]);
	const openPanelCalls = [];
	const { useSideTasks } = loadTsCommonJs("src/renderer/src/hooks/useSideTasks.ts", {
		stubs: {
			react: host.react,
			jotai: {
				useAtomValue: (atom) => atomState.get(atom),
				useSetAtom: (atom) => (value) => atomState.set(atom, typeof value === "function" ? value(atomState.get(atom)) : value),
			},
			"../atoms": { sideTaskActiveIdAtom: activeAtom, sideTaskIdsAtom: idsAtom, upsertSessionAtom: upsertAtom, sideTaskPanelOpenRequestAtom: openReqAtom },
			"../../desktopApi": { desktopApi: { sessions: {} } },
		},
	});
	let controller;
	const render = () => host.render(() => (controller = useSideTasks({ backend: "pi", showToast: () => {}, onOpenPanel: () => openPanelCalls.push("open") })));
	render();
	assert.deepEqual(openPanelCalls, [], "挂载本身不额外弹开面板");

	atomState.set(openReqAtom, 1);
	render();
	assert.deepEqual(openPanelCalls, ["open"], "收到外部打开请求后触发一次面板展开");

	atomState.set(openReqAtom, 2);
	render();
	assert.deepEqual(openPanelCalls, ["open", "open"]);
	host.unmount();
});

test("SideTaskPanel 渲染根节点铺会话画布色 bg-bg-page（与侧边提问 / 主聊天画布一致），不用抽屉 raised 底色", () => {
	const tree = createTreeRenderer();
	const records = { "st-1": { id: "st-1", projectId: "project-a", title: "同步分支", sideTask: true } };
	function StubChatSessionPane(props) {
		return { type: "div", props: { "data-stub-chat-session": props.sessionId } };
	}
	const { SideTaskPanel } = loadTsCommonJs("src/renderer/src/components/workspace/SideTaskPanel.tsx", {
		stubs: {
			react: tree.react,
			jotai: { useAtomValue: (atom) => records[atom.recordId] },
			"lucide-react": { PanelRight: "i-panel", Plus: "i-plus", X: "i-x" },
			"../session/ChatSessionPane": { ChatSessionPane: StubChatSessionPane },
			"../session/SessionPaneServices": { SessionPaneServicesProvider: (props) => props.children },
			"../../hooks/useSideTasks": {},
			"../../atoms": { sessionRecordByIdAtomFamily: (id) => ({ recordId: id }) },
			"../ui-shadcn/button": { Button: (props) => props.children },
			"../../lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
			"../../i18n": { t: (key) => key },
		},
	});
	const controller = { ids: ["st-1"], activeId: "st-1", select: () => {}, reveal: () => {}, create: async () => undefined, release: async () => {} };
	const rootTree = tree.render({ type: SideTaskPanel, props: { controller, paneServices: { activeProjectId: "project-a" } } });
	let panelNode;
	walkTree(rootTree, (node) => {
		if (node.props && node.props["data-testid"] === "side-task-panel") panelNode = node;
	});
	assert.ok(panelNode, "渲染出侧边任务面板根节点");
	const classes = String(panelNode.props.className ?? "").split(/\s+/);
	assert.ok(classes.includes("bg-bg-page"), `侧边任务根节点必须铺 bg-bg-page 画布色，实际 class: ${panelNode.props.className}`);
	assert.ok(!classes.includes("bg-bg-page-raised"), "不得再用抽屉的 bg-bg-page-raised 灰底");
});
