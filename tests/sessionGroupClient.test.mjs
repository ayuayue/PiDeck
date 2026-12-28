import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const SESSION_GROUPS_ATOM_TOKEN = { name: "sessionGroupsAtom" };

/** 构造带内存分组 store 的 sessionGroupClient（真实串行队列与 IPC 客户端逻辑），可注入单组 save 失败。 */
function loadClient(initialGroups, { failSaveGroupIds = new Set(), onSave } = {}) {
	let groups = plain(initialGroups);
	let saveCalls = 0;
	const module = loadTsCommonJs("src/renderer/src/components/sidebar/sessionGroupClient.ts", {
		stubs: {
			"../../desktopApi": {
				desktopApi: {
					sessionGroups: {
						list: async () => plain(groups),
						save: async (input) => {
							saveCalls += 1;
							onSave?.(input, groups);
							if (failSaveGroupIds.has(input.id)) {
								throw new Error("session-group-not-found");
							}
							groups = groups.map((group) => (group.id === input.id ? { id: input.id, name: input.name, color: input.color, createdAt: input.createdAt, sessionIds: plain(input.sessionIds), dirs: plain(input.dirs ?? []), ...(input.scope ? { scope: input.scope } : {}) } : group));
							return plain(groups);
						},
					},
				},
			},
		},
	});
	return {
		...module,
		getGroups: () => plain(groups),
		getSaveCalls: () => saveCalls,
		setGroups: (next) => {
			groups = plain(next);
		},
	};
}

test("removeIdsFromSessionGroups：纯函数同步移除目标与别名引用，不改原数组与其它字段", () => {
	const client = loadClient([]);
	const original = [
		{ id: "g1", name: "组1", color: "blue", createdAt: 1, sessionIds: ["d1", "alias-old", "keep"], dirs: ["D:/p"], scope: "project" },
		{ id: "g2", name: "组2", color: "green", createdAt: 2, sessionIds: ["other"], dirs: [] },
	];
	const next = client.removeIdsFromSessionGroups(original, ["d1", "alias-old"]);
	assert.deepEqual(plain(next[0]), { id: "g1", name: "组1", color: "blue", createdAt: 1, sessionIds: ["keep"], dirs: ["D:/p"], scope: "project" });
	assert.equal(next[1], original[1], "未命中组保留原对象引用");
	assert.deepEqual(original[0].sessionIds, ["d1", "alias-old", "keep"], "原数组不被修改");
});

test("pruneDeletedSessionFromGroups：持久化摘除目标引用并返回最新列表，保留 scope/dirs 等字段；重复执行幂等不写盘", async () => {
	const client = loadClient([
		{ id: "g1", name: "组1", color: "blue", createdAt: 1, sessionIds: ["d1", "keep"], dirs: ["D:/p"], scope: "project" },
		{ id: "g2", name: "组2", color: "green", createdAt: 2, sessionIds: ["d1"], dirs: [], scope: "project" },
		{ id: "g3", name: "组3", color: "red", createdAt: 3, sessionIds: ["other"], dirs: [] },
	]);

	const result = await client.pruneDeletedSessionFromGroups(["d1"]);
	assert.deepEqual(result, client.getGroups());
	assert.deepEqual(
		client.getGroups().find((g) => g.id === "g1"),
		{ id: "g1", name: "组1", color: "blue", createdAt: 1, sessionIds: ["keep"], dirs: ["D:/p"], scope: "project" },
	);
	assert.deepEqual(client.getGroups().find((g) => g.id === "g2").sessionIds, []);
	assert.deepEqual(client.getGroups().find((g) => g.id === "g3").sessionIds, ["other"]);
	assert.equal(client.getSaveCalls(), 2);

	// 第二次无引用可摘：0 次额外 save。
	await client.pruneDeletedSessionFromGroups(["d1"]);
	assert.equal(client.getSaveCalls(), 2);
});

