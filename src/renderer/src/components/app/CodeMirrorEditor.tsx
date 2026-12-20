import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, Quote } from "lucide-react";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, rectangularSelection, crosshairCursor } from "@codemirror/view";
import { Annotation, Compartment, EditorState, Transaction } from "@codemirror/state";
import { foldGutter, foldKeymap, indentOnInput, bracketMatching, indentUnit } from "@codemirror/language";
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from "@codemirror/commands";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from "@codemirror/search";
import { linter, lintGutter } from "@codemirror/lint";
import { jsonParseLinter } from "@codemirror/lang-json";
import { baseEditorExtensions, foldMarkerDOM, resolveEditorLanguage } from "../../utils/codemirrorSetup";
import { registerEditorFind } from "../../utils/editorFindBridge";
import { computeToolbarPosition } from "../session/timeline/selectionToolbarPolicy";
import { t } from "../../i18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";

export type CodeMirrorEditorProps = {
	value: string;
	onChange?: (value: string) => void;
	/** 文件扩展名（"ts"）或旧 Monaco 语言 id（"markdown"），解析见 resolveEditorLanguage。 */
	language?: string;
	height?: string;
	/** 指定文件原有换行形式；未指定时保持现有默认LF。 */
	lineSeparator?: "\n" | "\r\n";
	readOnly?: boolean;
	/** 鼠标选中文本后右键菜单「引用选中内容」：携带选区起止行号（1 起），由调用方插入输入框。 */
	onAttachSelection?: (startLine: number, endLine: number) => void;
	/** 鼠标选中文本后右键菜单「在侧边提问」：携带选区起止行号（1 起），在侧边对话带入引用。 */
	onAskSelectionInSideChat?: (startLine: number, endLine: number) => void;
	/** 挂载/变化时滚动定位到该行（1 起），并把光标移动到行首。
	 * 用于 `path:line` 链接（对齐 VS Code/Claude Code 的行内跳转）；
	 * 行号超界时钳制到最近行。 */
	initialLine?: number;
	/** 自动换行（默认开启，保持编辑器原有观感）。运行时用 Compartment 热切换，
	 * 不重建实例——重建会丢掉撤销栈与滚动位置。 */
	wordWrap?: boolean;
};

/** 右键选区菜单状态：无选区时保持 null（不接管浏览器右键菜单） */
type SelectionMenu = {
	x: number;
	y: number;
	startLine: number;
	endLine: number;
};

type SelectionPill = {
	top: number;
	left: number;
	startLine: number;
	endLine: number;
};

const EDITOR_PILL_WIDTH = 280;
const EDITOR_PILL_HEIGHT = 28;

const EXTERNAL_VALUE_SYNC = Annotation.define<boolean>();

/** 首次打开查找面板时 CM 只建 DOM 不聚焦输入框，不手动聚焦会让下一次击键打进正文。 */
function focusSearchField(view: EditorView) {
	const field = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=search]");
	if (!field) return;
	field.focus();
	field.select();
}

/** 统一封装：与旧 MonacoEditor 的 props 完全兼容（value/onChange/language/height/readOnly），
 * 外部切换时零成本替换。EditorView 生命周期由本组件托管：卸载 dispose、外部 value 变化
 * 以「与当前文档不同才替换」的方式同步，避免覆盖用户正在输入的内容。 */
