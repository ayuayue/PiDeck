/**
 * 会话 / 目录 / 消息缓存的**状态容器**与目录写入动作。
 *
 * 从 `session-atoms.ts` 原样搬家而来（拆分，行为零变化）：记录表、项目索引、当前会话、
 * Tab 栏、已停止标记、消息缓存与 LRU、加载态，以及 replace/upsert/setLoadState 这类
 * 不依赖运行时事件的写 atom。分页提交时也读取运行时绑定，事件机仍由入口管理。
 * 入口 `session-atoms.ts` 用 `export *` 转出，所有既有 import 不变。
 */
import { atom } from "jotai";
import type { SessionRecord } from "../../../shared/types";
import { sameProjectSessionList } from "../utils/sessionRecordIdentity";
import { excludeSideTaskSessionIds, isSideTaskSession } from "../utils/sessionTabs";
import type { SessionLoadState, SessionMessageCacheEntry, SessionRuntimeViewState } from "./session-atoms-types";

export const sessionRuntimeByIdAtom = atom<Record<string, SessionRuntimeViewState>>({});
export const sessionRecordsAtom = atom<Record<string, SessionRecord>>({});
/** IDs detached from an in-memory runtime; rejects late catalog refreshes for them. */
export const discardedTransientSessionIdsAtom = atom<Set<string>>(new Set<string>());
export const sessionIdsByProjectAtom = atom<Record<string, string[]>>({});

/** 侧边任务面板当前展示的会话 id（与主区 currentSessionId 正交）。 */
export const sideTaskActiveIdAtom = atom<string | null>(null);
/** 状态层请求展开右侧「侧边任务」面板的一次性信号（递增计数，供抽屉 hook 消费）。 */
export const sideTaskPanelOpenRequestAtom = atom(0);

type SessionAtomAction<T> = T | ((prev: T) => T);
const currentSessionIdBaseAtom = atom<string | undefined>(undefined);
const sessionTabIdsBaseAtom = atom<string[]>([]);

/**
 * 主工作区当前会话（写入边界硬不变量）：
 * 带 sideTask 标记的会话在任何写路径（hook、组件、store.set、函数式 updater）下都写不进主区当前会话；
 * 写入被同步改道到侧边任务面板选中态 + 面板展开请求，主区状态连一帧脏值都不会出现。
 * 释放标记（sideTask 清空）后即为普通会话，正常写入。
 */
export const currentSessionIdAtom = atom(
	(get) => get(currentSessionIdBaseAtom),
	(get, set, update: SessionAtomAction<string | undefined>) => {
		const current = get(currentSessionIdBaseAtom);
		const next = typeof update === "function" ? update(current) : update;
		if (next && isSideTaskSession(get(sessionRecordsAtom)[next])) {
			set(sideTaskActiveIdAtom, next);
			set(sideTaskPanelOpenRequestAtom, get(sideTaskPanelOpenRequestAtom) + 1);
			return;
		}
		if (!Object.is(next, current)) set(currentSessionIdBaseAtom, next);
	},
);

/** 会话 Tab 栏（浏览器式多 Tab）：按打开顺序排列的会话 id 列表。
 *  关闭 Tab 只从列表移除，不 kill Agent；再次打开同一会话时复用已绑定运行时。
 *  状态层只读/只写不含 sideTask 会话的投影：任何直写或后续记录打标都不会让侧边任务进主区 Tab。 */
export const sessionTabIdsAtom = atom(
	(get) => excludeSideTaskSessionIds(get(sessionTabIdsBaseAtom), get(sessionRecordsAtom)),
	(get, set, update: SessionAtomAction<string[]>) => {
		const current = get(sessionTabIdsAtom);
		const next = typeof update === "function" ? update(current) : update;
		const filtered = excludeSideTaskSessionIds(next, get(sessionRecordsAtom));
		if (!Object.is(filtered, get(sessionTabIdsBaseAtom))) set(sessionTabIdsBaseAtom, filtered);
	},
);
/**
 * 运行时已停止（detach）的会话 id：消息缓存不再享受「打开 Tab 无条件保护」。
 * 重新绑定运行时（懒启动 / 重启 / 发送前绑定）或删除会话时清除。
 */
