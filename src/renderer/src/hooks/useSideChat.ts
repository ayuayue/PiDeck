import { useCallback, useEffect, useRef } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import type { AgentBackend, SessionModelPreference, SessionRecord } from "../../../shared/types";
import { buildSessionIdAliasMap, remapSessionIds } from "../../../shared/sessionIdAliases";
import {
	clearSideChatMetaForSessionAtom,
	clearSideChatRequestAtom,
	promoteSessionComposerStateAtom,
	promoteSessionMessagesCacheAtom,
	removeSessionComposerStateAtom,
	removeSessionStateAtom,
	sessionDraftByIdAtom,
	sessionMessageCacheBySessionIdAtomFamily,
	sessionRecordsAtom,
	setSessionDraftAtom,
	setSessionQuotesAtom,
	sideChatActiveIdAtom,
	sideChatIdsAtom,
	sideChatOriginByIdAtom,
	sideChatPendingContextByIdAtom,
	sideChatRequestAtom,
	sideChatSyncedTurnCountByIdAtom,
	upsertSessionAtom,
	type SideChatAskRequest,
} from "../atoms";
import { buildDraftWithAppendedQuote, buildQuoteToken, createQuoteId, extractQuoteTokens, pruneUnreferencedQuotes, type QuoteSnippet } from "../components/session/composer/quoteChip";
import { desktopApi as api } from "../desktopApi";
import { t } from "../i18n";
import { appendFileRefToDraft, buildSideChatContextBlock, resolveSideChatDisplayTitle, resolveSideChatTarget } from "../utils/sideChatPrompt";

export type SideChatCreateInput = {
	projectId?: string;
	originSessionId?: string;
	backend?: AgentBackend;
	acpToolId?: string;
	model?: SessionModelPreference;
	thinkingLevel?: string;
};

export type SideChatController = {
	open: boolean;
	ids: string[];
	activeId: string | null;
	select: (sessionId: string) => void;
	create: (input?: SideChatCreateInput) => Promise<SessionRecord | undefined>;
	promote: (sessionId: string) => Promise<void>;
	close: (sessionId: string) => Promise<void>;
	closeAll: () => Promise<void>;
	ask: (request: SideChatAskRequest) => Promise<void>;
};

const INHERITABLE_BACKENDS = new Set<AgentBackend>(["pi", "dsh", "acp"]);

function focusSideChatComposer() {
	const focusOnce = () => {
		const target = document.querySelector<HTMLElement>('[data-testid="side-chat-split-pane"] .composer-box .tiptap-composer-host [contenteditable], [data-testid="side-chat-split-pane"] .composer-box textarea');
		if (!target) return;
		target.focus();
		if (target instanceof HTMLTextAreaElement) {
			const end = target.value.length;
			target.setSelectionRange(end, end);
			return;
		}
		const selection = window.getSelection();
		if (!selection) return;
		const range = document.createRange();
		range.selectNodeContents(target);
		range.collapse(false);
		selection.removeAllRanges();
		selection.addRange(range);
	};
	requestAnimationFrame(() => {
		focusOnce();
		window.setTimeout(focusOnce, 60);
	});
}

/**
 * 中间栏一次性「侧边提问」分栏的状态机：
 * - 不进顶部常驻 Tab，不改主区 currentSessionId，并在左侧栏隐藏；
 * - 首轮悄悄带上来源主会话只读上下文，不污染用户气泡；
 * - 关闭标签或关闭分栏即彻底清理会话状态与底层记录。
 */
