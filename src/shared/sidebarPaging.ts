/**
 * 侧栏分页参数（settings.sidebarSessionPageSize / settings.sidebarRecentPageSize）。
 *
 * 语义刻意收敛成一条规则：**步长 0 = 一次展开全部**。
 * - step > 0：首屏 step 条，每点一次「查看更多」再 +step；
 * - step = 0：首屏就是全部，于是「查看更多」和「收起」都不会出现（收起后仍是全部，等于无效入口）。
 *
 * 为什么留成可配置而不是直接全展开：侧栏没有虚拟列表，一次性渲染几百行历史会明显卡顿
 * （`ActiveSessionsTree` 里记着这条用户反馈），所以默认仍是小步长；愿意用滚动换完整的
 * 用户把步长调大或设 0 即可。
 *
 * 纯函数放 shared 是因为写入侧（SettingsStore 校验 IPC 入参）与读取侧（侧栏渲染）判据必须同一份。
 */

/** 默认步长：会话列表（聊天 / 项目）5 条一页。 */
export const DEFAULT_SESSION_PAGE_SIZE = 5;
/** 默认步长：活动页「最近会话」10 条一页（与历史行为一致）。 */
export const DEFAULT_RECENT_PAGE_SIZE = 10;
/** 设置里允许的上限：再大等于全展开，没有单独保留的理由，同时避免脏配置写成 1e9。 */
export const MAX_SIDEBAR_PAGE_SIZE = 500;

/** 把设置值 / IPC 入参夹成可用步长：非数字回落 fallback，0 合法（= 全部）。 */
export function normalizeSidebarPageSize(value: number | undefined, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(MAX_SIDEBAR_PAGE_SIZE, Math.max(0, Math.trunc(value)));
}

/** 首屏可见条数：步长 0 时等于「全部」。 */
export function initialVisibleCount(pageSize: number): number {
	return pageSize > 0 ? pageSize : Number.MAX_SAFE_INTEGER;
}

/**
 * 实际可见条数：显式展开条数优先，但步长 0（= 展开全部）必须压过旧的手动展开值。
 * 不然用户先把一个项目「查看更多」到 20 条、再把步长改成 0，会看到还是 20 条（设置看似无效）。
 */
export function resolveVisibleCount(override: number | undefined, pageSize: number): number {
	if (pageSize <= 0) return Number.MAX_SAFE_INTEGER;
	return override ?? pageSize;
}

/** 「查看更多」后的可见条数：步长 0 时封顶在「全部」（此时按钮本不该出现）。 */
export function growVisibleCount(current: number, pageSize: number, total?: number): number {
	const step = pageSize > 0 ? pageSize : Number.MAX_SAFE_INTEGER;
	const next = Math.min(current + step, Number.MAX_SAFE_INTEGER);
	return total === undefined ? next : Math.min(next, Math.max(0, total));
}

/** 是否给出「收起」入口：步长 0 时收起与展开等价，不给。 */
export function canCollapseVisible(pageSize: number, visibleCount: number): boolean {
	return pageSize > 0 && visibleCount > initialVisibleCount(pageSize);
}
