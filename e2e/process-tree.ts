/**
 * 内存基准的纯进程树计算：从 Electron main 沿父链收集后代，并用隔离路径做命令行兜底。
 *
 * 单独成文件是为了在 tests/processTree.test.mjs 里直接跑行为断言（e2e/*.ts 不进
 * npm run typecheck）。这里不依赖 fs / process / child_process，进程表由调用方读取。
 *
 * 口径：
 * - 父链命中的进程永远保留，包含 root 的全部真实后代，不受命令行排除集影响。
 * - 命令行兜底只用于父链断裂的进程。种子必须排除 root 祖先和测试 runner 及其祖先：
 *   这些 shell/cmd 的命令行可能带临时 project / userData 路径，一旦作为种子会把整棵
 *   父 shell 子树（含测试 runner 与无关 PiDeck 实例）附加进来。
 * - 兜底不按进程名过滤，node / cmd 形式的真实 marker 子进程仍会被保留。
 */

export type ProcessTreeRow = {
	ProcessId: number;
	ParentProcessId: number;
	CommandLine?: string | null;
};

export type AttachReason = "parent" | "commandline";

export type CollectTreePidsOptions = {
	/**
	 * 命令行兜底时禁止作为种子、也禁止穿越的 pid。
	 * 通常传 collectFallbackExcludedPids(...)：测试 runner 及其祖先；root 祖先由
	 * collectTreePids 始终排除，不依赖调用方。
	 */
	excludePids?: Iterable<number>;
};

/**
 * 沿 ParentProcessId 向上收集祖先（不含 pid 自身）。
 * 父进程不在进程表中（已退出）时立即停止；父链成环时只走一圈，避免死循环。
 */
export function collectAncestorPids(table: ProcessTreeRow[], pid: number): Set<number> {
	const byPid = new Map(table.map((row) => [row.ProcessId, row]));
	const ancestors = new Set<number>();
	const visited = new Set<number>([pid]);
	let current = byPid.get(pid)?.ParentProcessId;
	while (current !== undefined && !visited.has(current)) {
		const row = byPid.get(current);
		if (!row) break;
		visited.add(current);
		ancestors.add(current);
		current = row.ParentProcessId;
	}
	return ancestors;
}

/**
 * 命令行兜底需要排除的 pid：
 * - root 的祖先 cmd/shell：它们的命令行可能因临时 project / userData 路径命中 marker，
 *   作为种子会附加整棵父 shell 子树。
 * - 当前测试 runner 及其祖先：runner 同样可能命中 marker，且其子树里可能有与本次 root
 *   无关的实例。
 * 只影响兜底种子和穿越路径；root 的父链遍历不受影响，真实后代始终保留。
 */
export function collectFallbackExcludedPids(table: ProcessTreeRow[], rootPid: number, runnerPid: number): Set<number> {
	const excluded = collectAncestorPids(table, rootPid);
	excluded.add(runnerPid);
	for (const pid of collectAncestorPids(table, runnerPid)) excluded.add(pid);
	return excluded;
}

/**
 * 返回 pid → 附加原因。root 的父链子树用 parent；父链断裂后由 marker 命中的进程
 * 及其子树用 commandline。同一 pid 只记录第一次附加，天然去重。
 */
export function collectTreePids(table: ProcessTreeRow[], rootPid: number, markers: string[], options: CollectTreePidsOptions = {}): Map<number, AttachReason> {
	const byPid = new Map(table.map((row) => [row.ProcessId, row]));
	if (!byPid.has(rootPid)) throw new Error(`Electron main pid ${rootPid} 不在进程表中`);
	const children = new Map<number, ProcessTreeRow[]>();
	for (const row of table) {
		const siblings = children.get(row.ParentProcessId);
		if (siblings) siblings.push(row);
		else children.set(row.ParentProcessId, [row]);
	}

	const attached = new Map<number, AttachReason>();
	const addSubtree = (pid: number, reason: AttachReason, blocked?: ReadonlySet<number>) => {
		const stack = [pid];
		while (stack.length > 0) {
			const current = stack.pop();
			if (current === undefined || attached.has(current)) continue;
			if (!byPid.has(current)) continue;
			// 命令行兜底不得穿过排除集：否则父 shell 子树里的 runner / 无关实例仍会被附加。
			if (blocked?.has(current)) continue;
			attached.set(current, reason);
			for (const child of children.get(current) ?? []) stack.push(child.ProcessId);
		}
	};

	// root 的真实后代只认父链，永远保留，即使它们自己命中 marker 或位于排除集。
	addSubtree(rootPid, "parent");

	const excluded = new Set(options.excludePids ?? []);
	// root 祖先永远不能作为命令行兜底种子，即使调用方忘了传 excludePids。
	for (const pid of collectAncestorPids(table, rootPid)) excluded.add(pid);
	const activeMarkers = markers.filter((marker) => marker.length > 0);
	if (activeMarkers.length === 0) return attached;
	for (const row of table) {
		if (attached.has(row.ProcessId) || !row.CommandLine || excluded.has(row.ProcessId)) continue;
		if (activeMarkers.some((marker) => row.CommandLine?.includes(marker))) addSubtree(row.ProcessId, "commandline", excluded);
	}
	return attached;
}
