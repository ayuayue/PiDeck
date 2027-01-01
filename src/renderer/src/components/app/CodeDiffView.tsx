import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileDiff, Virtualizer, WorkerPoolContextProvider, type SelectedLineRange } from "@pierre/diffs/react";
import type { FileDiffMetadata } from "@pierre/diffs";
import { Loader2 } from "lucide-react";
import { t } from "../../i18n";
import { countChangedLines, getDiffRenderPlan } from "../../utils/diffRenderPlan";
import { registerEditorFind } from "../../utils/editorFindBridge";
import { parseDiffWithCacheKeys } from "../../utils/pierreDiffParse";
import { requestDiffParse } from "../../utils/pierreDiffParseClient";
import { buildPierreBaseCSS, PIERRE_DIFF_PARSE_OPTIONS, PIERRE_DIFF_METRICS, PIERRE_HIGHLIGHTER_OPTIONS, PIERRE_THEME_PAIR, PIERRE_WORKER_POOL_OPTIONS, useDocumentTheme } from "../../utils/pierreDiffsSetup";
import { ensurePierreI18nSynced } from "../../utils/pierreI18n";
import { Button } from "../ui-shadcn/button";
import { useCodeReviewLineAnnotations } from "./CodeReviewAnnotationCard";
import { EditorSelectionPill, useShadowTextSelectionPill } from "./EditorSelectionPill";
import { PierreReadOnlySearchBar } from "./PierreReadOnlySearchBar";

/**
 * 文件差异对比视图（只读）：基于 @pierre/diffs 的 FileDiff 渲染，
 * 支持分栏 / 单栏布局、原生行号选区与划选引用。
 *
 * 视觉约定（与 PierreCodeEditor 同一套 Scheme B 纸墨语言）：
 * - 行号栏去掉硬竖线，改留白与 tabular-nums 色阶分层；
 * - 添加=柔绿 + 3px 实色绿竖条，删除=柔红 + 3px 实色红竖条；
 * - 变更指示 = bars，无 +/- 字符；折叠区 = hunk 分隔条（hunkSeparators: line-info）；
 * - 选中行号联动 2px 主题色竖条，可一键「引用」或「侧边提问」。
 *
 * 性能与内存策略（大文件不必降级为纯文本提示）：
 * - 小 diff（≤ SYNC_PARSE_MAX_LINES 行）走 WASM 同步解析（实测最坏 ~10ms），无 loading 闪烁；
 *   大 diff 交给常驻解析 worker（pierreDiffParseClient 复用 worker、按请求 id 丢弃过期结果、
 *   超时/取消时终止 worker），主线程只渲染。
 * - 库的 WorkerPool 只做 Shiki tokenize，不负责 diff 计算（旧实现把 parseDiffFromFile 放在
 *   React render 的 useMemo 里，且默认走 jsdiff 纯 JS Myers，大改文件可冻结几十秒）。
 * - `WorkerPoolContextProvider` 挂在所有状态分支之外：切文件不卸载它，避免 terminate 单例高亮池
 *   与丢弃已缓存的高亮结果。
 * - 紧凑模式：只显示变更行。未变化段超过 collapsedContextThreshold（0 = 任何未变化行）
 *   折叠为展开条，点击展开才加载该段（expansionLineCount 限制单次加载行数）。
 * - 虚拟化：Virtualizer 只挂载可视区行，未变化大段零 DOM。
 * - 分档同时看行数与变更行数：大而大改的文件（lockfile / 格式化）降到降质档或提示。
 * - 注意：@pierre/diffs 的 worker 池是单例级配置，池存在时 `lineDiffType`/`maxLineDiffLength`
 *   读池级 options 而非 per-view options；hunk-limited 的真实降级手段是 `tokenizeMaxLength = 0`
 *   （整份按窗口纯文本渲染，不提交 worker 全量高亮）与更小的 `expansionLineCount`。
 */

export type CodeDiffViewMode = "split" | "unified";

