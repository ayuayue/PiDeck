import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 批量归档必须汇总 toast：会话管理里全选归档几百条时，
 * 不能按条连发几百个相同的「已归档会话」提示，也不能每条都重扫一次目录。
 */
function setup(handlers = {}) {
	const events = [];
	const resolved = typeof handlers === "function" ? { archiveRecord: handlers } : handlers;
	const calls = { deletedIds: [], archivedDeletePaths: [], archivedDeleteDshIds: [] };
	const sessions = {
		archiveRecord: resolved.archiveRecord ?? (async () => true),
		deleteRecord:
			resolved.deleteRecord ??
			(async (id) => {
				calls.deletedIds.push(id);
				return true;
			}),
		deleteArchivedRecord:
			resolved.deleteArchivedRecord ??
			(async (archivedPath) => {
				calls.archivedDeletePaths.push(archivedPath);
				return true;
			}),
		deleteArchivedDshSession:
			resolved.deleteArchivedDshSession ??
			(async (dshSessionId) => {
				calls.archivedDeleteDshIds.push(dshSessionId);
				return true;
			}),
	};
	const { useSidebarArchiveActions } = loadTsCommonJs("src/renderer/src/hooks/sidebar/useSidebarArchiveActions.ts", {
		stubs: {
			"../useSessionActions": {
				ARCHIVED_SESSION_TOAST_MS: 4500,
				archivedSessionsToastMessage: (sessions) => (sessions.length === 1 ? `one:${sessions[0].backend ?? "pi"}` : `many:${sessions.length}`),
			},
			"../agentListDisplay": { isSameSessionPath: () => false },
			"../../desktopApi": { desktopApi: { sessions } },
			"../../i18n": { t: (key, params) => (params ? `${key}|${params.count ?? ""}|${params.reason ?? ""}` : key) },
			"../../utils/sessionArchiveActions": { restoreArchivedPiSession: async () => {} },
		},
	});
	const actions = useSidebarArchiveActions({
		activeProjectId: "p1",
		showToast: (...args) => events.push(["toast", ...args]),
		overlays: { showConfirm() {}, clearConfirm() {} },
		refreshProjectSessions: async (projectId, silent) => events.push(["refresh", projectId, silent]),
		dismissSessionTree: (session, projectId) => events.push(["dismiss", session.id, projectId]),
		getSessionRecords: () => [],
	});
	return { actions, events, calls };
}

test("bulk archive emits one summary toast and refreshes each project once", async () => {
	const archivedIds = [];
	const { actions, events } = setup(async (id) => {
		archivedIds.push(id);
		return true;
	});
	const targets = [
		{ projectId: "p1", session: { id: "s1", backend: "pi" } },
		{ projectId: "p1", session: { id: "s2", backend: "pi" } },
		{ projectId: "p2", session: { id: "s3", backend: "pi" } },
	];

	await actions.archiveSidebarSessions(targets);

	assert.deepEqual(archivedIds.sort(), ["s1", "s2", "s3"]);
	assert.deepEqual(
		events.filter(([kind]) => kind === "toast"),
		[["toast", "many:3", 4500]],
		"三条归档成功只应弹一条汇总提示",
	);
	assert.equal(events.filter(([kind]) => kind === "dismiss").length, 3, "每条归档成功的会话都要摘除会话树");
	assert.deepEqual(
		events.filter(([kind]) => kind === "refresh"),
		[
			["refresh", "p1", undefined],
			["refresh", "p2", undefined],
		],
		"同一项目只刷新一次",
	);
});

test("single archive keeps the per-backend toast through the batch path", async () => {
	const { actions, events } = setup(async () => true);

	await actions.archiveSidebarSession("p1", { id: "s1", backend: "dsh" });

	assert.deepEqual(
		events.filter(([kind]) => kind === "toast"),
		[["toast", "one:dsh", 4500]],
	);
	assert.deepEqual(
		events.filter(([kind]) => kind === "refresh"),
		[["refresh", "p1", undefined]],
	);
});

test("partial archive failure reports summarized success and failure toasts without refreshing failed-only projects", async () => {
	const { actions, events } = setup(async (id) => {
		if (id === "s2" || id === "s3") throw new Error("Error invoking remote method 'sessionsCatalogArchive': busy");
		return true;
	});

	await actions.archiveSidebarSessions([
		{ projectId: "p1", session: { id: "s1", backend: "pi" } },
		{ projectId: "p1", session: { id: "s2", backend: "pi" } },
		{ projectId: "p2", session: { id: "s3", backend: "pi" } },
	]);

	const toasts = events.filter(([kind]) => kind === "toast");
	assert.deepEqual(toasts, [
		["toast", "one:pi", 4500],
		["toast", "app.sessionArchiveFailedMany|2|busy", 5000, "error"],
	]);
	assert.deepEqual(
		events.filter(([kind]) => kind === "refresh"),
		[["refresh", "p1", undefined]],
		"失败条目的项目无需刷新",
	);
});

test("single archive failure keeps the detailed failure toast and does not refresh", async () => {
	const { actions, events } = setup(async () => {
		throw new Error("Error: session running");
	});

	await actions.archiveSidebarSessions([{ projectId: "p1", session: { id: "s1", backend: "pi" } }]);

	assert.deepEqual(
		events.filter(([kind]) => kind === "toast"),
		[["toast", "session running", 5000, "error"]],
	);
	assert.equal(events.filter(([kind]) => kind === "refresh").length, 0);
	assert.equal(events.filter(([kind]) => kind === "dismiss").length, 0);
});

