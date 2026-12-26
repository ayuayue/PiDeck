/**
 * 带备份的文件回退：恢复前先把当前状态存成 before-restore 检查点。
 *
 * 为什么是独立入口：checkpointCore.restoreCheckpoint 会覆盖未提交的改动、清理新文件，
 * 本身无法撤销。用户触发的回退一律走这里，备份失败就拒绝回退，工作区保持原样。
 */
import { type CheckpointData, createCheckpoint, deleteCheckpoint, restoreCheckpoint } from "./checkpointCore.ts";

export async function restoreCheckpointWithBackup(root: string, cp: CheckpointData): Promise<void> {
	let backup: CheckpointData;
	try {
		backup = await createCheckpoint({
			root,
			// id 会拼进 git ref 名；会话 UUID 的位置要能被 pruneOldSessions 解析出来。
			id: `before-restore-${cp.sessionId}-${cp.turnIndex}-${Date.now()}`,
			// 归属原检查点的会话：列表按会话过滤，记到别处用户就看不到这份备份。
			sessionId: cp.sessionId,
			trigger: "before-restore",
			turnIndex: cp.turnIndex,
		});
	} catch (error: unknown) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`Pre-restore backup failed, workspace left unchanged: ${reason}`, { cause: error });
	}

	// 分支不匹配时 restoreCheckpoint 会在改动工作区之前抛错，这份备份没有用处。
	if (cp.branch && backup.branch !== cp.branch) await deleteCheckpoint(root, backup.id);

	// 没能进备份的文件（过大、超预算、add 失败）删了就找不回来，并入恢复的保护名单。
	await restoreCheckpoint(root, {
		...cp,
		preexistingUntrackedFiles: [...(cp.preexistingUntrackedFiles ?? []), ...(backup.skippedOverBudgetFiles ?? []), ...(backup.droppedPaths ?? [])],
		skippedLargeFiles: [...(cp.skippedLargeFiles ?? []), ...(backup.skippedLargeFiles ?? [])],
		skippedLargeDirs: [...(cp.skippedLargeDirs ?? []), ...(backup.skippedLargeDirs ?? [])],
	});
}
