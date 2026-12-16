/** 单栏同时挂着的会话上限：当前 + 上一个。再多就回到「第一次打开要装时间线」。 */
export const SOLO_PANE_KEEP_ALIVE = 2;

/**
 * 单栏要继续挂着哪些会话。
 * 当前会话始终留下（新建 Tab 可能还没进 openTabIds）。关掉的 Tab 必须丢掉，
 * 否则主进程会一直把它当可见会话推 live 流。超出上限时丢掉最旧的。
 */
export function retainMountedSessionIds(previous: readonly string[], activeId: string, openTabIds: readonly string[]): string[] {
	if (!activeId) return [];
	const open = new Set(openTabIds);
	const kept: string[] = [];
	const push = (id: string) => {
		if (!id || kept.includes(id)) return;
		if (id !== activeId && !open.has(id)) return;
		kept.push(id);
	};
	push(activeId);
	for (const id of previous) push(id);
	return kept.slice(0, SOLO_PANE_KEEP_ALIVE);
}
