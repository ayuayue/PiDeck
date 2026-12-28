import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { EditProvider, File, Virtualizer, WorkerPoolContextProvider, type FileContents, type SelectedLineRange } from "@pierre/diffs/react";
import { Editor, type EditorFactory, type EditorOptions } from "@pierre/diffs/edit";
import {
	buildPierreBaseCSS,
	clampLine,
	computeJsonMarkers,
	countLines,
	createSelectionActionElement,
	isStrictJsonLanguage,
	lineRangeFromEditorSelection,
	normalizeLineEnding,
	normalizeSelectionRange,
	PIERRE_HIGHLIGHTER_OPTIONS,
	PIERRE_WORKER_POOL_OPTIONS,
	resolvePierreLanguage,
	useDocumentTheme,
} from "../../utils/pierreDiffsSetup";
import { registerEditorFind } from "../../utils/editorFindBridge";
import { t } from "../../i18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { EditorSelectionPill, extractShadowSelectionLineRange, useShadowTextSelectionPill } from "./EditorSelectionPill";

export type PierreCodeEditorProps = {
	value: string;
	onChange?: (value: string) => void;
	/** 文件扩展名（"ts"）或旧 Monaco 语言 id（"markdown"），解析见 resolvePierreLanguage。 */
	language?: string;
	height?: string;
	/** 指定文件原有换行形式；未指定时保持原文本检测。 */
	lineSeparator?: "\n" | "\r\n";
	readOnly?: boolean;
	/** 划选或右键「引用选中内容」：携带起止行号（1 起）。 */
	onAttachSelection?: (startLine: number, endLine: number) => void;
	/** 划选或右键「在侧边提问」：携带起止行号（1 起）。 */
	onAskSelectionInSideChat?: (startLine: number, endLine: number) => void;
	/** 挂载/变化时滚动定位到该行（1 起），支持会话 `path:line` 跳转。 */
	initialLine?: number;
	/** 自动换行（默认开启）；仅切换 overflow，不销毁编辑会话与撤销栈。 */
	wordWrap?: boolean;
};

type SelectionMenu = {
	x: number;
	y: number;
	startLine: number;
	endLine: number;
};