export const stoppedSessionIdsAtom = atom<Set<string>>(new Set<string>());
export const sessionMessagesCacheAtom = atom<Record<string, SessionMessageCacheEntry>>({});
export const sessionMessageLruAtom = atom<string[]>([]);
export const sessionMessageLoadStateAtom = atom<Record<string, SessionLoadState>>({});
export const sessionCatalogLoadStateAtom = atom<Record<string, SessionLoadState>>({});
export const currentSessionAtom = atom((get) => {
	const sessionId = get(currentSessionIdAtom);
	return sessionId ? get(sessionRecordsAtom)[sessionId] : undefined;
});
export const currentSessionMessagesAtom = atom((get) => {
	const sessionId = get(currentSessionIdAtom);
	return sessionId ? (get(sessionMessagesCacheAtom)[sessionId]?.messages ?? []) : [];
});
export const replaceProjectSessionsAtom = atom(null, (get, set, input: { projectId: string; sessions: SessionRecord[] }) => {
	const discardedTransientIds = get(discardedTransientSessionIdsAtom);
	// A close can race a catalog scan that started before the runtime detached.
	// Do not let that stale response resurrect a no-session row in the sidebar.
	const sessions = input.sessions.filter((session) => !session.noSession || !discardedTransientIds.has(session.id));
	const previousIds = get(sessionIdsByProjectAtom)[input.projectId] ?? [];
	// 轮询刷新绝大多数轮次内容未变；此时保持 atom 引用稳定，避免整棵侧栏重渲染。
	if (sameProjectSessionList(previousIds, get(sessionRecordsAtom), sessions)) return;
	const nextIds = sessions.map((session) => session.id);
	const nextIdSet = new Set(nextIds);
	const nextRecords = { ...get(sessionRecordsAtom) };
	// 当前选中会话的记录被目录刷新移除（删除/归档/外部同步）时，同步清空选中：
	// 否则 stale currentSessionId 会让后续 catalog-update（切换后端/来源、发送）在
	// 主进程查不到会话而报「会话不存在」。与 removeSessionStateAtom 的清理对齐。
	const currentSessionId = get(currentSessionIdAtom);
	for (const previousId of previousIds) {
		if (!nextIdSet.has(previousId)) {
			delete nextRecords[previousId];
			if (previousId === currentSessionId) {
				set(currentSessionIdAtom, undefined);
			}
		}
	}
	for (const session of sessions) nextRecords[session.id] = session;
	set(sessionRecordsAtom, nextRecords);
	set(sessionIdsByProjectAtom, {
		...get(sessionIdsByProjectAtom),
		[input.projectId]: nextIds,
	});
});

export const upsertSessionAtom = atom(null, (get, set, session: SessionRecord) => {
	if (session.noSession && get(discardedTransientSessionIdsAtom).has(session.id)) {
		const nextDiscarded = new Set(get(discardedTransientSessionIdsAtom));
		nextDiscarded.delete(session.id);
		set(discardedTransientSessionIdsAtom, nextDiscarded);
	}
	set(sessionRecordsAtom, {
		...get(sessionRecordsAtom),
		[session.id]: session,
	});
	const projectIds = get(sessionIdsByProjectAtom)[session.projectId] ?? [];
	if (!projectIds.includes(session.id)) {
		set(sessionIdsByProjectAtom, {
			...get(sessionIdsByProjectAtom),
			[session.projectId]: [session.id, ...projectIds],
		});
	}
});

export const setSessionCatalogLoadStateAtom = atom(null, (get, set, input: { projectId: string; state: SessionLoadState }) => {
	set(sessionCatalogLoadStateAtom, {
		...get(sessionCatalogLoadStateAtom),
		[input.projectId]: input.state,
	});
});

export const setSessionMessageLoadStateAtom = atom(null, (get, set, input: { sessionId: string; state: SessionLoadState }) => {
	set(sessionMessageLoadStateAtom, {
		...get(sessionMessageLoadStateAtom),
		[input.sessionId]: input.state,
	});
});
