import { useCallback, useEffect, useRef, useState } from "react";
import { GitRepositoryList } from "./GitRepositoryList";
import { matchesCommitScope, runGitTargetBatches } from "../../utils/gitTargetBatches";
import type { BranchDiffResult, CommitDetail, CommitEntry, GitAheadBehind, GitBranchInfo, GitChangedFile, GitDiscardResource, GitGenerateCommitMessageResult, GitRecoveryListing, GitRepoInfo, GitResource, GitResourceGroups, GitResourceGroupType, ProjectFileTarget } from "../../../../shared/types";
import { GitPanel } from "../app/GitPanel";
import { LocalGitRecoverySection } from "./LocalGitRecoverySection";
import { useGitRepoScope } from "../../hooks/useGitRepoScope";
import { t } from "../../i18n";
import { showNotice } from "../../utils/notice";
import type { ProjectGitCapabilities } from "../../services/projectServiceContracts";

export type GitDrawerApi = {
	listRepos: (projectId: string) => Promise<GitRepoInfo[]>;
	commitLog: (projectId: string, options?: { maxEntries?: number; ref?: string; path?: ProjectFileTarget; allBranches?: boolean }, repoPath?: ProjectFileTarget) => Promise<CommitEntry[]>;
	/** 与当前图谱过滤一致的提交总数（不分页），供源代码管理图标题徽章使用。 */
	commitCount: (projectId: string, options?: { ref?: string; path?: ProjectFileTarget; allBranches?: boolean }, repoPath?: ProjectFileTarget) => Promise<number>;
	commitDetail: (projectId: string, ref: string, repoPath?: ProjectFileTarget) => Promise<CommitDetail | null>;
	branchCompare: (projectId: string, base: string, target: string, repoPath?: ProjectFileTarget) => Promise<BranchDiffResult>;
	status: (projectId: string, repoPath?: ProjectFileTarget, limit?: number) => Promise<GitResourceGroups>;
	stage: (projectId: string, paths: ProjectFileTarget[], repoPath?: ProjectFileTarget) => Promise<void>;
	unstage: (projectId: string, paths: ProjectFileTarget[], repoPath?: ProjectFileTarget) => Promise<void>;
	discard: (projectId: string, group: "workingTree" | "untracked", fileTarget: ProjectFileTarget, repoPath?: ProjectFileTarget) => Promise<void>;
	discardFiles: (projectId: string, resources: GitDiscardResource[], repoPath?: ProjectFileTarget) => Promise<void>;
	commit: (projectId: string, message: string, repoPath?: ProjectFileTarget) => Promise<void>;
	cherryPick: (projectId: string, hash: string, repoPath?: ProjectFileTarget) => Promise<void>;
	revert: (projectId: string, hash: string, repoPath?: ProjectFileTarget) => Promise<void>;
	reset: (projectId: string, hash: string, mode: "soft" | "mixed" | "hard", repoPath?: ProjectFileTarget) => Promise<void>;
	dropCommit: (projectId: string, hash: string, repoPath?: ProjectFileTarget) => Promise<void>;
	generateCommitMessage: (projectId: string, repoPath?: ProjectFileTarget) => Promise<GitGenerateCommitMessageResult>;
	init: (projectId: string) => Promise<void>;
	push: (projectId: string, repoPath?: ProjectFileTarget) => Promise<void>;
	pull: (projectId: string, repoPath?: ProjectFileTarget) => Promise<void>;
	fetch: (projectId: string, repoPath?: ProjectFileTarget) => Promise<void>;
	aheadBehind: (projectId: string, repoPath?: ProjectFileTarget) => Promise<GitAheadBehind | null>;
	/** 订阅仓库 refs 变化，返回 watchId；由 GitPanel 在挂载期间持有并与 unwatchRefs 配对 */
	watchRefs: (projectId: string, repoPath?: ProjectFileTarget) => Promise<string>;
	unwatchRefs: (watchId: string) => Promise<void>;
	/** refs 变化推送订阅（返回值退订）；payload 为 watchId */
	onRefsChanged: (listener: (watchId: string) => void) => () => void;
	deleteFiles: (projectId: string, paths: ProjectFileTarget[], repoPath?: ProjectFileTarget) => Promise<void>;
	/** 本机可还原丢弃：列表只读；restore/drop 各自校验 ref 前缀与路径。 */
	localRecoveryList: (projectId: string, repoPath?: ProjectFileTarget) => Promise<GitRecoveryListing>;
	localRecoveryRestore: (projectId: string, entry: { ref: string; oid: string; path: string }, repoPath?: ProjectFileTarget) => Promise<{ path: string; bytes: number }>;
	localRecoveryDrop: (projectId: string, entry: { ref: string; oid: string }, repoPath?: ProjectFileTarget) => Promise<void>;
	branches: (projectId: string, repoPath?: ProjectFileTarget) => Promise<GitBranchInfo>;
	checkout: (projectId: string, branch: string, repoPath?: ProjectFileTarget) => Promise<GitBranchInfo>;
	createBranch: (projectId: string, branchName: string, repoPath?: ProjectFileTarget) => Promise<GitBranchInfo>;
};

