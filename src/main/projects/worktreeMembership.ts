import type { LocalProject, Project } from "../../shared/types";
import { isLocalProject } from "../../shared/projectLocation";

/**
 * 工作区成员关系（worktree 子项目）的纯策略：
 * - 关闭工作区只是「取消父子挂靠」，子项目降级为顶级项目，**记录与 id 都保留**；
 * - 开启工作区 / 创建 worktree 时把目录登记为孩子：同路径已有记录就地复用并保留原 id。
 *
 * 为什么拆出来：ProjectStore 是存量巨文件（行数只准降），而这些是无需落盘语义的纯规则，
 * 可以脱离 store/Electron 单测。
 */

/** 把 parentId 名下所有 worktree 子项目降级为顶级项目；返回是否有变更。 */
export function detachWorktreeChildren(projects: Project[], parentId: string): boolean {
	let changed = false;
	for (const project of projects) {
		if (!isLocalProject(project) || project.worktreeParentId !== parentId) continue;
		delete project.worktreeParentId;
		changed = true;
	}
	return changed;
}

export type ClaimWorktreeChildResult = { project: LocalProject; created: boolean; changed: boolean };

/**
 * 就地把 `existing` 登记为 parentId 的 worktree 子项目；没有则用 `create()` 新建。
 * 已挂在该父项目下且环境一致时返回 changed:false（列表刷新不得制造无意义写盘）。
 * `created` 表示调用方需要把新记录推进 store 清单。
 */
export function claimWorktreeChild(existing: Project | undefined, parentId: string, options: { environment?: "windows" | "wsl"; normalizedPath: string }, create: () => LocalProject): ClaimWorktreeChildResult {
	if (!existing || !isLocalProject(existing)) {
		return { project: create(), created: true, changed: true };
	}
	if (existing.id === parentId) return { project: existing, created: false, changed: false };
	let changed = false;
	// 外部已有 worktree 可能曾作为顶级项目手动加入：补上父子关系，不动 id/会话归属。
	if (existing.worktreeParentId !== parentId) {
		existing.worktreeParentId = parentId;
		existing.pinned = false;
		changed = true;
	}
	if (options.environment !== undefined && (existing.environment ?? "windows") !== options.environment) {
		existing.environment = options.environment;
		changed = true;
	}
	if (existing.path !== options.normalizedPath) {
		existing.path = options.normalizedPath;
		changed = true;
	}
	return { project: existing, created: false, changed };
}
