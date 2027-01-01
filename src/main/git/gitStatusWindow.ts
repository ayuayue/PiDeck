import type { GitResourceGroupType, GitStatusCounts } from "../../shared/types/git";
import type { LocalGitResource, LocalGitResourceGroups } from "./localGitTypes";
import { gitResourceGroup, parsePorcelainStatus } from "./gitStatusParser";

/** 每次重新取同一个快照的前缀，不拼接两次 status。按冲突、暂存、工作区排序；
 * porcelain 同一路径的 X/Y 两条资源相邻，作为一个整体入窗，至多多显示一项。 */
export function statusWindow(raw: string, limit?: number, inScope?: (resource: LocalGitResource) => boolean) {
	const parsed = parsePorcelainStatus(raw);
	const resources = inScope ? parsed.filter(inScope) : parsed;
	const counts: GitStatusCounts = { merge: 0, index: 0, workingTree: 0, untracked: 0 };
	const groups: LocalGitResourceGroups = { merge: [], index: [], workingTree: [], untracked: [] };
	const bounded = limit !== undefined && resources.length > limit;
	const order: Record<GitResourceGroupType, number[]> = { merge: [], index: [], workingTree: [], untracked: [] };
	for (const [i, resource] of resources.entries()) {
		const key = gitResourceGroup(resource);
		counts[key]++;
		if (!bounded) groups[key].push(resource);
		else if (resources[i - 1]?.path !== resource.path) order[key].push(i);
	}
	if (!bounded) return { groups, truncated: false, counts };
	let shown = 0;
	for (const bucket of [order.merge, order.index, order.workingTree, order.untracked]) {
		for (const start of bucket) {
			if (shown >= limit) return { groups, truncated: true, counts };
			for (let i = start; i < resources.length && resources[i].path === resources[start].path; i++) {
				const resource = resources[i];
				groups[gitResourceGroup(resource)].push(resource);
				shown++;
			}
		}
	}
	return { groups, truncated: false, counts };
}
