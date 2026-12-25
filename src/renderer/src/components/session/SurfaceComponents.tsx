import { useReadingState } from "./timeline/useReadingState";
import { Fragment, isValidElement, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { messageEntryId } from "../../utils/sessionCommands";
import { writeClipboard } from "../../utils/clipboard";
import { copyElementAsPng as copyElementAsPngImpl } from "../../utils/exportImageCopy";
import { MarkdownStream } from "./MarkdownStream";
import { SettledLongAnswer } from "./SettledLongAnswer";
import { shouldCollapseSettledText } from "./markdownStreamPolicy";
import { plainReadingBlocks } from "./markdown/readingBlocks";
import { PreviewRail, type PreviewRailItem } from "../motion/preview-rail";
import { CollapseMotion, useClampedHeightTransition } from "../motion/collapse-motion";
import { TurnScrollbar } from "./timeline/TurnScrollbar";
import { OUTLINE_WINDOW_HEAD_ID, RAIL_RECENT_TICK_ITEMS, planRailItemSize, planRailTicks, railBuckets, railCapacity } from "./timeline/outlineRailTicks";
import { SessionOutlinePanel } from "./SessionOutlinePanel";
import { areOutlineRailItemsEqual, createOutlineItemIndex, resolveVisibleRailActiveId } from "./timeline/outlineRailActive";
import { useTimelineOutlineActiveId } from "./timeline/useTimelineOutlineActiveId";
import { useLazyValue } from "../../lib/hooks/use-render-reuse";
import { useAtomValue } from "jotai";
import { getComposerEnterIntent } from "../../composerBehavior";
import { sendShortcutAtom } from "../../atoms/composer-atoms";
import { useSendShortcutKeyHint } from "../../hooks/settings/useSendShortcut";
import type { TpsDisplayMode } from "../../../../shared/types/settings";
import { tpsDisplayModeAtom } from "../../atoms/tps-atoms";
import { buildTpsDisplay } from "../../utils/tpsDisplay";
import "katex/dist/katex.min.css";

/**
 * 消息图片按需解码：base64 data URL 的字符串已在消息对象中（无法省字符串），
 * 但解码出的位图是内存大头（一张截图 1~5MB）——视口外不设 src 不解码，
 * 进入视口（含 200px 提前量）才挂载 src；未加载时占位高度避免滚动跳动。
 * decoding="async" 保证解码不阻塞渲染主线程。
 *
 * 未挂载 src / 加载失败时 alt 必须留空（aria-label 保留可访问性）：带文字的 alt
 * 在 Chromium 会画出「破图图标 + 文字」的残骸（ACP 图片缩略图踩过，点开预览反而正常）。
 * 不再叠原生 loading="lazy"：IO 已经负责按需挂载，叠一层在虚拟行/自定义协议
 * （pideck-img://）下可能让请求一直不发出。IO 不可用或迟迟不回调时用视口几何兜底。
 */
function MessageImage(props: {
	src: string;
	alt: string;
	className: string;
	onClick?: () => void;
	/** 未加载时的占位高度类（无固定尺寸的图片防滚动跳动；固定尺寸缩略图无需传） */
	placeholderClass?: string;
}) {
	const ref = useRef<HTMLImageElement>(null);
	const [inView, setInView] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		if (typeof IntersectionObserver === "undefined") {
			setInView(true);
			return;
		}
		let revealed = false;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries[0]?.isIntersecting || revealed) return;
				revealed = true;
				setInView(true);
				observer.disconnect();
			},
			{ rootMargin: "200px" },
		);
		observer.observe(el);
		// 兜底：隐藏面板/虚拟行/自定义协议等场景下 IO 可能迟迟不回调；元素确实已在
		// 视口附近就直接加载，避免缩略图永远停在占位态。
		const fallback = window.setTimeout(() => {
			if (revealed) return;
			const rect = el.getBoundingClientRect();
			const nearViewport = rect.width > 0 && rect.height > 0 && rect.bottom >= -200 && rect.top <= window.innerHeight + 200 && rect.right >= -200 && rect.left <= window.innerWidth + 200;
			if (!nearViewport) return;
			revealed = true;
			setInView(true);
			observer.disconnect();
		}, 600);
		return () => {
			window.clearTimeout(fallback);
			observer.disconnect();
		};
	}, []);
	const src = useMemo(() => {
		if (!inView || failed) return undefined;
		if (attempt === 0 || props.src.startsWith("data:")) return props.src;
		return `${props.src}${props.src.includes("?") ? "&" : "?"}retry=${attempt}`;
	}, [inView, failed, attempt, props.src]);
	const showAlt = inView && !failed;
	return (
		<img
			ref={ref}
			src={src}
			alt={showAlt ? props.alt : ""}
			role="img"
			aria-label={props.alt}
			className={`${props.className}${!inView && props.placeholderClass ? ` ${props.placeholderClass}` : ""}`}
			decoding="async"
			onClick={props.onClick}
			onError={() => {
				if (props.src.startsWith("data:")) {
					setFailed(true);
					return;
				}
				if (attempt < 1) setAttempt((n) => n + 1);
				else setFailed(true);
			}}
		/>
	);
}
import { summarizeMessage, type RenderMessage, type ComposerSuggestionResult, type ComposerTrigger, groupToolMessages, buildOutline, detectTrigger, applySuggestion, clearSuggestionTrigger, buildSuggestionItems, mergeCommands, matches, displayPath, flattenFiles } from "../app/AppUtils";
import { Textarea } from "../ui-shadcn/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui-shadcn/tooltip";

// Mermaid 库体积数 MB，仅在真正出现 mermaid 代码块时才动态加载，
// 避免随渲染进程常驻、放大内存占用并在流式期间抢占主线程。
import {
	AlertTriangle,
	Check,
	CircleAlert,
	CircleDot,
	ChevronLeft,
	ChevronDown,
	ChevronsUpDown,
	MoveDown,
	MoveUp,
	ChevronsDownUp,
	GitBranch,
	Eye,
	Loader2,
	FileText,
	Folder,
	Globe2,
	MessageCircle,
	Network,
	PawPrint,
	Pin,
	Plus,
	RefreshCw,
	Search,
	Settings2,
	Terminal,
	UploadCloud,
	Wrench,
	Star,
	FolderOpen,
	Copy,
	Trash,
	Share,
	Undo2,
	SquarePen,
	Send,
	UserPen,
	GitFork,
	LoaderCircle,
	Sparkles,
	MessageSquare,
	Quote,
	EyeOff,
} from "lucide-react";
import { getFileIconSeti, getFileIconColor, getFileTypeLabel } from "../../fileIcons";
import { normalizeSessionPathForCompare } from "../../agentListDisplay";
import { getI18nLocale, t } from "../../i18n";
import { cn } from "../../lib/utils";
import { showNotice } from "../../utils/notice";
import { desktopApi } from "../../desktopApi";
import { ImageActionButtons } from "./imageActions";
import { ImageLightbox } from "./ImageLightbox";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPointTrigger, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import type {
	AgentRuntimeState,
	AgentTab,
	AppInfo,
	AppSettings,
	ComposerAgentMode,
	AvailableModel,
	ChatMessage,
	CodexImportReport,
	CodexSessionSummary,
	ClaudeImportReport,
	ClaudeSessionSummary,
	OpenCodeImportReport,
	OpenCodeSessionSummary,
	GitBranchInfo,
	ImageContent,
	PiCliUpdateResult,
	PiCommand,
	PiInstallExecResult,
	PiInstallStatus,
	PiUpdateCheckResult,
	Project,
	SessionSummary,
	VisionBridgeEvent,
	VisionEventsInfo,
} from "../../../../shared/types";
import { imageContentSrc } from "../../../../shared/imageContentSrc";
import { parseRichInputChips, unwrapFileChipPath, formatChipDisplayLabel, isDirectoryFileChip } from "./composer/chips";
import { buildBubbleRefSegments, replaceExpandedRefBlocksWithLabels } from "./composer/quoteChip";
import type { BubbleRefSegment } from "./composer/quoteChip";
import { stripMarkdown } from "../../utils/markdownPlainText";

import type { WorkspaceDrawerPanel } from "../../hooks/useWorkspacePanels";
import { formatDuration, formatTime, stripAnsi, formatPercent } from "./TimelineFormat";
import { extractVisionBridgeBlocks, matchVisionBridgeEvent } from "../../utils/visionBridgeBlocks";
import { visionImageHashes } from "../../utils/visionImageHash";
import { ToolCard, ToolGroupCard, type DiffFileHandler } from "./ToolCallComponents";
import { DiagnosticMessageCard, RespondingIndicator, ThinkingBlock } from "./TimelineEventCards";
import { MultiSelectModal } from "./MessageShareModal";

export { stripMarkdown };

// ============================================================
// Surface & Workspace domain components
// 从 AppParts.tsx 提取，包含所有会话渲染组件
//
// Button 收口状态（P0 UI 统一）：
// - 已换装 shadcn Button：turn-row-action-btn / user-turn-action-btn / copy-menu-trigger
//   （ghost + size-7 + hover:bg-muted，对齐旧透明小钮；避免 hover:bg-accent 绿底）。
// - 保留原生 button（样式完全由自定义 CSS 驱动，直接换装会被 Tailwind utilities 覆盖默认尺寸
//   导致回归，需先做 CSS→utility 迁移）：code-copy、execution-summary-collapse、
//   image-preview-close、outline-* 系列、scratch/terminal/files/git/editors/browser-entry、
//   空状态创建按钮。迁移路径见 P2 CSS 收口。
//   （copy-menu-popover 菜单项已于 2026-08 迁移到 shadcn DropdownMenu，保留锚点类仅用于
//   多选导出/截图复制的节点排除。）
// ============================================================

type SessionModifiedFile = {
	path: string;
	toolName: string;
	status: string;
	changedLines?: number;
	/** 工具执行前的文件原始内容，用于历史会话恢复时展示差异对比。 */
	originalContent?: string;
	/** 工具写入/编辑后的新文件内容，优先于从磁盘实时读取（历史会话恢复时磁盘可能已变化或文件已删除）。 */
	content?: string;
};

/**
 * 美元→人民币估算汇率：仅用于费用提示的便捷换算（约合金额），非实时牌价。
 * 如需跟随实时汇率或用户自定义，可升级为设置项（usdToCnyRate）。
 */
export const USD_TO_CNY_RATE = 7.2;

