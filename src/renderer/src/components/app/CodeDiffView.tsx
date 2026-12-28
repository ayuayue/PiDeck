import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MultiFileDiff, Virtualizer, WorkerPoolContextProvider, type FileContents, type SelectedLineRange } from "@pierre/diffs/react";
import { t } from "../../i18n";
import { getDiffRenderPlan } from "../../utils/diffRenderPlan";
import { registerEditorFind } from "../../utils/editorFindBridge";
import { buildPierreBaseCSS, PIERRE_HIGHLIGHTER_OPTIONS, PIERRE_THEME_PAIR, PIERRE_WORKER_POOL_OPTIONS, useDocumentTheme } from "../../utils/pierreDiffsSetup";
import { ensurePierreI18nSynced } from "../../utils/pierreI18n";
import { useCodeReviewLineAnnotations } from "./CodeReviewAnnotationCard";
import { EditorSelectionPill, useShadowTextSelectionPill } from "./EditorSelectionPill";
import { PierreReadOnlySearchBar } from "./PierreReadOnlySearchBar";

/**
 * 文件差异对比视图（只读）：基于 @pierre/diffs 的 MultiFileDiff 渲染，
 * 支持分栏 / 单栏布局、原生行号选区与划选引用。
 *
 * 视觉约定（与 PierreCodeEditor 同一套 Scheme B 纸墨语言）：
 * - 行号栏去掉硬竖线，改留白与 tabular-nums 色阶分层；
 * - 添加=柔绿 + 3px 实色绿竖条，删除=柔红 + 3px 实色红竖条；
 * - hunk 档启用词级行内差异（lineDiffType: word-alt），大文件降级为 none；
 * - 变更指示 = bars，无 +/- 字符；折叠区 = hunk 分隔条（hunkSeparators: line-info）；
 * - 选中行号联动 2px 主题色竖条，可一键「引用」或「侧边提问」。
 *
 * 性能与内存策略（大文件不必降级为纯文本提示）：
 * - 紧凑模式：只显示变更行。未变化段超过 collapsedContextThreshold（0 = 任何未变化行）
 *   折叠为展开条，点击展开才加载该段（expansionLineCount 限制单次加载行数）；
 *   注：库默认就是折叠（expandUnchanged=false），旧配置显式 expandUnchanged:true 导致全量展示。
 * - 虚拟化：Virtualizer 只挂载可视区行，未变化大段零 DOM。
 * - Worker 高亮：WorkerPoolContextProvider 把 diff 计算 + Shiki tokenize 放
 *   worker 线程（单例池，最多 2 个 worker），主线程只渲染。
 */

export type CodeDiffViewMode = "split" | "unified";

const COLLAPSED_CONTEXT_THRESHOLD = 0;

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
	const hasSelectionActions = Boolean(props.onAttachSelection || props.onAskSelectionInSideChat);
	const review = useCodeReviewLineAnnotations({ filePath: props.filePath, mode: "diff" });
	const oldLines = useMemo(() => countLines(props.oldContent), [props.oldContent]);
	const newLines = useMemo(() => countLines(props.newContent), [props.newContent]);
	const plan = useMemo(() => getDiffRenderPlan(oldLines, newLines), [oldLines, newLines]);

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
	}, [plan.mode]);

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

	const oldFile: FileContents = useMemo(
		() => ({
			name: props.filePath,
			contents: props.oldContent,
		}),
		[props.filePath, props.oldContent],
	);

	const newFile: FileContents = useMemo(
		() => ({
			name: props.filePath,
			contents: props.newContent,
		}),
		[props.filePath, props.newContent],
	);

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
		if (plan.mode === "fallback") return null;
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
			parseDiffOptions: { context: 0 },
			expansionLineCount: plan.expansionLineCount,
			lineDiffType: (plan.mode === "hunk" ? "word-alt" : "none") as "word-alt" | "none",
			tokenizeMaxLength: plan.tokenizeMaxLength,
			unsafeCSS: diffCSS,
		};
	}, [diffCSS, handleLineSelected, hasSelectionActions, plan, props.viewMode, props.wordWrap, theme]);

	if (plan.mode === "fallback") {
		return (
			// scroll-ok: bounded —— 行数有硬上限（受控分页 / 上限常量 / 固定枚举），不随数据无限增长。
			<div className="flex h-full items-center justify-center overflow-auto bg-[var(--color-bg-panel)]">
				<div className="px-4 text-center text-[var(--color-text-secondary)]">
					<p className="mb-1 text-control font-medium">{t("editor.diffTooLarge")}</p>
					<p className="text-caption">
						{t("editor.diffTooLargeDetail", {
							old: oldLines.toLocaleString(),
							new: newLines.toLocaleString(),
						})}
					</p>
				</div>
			</div>
		);
	}

	return (
		<div ref={hostRef} className="relative flex h-full min-w-0 flex-col overflow-hidden bg-[var(--color-bg-panel)]">
			<PierreReadOnlySearchBar hostRef={hostRef} open={searchOpen} focusNonce={searchFocusNonce} onClose={() => setSearchOpen(false)} mode="diff" />
			<div className="min-h-0 flex-1 overflow-hidden">
				<WorkerPoolContextProvider poolOptions={PIERRE_WORKER_POOL_OPTIONS} highlighterOptions={PIERRE_HIGHLIGHTER_OPTIONS}>
					<Virtualizer className={props.wordWrap ? "code-diff-view h-full overflow-y-auto overflow-x-hidden bg-[var(--color-bg-panel)]" : "code-diff-view h-full overflow-auto bg-[var(--color-bg-panel)]"}>
						{options !== null && <MultiFileDiff oldFile={oldFile} newFile={newFile} options={options} selectedLines={hasSelectionActions ? selectedLines : undefined} lineAnnotations={review.diffAnnotations} renderAnnotation={review.renderAnnotation} className="h-full" />}
					</Virtualizer>
				</WorkerPoolContextProvider>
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
});

function countLines(content: string): number {
	if (!content) return 0;
	let count = 1;
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\n") count++;
	}
	return count;
}