export const CodeMirrorEditor = memo(function CodeMirrorEditor({ value, onChange, language, height = "100%", readOnly = false, lineSeparator, onAttachSelection, onAskSelectionInSideChat, initialLine, wordWrap = true }: CodeMirrorEditorProps) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const viewRef = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const onAttachSelectionRef = useRef(onAttachSelection);
	onAttachSelectionRef.current = onAttachSelection;
	const onAskSelectionInSideChatRef = useRef(onAskSelectionInSideChat);
	onAskSelectionInSideChatRef.current = onAskSelectionInSideChat;
	// 目标行最新值：挂载 effect 与变化 effect 都读 ref，memo 组件不因 props 重建函数
	const initialLineRef = useRef(initialLine);
	initialLineRef.current = initialLine;
	const [selectionMenu, setSelectionMenu] = useState<SelectionMenu | null>(null);
	const [selectionPill, setSelectionPill] = useState<SelectionPill | null>(null);
	const draggingRef = useRef(false);
	// 换行开关走 Compartment 热切换：重建 EditorView 会清掉撤销栈与滚动位置。
	const wrapCompartment = useMemo(() => new Compartment(), []);

	const computeSelectionPill = useCallback((view: EditorView): SelectionPill | null => {
		if (!onAttachSelectionRef.current && !onAskSelectionInSideChatRef.current) return null;
		const main = view.state.selection.main;
		if (main.from === main.to) return null;
		const startLine = view.state.doc.lineAt(main.from).number;
		const endLine = view.state.doc.lineAt(main.to).number;
		const fromCoord = view.coordsAtPos(main.from);
		const toCoord = view.coordsAtPos(main.to);
		if (!fromCoord || !toCoord) return null;
		const rect = {
			left: Math.min(fromCoord.left, toCoord.left),
			top: Math.min(fromCoord.top, toCoord.top),
			width: Math.max(1, Math.abs(toCoord.right - fromCoord.left)),
			height: Math.max(16, Math.max(fromCoord.bottom, toCoord.bottom) - Math.min(fromCoord.top, toCoord.top)),
		};
		const pos = computeToolbarPosition(rect, { width: window.innerWidth, height: window.innerHeight }, { width: EDITOR_PILL_WIDTH, height: EDITOR_PILL_HEIGHT });
		return { ...pos, startLine, endLine };
	}, []);

	// 右键：存在文本选区时接管默认菜单，弹出「引用选中内容」；无选区不拦截（保留浏览器菜单）。
	// 行号取 selection.main 的起止位置所在行（CM6 行号从 1 起，与编辑器 gutter 一致）。
	const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
		const view = viewRef.current;
		const main = view?.state.selection.main;
		if (!view || !main || main.from === main.to) return;
		event.preventDefault();
		setSelectionPill(null);
		const startLine = view.state.doc.lineAt(main.from).number;
		const endLine = view.state.doc.lineAt(main.to).number;
		setSelectionMenu({ x: event.clientX, y: event.clientY, startLine, endLine });
	};

	useEffect(() => {
		if (!hostRef.current) return;
		const resolvedLanguage = resolveEditorLanguage(language);
		// JSON 语言包（LanguageSupport）的 language 字段为 "json"，用于启用 lint
		const isJson = resolvedLanguage !== null && "language" in resolvedLanguage && resolvedLanguage.language.name === "json";
		const view = new EditorView({
			parent: hostRef.current,
			state: EditorState.create({
				doc: value,
				extensions: [
					...(lineSeparator ? [EditorState.lineSeparator.of(lineSeparator)] : []),
					...baseEditorExtensions({ readOnly, language: resolvedLanguage }),
					wrapCompartment.of(wordWrap ? EditorView.lineWrapping : []),
					// 与 Monaco 默认一致的编辑体验：行号/折叠/自动换行/括号匹配/补全/查找
					lineNumbers(),
					foldGutter({ markerDOM: foldMarkerDOM }),
					history(),
					drawSelection(),
					dropCursor(),
					indentOnInput(),
					bracketMatching(),
					closeBrackets(),
					autocompletion(),
					rectangularSelection(),
					crosshairCursor(),
					highlightActiveLine(),
					highlightActiveLineGutter(),
					highlightSelectionMatches(),
					indentUnit.of("  "),
					// JSON 语法错误即时提示（配置文件编辑高价值；YAML 暂无官方 linter）
					...(isJson ? [lintGutter(), linter(jsonParseLinter())] : []),
					keymap.of([
						...closeBracketsKeymap,
						...defaultKeymap,
						...searchKeymap,
						...historyKeymap,
						...foldKeymap,
						...completionKeymap,
						indentWithTab,
						// Ctrl+/ 注释/取消注释（语言包支持时）
						{ key: "Mod-/", run: toggleComment },
					]),
					EditorView.updateListener.of((update) => {
						// 载入/重读是外部同步，不是用户编辑，不能触发宿主的 dirty/自动保存。
						if (update.transactions.some((transaction) => transaction.docChanged && !transaction.annotation(EXTERNAL_VALUE_SYNC))) {
							onChangeRef.current?.(update.state.sliceDoc());
						}
						if (update.selectionSet && update.state.selection.main.from === update.state.selection.main.to) {
							setSelectionPill(null);
						}
					}),
				],
			}),
		});
		viewRef.current = view;
		const unregisterFind = registerEditorFind(view.dom, () => {
			view.focus();
			openSearchPanel(view);
			focusSearchField(view);
		});
		// 文档就绪即定位（值为空时跳过：真实内容到达后由 value effect 再定位一次）
		const targetLine = initialLineRef.current;
		if (targetLine !== undefined && view.state.doc.lines > 0) {
			const line = view.state.doc.line(Math.min(targetLine, view.state.doc.lines));
			view.dispatch({
				selection: { anchor: line.from },
				effects: [EditorView.scrollIntoView(line.from, { y: "center" })],
			});
		}
		return () => {
			unregisterFind();
			view.destroy();
			viewRef.current = null;
			setSelectionPill(null);
		};
		// 语言/只读变化需重建实例（CM6 无热切换语言的标准路径，重建成本低且简单可靠）
	}, [language, readOnly, lineSeparator]);

	// 划选/Shift+方向键选中代码后弹出紧凑浮条，供直接「引用」或「侧边提问」。
	useEffect(() => {
		const syncPillSoon = () => {
			requestAnimationFrame(() => {
				const view = viewRef.current;
				if (!view) return;
				setSelectionPill(computeSelectionPill(view));
			});
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest("[data-editor-selection-toolbar='true']")) return;
			const host = hostRef.current;
			if (event.button === 0 && host && target && host.contains(target)) {
				draggingRef.current = true;
			}
			setSelectionPill(null);
		};
		const onPointerUp = () => {
			if (!draggingRef.current) return;
			draggingRef.current = false;
			syncPillSoon();
		};
		const onKeyUp = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setSelectionPill(null);
				return;
			}
			if (event.shiftKey || event.key === "a" || event.key === "A") {
				const view = viewRef.current;
				if (view?.hasFocus) syncPillSoon();
			}
		};
		const onScroll = () => setSelectionPill(null);
		document.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("pointerup", onPointerUp, true);
		window.addEventListener("keyup", onKeyUp, true);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("pointerup", onPointerUp, true);
			window.removeEventListener("keyup", onKeyUp, true);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [computeSelectionPill]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({ effects: wrapCompartment.reconfigure(wordWrap ? EditorView.lineWrapping : []) });
	}, [wordWrap, wrapCompartment]);

	// initialLine 变化（重新点击同文件链接/切换 tab）：文档未变时重新定位
	useEffect(() => {
		const view = viewRef.current;
		const targetLine = initialLineRef.current;
		if (!view || targetLine === undefined) return;
		const line = view.state.doc.line(Math.min(targetLine, view.state.doc.lines));
		view.dispatch({
			selection: { anchor: line.from },
			effects: [EditorView.scrollIntoView(line.from, { y: "center" })],
		});
	}, [initialLine]);

	// 外部 value 同步：只在文档确实不同时替换（防止覆盖用户输入、防止 onChange 回环）
	useEffect(() => {
		const view = viewRef.current;
		if (!view || view.state.sliceDoc() === value) return;
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, annotations: [EXTERNAL_VALUE_SYNC.of(true), Transaction.addToHistory.of(false)] });
		// 内容替换完成后再定位：mount 时 doc 可能为空，这里拿走目标行
		const targetLine = initialLineRef.current;
		if (targetLine !== undefined) {
			const line = view.state.doc.line(Math.min(targetLine, view.state.doc.lines));
			view.dispatch({
				selection: { anchor: line.from },
				effects: [EditorView.scrollIntoView(line.from, { y: "center" })],
			});
		}
	}, [value]);

	return (
		<div ref={hostRef} style={{ height, minHeight: 60 }} className="codemirror-host" onContextMenu={handleContextMenu}>
			{/* 引用选中内容：虚拟锚点钉在右键坐标上（与 FileContextMenu 同模式，Radix 处理视口碰撞/ESC） */}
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
			{selectionPill &&
				createPortal(
					<div
						data-editor-selection-toolbar="true"
						className="fixed z-[80] inline-flex h-7 items-center gap-1 rounded-lg border border-border-subtle bg-bg-panel/90 p-1 text-caption font-medium text-text-primary shadow-[var(--shadow-popover)] backdrop-blur-md animate-pideck-pop-in"
						style={{ top: selectionPill.top, left: selectionPill.left }}
					>
						{onAttachSelection ? (
							<button
								type="button"
								data-editor-action="attach"
								onClick={() => {
									const pill = selectionPill;
									setSelectionPill(null);
									const view = viewRef.current;
									if (view) view.dispatch({ selection: { anchor: view.state.selection.main.to } });
									onAttachSelectionRef.current?.(pill.startLine, pill.endLine);
								}}
								className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95"
							>
								<Quote size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
								<span className="whitespace-nowrap">
									{t("editor.attachSelectionRange", {
										range: selectionPill.startLine === selectionPill.endLine ? String(selectionPill.startLine) : `${selectionPill.startLine}-${selectionPill.endLine}`,
									})}
								</span>
							</button>
						) : null}
						{onAttachSelection && onAskSelectionInSideChat ? <span className="h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden="true" /> : null}
						{onAskSelectionInSideChat ? (
							<button
								type="button"
								data-editor-action="side-chat"
								onClick={() => {
									const pill = selectionPill;
									setSelectionPill(null);
									const view = viewRef.current;
									if (view) view.dispatch({ selection: { anchor: view.state.selection.main.to } });
									onAskSelectionInSideChatRef.current?.(pill.startLine, pill.endLine);
								}}
								className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 transition-[background-color,color,transform] duration-fast ease-out-quint hover:bg-bg-hover active:scale-95"
							>
								<MessageSquarePlus size={13} className="shrink-0 text-text-secondary" aria-hidden="true" />
								<span className="whitespace-nowrap">
									{t("sideChat.askCodeSelection", {
										range: selectionPill.startLine === selectionPill.endLine ? String(selectionPill.startLine) : `${selectionPill.startLine}-${selectionPill.endLine}`,
									})}
								</span>
							</button>
						) : null}
					</div>,
					document.body,
				)}
		</div>
	);
});