export type SessionDetailRow = { label: string; value: string; emphasis?: boolean /** 悬停说明：解释这行指标怎么算的（用户可自行核对口径） */; hint?: string };

export type SessionStatusDetail = {
	detailRows: SessionDetailRow[];
	/** 最近一条回复的性能指标（TTFT/总耗时/tps）：与上下文累计量分开展示，避免误读为整段会话均值 */
	replyPerfRows: SessionDetailRow[];
	/** DSH 会话统计（host sessionStats 投影：回合/步骤、墙钟、平均首字、生成速度） */
	sessionStatRows: SessionDetailRow[];
	hasDetail: boolean;
};

/**
 * 由 runtime 状态构建会话状态详情行（SessionStatus tooltip 与圆环面板共用）。
 * 纯函数：label/value 已本地化，调用方只负责布局。
 */
export function buildSessionStatusDetail(
	state: Pick<AgentRuntimeState, "contextPercent" | "contextTokens" | "contextWindow" | "inputTokens" | "outputTokens" | "cacheRead" | "cacheWrite" | "cacheTotal" | "cacheHitPercent" | "ttftMs" | "totalMs" | "tps" | "endToEndTps" | "sessionTps" | "sessionEndToEndTps" | "cost" | "dshSessionStats"> | undefined,
	averageCacheHit: number | undefined,
	averageCacheHitSampleCount: number,
	tpsMode: TpsDisplayMode = "streaming",
): SessionStatusDetail {
	const detailRows: SessionDetailRow[] = [];
	const replyPerfRows: SessionDetailRow[] = [];
	const sessionStatRows: SessionDetailRow[] = [];
	if (!state) return { detailRows, replyPerfRows, sessionStatRows, hasDetail: false };
	// 美元→人民币估算汇率（仅用于费用提示的便捷换算，非实时牌价；
	// 如后续需要跟随实时汇率，可升级为设置项 usdToCnyRate）
	const cnyAmount = state.cost != null ? `¥${(state.cost * USD_TO_CNY_RATE).toFixed(2)}` : undefined;

	if (state.contextPercent != null || state.contextTokens != null) {
		detailRows.push({
			label: t("ctx.detail.context"),
			value: `${state.contextPercent != null ? `${formatPercent(state.contextPercent)}%` : "-"} / ${formatCompact(state.contextTokens)} / ${formatCompact(state.contextWindow)}`,
			hint: t("ctx.detail.contextHint"),
		});
	}
	if (state.inputTokens != null || state.outputTokens != null) {
		// 标签已是「输入/输出」，不再套 ↑/↓：箭头加长字符串，且 `/ ↓` 会在窄面板里被折成两行。
		detailRows.push({
			label: t("ctx.detail.tokens"),
			value: `${formatCompact(state.inputTokens)} / ${formatCompact(state.outputTokens)}`,
			hint: t("ctx.detail.tokensHint"),
		});
	}
	if (state.cacheRead != null || state.cacheWrite != null) {
		detailRows.push({
			label: t("ctx.detail.cacheIO"),
			value: `${t("ctx.detail.cacheRead")} ${formatCompact(state.cacheRead)} / ${t("ctx.detail.cacheWrite")} ${formatCompact(state.cacheWrite)}`,
			hint: t("ctx.detail.cacheIOHint"),
		});
	}
	if (state.cacheTotal != null) {
		detailRows.push({
			label: t("ctx.detail.cacheTotal"),
			value: formatCompact(state.cacheTotal),
			hint: t("ctx.detail.cacheTotalHint"),
		});
	}
	if (state.cacheHitPercent != null) {
		detailRows.push({
			label: t("ctx.detail.hitLatest"),
			value: `${state.cacheHitPercent.toFixed(1)}%`,
			hint: t("ctx.detail.hitLatestHint"),
		});
	}
	if (averageCacheHit != null) {
		detailRows.push({
			label: t("ctx.detail.hitAverage"),
			value: `${averageCacheHit.toFixed(1)}% (${averageCacheHitSampleCount} ${t("ctx.detail.snapshots")})`,
			hint: t("ctx.detail.hitAverageHint"),
		});
	}
	// 这些值来自 AgentManager 的 lastPerfByAgent，只代表最近一条 assistant 回复，
	// 不能和上下文累计量混在同一组，否则用户会误以为是整段会话的平均性能。
	if (state.ttftMs != null) {
		replyPerfRows.push({ label: t("ctx.detail.ttft"), value: formatDuration(state.ttftMs), hint: t("ctx.detail.ttftHint") });
	}
	if (state.totalMs != null) {
		replyPerfRows.push({ label: t("ctx.detail.total"), value: formatDuration(state.totalMs), hint: t("ctx.detail.totalHint") });
	}
	if (state.tps != null || state.endToEndTps != null || state.totalMs != null) {
		const throughput = buildTpsDisplay(tpsMode, state.tps, state.endToEndTps, "reply");
		replyPerfRows.push({ label: throughput.label, value: throughput.value, hint: throughput.hint });
	}
	if (state.cost != null) {
		detailRows.push({ label: t("ctx.detail.cost"), value: `$${state.cost.toFixed(3)}`, emphasis: true, hint: t("ctx.detail.costHint") });
		detailRows.push({ label: t("ctx.detail.costCny"), value: cnyAmount ?? "-", emphasis: true, hint: t("ctx.detail.costCnyHint") });
	}
	// DSH 会话统计（host sessionStats 投影，dsh-web StatsLine 同源）：整段日志的
	// 回合/步骤计数与墙钟汇总。与 pi 的「上次回复」性能组语义不同，独立成组展示。
	const sessionStats = state.dshSessionStats;
	if (sessionStats) {
		sessionStatRows.push({
			label: t("ctx.detail.turnsSteps"),
			value: `${sessionStats.turns} / ${sessionStats.steps}`,
			hint: t("ctx.detail.turnsStepsHint"),
		});
		if (sessionStats.llmMs > 0) {
			sessionStatRows.push({ label: t("ctx.detail.llmDuration"), value: formatDuration(sessionStats.llmMs), hint: t("ctx.detail.llmDurationHint") });
		}
		if (sessionStats.toolMs > 0) {
			sessionStatRows.push({ label: t("ctx.detail.toolDuration"), value: formatDuration(sessionStats.toolMs), hint: t("ctx.detail.toolDurationHint") });
		}
		if (sessionStats.ttftAvgMs != null) {
			sessionStatRows.push({ label: t("ctx.detail.ttftAverage"), value: formatDuration(sessionStats.ttftAvgMs), hint: t("ctx.detail.ttftAverageHint") });
		}
		const throughput = buildTpsDisplay(tpsMode, sessionStats.tokensPerSecond, sessionStats.endToEndTokensPerSecond, "session");
		sessionStatRows.push({ label: throughput.label, value: throughput.value, hint: throughput.hint });
	} else if (state.sessionTps != null || state.sessionEndToEndTps != null) {
		const sessionThroughput = buildTpsDisplay(tpsMode, state.sessionTps, state.sessionEndToEndTps, "sessionAverage");
		sessionStatRows.push({ label: sessionThroughput.label, value: sessionThroughput.value, hint: sessionThroughput.hint });
	}
	return {
		detailRows,
		replyPerfRows,
		sessionStatRows,
		hasDetail: detailRows.length > 0 || replyPerfRows.length > 0 || sessionStatRows.length > 0,
	};
}

export function SessionStatus(props: {
	state?: AgentRuntimeState;
	duration?: number;
	/** 本会话历史缓存命中率快照，用于展示会话平均命中率 */
	cacheHitHistory?: number[];
}) {
	const tpsMode = useAtomValue(tpsDisplayModeAtom);
	const state = props.state;
	if (!state) return null;
	// 会话平均缓存命中率：主进程基于会话文件全部 assistant 消息 usage 算出的
	// 真实平均优先；渲染层快照历史均值仅作为无文件样本时的降级回退。
	const history = props.cacheHitHistory ?? [];
	const averageCacheHit = state.cacheHitAveragePercent ?? (history.length > 0 ? history.reduce((sum, value) => sum + value, 0) / history.length : undefined);
	const averageCacheHitSampleCount = state.cacheHitSampleCount ?? history.length;
	const { detailRows, replyPerfRows, sessionStatRows, hasDetail } = buildSessionStatusDetail(state, averageCacheHit, averageCacheHitSampleCount, tpsMode);
	// cost-chip 悬浮提示里的人民币估算（与明细行共用同一汇率常量）
	const cnyAmount = state.cost != null ? `¥${(state.cost * USD_TO_CNY_RATE).toFixed(2)}` : undefined;

	const statusInner = (
		<div className="session-status">
			{state.contextPercent != null && (
				<span className="ctx-chip">
					{t("app.ctx")}: {formatPercent(state.contextPercent)}% / {formatCompact(state.contextWindow)}
				</span>
			)}
			{state.cacheHitPercent != null && (
				<span className="cache-chip">
					{t("app.cacheHit")}: {state.cacheHitPercent?.toFixed?.(0) ?? state.cacheHitPercent}%
				</span>
			)}
			{/* 平均命中率只在悬停明细中展示（ctx.detail.hitAverage），头部不再显示单独 chip */}
			{state.cost != null && (
				<span
					className="cost-chip"
					title={t("app.totalCostCny", {
						usd: `$${state.cost.toFixed(3)}`,
						cny: cnyAmount ?? "-",
					})}
				>
					${state.cost.toFixed(3)}
				</span>
			)}
		</div>
	);

	if (!hasDetail) return statusInner;
	// 用有标题的 popover 承载明细：标题解释这组数字，行内用标签/数值对比降低阅读成本。
	return (
		<Tooltip>
			<TooltipTrigger asChild>{statusInner}</TooltipTrigger>
			<TooltipContent side="bottom" align="end" sideOffset={8} arrowClassName="!bg-popover !fill-popover" className="ctx-detail-tooltip !w-auto min-w-64 max-w-[min(var(--drawer-width),calc(100vw-var(--space-6)))] !rounded-md !border !border-border !bg-popover !px-3 !py-2 !text-popover-foreground !shadow-md">
				<div className="grid gap-2">
					<div className="flex items-center justify-between gap-4 border-b border-border/70 pb-2">
						<span className="text-caption font-semibold text-popover-foreground">{t("ctx.detail.title")}</span>
						<span className="text-micro text-muted-foreground">{t("app.ctx")}</span>
					</div>
					<div className="grid gap-1">
						{detailRows.map((row) => (
							<div key={row.label} title={row.hint} className={`flex items-baseline justify-between gap-4 px-1 py-1 text-caption leading-5${row.emphasis ? " mt-1 border-t border-border/70 pt-1" : ""}`}>
								<span className="shrink-0 text-muted-foreground">{row.label}</span>
								<span className="min-w-0 whitespace-nowrap text-right font-mono font-semibold tabular-nums text-popover-foreground">{row.value}</span>
							</div>
						))}
					</div>
					{replyPerfRows.length > 0 && (
						<div className="mt-2 grid gap-1 border-t border-border/70 pt-2">
							<div className="px-1 text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t("ctx.detail.lastReply")}</div>
							{replyPerfRows.map((row) => (
								<div key={row.label} title={row.hint} className="flex items-baseline justify-between gap-4 px-1 py-1 text-caption leading-5">
									<span className="shrink-0 text-muted-foreground">{row.label}</span>
									<span className="min-w-0 whitespace-nowrap text-right font-mono font-semibold tabular-nums text-popover-foreground">{row.value}</span>
								</div>
							))}
						</div>
					)}
					{sessionStatRows.length > 0 && (
						<div className="mt-2 grid gap-1 border-t border-border/70 pt-2">
							<div className="px-1 text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t("ctx.detail.sessionStats")}</div>
							{sessionStatRows.map((row) => (
								<div key={row.label} title={row.hint} className="flex items-baseline justify-between gap-4 px-1 py-1 text-caption leading-5">
									<span className="shrink-0 text-muted-foreground">{row.label}</span>
									<span className="min-w-0 whitespace-nowrap text-right font-mono font-semibold tabular-nums text-popover-foreground">{row.value}</span>
								</div>
							))}
						</div>
					)}
				</div>
			</TooltipContent>
		</Tooltip>
	);
}

