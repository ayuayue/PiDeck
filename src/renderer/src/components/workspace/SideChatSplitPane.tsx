import { useMemo } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { Check, CornerDownLeft, MessageSquarePlus, MessageSquareShare, Plus, Trash2 } from "lucide-react";
import { ChatSessionPane } from "../session/ChatSessionPane";
import { SessionPaneServicesProvider, type SessionPaneServices } from "../session/SessionPaneServices";
import { buildDraftWithAppendedQuote, buildQuoteToken, createQuoteId, extractQuoteTokens, pruneUnreferencedQuotes, type QuoteSnippet } from "../session/composer/quoteChip";
import type { SideChatController } from "../../hooks/useSideChat";
import { sessionDraftByIdAtom, sessionMessageCacheBySessionIdAtomFamily, sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, setSessionDraftAtom, setSessionQuotesAtom, sideChatOriginByIdAtom, sideChatSyncedTurnCountByIdAtom } from "../../atoms";
import { Button } from "../ui-shadcn/button";
import { t } from "../../i18n";
import { buildIncrementalSideChatSummary, extractCompletedSideChatTurns, resolveSideChatDisplayTitle } from "../../utils/sideChatPrompt";
import { sessionStatusBadge } from "../../utils/sessionStatusBadge";

/** Reactive title + status badge helper used by the unified right-sidebar tab bar. */
export function useSideChatTabMeta(sessionId: string) {
	const record = useAtomValue(sessionRecordByIdAtomFamily(sessionId));
	const cache = useAtomValue(sessionMessageCacheBySessionIdAtomFamily(sessionId));
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(sessionId));
	const label = resolveSideChatDisplayTitle(record?.title, cache?.messages, t("sideChat.newQuestion"));
	const badge = sessionStatusBadge(runtime?.status);
	return { label, badge };
}

/**
 * 统一右侧边栏内的「侧边提问」面板（已绑定主会话）：
 * - 顶栏 Tab 已收编进 WorkspaceDrawerRail，这里只保留轻量操作行（带回主线 / 转正 / 新建 / 删除）；
 * - 未发消息时展示居中轻引导、下方钉住正常输入框（首轮发出零跳变）；
 * - 复用 ChatSessionPane，同时将 promoteSessionToPermanent 置空，不污染主区 Tab 与左栏历史。
 */