const COLLAPSED_CONTEXT_THRESHOLD = 0;
/** 解析超时：解析在 worker 里跑，超时直接终止并降级提示，不让病态输入无限占用 worker。 */
const DIFF_PARSE_TIMEOUT_MS = 12_000;
/**
 * 小 diff 同步解析上限：WASM 实测最坏（全改）约 10ms/2k 行，远低于启动 worker 的模块加载开销，
 * 避免小文件切换时闪现「正在计算差异…」。
 */
const SYNC_PARSE_MAX_LINES = 2_000;

type DiffSource = {
	filePath: string;
	oldContent: string;
	newContent: string;
};

type ParseFailureReason = "tooLarge" | "timeout" | "error";

type ParseState = { source: DiffSource; status: "parsing" } | { source: DiffSource; status: "ready"; fileDiff: FileDiffMetadata } | { source: DiffSource; status: "failed"; reason: ParseFailureReason };

export const CodeDiffView = memo(function CodeDiffView(props: {
	oldContent: string;
	newContent: string;
	filePath: string;
	viewMode: CodeDiffViewMode;
	theme?: "light" | "dark";
	/** 自动换行（默认关闭，保持横向滚动）。库的 overflow="wrap" 让长行进视口内折行。 */
	wordWrap?: boolean;
	/** 选行后点击「引用」：携带起止行号（1 起）。 */
	onAttachSelection?: (startLine: number, endLine: number) => void;
	/** 选行后点击「侧边提问」：携带起止行号（1 起）。 */
	onAskSelectionInSideChat?: (startLine: number, endLine: number) => void;
}) {
	const theme = useDocumentTheme(props.theme);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const bodySelectionGuardRef = useRef(false);
	const [selectedLines, setSelectedLines] = useState<SelectedLineRange | null>(null);
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchFocusNonce, setSearchFocusNonce] = useState(0);
	const [retryNonce, setRetryNonce] = useState(0);
	const hasSelectionActions = Boolean(props.onAttachSelection || props.onAskSelectionInSideChat);
	const review = useCodeReviewLineAnnotations({ filePath: props.filePath, mode: "diff" });
	const oldLines = useMemo(() => countLines(props.oldContent), [props.oldContent]);
	const newLines = useMemo(() => countLines(props.newContent), [props.newContent]);
	// 解析前只按行数做粗筛（病态大的文件不必启动 worker）；解析后再按变更行数补判。
	const linePlan = useMemo(() => getDiffRenderPlan(oldLines, newLines), [oldLines, newLines]);
	const source = useMemo<DiffSource>(() => ({ filePath: props.filePath, oldContent: props.oldContent, newContent: props.newContent }), [props.filePath, props.oldContent, props.newContent]);
	const useSyncParse = linePlan.mode !== "fallback" && Math.max(oldLines, newLines) <= SYNC_PARSE_MAX_LINES;

	const syncState = useMemo<ParseState | null>(() => {
		if (!useSyncParse) return null;
		try {
			return { source, status: "ready", fileDiff: parseDiffWithCacheKeys(props.filePath, props.oldContent, props.newContent, PIERRE_DIFF_PARSE_OPTIONS) };
		} catch (error) {
			console.warn("[diff] sync parse failed", error);
			return { source, status: "failed", reason: "error" };
		}
	}, [useSyncParse, source, props.filePath, props.oldContent, props.newContent, retryNonce]);

	const [parseState, setParseState] = useState<ParseState>(() => ({ source, status: "parsing" }));

	useEffect(() => {
		if (useSyncParse || linePlan.mode === "fallback") return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let cancelRequest: (() => void) | null = null;
		const finish = (next: ParseState) => {
			if (cancelled) return;
			cancelled = true;
			if (timer !== null) clearTimeout(timer);
			cancelRequest?.();
			setParseState(next);
		};
		setParseState({ source, status: "parsing" });
		timer = setTimeout(() => finish({ source, status: "failed", reason: "timeout" }), DIFF_PARSE_TIMEOUT_MS);
		cancelRequest = requestDiffParse(
			{
				fileName: props.filePath,
				oldContent: props.oldContent,
				newContent: props.newContent,
				parseOptions: PIERRE_DIFF_PARSE_OPTIONS,
			},
			(response) => {
				if (response.ok) finish({ source, status: "ready", fileDiff: response.fileDiff });
				else {
					console.warn("[diff] parse worker failed", response.error);
					finish({ source, status: "failed", reason: "error" });
				}
			},
		);
		return () => {
			cancelled = true;
			if (timer !== null) clearTimeout(timer);
			cancelRequest?.();
		};
	}, [useSyncParse, linePlan.mode, source, props.filePath, props.oldContent, props.newContent, retryNonce]);

	// 派生当前解析态：内容换了但解析状态还是上一份的，当次渲染先按解析中处理，避免闪一帧旧 diff。
	const currentParse: ParseState = linePlan.mode === "fallback" ? { source, status: "failed", reason: "tooLarge" } : syncState !== null ? syncState : parseState.source === source ? parseState : { source, status: "parsing" };
	const parsedDiff = currentParse.status === "ready" ? currentParse.fileDiff : null;
	const plan = useMemo(() => {
		if (parsedDiff == null) return null;
		return getDiffRenderPlan(oldLines, newLines, countChangedLines(parsedDiff));
	}, [parsedDiff, oldLines, newLines]);
	const planMode = plan?.mode ?? "pending";

	useEffect(() => {
		ensurePierreI18nSynced();
	}, []);

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		return registerEditorFind(host, () => {
			setSearchOpen(true);
			setSearchFocusNonce((n) => n + 1);
		});
	}, [planMode]);

	const handleBodySelectionRange = useCallback(() => {
		bodySelectionGuardRef.current = true;
		setSelectedLines(null);
		queueMicrotask(() => {
			bodySelectionGuardRef.current = false;
		});
	}, []);
	const {
		pill: selectionPill,
		setPill: setSelectionPill,
		showPillForRange,
	} = useShadowTextSelectionPill({
		hostRef,
		enabled: hasSelectionActions,
		hasAnnotate: Boolean(review.openDraft),
		onSelectRange: handleBodySelectionRange,
	});

	const onAttachRef = useRef(props.onAttachSelection);
	onAttachRef.current = props.onAttachSelection;
	const onSideChatRef = useRef(props.onAskSelectionInSideChat);
	onSideChatRef.current = props.onAskSelectionInSideChat;

	const handleLineSelected = useCallback(
		(range: SelectedLineRange | null) => {
			if (!range) {
				if (!bodySelectionGuardRef.current) {
					setSelectedLines(null);
					setSelectionPill(null);
				}
				return;
			}
			setSelectedLines(range);
			if (!hasSelectionActions) {
				setSelectionPill(null);
				return;
			}
			showPillForRange(range.start, range.end, undefined, range.side);
		},
		[hasSelectionActions, setSelectionPill, showPillForRange],
	);

	const diffCSS = useMemo(() => buildPierreBaseCSS("diff"), []);

	const options = useMemo(() => {
		if (plan == null || plan.mode === "fallback") return null;
		return {
			diffStyle: props.viewMode,
			theme: PIERRE_THEME_PAIR,
			disableFileHeader: true,
			diffIndicators: "bars" as const,
			hunkSeparators: "line-info" as const,
			overflow: (props.wordWrap ? "wrap" : "scroll") as "wrap" | "scroll",
			themeType: theme as "light" | "dark" | "system",
			lineHoverHighlight: "number" as const,
			enableLineSelection: hasSelectionActions,
			onLineSelected: hasSelectionActions ? handleLineSelected : undefined,
			collapsedContextThreshold: COLLAPSED_CONTEXT_THRESHOLD,
			expandUnchanged: false,
			// 引用稳定：库会按 parseDiffOptions 深比较决定是否重排；非池路径（worker 池降级本地渲染）
			// 的词级 diff 也读这里的 preferredDiffLib 与 lineDiffType。
			parseDiffOptions: PIERRE_DIFF_PARSE_OPTIONS,
			expansionLineCount: plan.expansionLineCount,
			lineDiffType: (plan.mode === "hunk" ? "word-alt" : "none") as "word-alt" | "none",
			tokenizeMaxLength: plan.tokenizeMaxLength,
			unsafeCSS: diffCSS,
		};
	}, [diffCSS, handleLineSelected, hasSelectionActions, plan, props.viewMode, props.wordWrap, theme]);

	let body: ReactNode;
	if (currentParse.status === "failed" || plan?.mode === "fallback") {
		const reason: ParseFailureReason = plan?.mode === "fallback" ? "tooLarge" : currentParse.status === "failed" ? currentParse.reason : "error";
		const title = reason === "tooLarge" ? t("editor.diffTooLarge") : reason === "timeout" ? t("editor.diffComputeTimeout") : t("editor.diffComputeFailed");
		const detail =
			reason === "tooLarge"
				? t("editor.diffTooLargeDetail", {
						old: oldLines.toLocaleString(),
						new: newLines.toLocaleString(),
					})
				: reason === "timeout"
					? t("editor.diffComputeTimeoutDetail")
					: t("editor.diffComputeFailedDetail");
		body = (
			// scroll-ok: bounded —— 行数有硬上限（受控分页 / 上限常量 / 固定枚举），不随数据无限增长。
			<div className="flex h-full items-center justify-center overflow-auto bg-[var(--color-bg-panel)]">
				<div className="px-4 text-center text-[var(--color-text-secondary)]">
					<p className="mb-1 text-control font-medium">{title}</p>
					<p className="text-caption">{detail}</p>
					{reason !== "tooLarge" && (
						<Button variant="ghost" size="sm" className="mt-2 h-6 rounded-md px-2 text-caption" onClick={() => setRetryNonce((n) => n + 1)}>
							{t("common.retry")}
						</Button>
					)}
				</div>
			</div>
		);
	} else if (parsedDiff == null || plan == null || options == null) {
		body = (
			<div className="flex h-full items-center justify-center bg-[var(--color-bg-panel)]">
				<div className="inline-flex items-center gap-2 px-4 text-caption text-[var(--color-text-secondary)]">
					<Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" />
					<span>{t("editor.diffComputing")}</span>
				</div>
			</div>
		);
	} else {
		body = (
			<div ref={hostRef} className="relative flex h-full min-w-0 flex-col overflow-hidden bg-[var(--color-bg-panel)]">
				<PierreReadOnlySearchBar hostRef={hostRef} open={searchOpen} focusNonce={searchFocusNonce} onClose={() => setSearchOpen(false)} mode="diff" />
				<div className="min-h-0 flex-1 overflow-hidden">
					<Virtualizer className={props.wordWrap ? "code-diff-view h-full overflow-y-auto overflow-x-hidden bg-[var(--color-bg-panel)]" : "code-diff-view h-full overflow-auto bg-[var(--color-bg-panel)]"}>
						<FileDiff fileDiff={parsedDiff} metrics={PIERRE_DIFF_METRICS} options={options} selectedLines={hasSelectionActions ? selectedLines : undefined} lineAnnotations={review.diffAnnotations} renderAnnotation={review.renderAnnotation} className="h-full" />
					</Virtualizer>
				</div>

				<EditorSelectionPill
					pill={selectionPill}
					onAttach={props.onAttachSelection ? (start, end) => onAttachRef.current?.(start, end) : undefined}
					onAnnotate={hasSelectionActions && review.openDraft ? (start, end, side) => review.openDraft?.(start, end, side) : undefined}
					onSideChat={props.onAskSelectionInSideChat ? (start, end) => onSideChatRef.current?.(start, end) : undefined}
					onDismiss={() => setSelectionPill(null)}
				/>
			</div>
		);
	}

	return (
		// Provider 挂载位置稳定在所有状态分支之上：切文件/loading 不卸载它，单例高亮池与缓存保持存活。
		<WorkerPoolContextProvider poolOptions={PIERRE_WORKER_POOL_OPTIONS} highlighterOptions={PIERRE_HIGHLIGHTER_OPTIONS}>
			{body}
		</WorkerPoolContextProvider>
	);
});

function countLines(content: string): number {
	if (!content) return 0;
	let count = 1;
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\n") count++;
	}
	return count;
}