function formatCompact(value?: number | null) {
	if (value == null) return "-";
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
	return String(value);
}

export { LogoMark } from "../app/LogoMark";

export function AgentAvatar(props: { status: string }) {
	const normalizedStatus = props.status === "running" || props.status === "starting" || props.status === "error" ? props.status : "idle";
	return (
		<div className={`conversation-avatar agent-avatar avatar-status-${normalizedStatus}`} data-avatar-status={normalizedStatus}>
			<span className="agent-avatar-mark" aria-hidden="true">
				<svg viewBox="140 140 520 520" width="28" height="28" aria-hidden="true">
					<path fill="#fff" fillRule="evenodd" d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z" />
					<path fill="#fff" d="M517.36 400H634.72V634.72H517.36Z" />
				</svg>
			</span>
			<span className="avatar-status-indicator" aria-label={normalizedStatus}>
				{normalizedStatus === "error" ? <CircleAlert size={8} strokeWidth={2.5} /> : normalizedStatus === "starting" ? <CircleDot size={8} strokeWidth={2.5} /> : normalizedStatus === "running" ? <LoaderCircle size={8} strokeWidth={2.5} className="animate-pideck-spin" /> : <Check size={8} strokeWidth={2.5} />}
			</span>
		</div>
	);
}

export function EmptyState(props: {
	hasProject: boolean;
	onCreate: () => void;
	/** 可选：自定义操作区（如项目空态的主从按钮），默认提供“启动 Agent”/无项目提示 */
	actions?: ReactNode;
	/** 可选：底部 meta 区（如模型/思考级别/路径），渲染在发丝线分隔的 dl 容器内 */
	footer?: ReactNode;
	/** 可选：章节页眉发丝线右侧的上下文（如当前项目名），帮助用户确认所在工作区 */
	eyebrow?: ReactNode;
}) {
	const description = props.hasProject ? t("app.emptyHasProject") : t("app.emptyNoProject");

	return (
		// Editorial 空态：左对齐章节式排版而非居中对话框，品牌感由衬线斜体的重音词承担。
		// 重音词固定用拉丁词（zh「Session」/ en「session」）：内置艺术字 Plantin 仅有拉丁字形，
		// 居中策略：几何居中（justify-center）后用户反馈标题区仍略偏上——
		// 补 pt-[10vh] 让内容块整体下移，标题重心落到窗口光学中心。
		<div className="empty-state relative h-full min-h-0 overflow-hidden bg-transparent px-6 text-left" data-empty-state={props.hasProject ? "project" : "no-project"}>
			<div className="mx-auto flex h-full w-full max-w-2xl animate-in flex-col justify-center pt-[10vh] duration-500 fade-in">
				{/* 章节页眉：发丝线 + 项目上下文，建立编辑排版的节奏起点 */}
				<div className="flex items-center gap-4 text-control text-text-secondary">
					<span className="h-px flex-1 bg-border-subtle" aria-hidden="true"></span>
					{props.eyebrow}
				</div>
				<h2 className="mt-10 animate-in text-[clamp(2.5rem,5vw,3.25rem)] font-semibold leading-[1.1] tracking-[-0.03em] delay-100 duration-500 fade-in fill-mode-backwards slide-in-from-bottom-2 text-foreground">
					{props.hasProject ? (
						<>
							{t("app.emptyProjectTitleLead")}
							<br />
							<span className="font-brand font-medium italic">{t("app.emptyProjectTitleAccent")}</span>
							{/* 句号用前景色（黑/白实心）而非灰：作为标题的落点强调，视觉上更扎实 */}
							<span className="text-foreground">{t("app.emptyProjectTitlePunct")}</span>
						</>
					) : (
						t("app.emptyNoProjectTitle")
					)}
				</h2>
				<p className="mt-6 max-w-md animate-in text-title leading-7 delay-100 duration-500 fade-in fill-mode-backwards text-text-secondary">{description}</p>
				{/* actions 是左对齐的主从按钮区，跟随阅读动线而不是居中悬浮 */}
				<div className="mt-10 animate-in delay-200 duration-500 fade-in fill-mode-backwards slide-in-from-bottom-2">
					{props.actions ??
						(props.hasProject ? (
							<Button size="lg" className="h-12 rounded-xl bg-foreground px-7 text-background shadow-sm hover:bg-foreground/85" onClick={props.onCreate}>
								{t("app.createAgent")}
							</Button>
						) : (
							<p className="text-sm text-muted-foreground">{t("app.emptyNoProject")}</p>
						))}
				</div>
				{props.footer && <div className="mt-14 animate-in border-t border-border-subtle pt-5 delay-300 duration-500 fade-in fill-mode-backwards">{props.footer}</div>}
			</div>
		</div>
	);
}

async function copyElementAsPng(element: HTMLElement) {
	// 实现搬进 utils/exportImageCopy（与多选分享共用）：字号固化与折叠搠除的坑见该文件注释。
	// 截图后走 writeClipboardImage（Electron nativeImage），不依赖 ClipboardItem。
	await copyElementAsPngImpl(element);
}

/**
 * 复制菜单。
 *
 * `text`/`markdown` 与 `resolveText`/`resolveMarkdown` 各组二选一（惰性版优先）：
 * `stripMarkdown`、`replaceExpandedRefBlocksWithLabels` 都需要处理完整正文，
 * 而结果只有点「复制」那一刻才需要。正文在流式期间每 50ms 增长一次，把它们挂在 render 上
 * 等于每帧对整段正文跑一遍正则——调用方因此改传惰性版（配 `useLazyValue`，返回的函数
 * 引用稳定，不会击穿本组件或上游 memo）。
 */
export function CopyMenu(props: { text?: string; resolveText?: () => string; markdown?: string; resolveMarkdown?: () => string; targetRef: React.RefObject<HTMLElement | null>; className?: string }) {
	const [copied, setCopied] = useState<string | null>(null);
	const copy = async (kind: "text" | "markdown" | "image") => {
		try {
			if (kind === "text") await navigator.clipboard.writeText(props.resolveText ? props.resolveText() : (props.text ?? ""));
			if (kind === "markdown") await navigator.clipboard.writeText(props.resolveMarkdown ? props.resolveMarkdown() : (props.markdown ?? ""));
			if (kind === "image") {
				if (!props.targetRef.current) throw new Error("Copy target is missing");
				await copyElementAsPng(props.targetRef.current);
			}
			setCopied(kind);
			showNotice(kind === "image" ? t("copy.asImageCopied") : t("copy.success"), 1200);
			window.setTimeout(() => setCopied(null), 1800);
		} catch (error) {
			setCopied(null);
			showNotice(t("copy.failed"), 2000, "error");
			// 下拉菜单失焦后 ClipboardItem 失败原先无 log；图片路径现在统一记 renderer 日志便于排查。
			if (kind === "image") {
				void window.piDesktop?.app.rendererLog("warn", "clipboard", "copy as image failed", error).catch(() => undefined);
			}
		}
	};
	return (
		<div className={`copy-menu ${props.className ?? ""}`}>
			{/* 拆分按钮：主按钮点击直接复制纯文本（默认动作，不再弹菜单）；
			   右侧小箭头展开完整菜单（复制为 Markdown / 图片）。弹层走 shadcn
			   DropdownMenu：Radix 定位 + animate-in/out + dropdown-stagger 错峰动画。 */}
			<div className="flex items-center overflow-hidden rounded-sm border border-transparent hover:border-border">
				<Button variant="ghost" size="icon-sm" className="copy-menu-trigger size-7 rounded-none text-muted-foreground hover:bg-muted hover:text-foreground" type="button" onClick={() => void copy("text")} title={t("common.copy")}>
					{copied ? <Check size={14} /> : <Copy size={14} />}
				</Button>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						{/* 展开菜单的半边与主按钮同规格（size-7 / 图标 14）：原来的 24px 窄按钮 + 12px 图标
						    比同排其它操作图标小一号，是「图标大小不一」的来源；竖线分隔保留（两块仍是一个控件）。 */}
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-none border-l border-border/60 text-muted-foreground hover:bg-muted hover:text-foreground" type="button" aria-label={t("copy.moreOptions")} title={t("copy.moreOptions")}>
							<ChevronDown size={14} />
						</Button>
					</DropdownMenuTrigger>
					{/* 保留 copy-menu-popover 锚点类：多选导出/截图复制仍靠它排除菜单节点 */}
					<DropdownMenuContent align="end" className="copy-menu-popover min-w-[132px]">
						<DropdownMenuItem onSelect={() => void copy("text")}>{t("copy.asText")}</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => void copy("markdown")}>{t("copy.asMarkdown")}</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => void copy("image")}>{t("copy.asImage")}</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
}

