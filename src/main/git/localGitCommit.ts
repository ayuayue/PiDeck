import type { RunGitOptions } from "./gitProcess";
import { runGitCommand } from "./gitRun";

/** 提交前核对暂存区，避免带入当前 Git 面板范围外的改动。 */
export async function commitProjectChanges(message: string, options: RunGitOptions): Promise<void> {
	// 状态面板只展示 cwd 内的改动。让 Git 检查其补集，拆开 rename 以涵盖跨目录移动的两端。
	const { stdout } = await runGitCommand(["--no-literal-pathspecs", "diff", "--cached", "--no-relative", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", "--", ":(top)", ":(exclude,literal)."], options);
	if (stdout) throw new Error("GIT_STAGED_OUTSIDE_PROJECT");
	await runGitCommand(["commit", "-m", message], options);
}