export type GitDrawerHostProps = {
	projectId: string;
	gitApi: GitDrawerApi;
	/** App 级项目根分支信息，单根仓库时继续复用，避免多打一轮 IPC。 */
	fallbackGitInfo: GitBranchInfo;
	fallbackSwitchBranch: (branch: string) => void;
	fallbackCreateBranch: (branchName: string) => void;
	onOpenCommitFileDiff: (commit: CommitEntry, file: GitChangedFile, repoTarget?: ProjectFileTarget) => void | Promise<void>;
	onOpenWorkspaceFileDiff: (group: GitResourceGroupType, target: ProjectFileTarget, repoTarget?: ProjectFileTarget) => void | Promise<void>;
	onOpenFile?: (target: ProjectFileTarget) => void;
	/**
	 * 服务能力（G4b）：可选透传给共用 GitPanel。缺省 = 全可用，现有调用方零行为变化；
	 * 是否接入由 DrawerSurface（集成者）决定，本宿主不新增判定。
	 */
	gitCapabilities?: Partial<ProjectGitCapabilities>;
};

const EMPTY_GIT_INFO: GitBranchInfo = { current: null, branches: [] };

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * 为一个仓库固定全部 Git 调用的 cwd。
 * 同时挂载多个面板时不能从全局“当前仓库”读取路径，否则异步回调会误操作另一仓库。
 */