// ============================================================
// 会话时间线渲染组件（借鉴 opencode 扁平 timeline 风格重写）
// 设计要点：
// - 助手内容去掉气泡，改为左对齐扁平排版，用左侧竖线聚合一轮对话
// - 工具调用做成独立可折叠卡片，trigger 行 + 展开内容，内联在 timeline 里
// - 用户消息保留右对齐气泡，但收窄并去掉头像，操作栏 hover 显隐
// - 思考过程做成轻量折叠卡片，不再占用大块气泡空间
// ============================================================

/** 助手正文：扁平 markdown 渲染，无气泡包裹，全宽排版，支持内嵌图片。
 *  路径链接化用 remark 插件在 mdast 层处理（见底部 remarkLinkifyPaths），不再前置改写原始字符串。 */
export const AssistantText = memo(
	function AssistantText(props: {
		text: string;
		messageId?: string;
		images?: ImageContent[];
		onPreviewImage: (image: ImageContent) => void;
		onOpenExternal: (url: string) => void;
		onOpenFile?: (path: string, line?: number) => void;
		/** 当前消息是否正在流式追加。为 true 时走轻量渲染路径，跳过 KaTeX 数学解析与
		 *  mermaid 图渲染，避免每个 token 都对不断增长的全量正文调用重型插件导致主线程卡死。 */
		isStreaming?: boolean;
		/** live→settled 交接时播放一次淡入 */
		settle?: boolean;
	}) {
		// 清理 ANSI 转义码与 <thinking> 标签，thinking 由调用方通过 ThinkingBlock 渲染
		const cleanText = stripThinkingTags(stripAnsi(props.text));
		// 渲染和流式冻结交给 MarkdownStream，只有已完成的超长正文提供折叠预览。
		return (
			<div className="assistant-text markdown-body" data-settle={props.settle ? "1" : undefined}>
				{props.images && props.images.length > 0 && (
					<div className="message-images">
						{props.images.map((img, index) => {
							// 历史生图图片只带 ref 引用（走 pideck-img:// 协议），无源时不渲染空图
							const src = imageContentSrc(img);
							if (!src) return null;
							return <MessageImage key={index} src={src} alt={t("app.imageAlt", { index: index + 1 })} className="message-image" placeholderClass="min-h-24" onClick={() => props.onPreviewImage(img)} />;
						})}
					</div>
				)}
				{!props.isStreaming && shouldCollapseSettledText(cleanText.length) ? (
					<SettledLongAnswer text={cleanText} messageId={props.messageId} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />
				) : (
					<MarkdownStream answer text={cleanText} isStreaming={Boolean(props.isStreaming)} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />
				)}
			</div>
		);
	},
	// 自定义比较：正文文件回调绑定栏级 cwd/project，作用域变化时必须刷新；其余稳定回调仍忽略，
	// 避免 App 常规渲染让历史消息反复解析 Markdown。
	(prev, next) => prev.text === next.text && prev.isStreaming === next.isStreaming && prev.settle === next.settle && prev.images === next.images && prev.onOpenFile === next.onOpenFile,
);

/** 视觉桥「请求详情」展开面板：展示最近一次 input 转换的模型/耗时/token/提示词与每张图结果。
 * 事件数据来自扩展写的 pi-deck-vision-events.jsonl（经 IPC 拉取），与消息文本里的图片 #N 序号同源。 */
function VisionBridgeDetail(props: { events: VisionEventsInfo | null; loading: boolean }) {
	if (props.loading) {
		return <p className="mt-2 text-micro text-muted-foreground">…</p>;
	}
	const batch = props.events?.events.filter((e) => e.kind === "input").at(-1);
	if (!batch) {
		return <p className="mt-2 text-micro text-muted-foreground">{t("app.visionNoEvents")}</p>;
	}
	return (
		// scroll-ok: bounded —— 行数有硬上限（受控分页 / 上限常量 / 固定枚举），不随数据无限增长。
		<div className="mt-2 max-h-56 overflow-y-auto border-t border-border/60 pt-2 text-micro leading-relaxed text-muted-foreground">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="font-mono text-foreground/80">{batch.model}</span>
				<span>{formatDuration(batch.totalDurationMs)}</span>
				<span>{t("app.imageAlt", { index: batch.items.length })}</span>
			</div>
			<ul className="mt-1 space-y-1">
				{batch.items.map((it) => (
					<li key={it.index} className={cn(it.ok ? "" : "text-danger", "break-words")}>
						{t("app.visionRequestItem", {
							index: it.index,
							duration: it.cached ? "" : `${formatDuration(it.durationMs)} · `,
							tokens: typeof it.outputTokens === "number" ? `${t("app.visionOutputTokens", { count: it.outputTokens })} · ` : "",
							status: it.cached ? t("app.visionCacheHit") : it.ok ? "" : t("app.visionRequestFailed", { error: it.error ?? "" }),
						})}
					</li>
				))}
			</ul>
			{/* 提示词完整显示：长模板换行展示，不再单行省略（用户反馈展开后内容看不全） */}
			<p className="mt-1 break-words whitespace-pre-wrap" title={batch.prompt}>
				{t("app.visionRequestPrompt")}：{batch.prompt}
			</p>
		</div>
	);
}

/** 用户消息：右对齐气泡 + 附件 + hover 显隐操作栏（复制/编辑/删除/重发/修改输入框）。
 * 编辑分两种：原地编辑（修改 JSONL + 重载会话）和修改输入框（放回 composer 不自动发送）。 */
