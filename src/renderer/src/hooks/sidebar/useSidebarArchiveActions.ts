import { ARCHIVED_SESSION_TOAST_MS, archivedSessionsToastMessage } from "../useSessionActions";
import { isSameSessionPath } from "../../agentListDisplay";
import { desktopApi as api } from "../../desktopApi";
import { t } from "../../i18n";
import type { ArchivedPiSession, SessionSummary } from "../../../../shared/types";
import { restoreArchivedPiSession } from "../../utils/sessionArchiveActions";
import type { NoticeKind } from "../../utils/notice";

/** 确认弹窗的最小切片（宿主 overlays 只需要这两个方法） */
export interface ArchiveConfirmOverlay {
	showConfirm: (options: { title: string; message: string; danger?: boolean; confirmLabel?: string; onConfirm: () => void }) => void;
	clearConfirm: () => void;
}

export interface SessionBatchTarget {
	projectId: string;
	session: SessionSummary;
}

/** 已归档会话行的永久删除目标：pi 按归档路径，DSH 按 host 会话 id。 */
export type ArchivedSessionDeleteTarget = { kind: "pi"; archivedPath: string } | { kind: "dsh"; dshSessionId: string };

export interface SidebarArchiveActionsDeps {
	activeProjectId: string | undefined;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	overlays: ArchiveConfirmOverlay;
	refreshProjectSessions: (projectId: string, silent?: boolean) => Promise<unknown>;
	dismissSessionTree: (session: SessionSummary, projectId: string) => void;
	getSessionRecords: (projectId: string) => { parentSessionPath?: string | null }[];
}

/**
 * 侧栏会话归档/删除族：常规删除、归档/恢复（pi 文件归档 + DSH host 目录归档）、
 * 归档区列表与永久删除。会话管理弹窗与侧栏会话菜单共用这一套动作。
 */
