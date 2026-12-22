import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useMemo, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Copy, Languages, MessageSquarePlus, Quote, Star } from "lucide-react";
import { openSideChatAtom, sessionDraftByIdAtom, sessionRecordByIdAtomFamily, setSessionDraftAtom, setSessionQuotesAtom } from "../../../atoms";
import { useFavorites } from "../../../hooks/useFavorites";
import { openSelectionInlineAtom } from "../../../atoms/agent-atoms";
import { buildDraftWithAppendedQuote, buildQuoteToken, createQuoteId, extractQuoteTokens, pruneUnreferencedQuotes, type QuoteSnippet } from "../composer/quoteChip";
import { computeToolbarPosition } from "./selectionToolbarPolicy";
import type { TimelineSelectionQuote } from "../../../hooks/useTimelineSelection";
import { copyTextWithCopiedNotice } from "../../../utils/clipboardNotice";
import { t } from "../../../i18n";

/**
 * 浮层尺寸估算（与 computeToolbarPosition 入参一致；真实宽度由 useTimelineSelection 的跟随循环
 * 逐帧读 offsetWidth 覆盖）。五个动作（复制 / 引用并提问 / 侧边提问 / 翻译 / 收藏所选）
 * 中文约 350px+，英文更宽，取 440 避免首帧贴边溢出。
 */
const TOOLBAR_WIDTH = 440;
const TOOLBAR_HEIGHT = 28;

/**
 * 时间线划选浮层：一个 pill 五个动作（复制 / 引用并提问 / 侧边提问 / 翻译 / 收藏所选）。
 * 0. 复制：把选区文本写入剪贴板并提示已复制，收起浮层与选区。
 * 1. 引用并提问：快照登记进 session 域 atom，草稿末尾追加 #q<id> token（composer 内渲染为 ❝ 引用 chip），
 *    清除浏览器选区并聚焦本栏 composer。
 * 2. 侧边提问：以选中片段为上下文打开侧边对话栏。
 * 3. 翻译：把 { 原文, 选区矩形 } 写进 selectionInlineRequestAtom，由全局 SelectionToolHost 打开
 *    原地工具栏（结果直接流式输出在工具栏上）；这里只负责清选区、收起引用浮层，绝不另开浮层。
 * 4. 收藏所选：快照写本机收藏。
 * 让位信号（quoteToolbarVisibleAtom）由 useTimelineSelection 在 pointerup 当帧置位，
 * 本组件只负责渲染——挂载后再上报会晚一帧，用户看到「先闪一个智能体按钮、再换成浮层」。
 */