export const UserBubble = memo(function UserBubble(props: {
	message: ChatMessage;
	/** 新消息入场动画：发送后乐观上屏的用户消息播放一次 */
	fresh?: boolean;
	onPreviewImage: (image: ImageContent) => void;
	onOpenFile?: (path: string) => void;
	onResendUserMessage?: (message: ChatMessage) => void;
	onEditMessage?: (message: ChatMessage, newText: string) => void;
	onDeleteMessage?: (messageId: string, entryId?: string) => void;
	onRemoveMessageImage?: (message: ChatMessage, index: number) => void;
	/** 从该用户消息 fork 新会话；忙碌时不展示入口 */
	onForkMessage?: (message: ChatMessage) => void;
	/** 回退工作区文件到该消息时刻前最近的检查点；仅 pi 后端注入（rewind 能力） */
	onRewindToMessage?: (message: ChatMessage) => void;
	/** 是否为最后一条用户消息，用于控制重发按钮的显隐 */
	isLastUserMessage?: boolean;
	/** 仅当该消息后出现 error/abort 时显示重发（取代无条件 isLastUserMessage） */
	showResendButton?: boolean;
	validCommandNames?: Set<string>;
	validFilePaths?: Set<string>;
	/** Agent 正在处理请求或流式输出中时禁用编辑/删除等操作按钮 */
	agentRunning?: boolean;
	/** fork 进行中：仅当前消息禁用按钮，避免连点重复 fork */
	forking?: boolean;
	/** 历史进行中种类（重发/编辑/删除/fork）：动作行整组替换为 spinner + 文案（与 Web pending 同口径）。 */
	pendingKind?: import("../../atoms/session-atoms").PendingHistoryMutationKind | null;
	/** 打开多选分享弹框 */
	onEnterMultiSelect?: () => void;
	/**
	 * 本会话发图时视觉桥是否会真正跑。
	 * false = 模型已支持看图 / DSH 不跑 pi 扩展；null = 模型目录尚未解析。
	 * 未传时保持旧行为（只看视觉桥开关），避免单测/Web 嵌入漏传。
	 */
	visionBridgeExpected?: boolean | null;
}) {
	const { message } = props;
	// fork 入口始终展示（hover 可见）；忙碌/进行中仅禁用而非隐藏，避免用户误以为入口「时有时无」。
	// entryId 解析放到点击时做（meta 缺失时走 getForkMessages 回退）。
	const canFork = Boolean(props.onForkMessage);
	const rowRef = useRef<HTMLElement | null>(null);
	const [editing, setEditing] = useState(false);
	const [editText, setEditText] = useState("");
	const editAreaRef = useRef<HTMLDivElement | null>(null);
	// 长消息折叠（2026-08）：超过 8 行（line-clamp-8）折叠为预览，避免超长发送全量铺开；
	// 溢出检测用 ResizeObserver 对比 scrollHeight/clientHeight，折叠态下才测量（展开态保持按钮可见）。
	const [messageExpanded = false, setMessageExpanded] = useReadingState("expanded", message.id);
	const [messageOverflowing, setMessageOverflowing] = useState(false);
	// 文件 chip 右键菜单：记录光标坐标（Radix 受控 dropdown 按不可见 Trigger 矩形定位）
	const [fileChipMenu, setFileChipMenu] = useState<{ path: string; x: number; y: number } | null>(null);
	const openFileChipMenu = useCallback((path: string, x: number, y: number) => {
		setFileChipMenu({ path, x, y });
	}, []);
	const userTextRef = useRef<HTMLDivElement | null>(null);
	// 长消息折叠高度过渡：在 line-clamp-8 与自然全文高度间平滑伸缩，收起结束再无缝恢复截断。
	const messageClampMotion = useClampedHeightTransition({ expanded: messageExpanded, lines: 8, elementRef: userTextRef });
	// 视觉桥「请求详情」展开态：事件数据懒加载（用户点击才拉取，避免每条消息都读事件文件）
	const [visionDetailOpen, setVisionDetailOpen] = useState(false);
	const [visionEvents, setVisionEvents] = useState<VisionEventsInfo | null>(null);
	const [visionLoading, setVisionLoading] = useState(false);
	const loadVisionEvents = useCallback(async () => {
		if (visionEvents || visionLoading) return;
		setVisionLoading(true);
		try {
			setVisionEvents(await window.piDesktop.config.visionGetEvents());
		} catch {
			// 读取失败保持空态（卡片仍显示，详情区显示暂无记录）
			setVisionEvents({ exists: false, size: 0, events: [], truncated: false });
		} finally {
			setVisionLoading(false);
		}
	}, [visionEvents, visionLoading]);
	// 实时消息的视觉桥卡片：pi 只把转换结果写会话文件、不推送给实时消息流，
	// 因此对带图片的乐观消息轮询事件文件，按图片哈希匹配本次转换批次。
	const [imageHashes, setImageHashes] = useState<string[] | null>(null);
	const [visionMatch, setVisionMatch] = useState<VisionBridgeEvent | null>(null);
	const [visionPolling, setVisionPolling] = useState(false);
	const [visionBridgeEnabled, setVisionBridgeEnabled] = useState<boolean | null>(null);
	// 图片哈希与扩展侧 imageHash（sha256 前 24 位）同源
	useEffect(() => {
		const images = message.images ?? [];
		if (images.length === 0) return;
		// 视觉桥事件按图片 base64 哈希匹配；历史生图图片只有 ref 引用（无字节），
		// 不参与匹配——全部无内联字节时直接不发起轮询。
		const inline = images.map((image) => image.data).filter((data): data is string => typeof data === "string" && data.length > 0);
		if (inline.length === 0) return;
		let cancelled = false;
		void visionImageHashes(inline).then((hashes) => {
			if (!cancelled) setImageHashes(hashes);
		});
		return () => {
			cancelled = true;
		};
	}, [message.images]);
	// 激活编辑时自动滚动到编辑区
	useEffect(() => {
		if (editing && editAreaRef.current) {
			editAreaRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
		}
	}, [editing]);
	// 长消息折叠溢出检测：折叠态 clamp 生效后 scrollHeight > clientHeight 即溢出；
	// 窗口缩放/内容变化（chips 换行）都会经 ResizeObserver 重新测量。
	useLayoutEffect(() => {
		const el = userTextRef.current;
		if (!el) return;
		const check = () => {
			if (messageExpanded || !messageClampMotion.clamped) return; // 展开或过渡中无需重测，保持按钮可见
			setMessageOverflowing(el.scrollHeight > el.clientHeight + 1);
		};
		// ResizeObserver 挂载后会先回调一次；直接check会在逐条挂载历史消息时
		// 强制同步布局，重复测量整条时间线。统一在浏览器布局完成后读取。
		const observer = new ResizeObserver(check);
		observer.observe(el);
		return () => observer.disconnect();
	}, [messageExpanded, messageClampMotion.clamped, editing, message.text]);
	// 视觉桥块：pi-deck-vision 扩展把用户消息里的图片换成描述文本时，会在消息里
	// 留下「[图片 #N（视觉桥已查看...）]」/失败标记。先剥出块，渲染成可视化卡片，
	// 用户才能直观看到「走了视觉桥」以及转换结果/失败原因，而不是一段方括号文本。
	const vision = useMemo(() => extractVisionBridgeBlocks(stripAnsi(message.text)), [message.text]);
	const visionBlocks = vision.blocks;
	// 先读取开关再轮询事件文件：视觉桥关闭、DSH、或当前模型已勾选图片能力时，
	// 不能把普通图片消息误显示为“转换中”。配置/模型目录都是异步的，
	// null 表示尚未确认，期间保持静默而不是乐观显示动画。
	useEffect(() => {
		const images = message.images ?? [];
		if (props.visionBridgeExpected === false || images.length === 0 || visionBlocks.length > 0 || !imageHashes || imageHashes.length === 0) {
			setVisionBridgeEnabled(false);
			setVisionPolling(false);
			return;
		}
		if (props.visionBridgeExpected === null) {
			setVisionBridgeEnabled(null);
			setVisionPolling(false);
			return;
		}
		let cancelled = false;
		void window.piDesktop.config
			.visionGetConfig()
			.then(({ config }) => {
				if (!cancelled) setVisionBridgeEnabled(config?.enabled === true);
			})
			.catch(() => {
				if (!cancelled) setVisionBridgeEnabled(false);
			});
		return () => {
			cancelled = true;
		};
	}, [imageHashes, message.images, visionBlocks.length, props.visionBridgeExpected]);

	// 发送后短窗口内轮询事件文件（0/700/1800/3200ms），命中即渲染实时卡片，超时静默放弃。
	// 依赖 visionBlocks.length：历史消息文本里已有标记块时走文本卡片，不再轮询。
	useEffect(() => {
		const images = message.images ?? [];
		if (visionBridgeEnabled !== true || images.length === 0 || visionBlocks.length > 0 || !imageHashes || imageHashes.length === 0) {
			setVisionPolling(false);
			return;
		}
		let cancelled = false;
		let timer: number | undefined;
		const delays = [0, 700, 1800, 3200];
		let attempt = 0;
		const poll = async () => {
			if (cancelled) return;
			setVisionPolling(true);
			try {
				const info = await window.piDesktop.config.visionGetEvents();
				if (cancelled) return;
				const matched = matchVisionBridgeEvent(info.events, imageHashes, message.timestamp);
				if (matched) {
					setVisionMatch(matched);
					setVisionPolling(false);
					return;
				}
			} catch {
				// 拉取失败静默，等下一轮重试
			}
			attempt++;
			if (attempt < delays.length) timer = window.setTimeout(poll, delays[attempt]);
			else setVisionPolling(false);
		};
		void poll();
		return () => {
			cancelled = true;
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [imageHashes, message.images, message.timestamp, visionBlocks.length, visionBridgeEnabled]);
	const cleanText = vision.text;
	// 开合和悬停不改变正文，也无需再次解析文件、引用和命令 chip。
	const bubbleContent = useMemo(
		() => renderBubbleSegments(buildBubbleRefSegments(cleanText), { onOpenFile: props.onOpenFile, validCommandNames: props.validCommandNames, validFilePaths: props.validFilePaths, onFileContextMenu: openFileChipMenu }),
		[cleanText, props.onOpenFile, props.validCommandNames, props.validFilePaths, openFileChipMenu],
	);
	// 复制用的两个文本都要处理完整正文（`replaceExpandedRefBlocksWithLabels` + `stripMarkdown`），
	// 原来在 render 期要算三次。只有点「复制」那一刻才需要，走 useLazyValue 推迟；
	// 返回的函数引用稳定，`CopyMenu` 的 memo 不受影响。
	const resolveMarkdown = useLazyValue(() => replaceExpandedRefBlocksWithLabels(message.text), [message.text]);
	const resolvePlain = useLazyValue(() => stripMarkdown(replaceExpandedRefBlocksWithLabels(cleanText)), [cleanText]);
	// 编辑框的提交键帽跟随「发送快捷键」设置（与下方 onKeyDown 的判定同源）。
	const sendShortcut = useAtomValue(sendShortcutAtom);
	const editSendKeyHint = useSendShortcutKeyHint();
	/** 原地编辑不影响输入框；先提交给确认弹窗。 */
	const handleSaveEdit = () => {
		if (!props.onEditMessage) return;
		// 空文本 = 放弃编辑（退出编辑态、保留原文），不让按钮无响应。
		if (!editText.trim()) {
			setEditing(false);
			return;
		}
		props.onEditMessage(message, editText);
		setEditing(false);
	};
	/** 编辑后重发：放回 composer 输入框，由用户自行修改后发送。 */
	const handleEditAndResend = () => {
		document.querySelector<HTMLElement>(".composer-box:not([inert] *) .rich-input, .composer-box:not([inert] *) textarea")?.focus();
		window.dispatchEvent(new CustomEvent("user-message-edit", { detail: { text: message.text, images: message.images } }));
	};
	return (
		<article /* user-turn 为 e2e 选择器锚点 */ ref={rowRef} className={`user-turn group/user mb-4 flex w-full min-w-0 max-w-full flex-col items-end ${props.fresh ? "user-turn--fresh motion-safe:animate-[message-enter_260ms_var(--ease-out-quint)_both]" : ""}`} data-message-id={message.id}>
			{message.images && message.images.length > 0 && (
				<div className="mb-2 flex max-w-[min(82%,64ch)] flex-wrap justify-end gap-2">
					{message.images.map((img, index) => {
						// 参考图在历史里同样是 ref 引用（新图是内联 base64），统一走解析器
						const src = imageContentSrc(img);
						if (!src) return null;
						return (
							<div key={index} className="group/img relative">
								<MessageImage src={src} alt={t("app.imageAlt", { index: index + 1 })} className="size-16 max-h-40 cursor-pointer rounded-md border border-border object-cover transition-colors duration-fast hover:border-border-strong" onClick={() => props.onPreviewImage(img)} />
								{/* 上传图片此前只有点击预览、无复制/保存入口（2026-10 用户反馈）；hover 动作条与生图卡片同规格 */}
								<div className="absolute -top-2 right-0 z-10 opacity-0 transition-opacity duration-fast group-hover/img:opacity-100 focus-within:opacity-100" onClick={(event) => event.stopPropagation()}>
									<ImageActionButtons image={img} onRemove={props.onRemoveMessageImage && img.data ? () => props.onRemoveMessageImage?.(message, index) : undefined} />
								</div>
							</div>
						);
					})}
				</div>
			)}
			{visionBlocks.length > 0 && (
				<div className="mb-2 flex w-full max-w-[min(82%,64ch)] flex-col items-end gap-1">
					{visionBlocks.map((block, bi) =>
						block.kind === "success" ? (
							// 成功：徽章行（图标 + 视觉桥已查看 + 图片序号）+ 描述正文
							<div key={bi} className="vision-bridge-card w-full min-w-0 rounded-lg border border-border bg-background/70 p-2" title={t("app.visionBridgeSeenDesc")}>
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-1 text-micro font-medium text-muted-foreground">
										<Eye size={12} className="shrink-0 text-[var(--color-accent)]" />
										<span>{t("app.visionBridgeSeen")}</span>
										<span className="text-muted-foreground/60">·</span>
										<span>{t("app.visionBridgeImageLabel", { index: block.index })}</span>
									</div>
									<button
										type="button"
										className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-1 text-micro text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
										onClick={() => {
											setVisionDetailOpen((open) => !open);
											if (!visionDetailOpen) void loadVisionEvents();
										}}
									>
										<ChevronDown size={11} className={cn("transition-transform duration-base ease-out-quint", visionDetailOpen && "rotate-180")} aria-hidden="true" />
										{t("app.visionDetail")}
									</button>
								</div>
								{block.description && <p className="mt-1 text-control leading-[1.6] break-words whitespace-pre-wrap text-text-primary">{block.description}</p>}
								<CollapseMotion open={visionDetailOpen}>
									<VisionBridgeDetail events={visionEvents} loading={visionLoading} />
								</CollapseMotion>
							</div>
						) : block.kind === "skipped" ? (
							// 未发送：中性提示卡（视觉桥没开/没选模型，图片压根没进转换流程，不是故障）。
							// 用 warning 而非 danger：红色意味着「出错了」，会把用户引去检查 Key/接口地址，
							// 而真正要做的只是开视觉桥或给模型勾上图片输入（2026-09 反馈）。
							<div key={bi} className="w-full min-w-0 rounded-lg border border-warning/40 bg-warning/10 p-2" title={t("app.visionBridgeNotSentDesc")}>
								<div className="flex items-center gap-1 text-micro font-medium text-warning">
									<EyeOff size={12} className="shrink-0" />
									<span>{t("app.visionBridgeNotSent")}</span>
									<span className="text-warning/60">·</span>
									<span>{t("app.visionBridgeImageLabel", { index: block.index })}</span>
								</div>
								{block.reason && <p className="mt-1 text-control leading-[1.6] break-words whitespace-pre-wrap text-text-primary">{block.reason}</p>}
							</div>
						) : (
							// 失败：红色卡片，原因直出，用户不用去设置页翻日志
							<div key={bi} className="w-full min-w-0 rounded-lg border border-danger/40 bg-danger-soft/40 p-2" title={t("app.visionBridgeFailedDesc")}>
								<div className="flex items-center gap-1 text-micro font-medium text-danger">
									<AlertTriangle size={12} className="shrink-0" />
									<span>{t("app.visionBridgeFailed")}</span>
									<span className="text-danger/60">·</span>
									<span>{t("app.visionBridgeImageLabel", { index: block.index })}</span>
								</div>
								{block.reason && <p className="mt-1 text-control leading-[1.6] break-words text-danger/90">{block.reason}</p>}
							</div>
						),
					)}
				</div>
			)}
			{/* 实时消息：文本里没有标记块（转换结果只写会话文件），用事件文件匹配渲染卡片 */}
			{visionBlocks.length === 0 && visionPolling && !visionMatch && (
				<div className="mb-2 flex w-full max-w-[min(82%,64ch)] flex-col items-end">
					<div className="flex items-center gap-1 rounded-lg border border-border bg-background/70 px-2 py-1 text-micro text-muted-foreground">
						<Loader2 size={11} className="animate-pideck-spin" />
						<span>{t("app.visionConverting")}</span>
					</div>
				</div>
			)}
			{visionBlocks.length === 0 && visionMatch && (
				<div className="mb-2 flex w-full max-w-[min(82%,64ch)] flex-col items-end gap-1">
					{visionMatch.items.map((item) =>
						item.ok ? (
							// 成功：徽章行（图标 + 视觉桥已查看 + 图片序号）+ 描述正文（与历史标记卡片同款）
							<div key={item.index} className="vision-bridge-card w-full min-w-0 rounded-lg border border-border bg-background/70 p-2" title={t("app.visionBridgeSeenDesc")}>
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-1 text-micro font-medium text-muted-foreground">
										<Eye size={12} className="shrink-0 text-[var(--color-accent)]" />
										<span>{t("app.visionBridgeSeen")}</span>
										<span className="text-muted-foreground/60">·</span>
										<span>{t("app.visionBridgeImageLabel", { index: item.index })}</span>
									</div>
									<button
										type="button"
										className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-1 text-micro text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
										onClick={() => {
											setVisionDetailOpen((open) => !open);
											if (!visionDetailOpen) void loadVisionEvents();
										}}
									>
										<ChevronDown size={11} className={cn("transition-transform duration-base ease-out-quint", visionDetailOpen && "rotate-180")} aria-hidden="true" />
										{t("app.visionDetail")}
									</button>
								</div>
								{item.description && <p className="mt-1 text-control leading-[1.6] break-words whitespace-pre-wrap text-text-primary">{item.description}</p>}
								<CollapseMotion open={visionDetailOpen}>
									<VisionBridgeDetail events={visionEvents} loading={visionLoading} />
								</CollapseMotion>
							</div>
						) : (
							// 失败：红色卡片，原因直出（与历史标记卡片同款）
							<div key={item.index} className="w-full min-w-0 rounded-lg border border-danger/40 bg-danger-soft/40 p-2" title={t("app.visionBridgeFailedDesc")}>
								<div className="flex items-center gap-1 text-micro font-medium text-danger">
									<AlertTriangle size={12} className="shrink-0" />
									<span>{t("app.visionBridgeFailed")}</span>
									<span className="text-danger/60">·</span>
									<span>{t("app.visionBridgeImageLabel", { index: item.index })}</span>
								</div>
								{item.error && <p className="mt-1 text-control leading-[1.6] break-words text-danger/90">{item.error}</p>}
							</div>
						),
					)}
				</div>
			)}
			{cleanText && !editing && (
				<div className="user-turn-bubble relative w-fit min-w-0 max-w-[min(82%,64ch)] rounded-[14px] border px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere] break-words">
					<div
						ref={userTextRef}
						style={messageClampMotion.style}
						onTransitionEnd={messageClampMotion.onTransitionEnd}
						// user-turn-text 是气泡 chip 样式的唯一作用域锚点：timeline.css 的
						// `.user-turn-text .input-chip*` 全靠它生效（漏写时 chip 会退化成裸文本，
						// 且 lucide 图标会被 preflight 的 svg{display:block} 撑成单独一行）。
						className={cn("user-turn-text text-chat text-text-primary whitespace-pre-wrap break-words", messageClampMotion.clamped && "line-clamp-8", messageClampMotion.className)}
					>
						{messageExpanded && bubbleContent.length === 1 && typeof bubbleContent[0] === "string" ? plainReadingBlocks(bubbleContent[0]) : bubbleContent}
					</div>
					{/* 折叠时悬浮展开按钮，异步测量结果不能改变气泡高度；收起过渡期间跟底收缩，结束无缝回右下角。 */}
					{(messageExpanded || messageOverflowing) && (
						<div className={messageClampMotion.clamped ? "absolute right-2 bottom-1 flex justify-end rounded bg-muted pl-1" : "relative mt-1 flex justify-end"}>
							{/* 折叠态底部渐变提示还有内容；展开态不需要 */}
							{messageClampMotion.clamped && <div className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-muted/70 to-transparent" aria-hidden="true" />}
							<button
								type="button"
								className="inline-flex items-center gap-1 rounded px-1 py-1 text-micro text-text-tertiary transition-colors duration-fast hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
								onClick={() => {
									const next = !messageExpanded;
									messageClampMotion.prepareToggle(next);
									setMessageExpanded(next);
								}}
								aria-expanded={messageExpanded}
							>
								<ChevronDown size={11} className={cn("transition-transform duration-base ease-out-quint", messageExpanded && "rotate-180")} aria-hidden="true" />
								{messageExpanded ? t("app.messageCollapse") : t("app.messageExpand")}
							</button>
						</div>
					)}
				</div>
			)}
			{editing && (
				<div className="flex w-full min-w-0 flex-col gap-2 rounded-md border border-border-subtle bg-[color:color-mix(in_srgb,var(--color-accent)_3%,var(--color-bg-panel))] pl-2" ref={editAreaRef}>
					<div className="flex items-center gap-1 text-xs font-medium text-[var(--color-accent)] before:content-['✎'] before:text-sm">{t("common.edit")}</div>
					<Textarea
						className="min-h-[100px] max-h-[400px] w-full resize-y rounded-sm border border-[var(--color-accent)] bg-bg-panel p-2 font-mono text-sm leading-relaxed text-text-primary outline-none focus:border-[var(--color-accent)] focus:shadow-[var(--focus-ring)]"
						value={editText}
						onChange={(e) => setEditText(e.target.value)}
						onKeyDown={(e) => {
							// 与 composer 同一套判定：编辑框的提交键跟随「发送快捷键」设置，
							// 不再写死 Ctrl/⌘+Enter（设置成 Enter 发送却按 Enter 只换行会很割裂）。
							if (getComposerEnterIntent(e, sendShortcut) === "send") {
								e.preventDefault();
								handleSaveEdit();
							}
							if (e.key === "Escape") setEditing(false);
						}}
						autoFocus
					/>
					<div className="flex justify-end gap-2">
						<Button variant="outline" size="sm" className="h-auto border-[var(--color-accent)] px-3 py-1 text-xs text-[var(--color-accent)] shadow-none hover:text-[var(--color-accent)]" onClick={handleSaveEdit} title={`${t("app.send")} ${editSendKeyHint}`}>
							{t("app.send")}
							<kbd aria-hidden="true" className="ml-1 rounded border border-current/30 px-1 py-px font-mono text-micro leading-none opacity-70">
								{editSendKeyHint}
							</kbd>
						</Button>
						<Button variant="outline" size="sm" className="h-auto px-3 py-1 text-xs shadow-none" onClick={() => setEditing(false)}>
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			)}
			<div className="mt-1 inline-flex items-center gap-2 text-micro tabular-nums text-text-tertiary">
				<time>{formatTime(message.timestamp)}</time>
			</div>
			{props.pendingKind ? (
				<div className="user-turn-actions flex min-h-6 items-center gap-1 text-xs text-text-secondary" role="status">
					<Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" />
					<span>{props.pendingKind === "resend" ? t("web.msgResending") : props.pendingKind === "delete" ? t("web.msgDeleting") : props.pendingKind === "fork" ? t("message.historyOverlay.forking") : t("web.msgSaving")}</span>
				</div>
			) : (
				<div className="user-turn-actions flex min-h-6 items-center gap-1 opacity-0 transition-opacity duration-fast group-hover/user:opacity-100 focus-within:opacity-100">
					<CopyMenu resolveText={resolvePlain} resolveMarkdown={resolveMarkdown} targetRef={rowRef} />
					<Button type="button" variant="ghost" size="icon-sm" className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95" onClick={props.onEnterMultiSelect} title={t("app.multiSelectEnter")}>
						<Share size={14} />
					</Button>
					{/* fork 忙碌时也不隐藏、仅禁用：入口稳定可见，避免用户误以为「时有时无」 */}
					{!editing && canFork && (
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95"
							disabled={props.agentRunning || props.forking}
							onClick={() => props.onForkMessage?.(message)}
							title={props.agentRunning ? t("app.forkBusyTitle") : t("app.forkFromMessageTitle")}
							aria-label={t("app.forkFromMessage")}
						>
							<GitFork size={14} strokeWidth={1.8} aria-hidden="true" />
						</Button>
					)}
					{/* 回退到此消息：把工作区文件恢复到该消息时刻前最近的检查点（见 injector 的最近点解析） */}
					{!editing && props.onRewindToMessage && (
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95"
							disabled={props.agentRunning}
							onClick={() => props.onRewindToMessage?.(message)}
							title={props.agentRunning ? t("app.forkBusyTitle") : t("rewind.restoreTitle")}
							aria-label={t("rewind.restore")}
						>
							<Undo2 size={14} strokeWidth={1.8} aria-hidden="true" />
						</Button>
					)}
					{!editing && !props.agentRunning && (
						<>
							{props.onEditMessage && (
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95"
									onClick={() => {
										setEditText(cleanText);
										setEditing(true);
									}}
									title={t("common.edit")}
								>
									<SquarePen size={14} />
								</Button>
							)}
							<Button type="button" variant="ghost" size="icon-sm" className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95" onClick={handleEditAndResend} title={t("app.editAndResendTitle")}>
								<UserPen size={14} />
							</Button>
							{props.onDeleteMessage && (
								<Button type="button" variant="ghost" size="icon-sm" className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95" onClick={() => props.onDeleteMessage?.(message.id, messageEntryId(message))} title={t("common.delete")}>
									<Trash size={14} />
								</Button>
							)}
							{(props.isLastUserMessage || props.showResendButton) && props.onResendUserMessage && (
								<Button type="button" variant="ghost" size="icon-sm" className="user-turn-action-btn size-7 rounded-sm text-muted-foreground hover:scale-105 hover:bg-muted hover:text-foreground active:scale-95" onClick={() => props.onResendUserMessage?.(message)} title={t("app.resendTitle")}>
									<Send size={14} />
								</Button>
							)}
						</>
					)}
				</div>
			)}
			{/* 文件 chip 右键菜单：默认方式打开 / 在文件夹中显示 / 复制路径。粘贴转文件落
			    在 userData、项目外路径无 scope，主进程不设边界直接交给系统；菜单形态与
			    文件抽屉右键菜单（ComposerOverlayContextMenu）保持一致。 */}
			{fileChipMenu && (
				<DropdownMenu
					key={`${fileChipMenu.x}:${fileChipMenu.y}`}
					modal={false}
					open
					onOpenChange={(open) => {
						if (!open) setFileChipMenu(null);
					}}
				>
					<DropdownMenuPointTrigger x={fileChipMenu.x} y={fileChipMenu.y} />
					<DropdownMenuContent align="start" side="bottom" className="min-w-40">
						<DropdownMenuItem
							onSelect={() => {
								void desktopApi.files.open(fileChipMenu.path).catch((error) => showNotice(t("app.openFileFailed", { error: error instanceof Error ? error.message : String(error) })));
							}}
						>
							{t("menu.defaultOpen")}
						</DropdownMenuItem>
						<DropdownMenuItem
							onSelect={() => {
								void desktopApi.files.showInFolder(fileChipMenu.path).catch((error) => showNotice(t("app.openFileFailed", { error: error instanceof Error ? error.message : String(error) })));
							}}
						>
							{t("menu.revealFile")}
						</DropdownMenuItem>
						<DropdownMenuItem
							onSelect={() => {
								void writeClipboard(fileChipMenu.path).then((ok) => {
									if (ok) showNotice(t("copy.success"), 1200);
								});
							}}
						>
							{t("menu.copyPath")}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</article>
	);
});

export function ImagePreviewModal(props: { image: ImageContent; onClose: () => void }) {
	const src = imageContentSrc(props.image);
	if (!src) return null;
	// 浮层本体在 ImageLightbox（Markdown 正文图片也走同一个组件）：动作条「复制/保存」
	// 只对能拿到真实字节的 ImageContent 有意义，所以由这里注入。
	return <ImageLightbox src={src} alt={t("app.imagePreviewAlt")} onClose={props.onClose} actions={<ImageActionButtons image={props.image} />} />;
}

// ANSI 转义码正则:匹配 \x1b[...m 等终端颜色/样式序列
function stripThinkingTags(text: string): string {
	return text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "").trim();
}

/** 引用 chip 图标：与输入框（mentionChip 内联 SVG）同 path 同 stroke 参数，视觉逐像素一致。
 * lucide 组件渲染结果 = 同 viewBox + stroke currentColor + width/height 1em 的 svg。 */
const CHIP_ICONS: Record<string, typeof FileText> = {
	file: FileText,
	skill: Sparkles,
	session: MessageSquare,
	quote: Quote,
};

/** 气泡正文片段：正文 + 引用/会话/skill chip，严格按原文顺序行内渲染。
 *
 * quoted_context / referenced_session / pi 的 skill / PiDeck 的 prompt_template 都自带展示名和
 * 完整模型上下文；因此切会话、重启、模板改名或删除后仍可恢复，不依赖运行时 atom。其余
 * 原始 `@path`、`/command` 正文继续走 renderChipText 重新解析。
 * 顺序必须保持：用户可能「引用A + 描述A + 引用B + 描述B」，把引用全部提前会打乱配对
 * （发送给模型的文本本身顺序正确，问题只在展示层）。 */
function renderBubbleSegments(
	segments: BubbleRefSegment[],
	props: {
		onOpenFile?: (path: string) => void;
		validCommandNames?: Set<string>;
		validFilePaths?: Set<string>;
		/** 文件 chip 右键：弹坐标菜单（默认打开/在文件夹中显示/复制路径） */
		onFileContextMenu?: (path: string, x: number, y: number) => void;
	},
): ReactNode[] {
	const nodes: ReactNode[] = [];
	segments.forEach((segment, index) => {
		// 片段之间补一个空格：块自带的 \n\n 只服务模型阅读，气泡里必须保持行内紧凑，
		// 否则每个 chip 独占一行（用户实测截图：「不像行内 chip」）。
		if (index > 0) nodes.push(" ");
		if (segment.kind === "text") {
			nodes.push(...renderChipText(segment.value, props.onOpenFile, props.validCommandNames, props.validFilePaths, props.onFileContextMenu, `text-${index}-`));
			return;
		}
		const { block } = segment;
		// 数据层 kind 与视觉 kind 解耦：模板（/模板名）与技能（/skill:名）在 pi 是两种资源，
		// 展示上共用同一套斜杠 chip 外观（data-type 保留真实类型，便于样式/测试按类型定位）。
		const chipKind = block.kind;
		const visualKind = chipKind === "template" ? "skill" : chipKind;
		const label = block.kind === "session" ? block.name : block.label;
		// skill/template 正文可能是一整份 SKILL.md 或提示词；它属于模型上下文，不应在
		// 原生 title 中撑出巨大浮层。quote/session 仍保留全文悬浮预览。
		const title = block.kind === "skill" || block.kind === "template" ? `/${label}` : block.text;
		const Icon = CHIP_ICONS[visualKind] ?? FileText;
		nodes.push(
			<span key={`${chipKind}-${block.start}`} className={`input-chip input-chip--${visualKind}`} data-type={chipKind} title={title}>
				{/* inline-block 是必须的：Tailwind preflight 把 svg 设为 display:block，
				    仅靠 legacy 作用域在气泡外的渲染点会再次被拆行 */}
				<Icon className="input-chip__icon inline-block shrink-0" width="12" height="12" aria-hidden="true" />
				<span className="input-chip__label">{formatChipDisplayLabel(visualKind, label)}</span>
			</span>,
		);
	});
	return nodes;
}

/** 将原始 @path / /command 渲染为行内 chip（聊天区展示用，与输入框视觉一致）。
 * 自包含 XML 块由 renderUserBubbleChipText 先折叠；file chip 保留点击打开能力。 */
function renderChipText(text: string, onOpenFile?: (path: string) => void, validCommandNames?: Set<string>, validFilePaths?: Set<string>, onFileContextMenu?: (path: string, x: number, y: number) => void, keyPrefix = ""): ReactNode[] {
	const chips = parseRichInputChips(text, validCommandNames, validFilePaths);
	if (chips.length === 0) return [text];
	const nodes: ReactNode[] = [];
	let cursor = 0;
	for (const chip of chips) {
		if (chip.start > cursor) {
			nodes.push(text.slice(cursor, chip.start));
		}
		const clickable = onOpenFile && chip.kind === "file";
		// 目录引用换成文件夹图标（与文件引用区分）；title 给完整路径便于悬浮确认。
		const isDirectory = chip.kind === "file" && isDirectoryFileChip(chip.raw);
		const Icon = isDirectory ? Folder : (CHIP_ICONS[chip.kind] ?? FileText);
		const title = chip.kind === "file" ? unwrapFileChipPath(chip.raw) : chip.raw;
		nodes.push(
			<span
				key={`${keyPrefix}chip-${chip.start}`}
				className={`input-chip input-chip--${chip.kind}${clickable ? " clickable" : ""}`}
				data-type={chip.kind}
				data-raw={chip.raw}
				title={title}
				onClick={clickable ? () => onOpenFile(unwrapFileChipPath(chip.raw)) : undefined}
				onContextMenu={
					chip.kind === "file"
						? (event) => {
								// 右键出坐标菜单：左键打开之外的入口（系统默认打开/在文件夹中显示/复制路径）
								event.preventDefault();
								onFileContextMenu?.(unwrapFileChipPath(chip.raw), event.clientX, event.clientY);
							}
						: undefined
				}
			>
				<Icon className="input-chip__icon inline-block shrink-0" width="12" height="12" aria-hidden="true" />
				{/* 展示文本与输入框一致（formatChipDisplayLabel），构成区分信号之一 */}
				<span className="input-chip__label">{formatChipDisplayLabel(chip.kind, chip.label)}</span>
			</span>,
		);
		cursor = chip.end;
	}
	if (cursor < text.length) {
		nodes.push(text.slice(cursor));
	}
	return nodes;
}

export { ToolCard, ToolGroupCard };
export { DiagnosticMessageCard, RespondingIndicator, ThinkingBlock };
export { MultiSelectModal };

/**
 * 会话定位轴（beUI PreviewRail）：消息区右缘一列刻度，一根 = 一条用户提问
 * （助手回复、中间回复与 thinking 都不出刻度，见 buildOutline）；
 * 预览卡标题就是用户自己写的话，不再带角色前缀。
 * 静默态整体不可见，指针移上去（或键盘聚焦）才浮现（见 surfaces.css 的 .session-outline-pane）。
 * hover 出预览卡、点击跳转；工具开关已上收会话 Tab 栏（SessionToolAction），
 * 此处不再承载其他入口；容器沿用 .outline-hover 的定位规则（session-outline-pane 贴右缘，有测试守护）。
 *
 * 条数与取哪几条：刻度只覆盖**最近 RAIL_RECENT_TICK_ITEMS 条**消息，更早的走展开态
 * 目录面板（SessionOutlinePanel）。段数按**可用高度**算（railCapacity = 高度 / 12，
 * 没有下限——小窗装不下就少给几段，不许撑出容器）。能一条一根就一条一根：放不下
 * （几百轮会话）才切成 capacity 段、每段只画第一根（railBuckets）。刻度纵向位置因此
 * 等于「这一段会话的第几成」，高度恒定——既不会只看得到最新一批（2026-11「显示不全、
 * 翻回来退化」），也不会随会话增长把屏幕拉满（2026-11「越来越长，装不下」）。段内
 * 其它消息点一下即跳到段首，没有从刻度上消失。
 *
 * 高度自适应：容器被 .outline-hover 的 top/bottom 双向夹持出可用高度，间距按条数
 * 收缩（14px → 最低 12px），不做内部滚动。
 * 滚轮落在刻度上会转发给时间线（导轨是滚动视口的兄弟节点，不转发就滚不动）。
 */
type ConversationOutlineProps = {
	older?: boolean;
	newer?: boolean;
	className?: string;
	directoryKey?: string;
	isReadingRowFrozen?: () => boolean;
	timelineRef?: RefObject<HTMLElement | null>;
	onTimelineWheel?: (deltaY: number, precise?: boolean) => void;
	items: Array<{ id: string; role: string; title: string; time: string; pending?: boolean }>;
	onJump: (id: string) => void;
};

function areConversationOutlinePropsEqual(previous: ConversationOutlineProps, next: ConversationOutlineProps): boolean {
	return (
		previous.isReadingRowFrozen === next.isReadingRowFrozen &&
		previous.directoryKey === next.directoryKey &&
		previous.older === next.older &&
		previous.newer === next.newer &&
		previous.className === next.className &&
		previous.timelineRef === next.timelineRef &&
		previous.onTimelineWheel === next.onTimelineWheel &&
		previous.onJump === next.onJump &&
		areOutlineRailItemsEqual(previous.items, next.items)
	);
}

function ConversationOutlineView(props: ConversationOutlineProps) {
	// The visible timeline checkpoint owns rail feedback; clicking a tick updates it immediately.
	const [railActiveId, setRailActiveId] = useTimelineOutlineActiveId(props.timelineRef, props.items, props.isReadingRowFrozen);
	// 展开态是临时查看行为，不做持久化：每次开应用都弹一个 288px 面板挡正文，
	// 用户第一反应是「我没点它」。收起即回到刻度条。
	const [expanded, setExpanded] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const [availableHeight, setAvailableHeight] = useState(0);
	// 导轨是时间线滚动视口的兄弟节点，滚轮落在它上面不会带动时间线，必须显式转发。
	// React 的 onWheel 是 passive（preventDefault 会被忽略并告警），这里注册原生非 passive 监听。
	const forwardWheelRef = useRef(props.onTimelineWheel);
	useLayoutEffect(() => {
		forwardWheelRef.current = props.onTimelineWheel;
	});
	useLayoutEffect(() => {
		const element = containerRef.current;
		if (!element) return;
		const onWheel = (event: WheelEvent) => {
			const forward = forwardWheelRef.current;
			if (!forward || event.deltaY === 0) return;
			// 展开的目录面板独立滚动。
			if ((event.target as Element | null)?.closest(".session-outline-panel")) return;
			event.preventDefault();
			forward(event.deltaY);
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => element.removeEventListener("wheel", onWheel);
	}, []);
	// 容器高度由 top/bottom 夹持（不随内容变化），ResizeObserver 重测不会形成反馈环；
	// 窗口缩放、--outline-top 变化都会反映为容器尺寸变化，统一在这里重算刻度规划。
	useLayoutEffect(() => {
		const element = containerRef.current;
		if (!element) return;
		const update = () => setAvailableHeight(element.clientHeight);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	// 更早消息入口占一格。其余刻度按可用高度分配，完整目录供跨窗口滚动。
	const railLimit = useMemo(() => {
		const capacity = railCapacity(availableHeight);
		const hasHead = props.items.length > RAIL_RECENT_TICK_ITEMS;
		return Math.max(1, capacity - (hasHead ? 1 : 0));
	}, [availableHeight, props.items.length]);
	// 刻度条只覆盖最近 N 条用户提问，更早的交给展开态面板。
	// 真正的好处不是「变短」，是恢复定位精度：railCapacity 约 66 根（800px 屏），
	// 147 条 > 66 只能均分、每根代表 2.2 条，点一根只落到段首；60 <= 66 就回到
	// 「能一条一根就一条一根」—— 那本来就是这段代码的设计意图。
	// 用固定尾部窗口而不是「跟随阅读位置的滑动窗口」：后者被否决过（纵向位置不代表
	// 会话第几成、翻上翻下整列平移）。
	const windowStart = Math.max(0, props.items.length - RAIL_RECENT_TICK_ITEMS);
	const windowItems = useMemo(() => (windowStart > 0 ? props.items.slice(windowStart) : props.items), [props.items, windowStart]);
	// 索引表必须与被压缩的集合同源：用全量建表、拿切片后的 plan.items 去查，
	// resolveVisibleRailActiveId 找不到最近的一根时会**退到边界那根**（它遍历 railItems
	// 取 distance 最小，越界不返回 undefined）—— 用户在第 21 条，高亮会落到第 88 条。
	const windowItemIndex = useMemo(() => createOutlineItemIndex(windowItems), [windowItems]);
	const visibleItems = useMemo(() => railBuckets(windowItems, railLimit), [windowItems, railLimit]);
	const plan = useMemo(() => planRailTicks(visibleItems, availableHeight), [visibleItems, availableHeight]);
	// 顶端占位项标出「上面还有更早的」；点击它打开面板，不走消息跳转。
	const railItems = useMemo<PreviewRailItem[]>(
		() => [
			...(windowStart > 0
				? [
						{
							id: OUTLINE_WINDOW_HEAD_ID,
							label: t("outline.earlier", { count: windowStart }),
							ariaLabel: t("outline.earlierAria", { count: windowStart }),
							description: "",
							muted: true,
						},
					]
				: []),
			...plan.items.map((item) => {
				return {
					id: item.id,
					role: "user" as const,
					label: item.title,
					ariaLabel: item.title,
					description: item.time,
					// 目录里有、还没加载的检查点：画淡一档，点之前就知道要补页
					muted: item.pending === true,
				};
			}),
		],
		// getI18nLocale() 进依赖：t() 读模块级 locale 且不订阅变化，切语言后
		// windowStart 不变，不写进依赖就会让「更早 · 前 N 条」停在旧语言
		// （同文件 directoryRailItems 已是这个写法，这里曾经漏了）。
		[plan.items, windowStart, getI18nLocale()],
	);
	// 间距必须按**实际渲染条数**算，不能直接用 plan.itemSize：planRailTicks 的分母是
	// visibleItems.length，而 PreviewRail 的导轨总高 = items.length x itemSize，
	// 占位项让实际条数多 1。h=800、count=66 时 plan 给 12px，67 x 12 = 804 就把容器撑破。
	// 判据：railItems.length x railItemSize <= availableHeight。
	const railItemSize = useMemo(() => {
		const total = railItems.length;
		return planRailItemSize(total, availableHeight, plan.itemSize);
	}, [railItems.length, availableHeight, plan.itemSize]);
	const visibleRailActiveId = useMemo(() => resolveVisibleRailActiveId(railActiveId, windowItemIndex, plan.items), [railActiveId, windowItemIndex, plan.items]);

	const outline = (
		<div ref={containerRef} className={cn("outline-hover pointer-events-none", props.className)}>
			{expanded ? (
				<SessionOutlinePanel
					items={props.items}
					sessionId={props.directoryKey}
					activeId={railActiveId}
					onJump={(id) => {
						setRailActiveId(id);
						props.onJump(id);
						// 面板是浮层，会盖住右边近 300px —— 用户跳过去要看的正是被盖住的那一块。
						// 收起是「用完就走」，不是「关掉偏好」。
						setExpanded(false);
					}}
					onClose={() => setExpanded(false)}
				/>
			) : (
				<>
					{railItems.length > 0 && (
						<PreviewRail
							orientation="vertical"
							items={railItems}
							label={t("outline.title")}
							itemSize={railItemSize}
							previewSide="before"
							activeId={visibleRailActiveId}
							highlightActive={visibleRailActiveId !== undefined}
							onItemSelect={(item) => {
								// 顶端占位项不是消息：交给 pendingRailJump 会走 jumpToMessage 查不到节点、
								// 弹「跳转失败」。它代表「更早的那 N 条」，点了就打开面板。
								if (item.id === OUTLINE_WINDOW_HEAD_ID) {
									setExpanded(true);
									return;
								}
								setRailActiveId(item.id);
								props.onJump(item.id);
							}}
							/* 刻度轴固定 28px 热区宽；min-h-0 抵消组件自带的演示高度。不再整体压 opacity-45，
							   由刻度自身区分静默淡墨与活动主色，避免静止时活动项与普通项糊成一片灰。 */
							className="pointer-events-auto min-h-0 w-7"
							railClassName="w-full content-center [&_[data-slot=preview-rail-item]]:w-full"
							previewContainerClassName="inset-y-0 right-8 left-auto w-64"
							previewClassName="[&_[data-slot=preview-rail-card]]:h-20 [&_[data-slot=preview-rail-card]]:overflow-hidden [&_[data-slot=preview-rail-card]]:p-3 [&_[data-slot=preview-rail-title]]:line-clamp-1 [&_[data-slot=preview-rail-title]]:text-xs [&_[data-slot=preview-rail-title]]:leading-4 [&_[data-slot=preview-rail-description]]:line-clamp-1 [&_[data-slot=preview-rail-description]]:text-xs [&_[data-slot=preview-rail-description]]:leading-4"
						/>
					)}
				</>
			)}
		</div>
	);
	if (!props.directoryKey) return outline;
	return (
		<>
			{outline}
			<TurnScrollbar key={props.directoryKey} timelineRef={props.timelineRef} count={props.items.length} label={t("outline.title")} older={props.older} newer={props.newer} onScrollBy={props.onTimelineWheel} />
		</>
	);
}

export const ConversationOutline = memo(ConversationOutlineView, areConversationOutlinePropsEqual);

export { DrawerContent, SessionFileSummary, SessionHistoryModal } from "./WorkspaceSurface";

export { FileContextMenu, PromptSuggestions } from "./ComposerOverlayComponents";

/** 会话管理弹框：展示项目所有会话，支持多选删除、导出、重命名 */
