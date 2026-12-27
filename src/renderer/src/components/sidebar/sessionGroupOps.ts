/**
 * 侧栏会话分组的纯操作辅助（不碰 IPC / DOM，可单测）。
 *
 * 侧栏与插件页共用宿主 store 的整组 payload：写入前先 list() 拿最新数据，再只改本组的
 * 会话引用与目录范围，避免用页面里的旧快照覆盖其它字段。目录范围同步沿用插件页语义：
 * 组已有范围（dirs 非空）时把新会话所在目录并入，空数组仍表示不限目录。
 */
import { SESSION_GROUP_COLORS, SESSION_GROUP_DIRS_MAX_KEYS, SESSION_GROUP_NAME_MAX_CHARS, SESSION_GROUP_SESSION_LIMIT, type Project, type SaveSessionGroupInput, type SessionGroup, type SessionGroupColor, type SessionRecord } from "../../../../shared/types";
import { isRemoteProject } from "../../../../shared/projectLocation";

export type SessionGroupMembershipChanges = {
	addSessionIds?: readonly string[];
	removeSessionIds?: readonly string[];
	addDirKeys?: readonly string[];
};

/** 名称输入归一化：trim + 按宿主上限截断。 */
export function normalizeSessionGroupName(value: string): string {
	return value.trim().slice(0, SESSION_GROUP_NAME_MAX_CHARS);
}

/** 下一个默认色标：与插件页相同顺序循环。 */
export function nextSessionGroupColor(groups: readonly SessionGroup[]): SessionGroupColor {
	return SESSION_GROUP_COLORS[groups.length % SESSION_GROUP_COLORS.length] ?? SESSION_GROUP_COLORS[0];
}

/** 项目的目录 key（与宿主插件投影给 session.directory 的路径一致）。 */
export function sessionGroupDirKeyForProject(project: Project | undefined): string | undefined {
	if (!project) return undefined;
	const path = isRemoteProject(project) ? project.locator.remotePath : project.path;
	const trimmed = typeof path === "string" ? path.trim().slice(0, 200) : "";
	return trimmed || undefined;
}

/** 会话的目录归属 key；项目缺失时退回项目 id 占位，保持与插件页一致的可识别性。 */
export function sessionGroupDirKeyForSession(session: Pick<SessionRecord, "projectId"> | undefined, project: Project | undefined): string | undefined {
	const projectKey = sessionGroupDirKeyForProject(project);
	if (projectKey) return projectKey;
	if (project?.name) return ("name:" + project.name).slice(0, 200);
	if (session?.projectId) return ("project:" + session.projectId).slice(0, 200);
	return undefined;
}

/**
 * 在已有分组基础上应用成员增删，返回保存给宿主 store 的整组入参。
 * - 保留未涉及的引用（含暂时失效的引用），只移除调用方明确移出的 id；
 * - 新加入的 id 去重后追加（顺序不承载展示语义，展示仍按更新时间）；
 * - dirs 非空时并入新增会话的目录，空数组保持不限目录。
 */
export function applySessionGroupMembership(group: SessionGroup, changes: SessionGroupMembershipChanges): SaveSessionGroupInput {
	const remove = new Set(changes.removeSessionIds ?? []);
	const sessionIds = group.sessionIds.filter((id) => !remove.has(id));
	const seen = new Set(sessionIds);
	for (const id of changes.addSessionIds ?? []) {
		if (typeof id !== "string" || !id || seen.has(id)) continue;
		seen.add(id);
		sessionIds.push(id);
		if (sessionIds.length >= SESSION_GROUP_SESSION_LIMIT) break;
	}
	const dirs = [...group.dirs];
	if (dirs.length > 0) {
		const seenDirs = new Set(dirs);
		for (const raw of changes.addDirKeys ?? []) {
			if (typeof raw !== "string") continue;
			const key = raw.trim().slice(0, 200);
			if (!key || seenDirs.has(key)) continue;
			seenDirs.add(key);
			dirs.push(key);
			if (dirs.length >= SESSION_GROUP_DIRS_MAX_KEYS) break;
		}
	}
	return { id: group.id, name: group.name, color: group.color, createdAt: group.createdAt, sessionIds, dirs };
}