/** 统一文件查看器与编辑器：底层全量复用 @pierre/diffs 的 File + Editor + Virtualizer + WorkerPool。 */
export const PierreCodeEditor = memo(function PierreCodeEditor({ value, onChange, language, height = "100%", readOnly = false, lineSeparator, onAttachSelection, onAskSelectionInSideChat, initialLine, wordWrap = true }: PierreCodeEditorProps) {
	const theme = useDocumentTheme();
	const instanceId = useId();
	const hostRef = useRef<HTMLDivElement | null>(null);
	const editorRef = useRef<Editor<"file", undefined, undefined> | null>(null);
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const onAttachSelectionRef = useRef(onAttachSelection);
	onAttachSelectionRef.current = onAttachSelection;
	const onAskSelectionInSideChatRef = useRef(onAskSelectionInSideChat);
	onAskSelectionInSideChatRef.current = onAskSelectionInSideChat;
	const lineSeparatorRef = useRef(lineSeparator);
	lineSeparatorRef.current = lineSeparator;
	const initialLineRef = useRef(initialLine);
	initialLineRef.current = initialLine;
	const lastKnownTextRef = useRef(value);
	// 有序队列记录已通过 onChange 派发、尚未被父组件 prop 回放消费的文本，
	// 防止快速输入期间 React 延迟回放旧值时误重建 FileContents 并把光标重置到第 1 行第 0 列。
	const pendingEmittedQueueRef = useRef<string[]>([]);
	const docVersionRef = useRef(0);
	const isJson = isStrictJsonLanguage(language);
	const hasSelectionActions = Boolean(onAttachSelection || onAskSelectionInSideChat);

	const { name: fileName, lang } = useMemo(() => resolvePierreLanguage(language), [language]);
	const unsafeCSS = useMemo(() => buildPierreBaseCSS("file", { readOnly }), [readOnly]);

	// 外部 value 同步：仅当外部值既非上次文档快照、也非编辑器尚未消费的本地回放时才换 FileContents。
	const fileStateRef = useRef<{ contents: string; file: FileContents; lang: string }>({
		contents: value,
		lang,
		file: { name: fileName, lang, contents: value, cacheKey: `${instanceId}:0:${lang}` },
	});
	const file = useMemo<FileContents>(() => {
		const prev = fileStateRef.current;
		if (prev.lang === lang) {
			if (prev.contents === value) return prev.file;
			const echoIdx = pendingEmittedQueueRef.current.indexOf(value);
			if (echoIdx >= 0) {
				pendingEmittedQueueRef.current.splice(0, echoIdx + 1);
				return prev.file;
			}
			if (lastKnownTextRef.current === value) {
				pendingEmittedQueueRef.current.length = 0;
				return prev.file;
			}
		}
		pendingEmittedQueueRef.current.length = 0;
		docVersionRef.current += 1;
		lastKnownTextRef.current = value;
		const next: FileContents = {
			name: fileName,
			lang,
			contents: value,
			cacheKey: `${instanceId}:${docVersionRef.current}:${lang}`,
		};
		fileStateRef.current = { contents: value, lang, file: next };
		return next;
	}, [fileName, instanceId, lang, value]);

	const [selectionMenu, setSelectionMenu] = useState<SelectionMenu | null>(null);
	const [roSelectedLines, setRoSelectedLines] = useState<SelectedLineRange | null>(() => {
		if (readOnly && initialLine !== undefined) {
			const clamped = clampLine(initialLine, countLines(value));
			return { start: clamped, end: clamped };
		}
		return null;
	});
	const lastSelectionRef = useRef<{ startLine: number; endLine: number } | null>(null);
	const handleShadowSelectRange = useCallback((range: { startLine: number; endLine: number } | null) => {
		lastSelectionRef.current = range;
		if (range !== null) setRoSelectedLines(null);
	}, []);
	const {
		pill: selectionPill,
		setPill: setSelectionPill,
		showPillForRange,
	} = useShadowTextSelectionPill({
		hostRef,
		enabled: readOnly && hasSelectionActions,
		onSelectRange: handleShadowSelectRange,
	});

	const syncJsonMarkers = useCallback(
		(editor: Editor<"file", undefined, undefined> | null, text: string) => {
			if (!editor) return;
			editor.setMarkers(isJson ? computeJsonMarkers(text) : []);
		},
		[isJson],
	);

	const scrollReadOnlyLineIntoView = useCallback((lineNumber: number) => {
		const host = hostRef.current;
		if (!host) return;
		const tryScroll = () => {
			const container = host.querySelector("diffs-container");
			const root = container?.shadowRoot;
			const row = root?.querySelector<HTMLElement>(`[data-line="${lineNumber}"]`);
			if (!row) return false;
			row.scrollIntoView({ block: "center" });
			return true;
		};
		if (!tryScroll()) {
			requestAnimationFrame(() => {
				if (!tryScroll()) setTimeout(tryScroll, 120);
			});
		}
	}, []);

	const jumpToLine = useCallback(
		(lineNumber: number, docText: string) => {
			const target = clampLine(lineNumber, countLines(docText));
			const editor = editorRef.current;
			if (!readOnly && editor) {
				try {
					editor.setSelections([{ start: { line: target - 1, character: 0 }, end: { line: target - 1, character: 0 }, direction: "none" }], { preserveFocus: true, align: "center" });
				} catch {
					// 编辑器刚挂载尚未完成文档初始化时由 onAttach 再执行一次
				}
				return;
			}
			setRoSelectedLines({ start: target, end: target });
			scrollReadOnlyLineIntoView(target);
		},
		[readOnly, scrollReadOnlyLineIntoView],
	);

	const createEditor = useCallback<EditorFactory<undefined, undefined>>((editorType, options, editStateKey) => new Editor(editorType, options, editStateKey), []);

	const editorOptions = useMemo<EditorOptions<"file", undefined, undefined>>(
		() => ({
			roundedSelection: true,
			matchBrackets: true,
			autoSurround: "default",
			searchPanel: "editor",
			ownsVerticalViewport: true,
			enabledSelectionAction: hasSelectionActions,
			renderSelectionAction: hasSelectionActions
				? (ctx) => {
						const { startLine, endLine } = lineRangeFromEditorSelection(ctx.selection.start, ctx.selection.end);
						lastSelectionRef.current = { startLine, endLine };
						return createSelectionActionElement({
							startLine,
							endLine,
							attachLabel: t("browser.annotation.actionQuote"),
							sideChatLabel: t("sideChat.askSelection"),
							onAttach: onAttachSelectionRef.current
								? () => {
										ctx.close();
										onAttachSelectionRef.current?.(startLine, endLine);
									}
								: undefined,
							onSideChat: onAskSelectionInSideChatRef.current
								? () => {
										ctx.close();
										onAskSelectionInSideChatRef.current?.(startLine, endLine);
									}
								: undefined,
						});
					}
				: undefined,
			onAttach: (editor) => {
				editorRef.current = editor as Editor<"file", undefined, undefined>;
				syncJsonMarkers(editorRef.current, lastKnownTextRef.current);
				const target = initialLineRef.current;
				if (target !== undefined) {
					requestAnimationFrame(() => jumpToLine(target, lastKnownTextRef.current));
				}
			},
			onChange: (event) => {
				const raw = event.file.contents;
				const next = normalizeLineEnding(raw, lineSeparatorRef.current);
				lastKnownTextRef.current = next;
				const queue = pendingEmittedQueueRef.current;
				if (queue[queue.length - 1] !== next) {
					queue.push(next);
					if (queue.length > 256) queue.shift();
				}
				syncJsonMarkers(editorRef.current, next);
				onChangeRef.current?.(next);
			},
		}),
		[hasSelectionActions, jumpToLine, syncJsonMarkers],
	);

	// 只读模式下支持点击/拖拽行号直接选行并弹出紧凑浮条。
	const handleReadOnlyLineSelected = useCallback(
		(range: SelectedLineRange | null) => {
			setRoSelectedLines(range);
			if (!range || !hasSelectionActions) {
				// 正文划选刚触发 setRoSelectedLines(null) 时，File 回调 onLineSelected(null) 不能把刚弹出的浮条抹掉。
				if (!range && hasSelectionActions && hostRef.current && extractShadowSelectionLineRange(hostRef.current)) return;
				lastSelectionRef.current = null;
				setSelectionPill(null);
				return;
			}
			const { startLine, endLine } = normalizeSelectionRange(range.start, range.end);
			showPillForRange(startLine, endLine);
		},
		[hasSelectionActions, setSelectionPill, showPillForRange],
	);

	const fileOptions = useMemo(
		() => ({
			theme: PIERRE_HIGHLIGHTER_OPTIONS.theme,
			themeType: theme,
			disableFileHeader: true,
			overflow: (wordWrap ? "wrap" : "scroll") as "wrap" | "scroll",
			lineHoverHighlight: "number" as const,
			enableLineSelection: readOnly,
			onLineSelected: readOnly ? handleReadOnlyLineSelected : undefined,
			unsafeCSS,
		}),
		[handleReadOnlyLineSelected, hasSelectionActions, readOnly, theme, unsafeCSS, wordWrap],
	);

	// JSON marker 随语言/外部值同步
	useEffect(() => {
		if (!readOnly && editorRef.current) {
			syncJsonMarkers(editorRef.current, value);
		}
	}, [isJson, readOnly, syncJsonMarkers, value]);

	// initialLine 变化或外部文档重新载入（cacheKey 变更）后跳转定位；本地击键不改变 cacheKey，避免光标跳回目标行。
	useEffect(() => {
		if (initialLine === undefined) return;
		const timer = requestAnimationFrame(() => jumpToLine(initialLine, lastKnownTextRef.current));
		return () => cancelAnimationFrame(timer);
	}, [initialLine, jumpToLine, file.cacheKey]);

	// 注册 Ctrl+F 查找桥：触发 @pierre/diffs 内置 SearchPanelWidget。
	useEffect(() => {
		const host = hostRef.current;
		if (!host || readOnly) return;
		return registerEditorFind(host, () => {
			const container = host.querySelector("diffs-container");
			const editable = container?.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]') ?? container;
			if (editable && "focus" in editable && typeof editable.focus === "function") editable.focus();
			const isMac = /mac/i.test(navigator.platform);
			const target = container?.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]') ?? host;
			target.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: !isMac, metaKey: isMac, bubbles: true, composed: true, cancelable: true }));
		});
	}, [readOnly]);

	// 卸载清理 editor 引用
	useEffect(() => {
		return () => {
			editorRef.current = null;
			setSelectionPill(null);
		};
	}, []);

	// 右键菜单：有选区时保留「引用选中内容」快捷入口。
	const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
		if (!onAttachSelectionRef.current) return;
		const editor = editorRef.current;
		let range = lastSelectionRef.current;
		if (!readOnly && editor) {
			const sel = editor.getViewState().selections?.[0];
			if (sel && (sel.start.line !== sel.end.line || sel.start.character !== sel.end.character)) {
				range = lineRangeFromEditorSelection(sel.start, sel.end);
			} else {
				range = null;
			}
		} else if (readOnly && roSelectedLines) {
			range = normalizeSelectionRange(roSelectedLines.start, roSelectedLines.end);
		}
		if (!range) return;
		event.preventDefault();
		setSelectionPill(null);
		setSelectionMenu({ x: event.clientX, y: event.clientY, startLine: range.startLine, endLine: range.endLine });
	};

	return (
		<div ref={hostRef} style={{ height, minHeight: 60 }} className="pierre-editor-host relative min-w-0 overflow-hidden bg-[var(--color-bg-panel)]" onContextMenu={handleContextMenu}>
			<WorkerPoolContextProvider poolOptions={PIERRE_WORKER_POOL_OPTIONS} highlighterOptions={PIERRE_HIGHLIGHTER_OPTIONS}>
				<EditProvider createEditor={createEditor}>
					{/* scroll-ok: text —— 单一代码编辑器滚动面，由 @pierre/diffs Virtualizer 负责行级虚拟化。 */}
					<Virtualizer className={wordWrap ? "h-full overflow-y-auto overflow-x-hidden bg-transparent" : "h-full overflow-auto bg-transparent"}>
						<File file={file} edit={!readOnly} editStateKey={instanceId} options={fileOptions} editorOptions={readOnly ? undefined : editorOptions} selectedLines={readOnly ? roSelectedLines : undefined} className="h-full" />
					</Virtualizer>
				</EditProvider>
			</WorkerPoolContextProvider>

			{selectionMenu && (
				<DropdownMenu
					open
					onOpenChange={(open) => {
						if (!open) setSelectionMenu(null);
					}}
				>
					<DropdownMenuTrigger
						aria-hidden
						tabIndex={-1}
						style={{
							position: "fixed",
							left: selectionMenu.x,
							top: selectionMenu.y,
							width: 0,
							height: 0,
							padding: 0,
							border: 0,
							background: "transparent",
							pointerEvents: "none",
						}}
					/>
					<DropdownMenuContent align="start" side="bottom" className="min-w-44">
						<DropdownMenuItem
							onSelect={() => {
								const menu = selectionMenu;
								setSelectionMenu(null);
								onAttachSelectionRef.current?.(menu.startLine, menu.endLine);
							}}
						>
							{t("editor.attachSelectionRange", {
								range: selectionMenu.startLine === selectionMenu.endLine ? String(selectionMenu.startLine) : `${selectionMenu.startLine}-${selectionMenu.endLine}`,
							})}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}

			<EditorSelectionPill pill={selectionPill} onAttach={onAttachSelection ? (start, end) => onAttachSelectionRef.current?.(start, end) : undefined} onSideChat={onAskSelectionInSideChat ? (start, end) => onAskSelectionInSideChatRef.current?.(start, end) : undefined} onDismiss={() => setSelectionPill(null)} />
		</div>
	);
});