export function SelectionToolbar(props: { quote: TimelineSelectionQuote | null; sessionId: string; onConsume: () => void; toolbarRef: RefObject<HTMLElement | null> }) {
	const drafts = useAtomValue(sessionDraftByIdAtom);
	const setDraft = useSetAtom(setSessionDraftAtom);
	const setQuotes = useSetAtom(setSessionQuotesAtom);
	const openSideChat = useSetAtom(openSideChatAtom);
	const openInline = useSetAtom(openSelectionInlineAtom);
	const session = useAtomValue(sessionRecordByIdAtomFamily(props.sessionId));
	const { addFavorite } = useFavorites();
	const quote = props.quote;
	const toolbarRef = props.toolbarRef;

	const position = useMemo(() => {
		if (!quote) return null;
		return computeToolbarPosition(quote.rect, { width: window.innerWidth, height: window.innerHeight }, { width: TOOLBAR_WIDTH, height: TOOLBAR_HEIGHT });
	}, [quote]);

	// 容器从 button 换成 div（两个动作），父级 useTimelineSelection 的跟随循环仍按 ref 逐帧直写样式：
	// 用回调 ref 把 DOM 节点同步进父级 RefObject，不改动 hook 的公开类型。
	const assignContainer = useCallback(
		(node: HTMLDivElement | null) => {
			toolbarRef.current = node;
		},
		[toolbarRef],
	);

	if (!quote || !position) return null;

	const handleCopy = () => {
		void copyTextWithCopiedNotice(quote.text).catch(() => undefined);
		window.getSelection()?.removeAllRanges();
		props.onConsume();
	};

	const handleInsert = () => {
		const snippet: QuoteSnippet = {
			id: createQuoteId(),
			text: quote.text,
			messageId: quote.messageId,
			createdAt: Date.now(),
		};
		const nextDraft = buildDraftWithAppendedQuote(drafts[props.sessionId] ?? "", buildQuoteToken(snippet.id));
		const referencedIds = new Set(extractQuoteTokens(nextDraft).map((occurrence) => occurrence.id));
		setQuotes({
			sessionId: props.sessionId,
			value: (current) => ({
				...pruneUnreferencedQuotes(current, referencedIds),
				[snippet.id]: snippet,
			}),
		});
		setDraft({ sessionId: props.sessionId, value: nextDraft });
		// 清除浏览器选区，避免浮层残留/再次评估
		window.getSelection()?.removeAllRanges();
		props.onConsume();
		// 聚焦本栏输入框（SurfaceComponents「编辑重发」同款作用域选择器）
		document.querySelector<HTMLElement>(".composer-box:not([inert] *) .tiptap-composer-host [contenteditable], .composer-box:not([inert] *) textarea")?.focus();
	};

	const handleSideChat = () => {
		openSideChat({
			originSessionId: props.sessionId,
			projectId: session?.projectId ?? null,
			quoteText: quote.text,
			messageId: quote.messageId,
		});
		window.getSelection()?.removeAllRanges();
		props.onConsume();
	};

	/** 收藏选中片段：快照写本机收藏（会话名/项目随快照存下），收起浮层与选区，不打断输入。 */
	const handleFavorite = () => {
		void addFavorite({
			kind: "selection",
			text: quote.text,
			role: null,
			sessionId: props.sessionId,
			sessionTitle: session?.title ?? null,
			projectId: session?.projectId ?? null,
			messageId: quote.messageId ?? null,
		});
		window.getSelection()?.removeAllRanges();
		props.onConsume();
	};

	const handleTranslate = () => {
		// 先登记请求再收起浮层：宿主消费请求时选区快照可能已被 removeAllRanges 清掉，
		// 所以文本与矩形都必须随请求带过去（不能依赖 window.getSelection() 现取）。
		openInline({ text: quote.text, rect: quote.rect });
		window.getSelection()?.removeAllRanges();
		props.onConsume();
	};

	return createPortal(
		<div
			ref={assignContainer}
			// 挂载点标记：useTimelineSelection 的 pointerdown 守卫用它识别「点击浮层自身」，
			// 避免先收起导致随后的 click 拿不到 quote。改名前先同步两处。
			data-quote-toolbar="true"
			// 紧凑工具条（Codex 同款形态）：悬浮卡片 + 毛玻璃，hover 微亮；两个动作共用一个 pill。
			className="fixed z-[80] inline-flex h-7 items-center gap-1 rounded-lg border border-border-subtle bg-bg-panel/90 p-1 text-caption font-medium text-text-primary shadow-[var(--shadow-popover)] backdrop-blur-md animate-pideck-pop-in"
			style={{ top: position.top, left: position.left }}
			onClick={(event) => {
				// 兜底：点在容器留白/按钮间隙时仍执行「引用并提问」；按钮自身点击由按钮处理，不重复。
				if (event.target === event.currentTarget) handleInsert();
			}}
		>
			<button type="button" data-quote-action="copy" onClick={handleCopy} className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95">
				<Copy size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
				<span className="whitespace-nowrap">{t("selectionTool.copy")}</span>
			</button>
			<span className="h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" />
			<button type="button" data-quote-action="quote" onClick={handleInsert} className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95">
				<Quote size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
				<span className="whitespace-nowrap">{t("app.quoteAddToPrompt")}</span>
			</button>
			<span className="h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" />
			<button type="button" data-quote-action="side-chat" onClick={handleSideChat} className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95">
				<MessageSquarePlus size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
				<span className="whitespace-nowrap">{t("sideChat.askSelection")}</span>
			</button>
			<span className="h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" />
			<button type="button" data-quote-action="translate" onClick={handleTranslate} className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95">
				<Languages size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
				<span className="whitespace-nowrap">{t("selectionTool.translate")}</span>
			</button>
			<span className="h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" />
			<button type="button" data-quote-action="favorite" onClick={handleFavorite} className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95">
				<Star size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
				<span className="whitespace-nowrap">{t("favorites.saveSelection")}</span>
			</button>
		</div>,
		document.body,
	);
}
