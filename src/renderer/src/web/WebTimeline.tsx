/**
 * WebTimeline — Web 端消息时间线（与桌面 SessionMessageTimeline 同风格）。
 *
 * 数据源为 useChat 的 messages（流式实时）+ 历史分页注入：
 * - 用户消息 → 右对齐气泡（复用桌面 user-turn 布局类）
 * - 助手消息 → 扁平 Markdown（WebAssistantText）
 * - reasoning part → 可折叠思考卡片（复用桌面 ThinkingBlock 视觉）
 * - tool-invocation part → 工具卡片（复用桌面 tool-card 视觉）
 * - 流式期间底部显示响应指示器；出错显示诊断卡
 */
import { Fragment, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type MutableRefObject } from "react";
import { Loader2, ArrowDown, Brain, Check, ChevronDown, ChevronRight, ChevronUp, Clock, Copy, ListTree, MessagesSquare, Pencil, RefreshCw, Share2, Trash2, Wrench, X } from "lucide-react";
import type { UIMessage } from "ai";
import { Button } from "@/components/ui-shadcn/button";
import { t } from "@/i18n";
import { shareWebText } from "./webShare";
import { cn } from "@/lib/utils";
import { batchValueOf, splitAskOption, formatAskTitle, serializeBatchAnswers } from "../utils/askUi";
import { WebAssistantText } from "./WebAssistantText";
import type { WebPendingUiRequest } from "./webTypes";
import type { FlatTimelineViewportHandle } from "@/components/session/timeline/FlatTimelineViewport";
import { FlatTimelineTree, type FlatTimelineTreeProps } from "@/components/session/timeline/FlatTimelineTree";
import type { RowId } from "@/components/session/timeline/timelineVisibleRows";
import type { AgentUiResponse } from "../../../shared/types";
import { MarkdownStream } from "@/components/session/MarkdownStream";
import { SingleLinePreview } from "@/components/session/SingleLinePreview";
import type { RunStepsVisibleMemoryEntry } from "@/atoms/session-atoms";
import { useTurnExecution } from "@/components/session/turn/useTurnExecution";
import { activityCountsFromToolNames } from "../../../shared/toolActivityCategory";
import { ProcessGroupHead } from "@/components/session/turn/ProcessGroupHead";
import { TimelineProcessBody, type ProcessReadings, useProcessReadings } from "@/components/session/timeline/TimelineProcessBody";
import { groupWebProcessSegments, webToolActivity, webGroupActivity } from "./webTimelineGrouping";
import { TimelineMarker } from "../components/session/TimelineMarker";
import { LogoMark } from "../components/app/LogoMark";
import { copyTextToClipboard } from "./webClipboard";
import type { WebHistoryPhase } from "./webHistoryLoad";
import { formatDuration, formatTime } from "../components/session/TimelineFormat";
import { projectWebTimelineRows, WEB_TIMELINE_TAIL_ROW } from "./webTimelineRows";