export function useSideChat(options: { backend: AgentBackend; activeProjectId?: string; activeSessionId?: string; showToast: (message: string, duration?: number) => void; onPromoteToSession?: (projectId: string, sessionId: string) => unknown | Promise<unknown> }): SideChatController {
	const ids = useAtomValue(sideChatIdsAtom);
	const activeId = useAtomValue(sideChatActiveIdAtom);
	const pendingRequest = useAtomValue(sideChatRequestAtom);
	const setIds = useSetAtom(sideChatIdsAtom);
	const setActiveId = useSetAtom(sideChatActiveIdAtom);
	const clearRequest = useSetAtom(clearSideChatRequestAtom);
	const upsertSession = useSetAtom(upsertSessionAtom);
	const promoteComposerState = useSetAtom(promoteSessionComposerStateAtom);
	const promoteMessagesCache = useSetAtom(promoteSessionMessagesCacheAtom);
	const removeSessionState = useSetAtom(removeSessionStateAtom);
	const removeSessionComposerState = useSetAtom(removeSessionComposerStateAtom);
	const sessionRecords = useAtomValue(sessionRecordsAtom);
	const store = useStore();
	const creatingRef = useRef(false);
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const idsRef = useRef(ids);
	idsRef.current = ids;
	const activeIdRef = useRef(activeId);
	activeIdRef.current = activeId;

	useEffect(() => {
		const currentIds = idsRef.current;
		if (currentIds.length === 0) return;
		const aliases = buildSessionIdAliasMap(Object.values(sessionRecords));
		if (aliases.size === 0) return;

		for (const id of currentIds) {
			const nextId = aliases.get(id);
			if (nextId && nextId !== id) {
				promoteMessagesCache({ fromSessionId: id, toSessionId: nextId });
				promoteComposerState({ fromSessionId: id, toSessionId: nextId });
			}
		}

		setIds((previous) => {
			const remapped = remapSessionIds(previous, aliases);
			return remapped === previous ? previous : [...remapped];
		});
		setActiveId((current) => (current ? (aliases.get(current) ?? current) : current));

		const currentOrigins = store.get(sideChatOriginByIdAtom);
		let originsChanged = false;
		const nextOrigins: Record<string, string> = {};
		for (const [key, value] of Object.entries(currentOrigins)) {
			const nextKey = aliases.get(key) ?? key;
			const nextValue = aliases.get(value) ?? value;
			if (nextKey !== key || nextValue !== value) originsChanged = true;
			nextOrigins[nextKey] = nextValue;
		}
		if (originsChanged) store.set(sideChatOriginByIdAtom, nextOrigins);

		const currentPending = store.get(sideChatPendingContextByIdAtom);
		let pendingChanged = false;
		const nextPending: Record<string, string> = {};
		for (const [key, value] of Object.entries(currentPending)) {
			const nextKey = aliases.get(key) ?? key;
			if (nextKey !== key) pendingChanged = true;
			nextPending[nextKey] = value;
		}
		if (pendingChanged) store.set(sideChatPendingContextByIdAtom, nextPending);

		const currentSynced = store.get(sideChatSyncedTurnCountByIdAtom);
		let syncedChanged = false;
		const nextSynced: Record<string, number> = {};
		for (const [key, value] of Object.entries(currentSynced)) {
			const nextKey = aliases.get(key) ?? key;
			if (nextKey !== key) syncedChanged = true;
			nextSynced[nextKey] = Math.max(nextSynced[nextKey] ?? 0, value);
		}
		if (syncedChanged) store.set(sideChatSyncedTurnCountByIdAtom, nextSynced);
	}, [promoteComposerState, promoteMessagesCache, sessionRecords, setActiveId, setIds, store]);

	const select = useCallback((sessionId: string) => setActiveId(sessionId), [setActiveId]);

	const create = useCallback(
		async (input: SideChatCreateInput = {}) => {
			const originSessionId = input.originSessionId ?? optionsRef.current.activeSessionId;
			const originRecord = originSessionId ? store.get(sessionRecordsAtom)[originSessionId] : undefined;
			const projectId = input.projectId ?? originRecord?.projectId ?? optionsRef.current.activeProjectId;
			if (!projectId || creatingRef.current) return undefined;
			creatingRef.current = true;
			try {
				const inheritedBackend = originRecord?.backend && INHERITABLE_BACKENDS.has(originRecord.backend) ? originRecord.backend : undefined;
				const resolvedBackend = input.backend ?? inheritedBackend ?? optionsRef.current.backend;
				const resolvedAcpToolId = input.acpToolId ?? (resolvedBackend === "acp" ? originRecord?.acpToolId : undefined);
				const resolvedModel = input.model ?? (resolvedBackend === originRecord?.backend ? originRecord?.model : undefined);
				const resolvedThinkingLevel = input.thinkingLevel ?? (resolvedBackend === originRecord?.backend ? originRecord?.thinkingLevel : undefined);

				const record = await api.sessions.createDraft({
					projectId,
					title: t("sideChat.newQuestion"),
					backend: resolvedBackend,
					...(resolvedAcpToolId ? { acpToolId: resolvedAcpToolId } : {}),
					...(resolvedModel ? { model: resolvedModel } : {}),
					...(resolvedThinkingLevel ? { thinkingLevel: resolvedThinkingLevel } : {}),
				});
				upsertSession(record);
				setIds((current) => [...current, record.id]);
				setActiveId(record.id);
				if (originSessionId) {
					store.set(sideChatOriginByIdAtom, {
						...store.get(sideChatOriginByIdAtom),
						[record.id]: originSessionId,
					});
					const originMessages = store.get(sessionMessageCacheBySessionIdAtomFamily(originSessionId))?.messages;
					const context = buildSideChatContextBlock(originMessages, {
						title: t("sideChat.contextTitle"),
						userLabel: t("sideChat.contextUser"),
						assistantLabel: t("sideChat.contextAssistant"),
					});
					if (context) {
						store.set(sideChatPendingContextByIdAtom, {
							...store.get(sideChatPendingContextByIdAtom),
							[record.id]: context,
						});
					}
				}
				return record;
			} catch (error) {
				optionsRef.current.showToast(error instanceof Error ? error.message : String(error), 4000);
				return undefined;
			} finally {
				creatingRef.current = false;
			}
		},
		[setActiveId, setIds, store, upsertSession],
	);

	const ask = useCallback(
		async (request: SideChatAskRequest) => {
			const originSessionId = request.originSessionId ?? optionsRef.current.activeSessionId ?? undefined;
			const originRecord = originSessionId ? store.get(sessionRecordsAtom)[originSessionId] : undefined;
			const projectId = request.projectId ?? originRecord?.projectId ?? optionsRef.current.activeProjectId;
			if (!projectId) return;

			const recordsById = store.get(sessionRecordsAtom);
			const hasMessagesById: Record<string, boolean> = {};
			for (const id of idsRef.current) {
				const messages = store.get(sessionMessageCacheBySessionIdAtomFamily(id))?.messages;
				const record = recordsById[id];
				hasMessagesById[id] = Boolean((messages && messages.length > 0) || record?.status === "active");
			}

			let targetId = resolveSideChatTarget({
				originSessionId,
				sideTaskIds: idsRef.current,
				originBySideTaskId: store.get(sideChatOriginByIdAtom),
				activeSideChatId: activeIdRef.current,
				hasMessagesById,
				forceNew: request.forceNew,
			});
			if (targetId) {
				setActiveId(targetId);
			} else {
				const created = await create({ projectId, originSessionId });
				targetId = created?.id ?? null;
			}
			if (!targetId) return;

			const quoteText = request.quoteText?.trim();
			if (quoteText) {
				const snippet: QuoteSnippet = {
					id: createQuoteId(),
					text: quoteText,
					messageId: request.messageId ?? "",
					createdAt: Date.now(),
				};
				const nextDraft = buildDraftWithAppendedQuote(store.get(sessionDraftByIdAtom)[targetId] ?? "", buildQuoteToken(snippet.id));
				const referencedIds = new Set(extractQuoteTokens(nextDraft).map((occurrence) => occurrence.id));
				store.set(setSessionQuotesAtom, {
					sessionId: targetId,
					value: (current) => ({
						...pruneUnreferencedQuotes(current, referencedIds),
						[snippet.id]: snippet,
					}),
				});
				store.set(setSessionDraftAtom, { sessionId: targetId, value: nextDraft });
			}

			const fileRef = request.fileRef?.trim();
			if (fileRef) {
				store.set(setSessionDraftAtom, {
					sessionId: targetId,
					value: (current) => appendFileRefToDraft(current, fileRef),
				});
			}

			focusSideChatComposer();
		},
		[create, setActiveId, store],
	);

	useEffect(() => {
		if (!pendingRequest) return;
		clearRequest();
		void ask(pendingRequest);
	}, [ask, clearRequest, pendingRequest]);

	const promote = useCallback(
		async (sessionId: string) => {
			const record = store.get(sessionRecordsAtom)[sessionId];
			if (!record) return;
			const messages = store.get(sessionMessageCacheBySessionIdAtomFamily(sessionId))?.messages;
			const defaultTitle = t("sideChat.newQuestion");
			const cleanTitle = resolveSideChatDisplayTitle(record.title, messages, defaultTitle);
			if (cleanTitle && cleanTitle !== record.title && cleanTitle !== defaultTitle) {
				const updated = await api.sessions.updateRecord(sessionId, { title: cleanTitle }).catch(() => undefined);
				if (updated) upsertSession(updated);
			}
			// 只解除侧边隐藏与来源跟踪，保留底层会话记录与活跃运行时，随后直接开进主工作区与左栏。
			// 转正后左侧栏与主区 Tab 会立即出现该会话，不额外弹右上角通知以免遮挡顶栏按钮。
			store.set(clearSideChatMetaForSessionAtom, sessionId);
			await optionsRef.current.onPromoteToSession?.(record.projectId, sessionId);
		},
		[store, upsertSession],
	);

	const close = useCallback(
		async (sessionId: string) => {
			removeSessionState(sessionId);
			removeSessionComposerState(sessionId);
			void api.sessions.deleteRecord(sessionId).catch(() => undefined);
		},
		[removeSessionComposerState, removeSessionState],
	);

	const closeAll = useCallback(async () => {
		const closing = [...idsRef.current];
		setIds([]);
		setActiveId(null);
		for (const sessionId of closing) {
			removeSessionState(sessionId);
			removeSessionComposerState(sessionId);
			void api.sessions.deleteRecord(sessionId).catch(() => undefined);
		}
	}, [removeSessionComposerState, removeSessionState, setActiveId, setIds]);

	return {
		open: ids.length > 0,
		ids,
		activeId,
		select,
		create,
		promote,
		close,
		closeAll,
		ask,
	};
}
