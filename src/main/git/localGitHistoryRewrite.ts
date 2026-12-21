/**
 * 本机提交图谱改写（drop / cherry-pick / revert）的前置校验与失败回滚。
 *
 * 为什么单独成模块：GitService 已在 `check:file-size` 基线上限，且这套规则要与远端 helper
 * （`src/main/remote/RemoteGitHistorySource.ts`）保持同一语义，集中在一处便于对照：
 *
 * 1. 启动前已有 sequencer 中间态（rebase / cherry-pick / revert 未完成）→ 拒绝。git 自己也会拒绝，
 *    但那时失败路径里的 `--abort` 会把**用户自己的**未完成操作一并撤销，所以必须在动手前拦住。
 * 2. 失败后若留下中间态，一定是本次操作造成的（第 1 条保证）→ 执行 `<verb> --abort` 回到操作前。
 *    本机面板没有 continue / abort 入口，留下中间态会让后续所有写操作都卡住。
 * 3. drop 只允许删除当前分支（HEAD 的祖先）上的非合并提交，且其后没有合并提交：
 *    - 非祖先时 `rebase --onto <hash>^ <hash>` 会把 `<hash>..HEAD` 整段重放到别的分支上，
 *      结果是把当前分支嫁接过去，而不是删掉一个提交；
 *    - rebase 默认丢弃合并提交，其后的 merge 会被压成线性历史；
 *    - 删除合并提交本身会连带丢掉被合入那一侧的全部提交。
 *    这几种都不是「删除这一个提交」，直接拒绝并给出可读原因。
 */
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import type { LocalGitHistoryErrorCode } from "../../shared/types";
import type { RunGitOptions } from "./gitProcess";
import { resolveWslGitTarget, toHostGitOutputPath } from "./gitWsl";

export type HistoryGitRunner = (args: string[], options: RunGitOptions) => Promise<{ stdout: string }>;

/** `$GIT_DIR` 下标记「有未完成的 sequencer 操作」的条目（与远端 helper 的 pending() 同一份清单）。 */
const SEQUENCER_MARKERS = ["rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer"] as const;

function historyError(code: LocalGitHistoryErrorCode): Error {
	return new Error(code);
}

/** 是否存在未完成的 sequencer 操作。用 `rev-parse --git-path` 定位，worktree 与 WSL 仓库同样适用。 */
export async function hasPendingSequencer(run: HistoryGitRunner, cwd: string, timeoutMs: number): Promise<boolean> {
	const { stdout } = await run(["rev-parse", ...SEQUENCER_MARKERS.flatMap((name) => ["--git-path", name])], { cwd, timeoutMs });
	const target = resolveWslGitTarget(cwd);
	for (const raw of stdout.split(/\r?\n/)) {
		const gitPath = raw.trim();
		if (!gitPath) continue;
		// 相对路径相对于 git 的工作目录（即 cwd）；WSL 内 git 输出的 Linux 绝对路径先换回宿主路径。
		try {
			await lstat(resolve(cwd, toHostGitOutputPath(gitPath, target)));
			return true;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
		}
	}
	return false;
}

/**
 * 执行一次会写入 sequencer 状态的改写命令：动手前拒绝已有中间态，失败后撤销本次留下的中间态。
 * 撤销成功时抛 `GIT_HISTORY_ABORTED`（仓库已回到操作前）；撤销失败则原样抛出 git 的错误，
 * 那时 git 输出里的 continue / abort 提示才与仓库真实状态一致。
 */
export async function runHistoryRewrite(run: HistoryGitRunner, cwd: string, args: string[], abortVerb: "rebase" | "cherry-pick" | "revert", timeoutMs: number): Promise<void> {
	if (await hasPendingSequencer(run, cwd, timeoutMs)) throw historyError("GIT_SEQUENCER_IN_PROGRESS");
	try {
		await run(args, { cwd, timeoutMs });
	} catch (error) {
		if (!(await hasPendingSequencer(run, cwd, timeoutMs).catch(() => false))) throw error;
		try {
			await run([abortVerb, "--abort"], { cwd, timeoutMs });
		} catch {
			throw error;
		}
		throw historyError("GIT_HISTORY_ABORTED");
	}
}

/** 从当前分支删除一个提交：`rebase --onto <parent> <hash>`，前置条件见模块注释第 3 条。 */
export async function dropCommitOnCurrentBranch(run: HistoryGitRunner, cwd: string, hash: string, timeoutMs: number): Promise<void> {
	const options = { cwd, timeoutMs };
	// hash 是 HEAD 的祖先 ⇔ merge-base(hash, HEAD) === hash；没有共同祖先时 git 以 1 退出，同样视为不在当前分支。
	const mergeBase = await run(["merge-base", hash, "HEAD"], options).then(
		({ stdout }) => stdout.trim().toLowerCase(),
		() => "",
	);
	if (mergeBase !== hash.toLowerCase()) throw historyError("GIT_DROP_NOT_ON_BRANCH");
	const [, parent, ...otherParents] = (await run(["rev-list", "--parents", "-n", "1", hash], options)).stdout.trim().split(/\s+/);
	if (!parent) throw historyError("GIT_DROP_ROOT_COMMIT");
	const mergesAfter = Number.parseInt((await run(["rev-list", "--merges", "--count", `${hash}..HEAD`], options)).stdout.trim(), 10);
	if (otherParents.length > 0 || mergesAfter > 0) throw historyError("GIT_DROP_MERGES");
	await runHistoryRewrite(run, cwd, ["rebase", "--onto", parent, hash], "rebase", timeoutMs);
}