export function SideChatSplitPane(props: { controller: SideChatController; paneServices: SessionPaneServices }) {
	const { ids, activeId, create, promote, close } = props.controller;
	const currentId = activeId && ids.includes(activeId) ? activeId : (ids.at(-1) ?? null);

	const paneServices = useMemo(() => ({ ...props.paneServices, promoteSessionToPermanent: () => {} }), [props.paneServices]);
	const currentRecord = useAtomValue(sessionRecordByIdAtomFamily(currentId ?? ""));
	const originById = useAtomValue(sideChatOriginByIdAtom);
	const originSessionId = currentId ? originById[currentId] : undefined;
	const originRecord = useAtomValue(sessionRecordByIdAtomFamily(originSessionId ?? ""));
	const currentCache = useAtomValue(sessionMessageCacheBySessionIdAtomFamily(currentId ?? ""));
	const currentRuntime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(currentId ?? ""));
	const syncedTurnCountById = useAtomValue(sideChatSyncedTurnCountByIdAtom);
	const setSyncedTurnCountById = useSetAtom(sideChatSyncedTurnCountByIdAtom);
	const setSessionDraft = useSetAtom(setSessionDraftAtom);
	const setSessionQuotes = useSetAtom(setSessionQuotesAtom);
	const store = useStore();

	const isRunning = currentRuntime?.status === "running" || currentRuntime?.status === "starting";
	const completedTurns = useMemo(() => extractCompletedSideChatTurns(currentCache?.messages), [currentCache?.messages]);
	const syncedCount = currentId ? (syncedTurnCountById[currentId] ?? 0) : 0;
	const pendingSync = useMemo(
		() =>
			buildIncrementalSideChatSummary(completedTurns, syncedCount, {
				formatHeader: ({ fromTurn, toTurn, topic }) => {
					const base = fromTurn === toTurn ? t("sideChat.syncHeaderSingle", { turn: fromTurn }) : t("sideChat.syncHeaderRange", { from: fromTurn, to: toTurn });
					return topic ? t("sideChat.syncHeaderJoin", { header: base, topic }) : base;
				},
				userLabel: t("sideChat.contextUser"),
				assistantLabel: t("sideChat.contextAssistant"),
			}),
		[completedTurns, syncedCount],
	);

	if (!currentId) return null;

	const defaultTitle = t("sideChat.newQuestion");
	const displayTitle = resolveSideChatDisplayTitle(currentRecord?.title, currentCache?.messages, defaultTitle);
	const hasConversation = Boolean((currentCache?.messages?.length ?? 0) > 0 || currentRecord?.status === "active");
	const handleInsertToOrigin = () => {
		if (!originSessionId || !pendingSync || isRunning) return;
		const snippet: QuoteSnippet = {
			id: createQuoteId(),
			text: pendingSync.text,
			messageId: "",
			createdAt: Date.now(),
		};
		const currentDraft = store.get(sessionDraftByIdAtom)[originSessionId] ?? "";
		const nextDraft = buildDraftWithAppendedQuote(currentDraft, buildQuoteToken(snippet.id));
		const referencedIds = new Set(extractQuoteTokens(nextDraft).map((occurrence) => occurrence.id));
		setSessionQuotes({
			sessionId: originSessionId,
			value: (current) => ({
				...pruneUnreferencedQuotes(current, referencedIds),
				[snippet.id]: snippet,
			}),
		});
		setSessionDraft({ sessionId: originSessionId, value: nextDraft });
		setSyncedTurnCountById((current) => ({ ...current, [currentId]: pendingSync.nextSyncedCount }));
	};

	const canInsert = Boolean(pendingSync && !isRunning);
	const insertShortLabel = !pendingSync ? t("sideChat.insertedToOriginShort") : syncedCount > 0 ? t("sideChat.insertDeltaToOriginShort", { count: pendingSync.deltaCount }) : t("sideChat.insertToOriginShort");
	const insertTooltip = !pendingSync ? t("sideChat.insertedToOriginHint") : syncedCount > 0 ? t("sideChat.insertDeltaToOrigin", { count: pendingSync.deltaCount }) : t("sideChat.insertToOrigin");
	const insertTooltipWithOrigin = originRecord ? t("sideChat.originActionTooltip", { action: insertTooltip, origin: originRecord.title || t("app.chatProject") }) : insertTooltip;

	const emptyState = (
		<div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 px-6 text-center select-none">
			<MessageSquarePlus size={22} className="text-muted-foreground/70" aria-hidden="true" />
			<p className="max-w-72 text-xs text-muted-foreground">{t("sideChat.emptyHint")}</p>
		</div>
	);

	return (
		<div className="chat-content-width @container flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg-page animate-pideck-surface-in" data-testid="side-chat-split-pane">
			<div className="grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-border-subtle/60 bg-transparent px-3 py-1.5">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-caption text-foreground/80">{t("sideChat.askSelection")}</span>
					<span className="min-w-0 truncate text-caption font-medium text-foreground" title={originRecord ? t("sideChat.originLabel", { title: originRecord.title || t("app.chatProject") }) : displayTitle}>
						{displayTitle}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{originSessionId && originRecord && completedTurns.length > 0 ? (
						<Button type="button" variant={canInsert ? "secondary" : "ghost"} size="sm" disabled={!canInsert} title={insertTooltipWithOrigin} aria-label={insertTooltipWithOrigin} data-testid="side-chat-insert-origin" className="h-7 shrink-0 gap-1 rounded-md px-2 text-caption" onClick={handleInsertToOrigin}>
							{!pendingSync ? <Check size={13} aria-hidden="true" /> : <CornerDownLeft size={13} aria-hidden="true" />}
							<span>{insertShortLabel}</span>
						</Button>
					) : null}
					{hasConversation ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							title={t("sideChat.promoteToSession")}
							aria-label={t("sideChat.promoteToSession")}
							data-testid="side-chat-promote"
							className="h-7 shrink-0 gap-1 rounded-md px-2 text-caption text-muted-foreground hover:bg-accent hover:text-foreground"
							onClick={() => void promote(currentId)}
						>
							<MessageSquareShare className="size-3.5 shrink-0" aria-hidden="true" />
							<span className="hidden @[380px]:inline">{t("sideChat.promoteToSessionShort")}</span>
						</Button>
					) : null}
					<Button type="button" variant="ghost" size="icon-sm" title={t("sideChat.newQuestion")} aria-label={t("sideChat.newQuestion")} data-testid="side-chat-new" className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => void create({ originSessionId })}>
						<Plus className="size-3.5" aria-hidden="true" />
					</Button>
					<Button type="button" variant="ghost" size="icon-sm" title={t("sideChat.deleteQuestion")} aria-label={t("sideChat.deleteQuestion")} data-testid="side-chat-delete" className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-destructive" onClick={() => void close(currentId)}>
						<Trash2 className="size-3.5" aria-hidden="true" />
					</Button>
				</div>
			</div>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
				<SessionPaneServicesProvider value={paneServices}>
					<ChatSessionPane sessionId={currentId} focused={false} active compact pinBottomComposer emptyStateOverride={emptyState} onFocusPane={() => {}} splitPane={false} />
				</SessionPaneServicesProvider>
			</div>
		</div>
	);
}
