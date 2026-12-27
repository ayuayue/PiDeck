/**
 * 侧栏对会话分组 store 的写入封装。
 *
 * 宿主 IPC 的 sessionGroups.save 是整组替换：这里用一条串行队列 + 每次写入前 list()
 * 读取最新列表，避免快速连续拖入/保存时旧快照覆盖新快照，也尽量少覆盖分组插件页
 * 写入的其它字段（只按当前 group 组新 payload）。
 */
import type { Project, SessionGroup, SessionGroupScope, SessionRecord } from "../../../../shared/types";
import { desktopApi } from "../../desktopApi";
import { applySessionGroupMembership, nextSessionGroupColor, normalizeSessionGroupName, sessionGroupDirKeyForSession } from "./sessionGroupOps";

let writeChain: Promise<unknown> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
	const run = writeChain.then(task, task);
	writeChain = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

/** 在最新分组列表上按 id 找组并原子地保存更新后的整组。未找到时抛稳定错误码。 */
async function saveGroupById(groupId: string, build: (group: SessionGroup) => SessionGroup, noopWhen?: (group: SessionGroup) => boolean): Promise<{ changed: boolean; group: SessionGroup | null }> {
	const groups = await desktopApi.sessionGroups.list();
	const existing = groups.find((group) => group.id === groupId) ?? null;
	if (!existing) throw new Error("session-group-not-found");
	if (noopWhen?.(existing)) return { changed: false, group: existing };
	const next = build(existing);
	await desktopApi.sessionGroups.save({ id: next.id, name: next.name, color: next.color, createdAt: next.createdAt, sessionIds: next.sessionIds, dirs: next.dirs, ...(next.scope ? { scope: next.scope } : {}) });
	return { changed: true, group: next };
}

/** 新建空分组：自动取下一个默认色标；名称超长按宿主上限截断，空名拒绝。 */
export function createSessionGroup(rawName: string, scope: SessionGroupScope): Promise<SessionGroup[]> {
	const name = normalizeSessionGroupName(rawName);
	if (!name) return Promise.reject(new Error("invalid-session-group"));
	return enqueueWrite(async () => {
		const groups = await desktopApi.sessionGroups.list();
		return desktopApi.sessionGroups.save({ name, color: nextSessionGroupColor(groups), sessionIds: [], dirs: [], scope });
	});
}

/** 拖入会话：追加到最新 group.sessionIds；若组有目录范围则同步并入该会话目录。 */
export function addSessionToGroup(groupId: string, sessionId: string, session?: SessionRecord, project?: Project): Promise<{ changed: boolean; groupName?: string }> {
	if (!sessionId) return Promise.reject(new Error("invalid-session-group"));
	return enqueueWrite(async () => {
		const dirKey = sessionGroupDirKeyForSession(session ?? { projectId: project?.id ?? "" }, project);
		const result = await saveGroupById(
			groupId,
			(group) => {
				const payload = applySessionGroupMembership(group, { addSessionIds: [sessionId], addDirKeys: dirKey ? [dirKey] : [] });
				return { ...group, sessionIds: payload.sessionIds ?? [], dirs: payload.dirs ?? [] };
			},
			(group) => group.sessionIds.includes(sessionId),
		);
		return { changed: result.changed, groupName: result.group?.name };
	});
}
