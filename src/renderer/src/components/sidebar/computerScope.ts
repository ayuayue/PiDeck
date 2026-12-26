/**
 * 侧栏「当前电脑」是视图过滤，不是第二份项目树。
 *
 * `local` 看本机（含 WSL、SSH 项目和内置 Chat）。`computer:<id>` 看另一台已配对 PiDeck，
 * 项目来自那台机器的 Web 状态，不混进本机项目树。范围只记在本机会话里，不进 settings.json。
 */
import type { Project } from "../../../../shared/types/project";

export const COMPUTER_SCOPE_LOCAL = "local";

export type ComputerScope = typeof COMPUTER_SCOPE_LOCAL | `computer:${string}`;

export function computerScopeForRemote(computerId: string): ComputerScope {
	return `computer:${computerId}`;
}

export function remoteComputerIdFromScope(scope: ComputerScope): string | null {
	return scope === COMPUTER_SCOPE_LOCAL ? null : scope.slice("computer:".length);
}

/** 本机范围包含本机和 SSH 项目。远程电脑范围不使用本机项目树。 */
export function projectMatchesComputerScope(project: Project, scope: ComputerScope): boolean {
	return scope === COMPUTER_SCOPE_LOCAL;
}

export function projectsInComputerScope(projects: readonly Project[], scope: ComputerScope): Project[] {
	return projects.filter((project) => projectMatchesComputerScope(project, scope));
}

/** 找不到项目时不放进来：活动页不能把未知项目的会话算进当前电脑。 */
export function projectIdsInComputerScope(projectIds: readonly string[], projectsById: ReadonlyMap<string, Project>, scope: ComputerScope): string[] {
	return projectIds.filter((projectId) => {
		const project = projectsById.get(projectId);
		return project !== undefined && projectMatchesComputerScope(project, scope);
	});
}

export function emptyProjectsCopyKey(scope: ComputerScope): "sidebar.emptyProjectsDesc" | "sidebar.computer.emptyRemote" {
	return scope === COMPUTER_SCOPE_LOCAL ? "sidebar.emptyProjectsDesc" : "sidebar.computer.emptyRemote";
}

export function isRemoteComputerScope(scope: ComputerScope): boolean {
	return remoteComputerIdFromScope(scope) !== null;
}
