import { useMemo } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { Check, CornerDownLeft, MessageSquarePlus, MessageSquareShare, Plus, Trash2, X } from "lucide-react";
import { AnimatedBadge } from "../motion/animated-badge";
import { ChatSessionPane } from "../session/ChatSessionPane";
import { SessionPaneServicesProvider, type SessionPaneServices } from "../session/SessionPaneServices";
import { buildDraftWithAppendedQuote, buildQuoteToken, createQuoteId, extractQuoteTokens, pruneUnreferencedQuotes, type QuoteSnippet } from "../session/composer/quoteChip";
import type { SideChatController } from "../../hooks/useSideChat";
import { sessionDraftByIdAtom, sessionMessageCacheBySessionIdAtomFamily, sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, setSessionDraftAtom, setSessionQuotesAtom, sideChatOriginByIdAtom, sideChatSyncedTurnCountByIdAtom } from "../../atoms";
import { Button } from "../ui-shadcn/button";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { buildIncrementalSideChatSummary, extractCompletedSideChatTurns, resolveSideChatDisplayTitle } from "../../utils/sideChatPrompt";
import { sessionStatusBadge } from "../../utils/sessionStatusBadge";
import { handleTabActivationKeys, isTabCloseActivationKey } from "../../utils/tabActivationKeys";
import { TAB_CLOSE_BUTTON_CLASS } from "../../utils/tabCloseButton";

const TAB_KEYBOARD_FOCUS_CLASS = "focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[var(--space-1)] has-[:focus-visible]:outline-ring";
const TAB_CLOSE_KEYBOARD_CLASS = "focus-visible:opacity-100 focus-visible:outline-none";

function SideChatTab(props: { sessionId: string; active: boolean; onSelect: (sessionId: string) => void; onClose: (sessionId: string) => void }) {
	const record = useAtomValue(sessionRecordByIdAtomFamily(props.sessionId));
	const cache = useAtomValue(sessionMessageCacheBySessionIdAtomFamily(props.sessionId));
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(props.sessionId));
	if (!record) return null;
	const label = resolveSideChatDisplayTitle(record.title, cache?.messages, t("sideChat.newQuestion"));
	const badge = sessionStatusBadge(runtime?.status);
	const select = () => props.onSelect(props.sessionId);
	const close = () => props.onClose(props.sessionId);
	return (
		<div
			role="tab"
			aria-selected={props.active}
			aria-label={label}
			title={label}
			tabIndex={0}
			data-testid={`side-chat-tab-${props.sessionId}`}
			className={cn(
				"group relative flex h-7 w-fit max-w-44 shrink-0 cursor-pointer select-none items-center rounded-md border border-transparent px-2 text-[length:var(--font-size-tab)] leading-(--line-height-tab) [-webkit-app-region:no-drag] transition-[color,background-color,border-color,box-shadow,transform] duration-base",
				TAB_KEYBOARD_FOCUS_CLASS,
				props.active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
			)}
			onClick={select}
			onAuxClick={(event) => {
				if (event.button === 1) close();
			}}
			onKeyDown={(event) => handleTabActivationKeys(event, { canClose: true, onSelect: select, onClose: close })}
		>
			<span className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
				{badge ? <AnimatedBadge status={badge.status} size="sm" bare pulse={false} className={cn("[&_svg]:h-2.5 [&_svg]:w-2.5", badge.colorClass)} aria-hidden="true" /> : null}
				<span className={cn("min-w-0 flex-1 truncate", props.active ? "font-medium" : "font-normal")}>{label}</span>
				<button
					type="button"
					role="tab-close"
					title={t("sideChat.closeTab")}
					aria-label={t("sideChat.closeTab")}
					data-testid={`side-chat-close-${props.sessionId}`}
					className={cn(TAB_CLOSE_BUTTON_CLASS, TAB_CLOSE_KEYBOARD_CLASS, props.active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70 group-focus-within:opacity-70")}
					onKeyDown={(event) => {
						if (isTabCloseActivationKey(event.key)) event.stopPropagation();
					}}
					onClick={(event) => {
						event.stopPropagation();
						close();
					}}
				>
					<X className="size-3" />
				</button>
			</span>
			{props.active && <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" />}
		</div>
	);
}

/**
 * 中间工作区右分栏的「一次性侧边提问」面板：
 * - 顶栏 Tab 与面包屑次标题复用 PiDeck 原生 SessionTabsBar / SessionHeader 视觉规范；
 * - 顶行右侧预留窗口控制按钮宽度并显式标记 no-drag，不与自定义标题栏冲突；
 * - 未发消息时展示居中轻引导、下方钉住正常输入框（首轮发出零跳变）；
 * - 复用 ChatSessionPane，同时将 promoteSessionToPermanent 置空，不污染主区 Tab 与左栏历史。
 */
export function SideChatSplitPane(props: { controller: SideChatController; paneServices: SessionPaneServices }) {
	const { ids, activeId, select, create, promote, close } = props.controller;
	const currentId = activeId && ids.includes(activeId) ? activeId : (ids[0] ?? null);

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
		<div className="chat-content-width @container flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l border-border-subtle bg-bg-page animate-pideck-surface-in" data-testid="side-chat-split-pane">
			{/* 顶行处于自定义标题栏 40px 高度区，必须 z-[930] + 按钮/Tab 显式 no-drag，否则会被 .window-drag-layer(z-900) 吞掉点击 */}
			<div className="relative z-[930] flex h-10 shrink-0 items-center gap-1 overflow-x-clip border-b border-border/40 bg-bg-page pl-2 pr-[calc(var(--window-controls-width)+var(--space-2))] [-webkit-app-region:drag]">
				<div role="tablist" className="relative -mx-1 flex h-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden px-1 [-webkit-app-region:no-drag] [scrollbar-width:none]">
					{ids.map((sessionId) => (
						<SideChatTab key={sessionId} sessionId={sessionId} active={sessionId === currentId} onSelect={select} onClose={(id) => void close(id)} />
					))}
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					title={t("sideChat.newQuestion")}
					aria-label={t("sideChat.newQuestion")}
					data-testid="side-chat-new"
					className="ml-1 inline-grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground [-webkit-app-region:no-drag] hover:bg-accent hover:text-accent-foreground"
					onClick={() => void create({ originSessionId })}
				>
					<Plus className="size-3.5" />
				</Button>
			</div>
			<div className="grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 bg-transparent px-3 py-1">
				<div className="flex min-w-0 items-center gap-1">
					<span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-caption text-foreground/80">{t("sideChat.askSelection")}</span>
					<span className="shrink-0 text-caption text-muted-foreground/70" aria-hidden="true">
						/
					</span>
					<span className="min-w-0 truncate text-caption font-medium text-foreground" title={displayTitle}>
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