/** 命令式跳转句柄：虚拟化后离屏行没有 DOM，父组件必须走这份映射而不是 getElementById。 */
export type WebTimelineJumpApi = {
	/** 把某条消息所在的回合滚进视口；返回 false 表示已加载条目里没有它。 */
	jumpTo: (messageId: string) => boolean;
	/** 是否已在已加载条目中（用于「命中落在未加载历史页」的判定）。 */
	has: (messageId: string) => boolean;
};
/** 工具参数/结果格式化：字符串原样，对象 pretty JSON，超长截断。 */
function prettyToolValue(value: unknown, maxChars = 4000): string {
	if (value == null) return "";
	let text = typeof value === "string" ? value : "";
	if (!text) {
		try {
			text = JSON.stringify(value, null, 2);
		} catch {
			text = String(value);
		}
	}
	return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (${text.length} chars)` : text;
}

// 纯函数已抽到 webMessageParts（叶子模块，vm 沙箱单测可用）；re-export 保持既有导入路径不破，
// 本模块内部也直接使用（WebUserBubble 渲染）
import { uiMessageText, uiMessageImages, uiMessageTimestamp } from "./webMessageParts";
export { uiMessageText, uiMessageImages } from "./webMessageParts";

// 分组纯函数已抽到 webTimelineGrouping（叶子模块，vm 沙箱单测可用）；re-export 保持既有导入路径不破
import { groupTimelineEntries, sliceEntriesToBoundary, turnPrefixBoundary, validTurnPrefix, type TurnPrefixCache } from "./webTimelineGrouping";
import type { AssistantTurn, TimelineEntry, TurnSegment, WebToolPart } from "./webTimelineGrouping";
export { groupTimelineEntries } from "./webTimelineGrouping";
export { validTurnPrefix, turnPrefixBoundary, sliceEntriesToBoundary } from "./webTimelineGrouping";
export type { AssistantTurn, TimelineEntry, TurnSegment, WebToolPart } from "./webTimelineGrouping";

/** 用户消息右对齐气泡（结构与桌面 UserBubble 一致；P1/P2 增加图片与 hover 操作）。 */
export const WebUserBubble = memo(function WebUserBubble(props: {
	message: UIMessage;
	/** 编辑/重发可用（pi 会话 fork 化后冷会话也可用；DSH 需 runtime 存活） */
	canManage?: boolean;
	/** 删除可用（delete-message 是 runtime 命令，必须 runtime 存活） */
	canDelete?: boolean;
	onEdit?: (messageId: string, newText: string) => void;
	onDelete?: (messageId: string) => void;
	onResend?: (messageId: string) => void;
	/** 乐观更新进行中：编辑=等待服务端确认，删除=即将退场，重发=fork 化迁移中 */
	pendingAction?: "edit" | "delete" | "resend" | null;
	/** 编辑保存成功的确认反馈：气泡闪一拍品牌色环 */
	flash?: boolean;
}) {
	const text = uiMessageText(props.message);
	const images = uiMessageImages(props.message);
	const timestamp = uiMessageTimestamp(props.message);
	const [editing, setEditing] = useState(false);
	const [editDraft, setEditDraft] = useState("");
	if (!text.trim() && images.length === 0) return null;
	const manage = Boolean(props.canManage && props.onEdit && props.onResend);
	const canDelete = Boolean(props.canDelete && props.onDelete);
	return (
		<article className="user-turn group/user flex w-full min-w-0 max-w-full flex-col items-end">
			{images.length > 0 ? (
				<div className="mb-1 flex w-fit max-w-full flex-wrap justify-end gap-1">
					{images.map((src, index) => (
						// eslint-disable-next-line @next/next/no-img-element
						<img key={index} src={src} alt={t("web.messageImage")} className="h-24 w-24 rounded-lg border border-border object-cover" loading="lazy" />
					))}
				</div>
			) : null}
			{editing && manage ? (
				<div className="w-fit min-w-0 max-w-[min(82%,64ch)] rounded-lg border border-primary/40 bg-muted/60 px-3 py-2">
					<textarea
						className="min-h-16 w-full resize-y rounded-md bg-transparent text-sm text-text-primary outline-none"
						value={editDraft}
						autoFocus
						onChange={(event) => setEditDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") setEditing(false);
							if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
								event.preventDefault();
								if (editDraft.trim()) {
									props.onEdit?.(props.message.id, editDraft.trim());
									setEditing(false);
								}
							}
						}}
					/>
					<div className="mt-1 flex justify-end gap-1">
						<Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => setEditing(false)}>
							<X className="size-3.5" aria-hidden="true" />
						</Button>
						<Button
							type="button"
							size="sm"
							className="h-7 px-2"
							disabled={!editDraft.trim()}
							onClick={() => {
								if (editDraft.trim()) {
									props.onEdit?.(props.message.id, editDraft.trim());
									setEditing(false);
								}
							}}
						>
							<Check className="size-3.5" aria-hidden="true" />
						</Button>
					</div>
				</div>
			) : (
				<>
					{text.trim() ? (
						<div className={cn("user-bubble w-fit min-w-0 max-w-[min(82%,64ch)] px-4 py-2 text-sm [overflow-wrap:anywhere] break-words", props.flash && "web-msg-flash-ring")}>
							<div className="text-chat text-text-primary whitespace-pre-wrap break-words">{text}</div>
						</div>
					) : null}
					{/* 提问时间：与桌面 UserBubble 的轮下时间行同源（message.timestamp）：
						历史消息由 chatMessagesToUiMessages 写入 metadata，本端发送时在 sendMessage 带 timestamp。 */}
					{timestamp ? (
						<div className="mt-1 text-micro leading-none tabular-nums text-text-tertiary">
							<time dateTime={new Date(timestamp).toISOString()}>{formatTime(timestamp)}</time>
						</div>
					) : null}
					{/* hover 操作行：复制恒有；编辑/删除/重发需 runtime 存活；触屏无 hover，常驻显示。
						乐观更新进行中整行换成状态指示，避免重复触发。 */}
					{props.pendingAction ? (
						<div className="mt-1 flex items-center gap-1 text-xs text-text-tertiary" role="status">
							<Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" />
							{props.pendingAction === "edit" ? t("web.msgSaving") : props.pendingAction === "resend" ? t("web.msgResending") : t("web.msgDeleting")}
						</div>
					) : (
						<div className="mt-1 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/user:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100">
							<ActionButton label={t("web.msgCopy")} onClick={() => void copyTextToClipboard(text)}>
								<Copy className="size-3.5" aria-hidden="true" />
							</ActionButton>
							{manage ? (
								<>
									<ActionButton
										label={t("web.msgEdit")}
										onClick={() => {
											setEditDraft(text);
											setEditing(true);
										}}
									>
										<Pencil className="size-3.5" aria-hidden="true" />
									</ActionButton>
									<ActionButton label={t("web.msgResend")} onClick={() => props.onResend?.(props.message.id)}>
										<RefreshCw className="size-3.5" aria-hidden="true" />
									</ActionButton>
									{canDelete ? (
										<ActionButton label={t("web.msgDelete")} danger onClick={() => props.onDelete?.(props.message.id)}>
											<Trash2 className="size-3.5" aria-hidden="true" />
										</ActionButton>
									) : null}
								</>
							) : null}
						</div>
					)}
				</>
			)}
		</article>
	);
});

/** hover 工具按钮（消息操作行用）。 */
function ActionButton(props: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
	return (
		<button
			type="button"
			className={cn(
				// 触屏（pointer:coarse）放大到 36px：24px 图标钮在手机上误触率高（移动走查 #1）
				"inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-[color:color-mix(in_srgb,var(--color-bg-hover)_60%,transparent)] hover:text-text-secondary focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] pointer-coarse:size-9",
				props.danger && "hover:text-danger",
			)}
			title={props.label}
			aria-label={props.label}
			onClick={props.onClick}
		>
			{props.children}
		</button>
	);
}

/** 轮尾元信息分区竖线（操作 | 耗时 | 模型），与桌面 TurnRowActions.ZoneDivider 同款；
 *  只在两侧都真有内容时才画（空正文轮不能留孤立竖线）。 */
function TurnMetaDivider() {
	return (
		<span aria-hidden="true" className="mx-1 select-none leading-none text-text-faint">
			|
		</span>
	);
}

/** 思考折叠卡片（复用桌面 ThinkingBlock 视觉：Brain + 耗时/标题 + 同行预览）。
 * 默认永远单行；流式时预览尾部跟随，不自动撑开正文（对齐 dsh-web ReasoningRow）。 */
export const WebThinkingBlock = memo(function WebThinkingBlock(props: {
	text: string;
	/** 思考是否仍在流式：折叠预览尾部跟随，不驱动自动展开 */
	running?: boolean;
}) {
	const [expanded, setExpanded] = useState(false);
	if (!props.text.trim()) return null;
	return (
		<TimelineMarker kind="thinking" tone={props.running ? "active" : "neutral"} contentClassName="pb-1">
			<section className="w-full min-w-0 overflow-hidden rounded-md border-0">
				<button
					type="button"
					className="relative flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-1 py-1 text-left text-control leading-5 text-text-secondary transition-[background-color,transform] duration-150 motion-reduce:transition-none hover:bg-[color:color-mix(in_srgb,var(--color-bg-hover)_50%,transparent)] active:scale-[0.99] focus-visible:-outline-offset-[var(--space-1)] focus-visible:outline-2 [&_svg]:shrink-0 pointer-coarse:min-h-9"
					onClick={() => setExpanded((value) => !value)}
					aria-expanded={expanded}
					title={expanded ? t("thinking.collapse") : t("thinking.expand")}
				>
					{props.running && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-[300px] animate-thinking-sweep motion-reduce:animate-none bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--color-bg-app)_55%,transparent),transparent)]" />}
					<Brain size={16} className="thinking-row-icon" />
					<span className="shrink-0 font-mono text-caption tabular-nums text-text-secondary">{t("thinking.title")}</span>
					{expanded ? <ChevronDown size={14} className="shrink-0 text-text-tertiary" aria-hidden="true" /> : <ChevronRight size={14} className="shrink-0 text-text-tertiary" aria-hidden="true" />}
					{!expanded && <SingleLinePreview text={props.text} running={props.running} showSweep={false} className="min-w-0 flex-[1_1_auto] font-mono text-caption text-text-secondary" />}
				</button>
				{expanded && (
					<div className="relative ml-5 mt-1 rounded-b-sm border-l-2 border-border-subtle bg-transparent pl-3 animate-in fade-in slide-in-from-top-1 duration-150">
						<div className="markdown-body px-0 pt-1 pb-1 text-text-tertiary">
							<MarkdownStream
								text={props.text}
								isStreaming={props.running}
								onOpenExternal={(url: string) => {
									// Web 端无系统浏览器通道，直接新窗口打开
									window.open(url, "_blank", "noopener");
								}}
							/>
						</div>
						<div className="flex pb-1">
							<button
								type="button"
								className="inline-flex items-center gap-1 rounded-md px-1 py-1 text-micro text-text-tertiary transition-colors duration-150 pointer-coarse:min-h-9 pointer-coarse:px-2 hover:bg-[color:color-mix(in_srgb,var(--color-bg-hover)_45%,transparent)] hover:text-text-secondary focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
								onClick={() => setExpanded(false)}
							>
								<ChevronUp size={12} aria-hidden="true" />
								{t("thinking.collapse")}
							</button>
						</div>
					</div>
				)}
			</section>
		</TimelineMarker>
	);
});

/** 工具卡片（复用桌面 tool-card 视觉：图标 + 工具名 + 状态）。 */
export const WebToolCard = memo(function WebToolCard(props: { part: WebToolPart; stopped?: boolean }) {
	const { part } = props;
	const { name: toolName, status } = webToolActivity(part);
	const stopped = props.stopped && status === "running";
	const running = status === "running" && !stopped;
	const error = status === "error" || status === "aborted";
	const [expanded, setExpanded] = useState(false);
	const inputText = prettyToolValue(part.input);
	const outputText = prettyToolValue(part.output);
	const errorText = typeof part.errorText === "string" ? prettyToolValue(part.errorText) : "";
	// 运行中（输出未到）也可先展开看已流式到的输入
	const hasBody = Boolean(inputText || outputText || errorText);
	return (
		<TimelineMarker kind="tool" tone={error ? "error" : running ? "active" : "success"} contentClassName="pb-1">
			<section className={cn("tool-card w-full min-w-0 overflow-hidden", running && "tone-running", error && "tone-error")} data-status={error ? "error" : running ? "running" : stopped ? "stopped" : "done"} data-tool-name={toolName}>
				<button type="button" className="relative flex min-h-7 w-full cursor-pointer items-center rounded-md px-1 py-1 text-left pointer-coarse:min-h-9" onClick={() => hasBody && setExpanded((value) => !value)} aria-expanded={expanded}>
					<span className="tool-card-trigger flex min-w-0 items-center gap-2 text-control leading-5 text-text-secondary">
						<span className="tool-card-icon">
							<Wrench size={14} aria-hidden="true" />
						</span>
						<span className="tool-card-name truncate font-medium text-text-primary">{toolName}</span>
						<span className={cn("tool-card-status shrink-0", running && "text-warning", error && "text-danger")}>
							{running ? (
								<span className="inline-flex items-center gap-1">
									<span className="tool-card-spinner animate-pideck-spin" aria-hidden="true" />
									{t("tool.statusRunning")}
								</span>
							) : stopped ? (
								t("tool.statusStopped")
							) : error ? (
								<span className="inline-flex items-center gap-1">{t(status === "aborted" ? "tool.statusAborted" : "tool.statusError")}</span>
							) : null}
						</span>
						{hasBody ? expanded ? <ChevronDown size={14} className="ml-auto shrink-0 text-text-tertiary" aria-hidden="true" /> : <ChevronRight size={14} className="ml-auto shrink-0 text-text-tertiary" aria-hidden="true" /> : null}
					</span>
				</button>
				{/* 输入/输出/错误是同一工具卡内的并列块：块距 8px（--space-2），
				    块内标签到内容 4px（mb-1），保证嵌套层级内紧外松。 */}
				{expanded ? (
					<div className="mx-1 mb-1 space-y-2 rounded-md border border-border-subtle bg-[color:color-mix(in_srgb,var(--color-bg-app)_60%,transparent)] p-2">
						{errorText ? <ToolValueBlock label={t("web.toolError")} text={errorText} tone="error" /> : null}
						{inputText ? <ToolValueBlock label={t("web.toolInput")} text={inputText} /> : null}
						{outputText ? <ToolValueBlock label={t("web.toolOutput")} text={outputText} /> : null}
					</div>
				) : null}
			</section>
		</TimelineMarker>
	);
});

/** 工具输入/输出展示块（等宽 + 限高滚动）。 */
function ToolValueBlock(props: { label: string; text: string; tone?: "error" }) {
	return (
		<div className="min-w-0">
			<div className={cn("mb-1 font-mono text-micro uppercase tracking-wide text-text-tertiary", props.tone === "error" && "text-danger")}>{props.label}</div>
			{/* scroll-ok: text —— 单一文本块（pre / markdown 正文），没有行列表可切，虚拟化无从下手。 */}
			<pre className={cn("max-h-56 overflow-auto rounded border border-border-subtle bg-black/[0.03] p-1 font-mono text-micro leading-relaxed whitespace-pre-wrap break-all text-text-secondary", props.tone === "error" && "text-danger")}>{props.text}</pre>
		</div>
	);
}

type WebFoldMemory = {
	steps?: RunStepsVisibleMemoryEntry;
	groups?: ReadonlyMap<string, boolean>;
	suppressed?: string;
};

function WebProcessGroups({
	memory,
	readings,
	segments,
	streaming,
	stoppedTools,
	suppressed,
	liveTextId,
	onOpenFile,
}: {
	memory: WebFoldMemory;
	readings: ProcessReadings;
	segments: TurnSegment[];
	streaming: boolean;
	stoppedTools?: boolean;
	suppressed?: string;
	liveTextId?: string;
	onOpenFile?: (path: string, line?: number) => void;
}) {
	const groups = useMemo(() => groupWebProcessSegments(segments), [segments]);
	const latest = groups.findLast((g) => g.kind === "group")?.id;
	const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => memory.groups ?? new Map());
	// A manually reopened outer fold starts closed below it. New streaming
	// groups may still advance the auto-open slot.
	const renderStep = (segment: Exclude<TurnSegment, { kind: "interim" }>) => (segment.kind === "thinking" ? <WebThinkingBlock key={segment.id} text={segment.texts.join("\n\n")} running={segment.running ?? false} /> : <WebToolCard key={segment.id} part={segment.part} stopped={stoppedTools} />);
	return groups.map((g) => {
		if (g.kind === "interim")
			return streaming && g.id === liveTextId ? null : (
				<div key={g.id} className="timeline-inline-text">
					<WebAssistantText text={g.text} onOpenFile={onOpenFile} />
				</div>
			);
		const active = streaming && g.id === latest;
		const open = overrides.get(g.id) ?? (active && g.id !== suppressed);
		const liveTail = streaming && g === groups.at(-1);
		const toolActivity = webGroupActivity(g.steps, liveTail, stoppedTools);
		const counts = activityCountsFromToolNames(g.steps.flatMap((s) => (s.kind === "tool" ? [webToolActivity(s.part).name] : [])));
		return (
			<div key={g.id} data-process-group-id={g.id}>
				<ProcessGroupHead
					group={{ counts, extensionCount: 0, members: [], toolActivity }}
					running={toolActivity ? toolActivity.status === "running" : liveTail}
					open={open}
					onToggle={(value) => {
						const next = new Map(overrides).set(g.id, value);
						memory.groups = next;
						setOverrides(next);
					}}
				/>
				{open && <TimelineProcessBody readings={readings} group={g.id} members={g.steps.map((s, order) => ({ id: s.id, parentId: g.id, order, depth: 2, kind: "header" }))} render={(row) => renderStep(g.steps[row.order])} report={ignoreLocalDemand} />}
			</div>
		);
	});
}
function ignoreLocalDemand() {}

/** 桌面和网页共用同一轮的开合规则；流式末段与最终正文都放在过程之外。 */
export const WebAssistantTurn = memo(function WebAssistantTurn(props: { rowId?: string; folds?: Map<string, WebFoldMemory>; turn: AssistantTurn; isStreaming: boolean; onOpenFile?: (path: string, line?: number) => void }) {
	const { turn } = props;
	const foldKey = props.rowId ?? turn.id;
	const [memory] = useState<WebFoldMemory>(() => props.folds?.get(foldKey) ?? {});
	const [steps, setSteps] = useState(memory.steps);
	const remember = useCallback(
		(entry: RunStepsVisibleMemoryEntry | undefined) => {
			memory.steps = entry;
			if (!entry?.visible) memory.groups = undefined;
			props.folds?.set(foldKey, memory);
			setSteps(entry);
		},
		[memory, props.folds, foldKey],
	);
	const { stepsVisible: processOpen, toggleSteps, setStepsVisibleFromUser } = useTurnExecution({ runId: foldKey, stepsVisibleMemory: steps, onStepsVisibleMemoryChange: remember, agentRunning: props.isStreaming, hasFinalAnswer: Boolean(turn.finalText), expandInterimDuringStream: true });
	const [suppressedGroup, setSuppressedGroup] = useState(memory.suppressed);
	const hasProcess = turn.segments.length > 0;
	const readings = useProcessReadings();
	// 流式中的末段正文挂折叠容器外常显（打字机，桌面 liveInterimId 同款）：它仍在 segments
	// 里参与计数，但容器内不再重复渲染；收尾后重分组提升为 finalText，此处自然消失。
	const liveTextSegment = props.isStreaming && turn.liveTextId ? turn.segments.find((segment) => segment.kind === "interim" && segment.id === turn.liveTextId) : undefined;
	const liveTextString = liveTextSegment && liveTextSegment.kind === "interim" ? liveTextSegment.text : undefined;
	// 轮末耗时/模型与桌面同一门控（TurnRow 的 showDuration / showTurnModel）：只在本轮结束后出现。
	// 流式中实时读数在输入框状态条，这里不重复跳动；模型名同理，回看历史轮只关心定论。
	const duration = !props.isStreaming && turn.startedAt !== undefined && turn.endedAt !== undefined ? Math.max(0, turn.endedAt - turn.startedAt) : 0;
	const showDuration = duration > 0;
	const turnModel = props.isStreaming ? undefined : turn.model;
	const showActionsRow = !props.isStreaming && Boolean(turn.finalText);
	return (
		<div className="group/assistant flex w-full min-w-0 flex-col gap-3">
			{/* 回复时间：对齐桌面 TurnAuthorHeader（行头时间），只在有墙钟时间时渲染；
			    流式中的时间来自服务端 start 帧的 messageMetadata，结算后由历史重拉的 endedAt 接管。 */}
			{turn.endedAt ? (
				<div className="flex items-center gap-2 text-micro leading-none text-text-tertiary">
					<time className="tabular-nums" dateTime={new Date(turn.endedAt).toISOString()}>
						{formatTime(turn.endedAt)}
					</time>
				</div>
			) : null}
			{hasProcess ? (
				<div className="execution-fold" data-open={processOpen}>
					<button
						type="button"
						className="inline-flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1 text-control text-text-secondary transition-colors hover:bg-[color:color-mix(in_srgb,var(--color-bg-hover)_50%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] pointer-coarse:h-9"
						onClick={() => {
							if (!processOpen) {
								memory.suppressed = groupWebProcessSegments(turn.segments).findLast((node) => node.kind === "group")?.id;
								setSuppressedGroup(memory.suppressed);
							}
							toggleSteps();
						}}
						aria-expanded={processOpen}
						title={processOpen ? t("common.collapse") : t("common.expand")}
					>
						{processOpen ? <ChevronDown size={13} className="shrink-0 text-text-tertiary" aria-hidden="true" /> : <ChevronRight size={13} className="shrink-0 text-text-tertiary" aria-hidden="true" />}
						<ListTree size={13} className="shrink-0 text-text-tertiary" aria-hidden="true" />
						<span className="shrink-0 font-medium">{t("activity.executionTitle")}</span>
						<span className="inline-flex min-w-0 items-center gap-2 text-text-tertiary">
							{turn.toolCount > 0 ? (
								<span className="inline-flex items-center gap-1" title={t("activity.executionToolCount", { count: turn.toolCount })}>
									<Wrench size={12} aria-hidden="true" />
									<span className="tabular-nums">{turn.toolCount}</span>
								</span>
							) : null}
							{turn.thinkingCount > 0 ? (
								<span className="inline-flex items-center gap-1" title={t("activity.executionThinkingCount", { count: turn.thinkingCount })}>
									<Brain size={12} aria-hidden="true" />
									<span className="tabular-nums">{turn.thinkingCount}</span>
								</span>
							) : null}
							{turn.interimCount > 0 ? (
								<span className="inline-flex items-center gap-1" title={t("activity.executionInterimCount", { count: turn.interimCount })}>
									<MessagesSquare size={12} aria-hidden="true" />
									<span className="tabular-nums">{turn.interimCount}</span>
								</span>
							) : null}
						</span>
					</button>
					{processOpen ? (
						<div className="execution-fold-details flex flex-col">
							<WebProcessGroups memory={memory} readings={readings} suppressed={suppressedGroup} segments={turn.segments} streaming={props.isStreaming} stoppedTools={turn.stoppedTools} liveTextId={turn.liveTextId} onOpenFile={props.onOpenFile} />
							<button
								type="button"
								className="mt-1 inline-flex items-center gap-1 self-start rounded-md px-1 py-1 text-micro text-text-tertiary transition-colors hover:bg-[color:color-mix(in_srgb,var(--color-bg-hover)_45%,transparent)] hover:text-text-secondary focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] pointer-coarse:min-h-9 pointer-coarse:px-2"
								onClick={() => setStepsVisibleFromUser(false)}
							>
								<ChevronUp size={12} aria-hidden="true" />
								{t("common.collapse")}
							</button>
						</div>
					) : null}
				</div>
			) : null}
			{/* 正文与轮末操作/元信息属于同一组：组内 8px（--space-2）小于轮内块距 12px（gap-3）。 */}
			{turn.finalText || liveTextString !== undefined || showActionsRow || showDuration || turnModel ? (
				<div className="flex min-w-0 flex-col gap-2">
					{turn.finalText ? (
						<div className="timeline-inline-text">
							<WebAssistantText text={turn.finalText} isStreaming={props.isStreaming} onOpenFile={props.onOpenFile} />
						</div>
					) : liveTextString !== undefined ? (
						// 流式打字机：回合未结束不提升 final，末段正文常驻容器外（见 groupTimelineEntries 注释）
						<div className="timeline-inline-text">
							<WebAssistantText text={liveTextString} isStreaming onOpenFile={props.onOpenFile} />
						</div>
					) : null}
					{showActionsRow || showDuration || turnModel ? (
						<div className="flex min-h-6 flex-wrap items-center gap-y-1">
							{showActionsRow ? (
								<div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/assistant:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100">
									<ActionButton label={t("web.msgCopy")} onClick={() => void copyTextToClipboard(turn.finalText)}>
										<Copy className="size-3.5" aria-hidden="true" />
									</ActionButton>
									<ActionButton label={t("web.shareReply")} onClick={() => void shareWebText(t("web.shareReply"), turn.finalText)}>
										<Share2 className="size-3.5" aria-hidden="true" />
									</ActionButton>
								</div>
							) : null}
							{showActionsRow && (showDuration || turnModel) ? <TurnMetaDivider /> : null}
							{showDuration ? (
								<span className="flex items-center gap-1 text-text-tertiary">
									<Clock size={13} className="shrink-0" aria-hidden="true" />
									{/* 固定耗时（实时读数在输入框状态条）；tabular-nums 与行头时间对齐 */}
									<span className="text-caption leading-none tabular-nums">{formatDuration(duration)}</span>
								</span>
							) : null}
							{showDuration && turnModel ? <TurnMetaDivider /> : null}
							{turnModel ? (
								/* 本轮实际使用的模型：同一会话常换模型，输入框只显示当前档，回看历史轮靠这里。
								   title 带全量 provider/modelId；等宽字体与耗时读数区分，字符上限与桌面一致。 */
								<span className="min-w-0 max-w-[16rem] truncate font-mono text-caption leading-none text-text-tertiary" title={`${turnModel.provider}/${turnModel.modelId}`} data-turn-model={turnModel.modelId}>
									<span className="block max-w-[28ch] truncate">{turnModel.modelId}</span>
								</span>
							) : null}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
});

function WebAskCard(props: { request: WebPendingUiRequest; busy: boolean; onRespond: (response: AgentUiResponse) => void }) {
	const batchQuestions = props.request.batchQuestions;
	const isBatch = Boolean(batchQuestions && batchQuestions.length > 0);

	// 状态：用于批量问答
	const [batchTab, setBatchTab] = useState(0);
	const [batchAnswers, setBatchAnswers] = useState<Record<string, string | boolean | string[]>>({});
	const [batchInput, setBatchInput] = useState("");

	// 单问题/普通输入框
	const [draft, setDraft] = useState(props.request.prefill ?? "");
	const method = props.request.method;
	const options = (props.request.options ?? []).filter((option) => !option.startsWith("✎"));

	// 如果是批量问题或者 multi_select 信封
	if (isBatch && batchQuestions && batchQuestions.length > 0) {
		const currentQ = batchQuestions[batchTab] || batchQuestions[0];
		const total = batchQuestions.length;
		const isLast = batchTab === total - 1;
		const currentAns = batchValueOf(batchAnswers, currentQ.id);

		const handleAnswerOne = (val: string | boolean | string[]) => {
			const updated = { ...batchAnswers, [currentQ.id]: val };
			setBatchAnswers(updated);
			if (!isLast) {
				setBatchTab(batchTab + 1);
				setBatchInput("");
			} else {
				// 提交全部答案
				const serialized = serializeBatchAnswers(batchQuestions, updated);
				props.onRespond({ value: serialized });
			}
		};

		const handleToggleMulti = (val: string) => {
			const arr = Array.isArray(currentAns) ? [...currentAns] : [];
			const idx = arr.indexOf(val);
			if (idx >= 0) arr.splice(idx, 1);
			else arr.push(val);
			setBatchAnswers({ ...batchAnswers, [currentQ.id]: arr });
		};

		return (
			<section className="mt-3 rounded-lg border border-border bg-card p-3 shadow-sm">
				<div className="mb-2 flex items-center justify-between text-caption font-medium text-foreground">
					<span>
						{t("ask.toolName")} ({batchTab + 1}/{total})
					</span>
					{total > 1 ? (
						<div className="flex gap-1">
							{batchQuestions.map((q, idx) => (
								<button
									key={q.id}
									type="button"
									className={cn("h-5 w-5 rounded text-xs pointer-coarse:size-8", idx === batchTab ? "bg-primary text-primary-foreground font-semibold" : batchValueOf(batchAnswers, q.id) !== undefined ? "bg-muted text-foreground" : "bg-muted/40 text-muted-foreground")}
									onClick={() => {
										setBatchTab(idx);
										setBatchInput("");
									}}
								>
									{idx + 1}
								</button>
							))}
						</div>
					) : null}
				</div>

				<p className="mb-3 whitespace-pre-wrap break-words text-sm font-medium text-foreground [overflow-wrap:anywhere]">{currentQ.question}</p>

				{/* 选项渲染 */}
				{currentQ.type === "select" && currentQ.options && currentQ.options.length > 0 ? (
					<div className="flex flex-col gap-2">
						{currentQ.options.map((opt) => {
							const label = typeof opt === "string" ? opt : opt.label;
							const desc = typeof opt === "string" ? undefined : opt.description;
							const val = typeof opt === "string" ? opt : (opt.value ?? opt.label);
							return (
								<Button key={label} type="button" variant={currentAns === val ? "default" : "secondary"} size="sm" className="h-auto min-h-9 w-full flex-col items-start justify-center whitespace-normal break-words gap-1 py-2 text-left" disabled={props.busy} onClick={() => handleAnswerOne(val)}>
									<span className="whitespace-pre-wrap break-words">{label}</span>
									{desc ? <span className="text-xs font-normal leading-relaxed text-muted-foreground">{desc}</span> : null}
								</Button>
							);
						})}
						{/* select 自定义输入恒定显示（与桌面端批量卡同语义）：ask_question 统一走批量
						    信封后手机端若缺这个框，用户就只能从预设选项里答。allowOther !== false 判断
						    保留给 plan-mode 等非 ask 来源。 */}
						{currentQ.allowOther !== false ? (
							<>
								<textarea className="min-h-16 w-full rounded-md border border-border bg-background px-2 py-1 text-sm" placeholder={currentQ.placeholder || t("ask.customPlaceholder")} value={batchInput} disabled={props.busy} onChange={(event) => setBatchInput(event.target.value)} />
								<Button type="button" size="sm" disabled={props.busy || !batchInput.trim()} onClick={() => handleAnswerOne(batchInput.trim())}>
									{isLast ? t("ask.submit") : t("ask.batchNext")}
								</Button>
							</>
						) : null}
					</div>
				) : currentQ.type === "multi_select" && currentQ.options && currentQ.options.length > 0 ? (
					<div className="flex flex-col gap-2">
						{currentQ.options.map((opt) => {
							const label = typeof opt === "string" ? opt : opt.label;
							const desc = typeof opt === "string" ? undefined : opt.description;
							const val = typeof opt === "string" ? opt : (opt.value ?? opt.label);
							const selected = Array.isArray(currentAns) && currentAns.includes(val);
							return (
								<Button key={label} type="button" variant={selected ? "default" : "secondary"} size="sm" className="h-auto min-h-9 w-full flex-col items-start justify-center whitespace-normal break-words gap-1 py-2 text-left" disabled={props.busy} onClick={() => handleToggleMulti(val)}>
									<span className="whitespace-pre-wrap break-words">
										{selected ? "✓ " : "○ "}
										{label}
									</span>
									{desc ? <span className="text-xs font-normal leading-relaxed text-muted-foreground">{desc}</span> : null}
								</Button>
							);
						})}
						<Button type="button" size="sm" className="mt-2" disabled={props.busy || !Array.isArray(currentAns) || currentAns.length === 0} onClick={() => handleAnswerOne(currentAns ?? [])}>
							{isLast ? t("ask.submit") : t("ask.batchNext")}
						</Button>
					</div>
				) : currentQ.type === "confirm" ? (
					<div className="flex gap-2">
						<Button type="button" size="sm" disabled={props.busy} onClick={() => handleAnswerOne(true)}>
							{t("common.true")}
						</Button>
						<Button type="button" variant="secondary" size="sm" disabled={props.busy} onClick={() => handleAnswerOne(false)}>
							{t("common.false")}
						</Button>
					</div>
				) : (
					<div className="flex flex-col gap-2">
						<textarea className="min-h-16 w-full rounded-md border border-border bg-background px-2 py-1 text-sm" placeholder={currentQ.placeholder || t("ask.inputPlaceholder")} value={batchInput} disabled={props.busy} onChange={(event) => setBatchInput(event.target.value)} />
						<Button type="button" size="sm" disabled={props.busy || !batchInput.trim()} onClick={() => handleAnswerOne(batchInput.trim())}>
							{isLast ? t("ask.submit") : t("ask.batchNext")}
						</Button>
					</div>
				)}

				<Button type="button" variant="ghost" size="sm" className="mt-2" disabled={props.busy} onClick={() => props.onRespond({ cancelled: true })}>
					{t("common.cancel")}
				</Button>
			</section>
		);
	}

	const displayTitle = formatAskTitle(props.request.title || t("ask.defaultTitle"));

	return (
		<section className="mt-3 rounded-lg border border-border bg-card p-3 shadow-sm">
			<div className="mb-2 text-caption font-medium text-foreground">{t("ask.toolName")}</div>
			<p className="mb-3 whitespace-pre-wrap break-words text-sm text-foreground [overflow-wrap:anywhere]">{displayTitle}</p>
			{method === "select" && options.length > 0 ? (
				<div className="flex flex-col gap-2">
					{options.map((option) => {
						const parsed = splitAskOption(option);
						return (
							<Button key={option} type="button" variant="secondary" size="sm" className="h-auto min-h-9 w-full flex-col items-start justify-center whitespace-normal break-words gap-1 py-2 text-left" disabled={props.busy} onClick={() => props.onRespond({ value: option })}>
								<span className="whitespace-pre-wrap break-words">{parsed.label}</span>
								{parsed.description ? <span className="text-xs font-normal leading-relaxed text-muted-foreground">{parsed.description}</span> : null}
							</Button>
						);
					})}
				</div>
			) : method === "confirm" ? (
				<div className="flex gap-2">
					<Button type="button" size="sm" disabled={props.busy} onClick={() => props.onRespond({ confirmed: true })}>
						{t("common.true")}
					</Button>
					<Button type="button" variant="secondary" size="sm" disabled={props.busy} onClick={() => props.onRespond({ confirmed: false })}>
						{t("common.false")}
					</Button>
				</div>
			) : (
				<div className="flex flex-col gap-2">
					<textarea className="min-h-16 w-full rounded-md border border-border bg-background px-2 py-1 text-sm" placeholder={props.request.placeholder || t("ask.inputPlaceholder")} value={draft} disabled={props.busy} onChange={(event) => setDraft(event.target.value)} />
					<Button type="button" size="sm" disabled={props.busy || !draft.trim()} onClick={() => props.onRespond({ value: draft.trim() })}>
						{t("ask.submit")}
					</Button>
				</div>
			)}
			<Button type="button" variant="ghost" size="sm" className="mt-2" disabled={props.busy} onClick={() => props.onRespond({ cancelled: true })}>
				{t("common.cancel")}
			</Button>
		</section>
	);
}

/**
 * 首屏历史加载：复用桌面骨架屏（.history-loading / .skeleton-* 在 foundation.css），
 * 另加一行显式状态文字 + 转圈——慢会话/ACP 激活期间用户看到的是「正在恢复」，
 * 而不是一帧空问候页被误认成会话丢失。
 */
function WebHistoryLoading(props: { label: string }) {
	return (
		<div className="history-loading" role="status" aria-live="polite" data-testid="web-history-loading">
			<div className="history-loading-placeholder w-full">
				<div className="skeleton-bubble" />
				<div className="skeleton-line" />
				<div className="skeleton-line" />
				<div className="skeleton-line" />
			</div>
			<div className="history-loading-placeholder w-full">
				<div className="skeleton-line" />
				<div className="skeleton-line" />
				<div className="skeleton-line" />
			</div>
			<span className="flex items-center gap-1 self-center pt-3 text-caption text-muted-foreground">
				<Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" />
				{props.label}
			</span>
		</div>
	);
}

/** 首屏加载失败：给出原因与重试入口，不把失败留成空白页。 */
function WebHistoryError(props: { onRetry?: () => void }) {
	return (
		<div className="empty-state" role="alert" data-testid="web-history-error">
			<p className="text-sm text-muted-foreground">{t("web.historyLoadFailed")}</p>
			{props.onRetry ? (
				<Button type="button" variant="outline" size="sm" className="gap-1" onClick={props.onRetry}>
					<RefreshCw className="size-3.5" aria-hidden="true" />
					{t("web.historyLoadRetry")}
				</Button>
			) : null}
		</div>
	);
}

const WEB_ACTIVE_FORM_ROWS = [WEB_TIMELINE_TAIL_ROW] as const;
const WEB_EXPANDED_ROWS: ReadonlySet<RowId> = new Set();
export function WebTimeline(props: {
	messages: UIMessage[];
	hasActiveSession: boolean;
	/** 首屏历史阶段：loading=骨架（ACP 冷会话要等 runtime 激活），error=重试入口。 */
	historyPhase?: WebHistoryPhase | null;
	/** 加载态文案（ACP 恢复与普通会话不同）。 */
	historyLoadingLabel?: string;
	onRetryHistory?: () => void;
	hasMoreHistory: boolean;
	moreCount: number;
	loadingMore: boolean;
	streaming: boolean;
	error: string | null;
	pendingUiRequest?: WebPendingUiRequest;
	uiResponding?: boolean;
	onRespondUi?: (response: AgentUiResponse) => void;
	onLoadMore: () => void;
	/** 乐观更新：进行中编辑/删除/重发 fork 化的消息（气泡操作行换成状态指示） */
	pendingMessageAction?: { kind: "edit" | "delete" | "resend"; id: string } | null;
	/** 删除退场动画进行中的消息 id（动画播完才从列表摘除） */
	exitingMessageIds?: ReadonlySet<string>;
	/** 编辑保存成功的确认反馈：气泡闪一拍品牌色环 */
	flashMessageId?: string | null;
	/** P1：编辑/重发（pi 会话 fork 化后冷会话也可用；DSH 需 runtime 存活） */
	canManageMessages?: boolean;
	/** P1：删除（delete-message 是 runtime 命令，必须 runtime 存活） */
	canDeleteMessage?: boolean;
	onEditMessage?: (messageId: string, newText: string) => void;
	onDeleteMessage?: (messageId: string) => void;
	onResendMessage?: (messageId: string) => void;
	/** 文件路径链接点击 → 全屏预览（未提供时链接不可点） */
	onOpenFile?: (path: string, line?: number) => void;
	onScrollTopChange?: (scrollTop: number, delta: number) => void;
	onNearBottomChange?: (nearBottom: boolean) => void;
	/** 外部「跳到最新」请求（待答横幅点击等）：nonce 递增触发一次回底滚动。 */
	jumpToLatestNonce?: number;
	/** 命令式跳转句柄（虚拟化后离屏行无 DOM，getElementById 会静默失效）。 */
	jumpApiRef?: MutableRefObject<WebTimelineJumpApi | null>;
}) {
	const { messages, hasActiveSession, hasMoreHistory, moreCount, loadingMore, streaming, error, onLoadMore } = props;
	const timelineRef = useRef<HTMLDivElement | null>(null);
	const viewport = useRef<FlatTimelineViewportHandle | null>(null);
	const lastScrollTop = useRef<number | null>(null);
	const nearBottomRef = useRef<boolean | null>(null);
	const lastJumpNonce = useRef(props.jumpToLatestNonce);
	const [nearBottom, setNearBottom] = useState(true);
	const attachViewport = useCallback((element: HTMLDivElement | null) => {
		timelineRef.current = element;
		lastScrollTop.current = null;
		nearBottomRef.current = null;
	}, []);
	const reportWindow = useCallback<NonNullable<FlatTimelineTreeProps["onWindow"]>>(
		(_paint, movement) => {
			const element = timelineRef.current;
			if (!element) return;
			const top = element.scrollTop;
			const previous = lastScrollTop.current;
			lastScrollTop.current = top;
			if (movement === "scroll" && previous !== null && Math.abs(top - previous) <= element.clientHeight) props.onScrollTopChange?.(top, top - previous);
			const near = element.scrollHeight - element.clientHeight - top < 160;
			if (near !== nearBottomRef.current) {
				nearBottomRef.current = near;
				setNearBottom(near);
				props.onNearBottomChange?.(near);
			}
		},
		[props.onScrollTopChange, props.onNearBottomChange],
	);

	useEffect(() => {
		if (props.jumpToLatestNonce == null || props.jumpToLatestNonce === lastJumpNonce.current) return;
		lastJumpNonce.current = props.jumpToLatestNonce;
		viewport.current?.followEnd();
	}, [props.jumpToLatestNonce]);
	// 回合聚合：连续 assistant 消息合并成「过程组 + 常驻正文」（桌面 TurnRow 语义）。
	// 流式中的末尾回合不提升 final（对齐桌面 isRunTail 门控，见 groupTimelineEntries 注释）。
	// streaming 仅指「正在收流」，与 useChat 的 status 无关，由调用方在收流期间置真。
	// 前缀缓存（2027-02 性能治理）：useChat 流式期每个 delta 重建整个 messages 数组，
	// 全量重分组会铸造全新 turn 对象、memo(WebAssistantTurn) 对所有历史回合失效。
	// 已完成回合按消息引用判据复用分组结果，每帧只对当前（流式尾）回合重分组。
	const turnPrefixCacheRef = useRef<TurnPrefixCache | null>(null);
	const timelineEntries = useMemo<TimelineEntry[]>(() => {
		const cached = turnPrefixCacheRef.current ? validTurnPrefix(turnPrefixCacheRef.current, messages, props.streaming) : null;
		const consumed = cached ? cached.consumed : 0;
		const prefixEntries = cached ? cached.entries : [];
		const suffixEntries = groupTimelineEntries(messages.slice(consumed), { isStreaming: props.streaming });
		const entries = consumed === 0 ? suffixEntries : [...prefixEntries, ...suffixEntries];
		// 回写缓存：覆盖到可缓存边界（流式中=当前回合起点，非流式=全量）。
		// 裁剪出的前缀条目引用与 entries 共享——历史回合对象跨帧稳定，memo 才有效。
		const boundary = turnPrefixBoundary(messages, props.streaming);
		if (!boundary) turnPrefixCacheRef.current = null;
		else if (!cached || boundary !== turnPrefixCacheRef.current?.consumed) {
			const prefix = boundary === consumed ? prefixEntries : sliceEntriesToBoundary(entries, boundary);
			turnPrefixCacheRef.current = prefix ? { messages: messages.slice(0, boundary), entries: prefix, consumed: boundary } : null;
		}
		return entries;
	}, [messages, props.streaming]);
	// The session-keyed timeline survives virtual row unmounts. Evict turns
	// when their source leaves the loaded history, not when they leave the screen.
	const [folds] = useState(() => new Map<string, WebFoldMemory>());
	const lastEntry = timelineEntries.at(-1);

	const hasTailContent = Boolean(streaming || error || props.pendingUiRequest);
	const projection = useMemo(() => projectWebTimelineRows(timelineEntries, { hasEarlier: hasMoreHistory, empty: messages.length === 0, busyTail: hasTailContent }), [timelineEntries, hasMoreHistory, messages.length, hasTailContent]);
	useEffect(() => {
		for (const id of folds.keys()) if (!projection.rowById.has(id)) folds.delete(id);
	}, [folds, projection.rowById]);
	const estimateRow = useCallback<FlatTimelineTreeProps["estimateRow"]>(({ id }) => projection.rowById.get(id)?.estimatedHeight ?? 0, [projection.rowById]);
	useImperativeHandle(
		props.jumpApiRef,
		() => ({
			jumpTo: (messageId: string) => {
				const row = projection.rowByMessage.get(messageId);
				return row !== undefined && Boolean(viewport.current?.scrollToRow(row, "start"));
			},
			has: (messageId: string) => projection.rowByMessage.has(messageId),
		}),
		[projection.rowByMessage],
	);

	const renderRow: FlatTimelineTreeProps["renderRow"] = ({ id }) => {
		const row = projection.rowById.get(id);
		if (!row) return null;
		if (row.kind === "leading") {
			return (
				<div className="px-3 pt-3 sm:px-6 sm:pt-4">
					{hasMoreHistory && (
						<div className="flex justify-center pt-1 pb-5">
							<Button variant="outline" size="sm" disabled={loadingMore} onClick={onLoadMore} className="h-8 px-4 text-caption">
								{loadingMore ? <Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" /> : null}
								{loadingMore ? t("timeline.loadingMore") : t("timeline.loadMoreHistory", { count: moreCount })}
							</Button>
						</div>
					)}
				</div>
			);
		}
		if (row.kind === "empty") {
			return (
				<div className="px-3 sm:px-6">
					{hasActiveSession && props.historyPhase === "loading" ? (
						<WebHistoryLoading label={props.historyLoadingLabel ?? t("web.historyLoading")} />
					) : hasActiveSession && props.historyPhase === "error" ? (
						<WebHistoryError onRetry={props.onRetryHistory} />
					) : (
						<div className="empty-state">
							<div className="empty-greeting">
								<div className="empty-logo">
									<LogoMark size={40} />
								</div>
								<h1>{t("web.emptyGreeting")}</h1>
							</div>
							{!hasActiveSession && <p className="empty-hint">{t("web.emptySelection")}</p>}
						</div>
					)}
				</div>
			);
		}
		if (row.kind === "entry") {
			const { entry } = row;
			const addressable = !projection.ambiguous.has(entry.id);
			const exiting = entry.kind !== "turn" ? props.exitingMessageIds?.has(entry.id) : entry.turn.messageIds.some((messageId) => props.exitingMessageIds?.has(messageId));
			return (
				<div id={addressable ? "web-msg-" + entry.id : undefined} className={cn("px-3 pb-4 sm:px-6", exiting && "web-msg-exiting")}>
					{entry.kind === "error" ? (
						<div role="alert" className="diagnostic-card tone-error whitespace-pre-wrap break-words p-3 text-control text-danger">
							{uiMessageText(entry.message)}
						</div>
					) : entry.kind === "user" ? (
						<WebUserBubble
							message={entry.message}
							canManage={addressable && props.canManageMessages}
							canDelete={addressable && (props.canDeleteMessage ?? props.canManageMessages)}
							onEdit={props.onEditMessage}
							onDelete={props.onDeleteMessage}
							onResend={props.onResendMessage}
							pendingAction={props.pendingMessageAction?.id === entry.message.id ? props.pendingMessageAction.kind : null}
							flash={props.flashMessageId === entry.message.id}
						/>
					) : (
						<WebAssistantTurn turn={entry.turn} rowId={row.id} folds={folds} isStreaming={streaming && entry === lastEntry} onOpenFile={props.onOpenFile} />
					)}
				</div>
			);
		}
		return (
			<div className="flex flex-col gap-4 px-3 pb-6 sm:px-6 sm:pb-8">
				{streaming && (
					<div className="responding-indicator" data-kind="waiting">
						<span className="responding-indicator-dots flex gap-1" aria-hidden="true">
							<span className="size-1.5 rounded-full" />
							<span className="size-1.5 rounded-full" />
							<span className="size-1.5 rounded-full" />
						</span>
						<span className="responding-indicator-label">{t("app.statusRunning")}</span>
					</div>
				)}
				{error && <div className="diagnostic-card tone-error p-3 text-control text-danger">{error}</div>}
				{props.pendingUiRequest && props.onRespondUi && <WebAskCard request={props.pendingUiRequest} busy={Boolean(props.uiResponding)} onRespond={props.onRespondUi} />}
			</div>
		);
	};

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<FlatTimelineTree
				ref={viewport}
				tree={projection.tree}
				expanded={WEB_EXPANDED_ROWS}
				estimateRow={estimateRow}
				renderRow={renderRow}
				className="h-full flex-1"
				contentClassName="message-list"
				plainContent
				openAtEnd
				onViewport={attachViewport}
				onWindow={reportWindow}
				retainedRows={props.pendingUiRequest ? WEB_ACTIVE_FORM_ROWS : undefined}
			/>
			{!nearBottom && messages.length > 0 && (
				<Button variant="secondary" size="icon" className="absolute right-4 bottom-4 z-10 size-9 rounded-full border border-border bg-background/95 shadow-md" onClick={() => viewport.current?.followEnd()} aria-label={t("web.scrollToBottom")} title={t("web.scrollToBottom")}>
					<ArrowDown className="size-4" aria-hidden="true" />
				</Button>
			)}
		</div>
	);
}
