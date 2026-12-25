import { atom } from "jotai";
import { buildSessionIdAliasMap } from "../../../shared/sessionIdAliases";
import { sessionRecordsAtom } from "./session-atoms";
import { registerSessionDisposalAtom } from "./session-family-registry";

export type SideChatAskRequest = {
	originSessionId?: string | null;
	projectId?: string | null;
	quoteText?: string;
	messageId?: string | null;
	fileRef?: string;
	forceNew?: boolean;
};

/** 当前打开在中间栏侧边提问分栏中的临时会话 id 列表。 */
export const sideChatIdsAtom = atom<string[]>([]);

/** 中间栏侧边提问分栏当前激活的会话 id。 */
export const sideChatActiveIdAtom = atom<string | null>(null);

/** 侧边会话 → 发起它的来源主会话 id（供同源复用、按主会话显隐与「带回主线」使用）。 */
export const sideChatOriginByIdAtom = atom<Record<string, string>>({});

/** 主会话 id → 该主会话下当前激活的侧边会话 id。 */
export const sideChatActiveByOriginAtom = atom<Record<string, string>>({});

/** 主会话 id → 用户离开该主会话时是否偏好展开其侧边提问面板（用于切回时自动恢复）。 */
export const sideChatPreferredOpenByOriginAtom = atom<Record<string, boolean>>({});

/** 侧边会话 → 首轮发送前待注入的主会话只读上下文块（发送成功后消费清除）。 */
export const sideChatPendingContextByIdAtom = atom<Record<string, string>>({});

/** 侧边会话 → 已带回主线输入框的完整问答轮次数（用于增量带回与防重）。 */
export const sideChatSyncedTurnCountByIdAtom = atom<Record<string, number>>({});

/** 划选「侧边提问」单次请求信号；由 useSideChat 消费后立即清空。 */
export const sideChatRequestAtom = atom<SideChatAskRequest | null>(null);

const EMPTY_HIDDEN_SIDE_CHAT_IDS: ReadonlySet<string> = new Set();

/**
 * 左侧栏隐藏集合：同步包含当前打开的侧边会话 id 及其归并后的规范 id，
 * 避免首轮发送触发 catalog 身份归并时，侧边会话闪进左侧栏列表。
 */
export const sideChatHiddenIdSetAtom = atom<ReadonlySet<string>>((get) => {
	const ids = get(sideChatIdsAtom);
	if (ids.length === 0) return EMPTY_HIDDEN_SIDE_CHAT_IDS;
	const hidden = new Set(ids);
	const aliases = buildSessionIdAliasMap(Object.values(get(sessionRecordsAtom)));
	for (const id of ids) {
		const canonical = aliases.get(id);
		if (canonical) hidden.add(canonical);
	}
	return hidden;
});

export const openSideChatAtom = atom(null, (_get, set, request: SideChatAskRequest) => {
	set(sideChatRequestAtom, request);
});

export const clearSideChatRequestAtom = atom(null, (_get, set) => {
	set(sideChatRequestAtom, null);
});

export const setSideChatPreferredOpenAtom = atom(null, (get, set, update: { originSessionId: string; open: boolean }) => {
	if (!update.originSessionId) return;
	const current = get(sideChatPreferredOpenByOriginAtom);
	if (current[update.originSessionId] === update.open) return;
	if (!update.open && !(update.originSessionId in current)) return;
	set(sideChatPreferredOpenByOriginAtom, { ...current, [update.originSessionId]: update.open });
});

export const clearSideChatMetaForSessionAtom = atom(null, (get, set, sessionId: string) => {
	const currentIds = get(sideChatIdsAtom);
	const nextIds = currentIds.includes(sessionId) ? currentIds.filter((id) => id !== sessionId) : currentIds;
	if (nextIds !== currentIds) {
		set(sideChatIdsAtom, nextIds);
	}

	const origins = get(sideChatOriginByIdAtom);
	const origin = origins[sessionId];
	let nextOrigins = origins;
	if (sessionId in origins) {
		nextOrigins = { ...origins };
		delete nextOrigins[sessionId];
		set(sideChatOriginByIdAtom, nextOrigins);
	}

	const remainingForOrigin = origin ? nextIds.filter((id) => nextOrigins[id] === origin) : [];
	if (get(sideChatActiveIdAtom) === sessionId) {
		set(sideChatActiveIdAtom, remainingForOrigin.at(-1) ?? nextIds.at(-1) ?? null);
	}

	const activeByOrigin = get(sideChatActiveByOriginAtom);
	let activeByOriginChanged = false;
	const nextActiveByOrigin = { ...activeByOrigin };
	if (origin && nextActiveByOrigin[origin] === sessionId) {
		activeByOriginChanged = true;
		const fallback = remainingForOrigin.at(-1);
		if (fallback) nextActiveByOrigin[origin] = fallback;
		else delete nextActiveByOrigin[origin];
	}
	if (sessionId in nextActiveByOrigin) {
		activeByOriginChanged = true;
		delete nextActiveByOrigin[sessionId];
	}
	if (activeByOriginChanged) {
		set(sideChatActiveByOriginAtom, nextActiveByOrigin);
	}

	const preferredByOrigin = get(sideChatPreferredOpenByOriginAtom);
	let preferredChanged = false;
	const nextPreferredByOrigin = { ...preferredByOrigin };
	if (origin && remainingForOrigin.length === 0 && origin in nextPreferredByOrigin) {
		preferredChanged = true;
		delete nextPreferredByOrigin[origin];
	}
	if (sessionId in nextPreferredByOrigin) {
		preferredChanged = true;
		delete nextPreferredByOrigin[sessionId];
	}
	if (preferredChanged) {
		set(sideChatPreferredOpenByOriginAtom, nextPreferredByOrigin);
	}

	const pending = get(sideChatPendingContextByIdAtom);
	if (sessionId in pending) {
		const next = { ...pending };
		delete next[sessionId];
		set(sideChatPendingContextByIdAtom, next);
	}
	const synced = get(sideChatSyncedTurnCountByIdAtom);
	if (sessionId in synced) {
		const next = { ...synced };
		delete next[sessionId];
		set(sideChatSyncedTurnCountByIdAtom, next);
	}
});

registerSessionDisposalAtom(clearSideChatMetaForSessionAtom);
