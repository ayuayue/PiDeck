/**
 * 待办 / 子代理的显示策略（设置项 sessionStatusPlacement）。
 *
 * 纯函数无依赖：主进程 SettingsStore 用 parse 做磁盘值与写入值校验，
 * 渲染层 App 用 placementOnlyInOverview 决定输入框上方是否显示同类折叠条。
 */

/**
 * 二选一：
 * - composer（默认）：输入框上方与右侧抽屉「概要」都显示待办 / 子代理；
 * - overview-only：仅在右侧抽屉「概要」中显示，输入框上方不再显示。
 *
 * 旧值 "sidebar"（曾经的右侧边栏下半区）在解析时迁移为 "overview-only"：
 * 下半区面板已移除，原「只在右侧看」的用户语义保持不变。
 */
export type SessionStatusPlacement = "overview-only" | "composer";

export const DEFAULT_SESSION_STATUS_PLACEMENT: SessionStatusPlacement = "composer";

/** 磁盘 JSON 无类型，旧数据或坏值（含已移除的 "both"）一律回落默认，不抛错。 */
export function parseSessionStatusPlacement(value: unknown): SessionStatusPlacement {
	return value === "sidebar" || value === "overview-only" ? "overview-only" : DEFAULT_SESSION_STATUS_PLACEMENT;
}

/** 是否仅在右侧抽屉「概要」里显示（关闭输入框上方的待办 / 子代理条）。 */
export function placementOnlyInOverview(placement: SessionStatusPlacement): boolean {
	return placement === "overview-only";
}