function createScopedGitApi(gitApi: GitDrawerApi, repoPath: ProjectFileTarget | undefined, refreshRepos: () => Promise<void>) {
	return {
		commitLog: (id: string, options?: { maxEntries?: number; ref?: string; path?: ProjectFileTarget; allBranches?: boolean }) => gitApi.commitLog(id, options, repoPath),
		// 与 commitLog 一样固定 cwd：多仓并排时不能从全局当前仓库读路径。
		commitCount: (id: string, options?: { ref?: string; path?: ProjectFileTarget; allBranches?: boolean }) => gitApi.commitCount(id, options, repoPath),
		commitDetail: (id: string, ref: string) => gitApi.commitDetail(id, ref, repoPath),
		branchCompare: (id: string, base: string, target: string) => gitApi.branchCompare(id, base, target, repoPath),
		getStatus: (id: string, options?: { limit?: number }) => gitApi.status(id, repoPath, options?.limit),
		stageFiles: (id: string, paths: ProjectFileTarget[]) => runGitTargetBatches(paths, (batch) => gitApi.stage(id, batch, repoPath)),
		unstageFiles: (id: string, paths: ProjectFileTarget[]) => runGitTargetBatches(paths, (batch) => gitApi.unstage(id, batch, repoPath)),
		discardFile: (id: string, group: "workingTree" | "untracked", target: ProjectFileTarget) => gitApi.discard(id, group, target, repoPath),
		discardFiles: (id: string, resources: GitDiscardResource[]) => gitApi.discardFiles(id, resources, repoPath),
		commit: async (id: string, message: string, expected: GitResource[], stageAll: boolean) => {
			// IPC 允许忽略 stale 目标。最后一次写前重读同仓事实，不能把「批次未抛错」当成完整暂存。
			const latest = await gitApi.status(id, repoPath);
			if (!matchesCommitScope(latest, expected, stageAll)) throw new Error(t("git.commitScopeChanged"));
			await gitApi.commit(id, message, repoPath);
		},
		cherryPick: (id: string, hash: string) => gitApi.cherryPick(id, hash, repoPath),
		revert: (id: string, hash: string) => gitApi.revert(id, hash, repoPath),
		reset: (id: string, hash: string, mode: "soft" | "mixed" | "hard") => gitApi.reset(id, hash, mode, repoPath),
		dropCommit: (id: string, hash: string) => gitApi.dropCommit(id, hash, repoPath),
		generateCommitMessage: (id: string) => gitApi.generateCommitMessage(id, repoPath),
		gitInit: async (id: string) => {
			await gitApi.init(id);
			await refreshRepos();
		},
		push: (id: string) => gitApi.push(id, repoPath),
		pull: (id: string) => gitApi.pull(id, repoPath),
		fetch: (id: string) => gitApi.fetch(id, repoPath),
		aheadBehind: (id: string) => gitApi.aheadBehind(id, repoPath),
		// refs 监听的 scope 同样固定在仓库路径上（多仓并排时各自监听自己的仓库）
		watchRefs: (id: string) => gitApi.watchRefs(id, repoPath),
		unwatchRefs: (watchId: string) => gitApi.unwatchRefs(watchId),
		onRefsChanged: gitApi.onRefsChanged,
		deleteFiles: (id: string, paths: ProjectFileTarget[]) => gitApi.deleteFiles(id, paths, repoPath),
		localRecoveryList: (id: string) => gitApi.localRecoveryList(id, repoPath),
		localRecoveryRestore: (id: string, entry: { ref: string; oid: string; path: string }) => gitApi.localRecoveryRestore(id, entry, repoPath),
		localRecoveryDrop: (id: string, entry: { ref: string; oid: string }) => gitApi.localRecoveryDrop(id, entry, repoPath),
	};
}

function repoLabel(repo: GitRepoInfo): string {
	// 根仓与嵌套仓统一用目录名，避免“根仓库”说明文案与子仓相对路径看起来像两种控件。
	return repo.name;
}

/**
 * 两份「按仓库路径分桶的分支信息」内容是否一致。
 *
 * 多仓分支查询是异步的，结果对象每次都是新建的，内容没变也写进 state 会白渲染一轮；
 * 更关键的是它把「上游依赖不稳定 → 反复查询 → 反复 setState → 再渲染」变成无限循环
 * （React #185 Maximum update depth exceeded）。内容相同就返回原引用让 React bail out。
 * `GitBranchInfo` 是纯数据（`{ current: string | null; branches: string[] }`），可安全比较。
 */
function sameBranchInfoMap(current: Record<string, GitBranchInfo>, next: Record<string, GitBranchInfo>): boolean {
	const currentKeys = Object.keys(current);
	if (currentKeys.length !== Object.keys(next).length) return false;
	return currentKeys.every((key) => {
		const left = current[key];
		const right = next[key];
		if (!right) return false;
		return JSON.stringify(left) === JSON.stringify(right);
	});
}

/**
 * Git 抽屉宿主：多仓时只堆叠各仓变更区；Graph / Compare 全局只挂一份，
 * 通过下拉切换仓库。单仓继续完整三栏；嵌套仓分支状态按路径隔离。
 */