test("pruneDeletedSessionFromGroups：某组保存失败（并发被删）不阻断后续组清理，并对账返回最新列表", async () => {
	const client = loadClient(
		[
			{ id: "g1", name: "组1", color: "blue", createdAt: 1, sessionIds: ["d1"], dirs: [] },
			{ id: "g2", name: "组2", color: "green", createdAt: 2, sessionIds: ["d1"], dirs: [] },
			{ id: "g3", name: "组3", color: "red", createdAt: 3, sessionIds: ["d1"], dirs: [] },
		],
		{
			failSaveGroupIds: new Set(["g2"]),
			onSave: (input) => {
				// g1 先保存成功后，g2 在落盘前被外部删掉（从内存 store 移除），随后 g2 的 save 抛 not-found。
				if (input.id === "g2") client.setGroups(client.getGroups().filter((g) => g.id !== "g2"));
			},
		},
	);

	const result = await client.pruneDeletedSessionFromGroups(["d1"]);
	// g2 被外部删除、g1 与 g3 的 d1 引用都被摘掉；循环没有因 g2 抛错而中断。
	assert.deepEqual(
		client.getGroups().map((g) => g.id),
		["g1", "g3"],
	);
	assert.deepEqual(
		client.getGroups().map((g) => g.sessionIds),
		[[], []],
	);
	assert.deepEqual(result, client.getGroups());
});

test("pruneDeletedSessionFromGroups：并发连续删除两条草稿时串行收敛，后写不覆盖先写", async () => {
	const client = loadClient([{ id: "g1", name: "组1", color: "blue", createdAt: 1, sessionIds: ["d1", "d2"], dirs: [] }]);

	await Promise.all([client.pruneDeletedSessionFromGroups(["d1"]), client.pruneDeletedSessionFromGroups(["d2"])]);

	assert.deepEqual(client.getGroups()[0].sessionIds, []);
});

/** 加载真实 useAppProjectActions（只 stub react.useCallback 与 atom token），验证所有 deleteDraft 入口共用的清理链路。 */
function loadDeleteDraftAction({ initialGroups, initialRecords, failDelete = false, failGroupSave = false }) {
	const groupClient = loadClient(initialGroups, failGroupSave ? { failSaveGroupIds: new Set(initialGroups.map((g) => g.id)) } : {});
	const { useAppProjectActions } = loadTsCommonJs("src/renderer/src/hooks/app/useAppProjectActions.ts", {
		stubs: {
			react: { useCallback: (fn) => fn },
			"../../atoms/host-plugin-atoms": { sessionGroupsAtom: SESSION_GROUPS_ATOM_TOKEN },
			"../../components/sidebar/sessionGroupClient": {
				pruneDeletedSessionFromGroups: groupClient.pruneDeletedSessionFromGroups,
				removeIdsFromSessionGroups: groupClient.removeIdsFromSessionGroups,
			},
		},
	});

	const atomValues = new Map([[SESSION_GROUPS_ATOM_TOKEN, plain(initialGroups)]]);
	const store = {
		get: (token) => atomValues.get(token),
		set: (token, value) => {
			atomValues.set(token, plain(value));
		},
	};
	const calls = { removeSessionState: [], removeComposer: [], toasts: [], recordsAtRemoveState: [] };
	let records = plain(initialRecords);
	const deps = {
		store,
		api: {
			sessions: {
				deleteRecord: async (id) => {
					if (failDelete) throw new Error("session busy");
					delete records[id];
					return true;
				},
			},
		},
		showToast: (message) => calls.toasts.push(message),
		showConfirm: () => undefined,
		clearConfirm: () => undefined,
		projects: [],
		setProjects: () => undefined,
		activeProjectId: undefined,
		setActiveProjectId: () => undefined,
		sessionsProjectId: undefined,
		setSessionsProjectId: () => undefined,
		drawer: null,
		closeSessionsDrawer: () => undefined,
		setVisibleProjectChildCountByProject: () => undefined,
		revealProjectInSidebar: () => undefined,
		setWslProjectPicker: () => undefined,
		settings: { wslEnabled: false },
		syncDshForeignSessionsIfEnabled: async () => undefined,
		refreshProjects: async () => undefined,
		refreshProjectSessions: async () => undefined,
		removeSessionState: (id) => {
			calls.removeSessionState.push(id);
			// 关键顺序断言：执行本地会话状态清理的同一刻，本地分组 atom 里的引用也必须已摘除（同一批渲染、不闪空组）。
			calls.recordsAtRemoveState.push(plain(store.get(SESSION_GROUPS_ATOM_TOKEN)));
			delete records[id];
		},
		removeSessionComposerState: (id) => calls.removeComposer.push(id),
	};

	const actions = useAppProjectActions(deps);
	return { actions, calls, getStoreGroups: () => store.get(SESSION_GROUPS_ATOM_TOKEN), getMainGroups: () => groupClient.getGroups() };
}

