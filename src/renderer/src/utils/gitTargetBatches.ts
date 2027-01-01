import { GIT_TARGET_BATCH_SIZE, GitStatus, type GitResource, type GitResourceGroups } from "../../../shared/types/git";
import type { ProjectFileTarget } from "../../../shared/types";

/** Git 会把删除 + 新增合为重命名。比较实际影响的路径集合（复制不改源文件），而非行数。
 * 智能提交必须覆盖全部工作区；普通提交只校验用户看到的暂存区。 */
export function matchesCommitScope(latest: GitResourceGroups, expected: GitResource[], stageAll: boolean) {
	if (latest.truncated || latest.merge.length || !latest.index.length) return false;
	if (stageAll && (latest.workingTree.length || latest.untracked.length)) return false;
	const paths = (resources: GitResource[]) => {
		const result = new Set<string>();
		for (const { path, oldPath, status } of resources) {
			result.add(path);
			if (oldPath && (status === GitStatus.INDEX_RENAMED || status === GitStatus.INTENT_TO_RENAME)) result.add(oldPath);
		}
		return result;
	};
	const allowed = paths(expected);
	const actual = paths(latest.index);
	if (allowed.size !== actual.size) return false;
	for (const path of actual) if (!allowed.has(path)) return false;
	return true;
}

/** 仅用于本地暂存/撤销暂存。逐批等 Git 释放索引锁，失败即停止；绝不拆分破坏性的放弃操作。 */
export async function runGitTargetBatches(targets: ProjectFileTarget[], run: (batch: ProjectFileTarget[]) => Promise<void>) {
	for (let i = 0; i < targets.length; i += GIT_TARGET_BATCH_SIZE) await run(targets.slice(i, i + GIT_TARGET_BATCH_SIZE));
}