export function useSidebarArchiveActions({ activeProjectId, showToast, overlays, refreshProjectSessions, dismissSessionTree, getSessionRecords }: SidebarArchiveActionsDeps) {
	/**
	 * 主进程拒绝（会话运行中/文件操作失败）统一转成可展示原因：剥掉 Electron 的
	 * "Error invoking remote method 'xxx': " 包装前缀，空原因回退到调用方给的兜底文案。
	 */
	function sessionActionErrorMessage(error: unknown, fallback: string): string {
		const raw = error instanceof Error ? error.message : String(error ?? "");
		const reason = raw
			.replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, "")
			.replace(/^Error:\s*/i, "")
			.trim();
		return reason || fallback;
	}

	/**
	 * 批量会话动作的共用骨架：逐条 IPC 并行，成功项立即摘除会话树，
	 * 失败原因逐条收集（不中断其他条目）。成功/失败提示与刷新由调用方汇总。
	 */
	async function runSessionBatch<T extends SessionBatchTarget>(targets: readonly T[], run: (session: SessionSummary) => Promise<unknown>, failureFallback: string): Promise<{ succeeded: T[]; failures: string[] }> {
		const results = await Promise.all(
			targets.map(async (target) => {
				try {
					await run(target.session);
					dismissSessionTree(target.session, target.projectId);
					return { ok: true as const, target };
				} catch (error) {
					// 运行中的会话会被主进程拒绝（先停止才能归档/删除）；会话管理弹窗不关闭，
					// 这个 rejection 若继续上抛会变成全局「未处理异常」并弹出无关弹窗，统一转 toast。
					return { ok: false as const, reason: sessionActionErrorMessage(error, failureFallback) };
				}
			}),
		);
		const succeeded: T[] = [];
		const failures: string[] = [];
		for (const result of results) {
			if (result.ok) succeeded.push(result.target);
			else failures.push(result.reason);
		}
		return { succeeded, failures };
	}

	/** 批量失败提示：单条保留具体原因，多条合并成一条带计数的摘要。 */
	function showBatchFailures(failures: readonly string[], manyKey: "app.sessionArchiveFailedMany" | "app.sessionDeleteFailedMany" | "app.sessionArchiveDeleteFailedMany") {
		if (failures.length === 1) showToast(failures[0], 5000, "error");
		else if (failures.length > 1) showToast(t(manyKey, { count: failures.length, reason: failures[0] }), 5000, "error");
	}

	/** 成功后按项目去重刷新：N 条会话只触发每个项目一次目录对账。 */
	async function refreshBatchProjects(targets: readonly SessionBatchTarget[], silent?: boolean) {
		const projectIds = [...new Set(targets.map((target) => target.projectId))];
		if (projectIds.length > 0) await Promise.all(projectIds.map((projectId) => refreshProjectSessions(projectId, silent)));
	}

	/** 批量删除会话：成功/失败各自汇总成一条 toast，并按项目只刷新一次。 */
	async function deleteSidebarSessions(targets: readonly SessionBatchTarget[]) {
		if (targets.length === 0) return;
		const { succeeded, failures } = await runSessionBatch(targets, (session) => api.sessions.deleteRecord(session.id), t("app.sessionDeleteFailed"));
		if (succeeded.length === 1) showToast(t("app.sessionDeleted"), 2200);
		else if (succeeded.length > 1) showToast(t("app.sessionDeletedMany", { count: succeeded.length }), 2200);
		showBatchFailures(failures, "app.sessionDeleteFailedMany");
		// 已按删除结果摘除子树；对账不能重新插入项目级 loading 行，挤动其它会话。
		await refreshBatchProjects(succeeded, true);
	}

	/** 删除单条会话：走同一批量链路，toast 与刷新语义保持不变。 */
	async function deleteSidebarSession(projectId: string, session: SessionSummary) {
		await deleteSidebarSessions([{ projectId, session }]);
	}

	/**
	 * 批量归档：逐条 IPC 并行，但成功/失败都各自汇总成一条 toast，并按项目只刷新一次。
	 * 会话管理里全选归档几百条时，不能按条连发几百个 toast。
	 */
	async function archiveSidebarSessions(targets: readonly SessionBatchTarget[]) {
		if (targets.length === 0) return;
		const { succeeded, failures } = await runSessionBatch(targets, (session) => api.sessions.archiveRecord(session.id), t("app.sessionArchiveFailed"));
		if (succeeded.length > 0) showToast(archivedSessionsToastMessage(succeeded.map((item) => item.session)), ARCHIVED_SESSION_TOAST_MS);
		showBatchFailures(failures, "app.sessionArchiveFailedMany");
		await refreshBatchProjects(succeeded);
	}

	/** 归档单条会话：走同一批量链路，toast 与刷新语义保持不变。 */
	async function archiveSidebarSession(projectId: string, session: SessionSummary) {
		await archiveSidebarSessions([{ projectId, session }]);
	}

	/** 恢复归档会话：本机按归档路径移回，远端按 catalog id 派发（身份绝不相互回退） */
	async function unarchiveSidebarSession(archived: ArchivedPiSession, projectId = activeProjectId) {
		await restoreArchivedPiSession(archived, api.sessions);
		// 恢复成功对用户是同一件事（本机按归档路径移回 / 远端按 catalog id 派发只在实现上不同），
		// 不另造文案键：合并后词典里没有 remote 专用键，用既有的 app.sessionRestored。
		showToast(t("app.sessionRestored"), 2200);
		// 归档管理弹窗可以从非当前项目打开；必须刷新弹窗所属项目，否则文件已恢复但侧栏仍沿用旧目录快照。
		if (projectId) await refreshProjectSessions(projectId);
	}

	/** 恢复 DSH 归档会话：host 目录移回 sessions 树并由主进程重建 catalog 记录 */
	async function unarchiveDshSidebarSession(dshSessionId: string, projectId = activeProjectId) {
		await api.sessions.unarchiveDshSession(dshSessionId);
		showToast(t("app.sessionRestored"), 2200);
		// 恢复目标项目由主进程按 manifest 的 cwd 决定；刷新当前弹窗项目即可让 catalog 快照更新。
		if (projectId) await refreshProjectSessions(projectId);
	}

	/** 列出已归档会话（会话管理弹窗恢复视图用） */
	function listArchivedSidebarSessions() {
		return api.sessions.listArchived();
	}

	/** 列出 DSH 归档会话（会话管理弹窗归档视图用；与 pi 归档合并展示） */
	function listArchivedDshSidebarSessions() {
		return api.sessions.listArchivedDshSessions();
	}

	/**
	 * 批量永久删除已归档会话（pi 文件归档移入回收站 + DSH host 目录移入回收站）。
	 * 汇总成一条成功提示/失败提示，归档视图刷新只做一次。
	 */
	async function deleteArchivedSidebarSessions(targets: readonly ArchivedSessionDeleteTarget[]) {
		if (targets.length === 0) return;
		const results = await Promise.all(
			targets.map(async (target) => {
				try {
					if (target.kind === "pi") await api.sessions.deleteArchivedRecord(target.archivedPath);
					else await api.sessions.deleteArchivedDshSession(target.dshSessionId);
					return { ok: true as const };
				} catch (error) {
					return { ok: false as const, reason: sessionActionErrorMessage(error, t("app.sessionArchiveDeleteFailed")) };
				}
			}),
		);
		const removed = results.filter((result) => result.ok).length;
		const failures: string[] = [];
		for (const result of results) {
			if (!result.ok) failures.push(result.reason);
		}
		if (removed === 1) showToast(t("app.sessionDeletedFromArchive"), 2200);
		else if (removed > 1) showToast(t("app.sessionDeletedFromArchiveMany", { count: removed }), 2200);
		showBatchFailures(failures, "app.sessionArchiveDeleteFailedMany");
		// 归档删除不影响常规目录；刷新当前项目只是让 catalog 快照与磁盘一致。
		const projectId = activeProjectId;
		if (removed > 0 && projectId) await refreshProjectSessions(projectId);
	}

	function requestDeleteSidebarSession(projectId: string, session: SessionSummary) {
		const childCount = getSessionRecords(projectId).filter((candidate) => isSameSessionPath(candidate.parentSessionPath ?? undefined, session.filePath)).length;
		if (childCount === 0) {
			void deleteSidebarSession(projectId, session);
			return;
		}
		overlays.showConfirm({
			title: t("drawer.sessionDeleteTitle"),
			message: t("drawer.sessionDeleteBodyWithChildren", {
				name: session.name || t("common.untitled"),
				count: childCount,
			}),
			danger: true,
			confirmLabel: t("common.delete"),
			onConfirm: () => {
				overlays.clearConfirm();
				void deleteSidebarSession(projectId, session);
			},
		});
	}

	return {
		deleteSidebarSession,
		deleteSidebarSessions,
		archiveSidebarSession,
		archiveSidebarSessions,
		unarchiveSidebarSession,
		unarchiveDshSidebarSession,
		listArchivedSidebarSessions,
		listArchivedDshSidebarSessions,
		deleteArchivedSidebarSessions,
		requestDeleteSidebarSession,
	};
}