test("deleteDraftSession 统一收口清理分组引用（含 mergedSessionIds 别名），且在 removeSessionState 同一同步批内已完成本地摘引用", async () => {
	const draft = { id: "d1", projectId: "p1", title: "PiDeck agent", status: "draft", mergedSessionIds: ["alias-old"], updatedAt: 1 };
	const harness = loadDeleteDraftAction({
		initialGroups: [{ id: "g1", name: "组", color: "blue", createdAt: 1, sessionIds: ["d1", "alias-old"], dirs: [], scope: "project" }],
		initialRecords: { d1: draft },
	});

	await harness.actions.deleteDraftSession(draft);

	assert.deepEqual(harness.calls.toasts, []);
	assert.deepEqual(harness.calls.removeSessionState, ["d1"]);
	assert.equal(harness.calls.recordsAtRemoveState.length, 1);
	// 在 removeSessionState 执行的那一刻，atom 里的 sessionIds 已是 []（不等异步 IPC 落盘），分组因此不会经历整组消失帧。
	assert.deepEqual(harness.calls.recordsAtRemoveState[0][0].sessionIds, []);
	assert.deepEqual(harness.getStoreGroups()[0].sessionIds, []);
	assert.deepEqual(harness.getMainGroups()[0].sessionIds, []);
});

test("deleteDraftSession 删除失败（主进程拒绝）时不摘分组引用、不清理本地状态", async () => {
	const draft = { id: "d1", projectId: "p1", title: "PiDeck agent", status: "draft", updatedAt: 1 };
	const harness = loadDeleteDraftAction({
		initialGroups: [{ id: "g1", name: "组", color: "blue", createdAt: 1, sessionIds: ["d1"], dirs: [] }],
		initialRecords: { d1: draft },
		failDelete: true,
	});

	await harness.actions.deleteDraftSession(draft);

	assert.equal(harness.calls.toasts.length, 1);
	assert.deepEqual(harness.calls.removeSessionState, []);
	assert.deepEqual(harness.getStoreGroups()[0].sessionIds, ["d1"]);
	assert.deepEqual(harness.getMainGroups()[0].sessionIds, ["d1"]);
});

test("deleteDraftSession 分组引用持久化失败时仍完成已删会话的本地清理且不弹误导性错误", async () => {
	const draft = { id: "d1", projectId: "p1", title: "PiDeck agent", status: "draft", updatedAt: 1 };
	const harness = loadDeleteDraftAction({
		initialGroups: [{ id: "g1", name: "组", color: "blue", createdAt: 1, sessionIds: ["d1"], dirs: [] }],
		initialRecords: { d1: draft },
		failGroupSave: true,
	});

	await harness.actions.deleteDraftSession(draft);

	assert.deepEqual(harness.calls.toasts, []);
	assert.deepEqual(harness.calls.removeSessionState, ["d1"]);
	// 本地乐观摘引用保留（已删会话不会复活到组里）。
	assert.deepEqual(harness.getStoreGroups()[0].sessionIds, []);
});