export function GitDrawerHost(props: GitDrawerHostProps) {
	const { projectId, gitApi, fallbackGitInfo, fallbackSwitchBranch, fallbackCreateBranch, onOpenCommitFileDiff, onOpenWorkspaceFileDiff, onOpenFile, gitCapabilities } = props;
	const scope = useGitRepoScope({ projectId, listRepos: gitApi.listRepos });
	const [gitInfoByRepoPath, setGitInfoByRepoPath] = useState<Record<string, GitBranchInfo>>({});
	const singleRepo = scope.repos.length === 1 ? scope.repos[0] : undefined;
	const needsScopedBranchInfo = scope.hasMultipleRepos || singleRepo?.relativePath !== "";

	useEffect(() => {
		if (!needsScopedBranchInfo) {
			// 幂等写入：清空已空时返回原引用，React 直接 bail out。上游任何依赖一旦
			// 变得不稳定（repos 换引用、gitApi 重建），这里每次都写 `{}` 就会变成
			// 「effect → setState → 重渲染 → effect」的无限循环（React #185）。
			setGitInfoByRepoPath((current) => (Object.keys(current).length === 0 ? current : {}));
			return;
		}
		let cancelled = false;
		void Promise.all(
			scope.repos.map(async (repo): Promise<readonly [string, GitBranchInfo]> => {
				try {
					return [repo.relativePath, await gitApi.branches(projectId, repo.target)];
				} catch {
					return [repo.relativePath, EMPTY_GIT_INFO];
				}
			}),
		).then((entries) => {
			if (cancelled) return;
			const next = Object.fromEntries(entries);
			setGitInfoByRepoPath((current) => (sameBranchInfoMap(current, next) ? current : next));
		});
		return () => {
			cancelled = true;
		};
	}, [gitApi, needsScopedBranchInfo, projectId, scope.repos]);

	const updateGitInfo = useCallback((repoKey: string, next: GitBranchInfo) => {
		setGitInfoByRepoPath((current) => ({ ...current, [repoKey]: next }));
	}, []);

	const switchScopedBranch = useCallback(
		(repo: GitRepoInfo, branch: string) => {
			void gitApi
				.checkout(projectId, branch, repo.target)
				.then((next) => updateGitInfo(repo.relativePath, next))
				.catch((error: unknown) => {
					showNotice(t("app.branchSwitchFailed", { error: errorText(error) }), 4000, "error");
					void gitApi
						.branches(projectId, repo.target)
						.then((next) => updateGitInfo(repo.relativePath, next))
						.catch(() => undefined);
				});
		},
		[gitApi, projectId, updateGitInfo],
	);

	const createScopedBranch = useCallback(
		(repo: GitRepoInfo, branchName: string) => {
			void gitApi
				.createBranch(projectId, branchName, repo.target)
				.then((next) => {
					updateGitInfo(repo.relativePath, next);
					showNotice(t("app.branchCreated", { branch: branchName }), 2500);
				})
				.catch((error: unknown) => {
					showNotice(t("app.branchCreateFailed", { error: errorText(error) }), 4000, "error");
				});
		},
		[gitApi, projectId, updateGitInfo],
	);

	const [historyRepoPath, setHistoryRepoPath] = useState<string | undefined>(undefined);
	const historyRepoPathRef = useRef(historyRepoPath);
	historyRepoPathRef.current = historyRepoPath;

	useEffect(() => {
		if (!scope.hasMultipleRepos) {
			setHistoryRepoPath(undefined);
			return;
		}
		// Graph/Compare 全局只挂一份：记住上次选中的仓，仓库列表变化时落到仍存在的路径。
		let stored: string | null = null;
		try {
			stored = localStorage.getItem(`pideck:git-panel:${projectId}:history-repo`);
		} catch {
			stored = null;
		}
		const match = scope.repos.find((repo) => repo.relativePath === stored) ?? scope.repos.find((repo) => repo.relativePath === historyRepoPathRef.current) ?? scope.repos[0];
		setHistoryRepoPath(match?.relativePath);
	}, [projectId, scope.hasMultipleRepos, scope.repos]);

	const selectHistoryRepo = useCallback(
		(path: string) => {
			setHistoryRepoPath(path);
			try {
				localStorage.setItem(`pideck:git-panel:${projectId}:history-repo`, path);
			} catch {
				// 预览/无存储环境仍允许本次会话内切换。
			}
		},
		[projectId],
	);

	const renderPanel = (repo: GitRepoInfo | undefined, layout: "full" | "changesOnly" | "historyOnly" = "full") => {
		const repoTarget = repo?.target;
		const repoKey = repo?.relativePath;
		const scopedApi = createScopedGitApi(gitApi, repoTarget, scope.refreshRepos);
		const useScopedBranches = Boolean(repo) && needsScopedBranchInfo;
		const gitInfo = repo && needsScopedBranchInfo ? (gitInfoByRepoPath[repo.relativePath] ?? EMPTY_GIT_INFO) : fallbackGitInfo;

		return (
			<GitPanel
				projectId={projectId}
				repoScopeKey={repoKey ?? ""}
				layout={layout}
				gitCapabilities={gitCapabilities}
				historyRepoPath={layout === "historyOnly" ? historyRepoPath : undefined}
				historyRepoOptions={layout === "historyOnly" ? scope.repos.map((item) => ({ value: item.relativePath, label: repoLabel(item) })) : undefined}
				onSelectHistoryRepo={layout === "historyOnly" ? selectHistoryRepo : undefined}
				commitLog={scopedApi.commitLog}
				commitCount={scopedApi.commitCount}
				commitDetail={scopedApi.commitDetail}
				onOpenCommitFileDiff={(commit, file) => onOpenCommitFileDiff(commit, file, repoTarget)}
				onOpenWorkspaceFileDiff={(group, target) => onOpenWorkspaceFileDiff(group, target, repoTarget)}
				onOpenFile={onOpenFile}
				branchCompare={scopedApi.branchCompare}
				getStatus={scopedApi.getStatus}
				stageFiles={scopedApi.stageFiles}
				unstageFiles={scopedApi.unstageFiles}
				discardFile={scopedApi.discardFile}
				discardFiles={scopedApi.discardFiles}
				commit={scopedApi.commit}
				branches={gitInfo.branches}
				currentBranch={gitInfo.current}
				onSwitchBranch={
					useScopedBranches
						? (branch) => {
								// repoPath exists whenever scoped branches are enabled; keep the guard for TS and stale renders.
								if (repo) switchScopedBranch(repo, branch);
							}
						: fallbackSwitchBranch
				}
				onCreateBranch={
					useScopedBranches
						? (branchName) => {
								// 同上：异步分支操作必须保留本仓库的路径快照。
								if (repo) createScopedBranch(repo, branchName);
							}
						: fallbackCreateBranch
				}
				cherryPick={scopedApi.cherryPick}
				revert={scopedApi.revert}
				reset={scopedApi.reset}
				dropCommit={scopedApi.dropCommit}
				generateCommitMessage={scopedApi.generateCommitMessage}
				gitInit={scopedApi.gitInit}
				push={scopedApi.push}
				pull={scopedApi.pull}
				fetch={scopedApi.fetch}
				aheadBehind={scopedApi.aheadBehind}
				watchRefs={scopedApi.watchRefs}
				unwatchRefs={scopedApi.unwatchRefs}
				onRefsChanged={scopedApi.onRefsChanged}
				deleteFiles={scopedApi.deleteFiles}
				footer={
					layout === "changesOnly" ? undefined : (
						<LocalGitRecoverySection list={() => scopedApi.localRecoveryList(projectId)} restore={(entry) => scopedApi.localRecoveryRestore(projectId, entry)} drop={(entry) => scopedApi.localRecoveryDrop(projectId, entry)} reloadKey={`${projectId}:${repoKey ?? ""}`} enabled={gitCapabilities?.recovery !== false} />
					)
				}
			/>
		);
	};

	if (scope.hasMultipleRepos) {
		const historyRepo = scope.repos.find((repo) => repo.relativePath === historyRepoPath) ?? scope.repos[0];
		return (
			<div className="git-panel flex h-full min-h-0 flex-col overflow-hidden">
				<GitRepositoryList key={projectId} items={scope.repos.map((repo) => ({ value: repo.relativePath, label: repoLabel(repo), panel: renderPanel(repo, "changesOnly") }))} />
				{/* 不预留固定高度：折叠时只占两行标题，避免截图里大块空白。 */}
				<div className="shrink-0 overflow-hidden border-t border-[var(--git-panel-border)]">{historyRepo && renderPanel(historyRepo, "historyOnly")}</div>
			</div>
		);
	}

	return (
		<div className="git-panel flex h-full min-h-0 flex-col overflow-hidden">
			<div className="min-h-0 flex-1">{renderPanel(singleRepo)}</div>
		</div>
	);
}
