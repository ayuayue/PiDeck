import type { Stats } from "node:fs";
import type { SessionDisplayEntry, SessionDisplayIndex } from "../SessionHistoryReader";

export type BuiltIndex = { index: SessionDisplayIndex; source: "sidecar" | "rebuild" };

/**
 * 共享单文件冷建，不共享祖先递归、发布权或插件预算。每位调用者先 stat；
 * 换版不等旧任务，旧任务结算也不能清掉新任务。成功与失败都不在这里留缓存。
 */
export class SessionIndexBuilds {
	private readonly active = new Map<string, { version: Stats; forceScan?: boolean; build: () => Promise<BuiltIndex>; result: Promise<BuiltIndex> }>();

	read(path: string, version: Stats, build: () => Promise<BuiltIndex>, forceScan?: boolean): Promise<BuiltIndex> {
		const current = this.active.get(path);
		if (current && (forceScan === undefined ? current.build === build : current.forceScan === true || current.forceScan === forceScan)) {
			const old = current.version;
			if (old.size === version.size && old.mtimeMs === version.mtimeMs && old.ctimeMs === version.ctimeMs && old.dev === version.dev && old.ino === version.ino) return current.result;
		}
		const result = build().finally(() => {
			if (this.active.get(path)?.result === result) this.active.delete(path);
		});
		this.active.set(path, { version, forceScan, build, result });
		return result;
	}
}

/** 从最后 entry 沿 parentId 回溯活动分支（与 JSONL 语义一致：leaf 沿父链到 root）。 */
export function traceActiveBranch(entries: Map<string, SessionDisplayEntry>, lastEntryId: string | undefined): SessionDisplayEntry[] {
	const activeBranch: SessionDisplayEntry[] = [];
	const seen = new Set<string>();
	let current = lastEntryId ? entries.get(lastEntryId) : undefined;
	while (current && !seen.has(current.id)) {
		seen.add(current.id);
		activeBranch.push(current);
		current = current.parentId ? entries.get(current.parentId) : undefined;
	}
	activeBranch.reverse();
	return activeBranch;
}
