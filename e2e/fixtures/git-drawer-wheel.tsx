import { createRoot } from "react-dom/client";
import { Provider } from "jotai";
import { GitDrawerHost, type GitDrawerApi } from "../../src/renderer/src/components/workspace/GitDrawerHost";
import { GitStatus, type CommitEntry, type GitBranchInfo, type GitRepoInfo, type GitResourceGroups } from "../../src/shared/types";
import "../../src/renderer/src/styles.css";

const params = new URLSearchParams(location.search);
const multiple = params.get("mode") === "multiple";
const count = Number(params.get("count") ?? 120);
const height = Number(params.get("height") ?? 600);
const width = Number(params.get("width") ?? 380);
const history: CommitEntry[] =
	params.get("history") === "long"
		? [{ hash: "a".repeat(40), shortHash: "aaaaaaa", message: `fix: ${"很长的提交信息long-commit-subject-".repeat(30)}`, authorName: "long-author-name-".repeat(20), authorEmail: "author@example.test", authorDate: 1_700_000_000_000, parents: [], refNames: [`HEAD -> feature/${"long-branch-".repeat(30)}`], graph: [] }]
		: [];
const projectId = "git-drawer-wheel";
const noop = async () => {};
const branchInfo: GitBranchInfo = { current: "main", branches: ["main", "dev"] };
/** 记录每次 commitLog 的过滤参数，供 e2e 断言默认跟随当前分支。 */
const commitLogCalls: { ref?: string; allBranches?: boolean }[] = [];
(window as unknown as { __commitLogCalls: typeof commitLogCalls }).__commitLogCalls = commitLogCalls;
const trace: { reads: string[]; staged: string[][]; commits: string[] } = { reads: [], staged: [], commits: [] };
Object.assign(window, { __drawerTrace: trace });
const stagedPaths = new Set<string>();
const roots = multiple ? Array.from({ length: Number(params.get("repos") ?? 2) }, (_, i) => (i === 0 ? "" : i === 1 ? "nested" : "repo-" + i)) : [""];
const repos: GitRepoInfo[] = roots.map((relativePath) => ({
	target: { projectId, relativePath },
	relativePath,
	displayPath: relativePath || ".",
	name: relativePath || "root",
}));

// Use the production host so repository discovery and the nested scroll containers stay covered.
const gitApi: GitDrawerApi = {
	listRepos: async () => repos,
	status: async (_id, repo, limit): Promise<GitResourceGroups> => {
		const key = repo?.relativePath ?? "";
		trace.reads.push(key);
		if (params.has("overflow")) throw new Error("stdout maxBuffer length exceeded");
		const size = params.has("largeSecond") && key !== "nested" ? 8 : count;
		const shown = Math.min(size, params.has("paged") ? (limit ?? size) : size);
		const groups: GitResourceGroups = { ...(shown < size ? { truncated: true, counts: { merge: 0, index: 0, workingTree: 0, untracked: size } } : {}), merge: [], index: [], workingTree: [], untracked: [] };
		for (let i = 0; i < shown; i++) {
			const displayPath = "file-" + String(i).padStart(3, "0") + ".ts";
			const path = key ? key + "/" + displayPath : displayPath;
			const staged = stagedPaths.has(path);
			groups[staged ? "index" : "untracked"].push({ path, displayPath, target: { projectId, relativePath: path }, status: staged ? GitStatus.INDEX_ADDED : GitStatus.UNTRACKED, letter: staged ? "A" : "U" });
		}
		return groups;
	},
	commitLog: async (_id, options) => {
		commitLogCalls.push({ ref: options?.ref, allBranches: options?.allBranches });
		return history;
	},
	commitCount: async () => history.length,
	commitDetail: async () => null,
	branchCompare: async () => ({ files: [], ahead: 0, behind: 0 }),
	stage: async (_id, targets) => {
		trace.staged.push(targets.map((t) => t.relativePath));
		if (params.has("failSecondBatch") && trace.staged.length === 2) throw new Error("batch rejected");
		for (const { relativePath } of targets) if (!params.has("stale") || relativePath !== "file-000.ts") stagedPaths.add(relativePath);
	},
	unstage: noop,
	discard: noop,
	discardFiles: noop,
	commit: async (_id, message) => {
		trace.commits.push(message);
	},
	cherryPick: noop,
	revert: noop,
	reset: noop,
	dropCommit: noop,
	generateCommitMessage: async () => ({ ok: true, message: "" }),
	init: noop,
	push: noop,
	pull: noop,
	fetch: noop,
	aheadBehind: async () => null,
	watchRefs: async () => "wheel-fixture",
	unwatchRefs: noop,
	onRefsChanged: () => () => {},
	deleteFiles: noop,
	branches: async () => ({ current: branchInfo.current, branches: [...branchInfo.branches] }),
	checkout: async () => branchInfo,
	createBranch: async () => branchInfo,
};

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(
	<Provider>
		<div data-testid="git-drawer-fixture" style={{ width, height }}>
			<GitDrawerHost projectId={projectId} gitApi={gitApi} fallbackGitInfo={branchInfo} fallbackSwitchBranch={noop} fallbackCreateBranch={noop} onOpenCommitFileDiff={noop} onOpenWorkspaceFileDiff={noop} gitCapabilities={{ statusPoll: false, refsWatch: false, autoFetch: false }} />
		</div>
	</Provider>,
);