test("bulk delete emits one summary toast and refreshes each project once silently", async () => {
	const { actions, events, calls } = setup();
	await actions.deleteSidebarSessions([
		{ projectId: "p1", session: { id: "s1", backend: "pi" } },
		{ projectId: "p1", session: { id: "s2", backend: "pi" } },
		{ projectId: "p2", session: { id: "s3", backend: "pi" } },
	]);

	assert.deepEqual(calls.deletedIds.sort(), ["s1", "s2", "s3"]);
	assert.deepEqual(
		events.filter(([kind]) => kind === "toast"),
		[["toast", "app.sessionDeletedMany|3|", 2200]],
		"三条删除成功只应弹一条汇总提示",
	);
	assert.equal(events.filter(([kind]) => kind === "dismiss").length, 3, "每条删除成功的会话都要摘除会话树");
	assert.deepEqual(
		events.filter(([kind]) => kind === "refresh"),
		[
			["refresh", "p1", true],
			["refresh", "p2", true],
		],
		"同一项目只刷新一次，且保持删除后的静默对账",
	);
});

test("partial delete failure reports summarized success and failure toasts without refreshing failed-only projects", async () => {
	const { actions, events } = setup({
		deleteRecord: async (id) => {
			if (id === "s2" || id === "s3") throw new Error("Error invoking remote method 'sessionsCatalogDelete': busy");
			return true;
		},
	});

	await actions.deleteSidebarSessions([
		{ projectId: "p1", session: { id: "s1", backend: "pi" } },
		{ projectId: "p1", session: { id: "s2", backend: "pi" } },
		{ projectId: "p2", session: { id: "s3", backend: "pi" } },
	]);

	assert.deepEqual(
		events.filter(([kind]) => kind === "toast"),
		[
			["toast", "app.sessionDeleted", 2200],
			["toast", "app.sessionDeleteFailedMany|2|busy", 5000, "error"],
		],
	);
	assert.deepEqual(
		events.filter(([kind]) => kind === "refresh"),
		[["refresh", "p1", true]],
		"失败条目的项目无需刷新",
	);
});

test("batch archived delete routes pi/dsh targets, emits one summary toast and refreshes once", async () => {
	const { actions, events, calls } = setup();
	await actions.deleteArchivedSidebarSessions([
		{ kind: "pi", archivedPath: "/archived/a.jsonl" },
		{ kind: "dsh", dshSessionId: "dsh-1" },
		{ kind: "pi", archivedPath: "/archived/b.jsonl" },
	]);

	assert.deepEqual(calls.archivedDeletePaths.sort(), ["/archived/a.jsonl", "/archived/b.jsonl"]);
	assert.deepEqual(calls.archivedDeleteDshIds, ["dsh-1"]);
	assert.deepEqual(
		events.filter(([kind]) => kind === "toast"),
		[["toast", "app.sessionDeletedFromArchiveMany|3|", 2200]],
		"批量永久删除归档会话只应弹一条汇总提示",
	);
	assert.deepEqual(
		events.filter(([kind]) => kind === "refresh"),
		[["refresh", "p1", undefined]],
		"归档视图只刷新当前项目一次",
	);
});

test("single archived delete keeps the single toast and failure fallback", async () => {
	const single = setup();
	await single.actions.deleteArchivedSidebarSessions([{ kind: "dsh", dshSessionId: "dsh-1" }]);
	assert.deepEqual(
		single.events.filter(([kind]) => kind === "toast"),
		[["toast", "app.sessionDeletedFromArchive", 2200]],
	);

	const failed = setup({
		deleteArchivedRecord: async () => {
			throw new Error("Error: permission denied");
		},
	});
	await failed.actions.deleteArchivedSidebarSessions([{ kind: "pi", archivedPath: "/archived/a.jsonl" }]);
	assert.deepEqual(
		failed.events.filter(([kind]) => kind === "toast"),
		[["toast", "permission denied", 5000, "error"]],
	);
	assert.equal(failed.events.filter(([kind]) => kind === "refresh").length, 0);
});

test("batch archive toast message picks singular, plural and backend-specific copy", () => {
	const { archivedSessionsToastMessage, archivedSessionToastMessage } = loadTsCommonJs("src/renderer/src/hooks/useSessionActions.ts", {
		stubs: {
			jotai: { useSetAtom: () => () => {} },
			"../atoms/session-export-atoms": { sessionExportRequestAtom: {} },
			"../i18n": { t: (key, params) => (params ? `${key}:${params.count}` : key) },
		},
	});

	assert.equal(archivedSessionToastMessage({ backend: "pi" }), "app.sessionArchived");
	assert.equal(archivedSessionToastMessage({ backend: "dsh" }), "app.sessionArchivedDsh");
	assert.equal(archivedSessionsToastMessage([{ backend: "pi" }]), "app.sessionArchived");
	assert.equal(archivedSessionsToastMessage([{ backend: "dsh" }]), "app.sessionArchivedDsh");
	assert.equal(archivedSessionsToastMessage([{ backend: "pi" }, { backend: "pi" }]), "app.sessionArchivedMany:2");
	assert.equal(archivedSessionsToastMessage([{ backend: "dsh" }, { backend: "dsh" }]), "app.sessionArchivedDshMany:2");
	assert.equal(archivedSessionsToastMessage([{ backend: "pi" }, { backend: "dsh" }]), "app.sessionArchivedMany:2");
});
