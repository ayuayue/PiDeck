/**
 * 侧栏「当前电脑」是视图过滤，不是第二份项目树。
 *
 * `local` 看本机（含 WSL 和内置 Chat）；`host:<hostId>` 只看登记在这台 SSH 主机上的项目。
 * 会话挂在项目上，所以过滤项目就过滤了它的会话。范围只记在本机会话里，不进 settings.json。
 */
import { isRemoteProject } from "../../../../shared/projectLocation";
import type { Project } from "../../../../shared/types/project";

export const COMPUTER_SCOPE_LOCAL = "local";

export type ComputerScope = typeof COMPUTER_SCOPE_LOCAL | `host:${string}`;

export function computerScopeForHost(hostId: string): ComputerScope {
	return `host:${hostId}`;
}

export function hostIdFromComputerScope(scope: ComputerScope): string | null {
	return scope === COMPUTER_SCOPE_LOCAL ? null : scope.slice("host:".length);
}

/** 当前范围是否包含这个项目。Chat 跟本机走，不跟某一台远程电脑走。 */
export function projectMatchesComputerScope(project: Project, scope: ComputerScope): boolean {
	if (scope === COMPUTER_SCOPE_LOCAL) return !isRemoteProject(project);
	const hostId = hostIdFromComputerScope(scope);
	return isRemoteProject(project) && project.locator.hostId === hostId;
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
