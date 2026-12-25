/**
 * Composer mention 原子节点：@file / /skill|/cmd / &session。
 * 渲染为与旧 RichInput 一致的 .input-chip 外观；不可编辑内部。
 */

import { mergeAttributes, Node } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { ComposerChip } from "../chips";
import { formatChipDisplayLabel, isDirectoryFileChip, stripChipDisplayPrefix } from "../chips";
import { chipIconDomSpec } from "../chipIcons";

const mentionChipBehaviorKey = new PluginKey("mentionChipBehavior");

/** 找到当前视觉行/硬换行段内（从 $head 起至下一个 hardBreak 或段尾）的终点文档位置。 */
function findLineEndAfterLeadingChip(view: EditorView): number | null {
	const { $head } = view.state.selection;
	if ($head.nodeAfter?.type.name !== "mentionChip") return null;
	// 仅在行首（段首或紧邻 hardBreak 之后）紧贴不可编辑 chip 时，Chromium 原生 End 会卡死不动。
	if ($head.parentOffset > 0 && $head.nodeBefore?.type.name !== "hardBreak") return null;

	const posAfterChip = $head.pos + $head.nodeAfter.nodeSize;
	const blockStart = $head.start();
	let lineMaxPos = $head.end();
	let offset = $head.parentOffset + $head.nodeAfter.nodeSize;
	const { index } = $head.parent.childAfter(offset);
	for (let i = index; i < $head.parent.childCount; i++) {
		const child = $head.parent.child(i);
		if (child.type.name === "hardBreak") {
			lineMaxPos = blockStart + offset;
			break;
		}
		offset += child.nodeSize;
	}

	const chipDom = view.nodeDOM($head.pos);
	if (chipDom && typeof (chipDom as HTMLElement).getBoundingClientRect === "function") {
		const chipRect = (chipDom as HTMLElement).getBoundingClientRect();
		const editorRect = view.dom.getBoundingClientRect();
		if (chipRect.height > 0 && editorRect.width > 0) {
			const hit = view.posAtCoords({ left: editorRect.right - 1, top: (chipRect.top + chipRect.bottom) / 2 });
			if (hit && hit.pos >= posAfterChip) {
				let target = Math.min(hit.pos, lineMaxPos);
				// 单行末尾仅有空格或短文本时，posAtCoords 可能落在最后一个字符之前；若段尾同行则直接到 lineMaxPos。
				if (target < lineMaxPos) {
					try {
						const endCoords = view.coordsAtPos(lineMaxPos);
						if (endCoords.top < chipRect.bottom + 2 && endCoords.bottom > chipRect.top - 2) {
							target = lineMaxPos;
						}
					} catch {
						// 忽略布局测量失败，沿用 hit.pos
					}
				}
				return target;
			}
		}
	}
	return Math.max(posAfterChip, lineMaxPos);
}

export type MentionChipAttrs = {
	kind: ComposerChip["kind"];
	raw: string;
	label: string;
};

declare module "@tiptap/core" {
	interface Commands<ReturnType> {
		mentionChip: {
			insertMentionChip: (attrs: MentionChipAttrs) => ReturnType;
		};
	}
}

export const MentionChip = Node.create({
	name: "mentionChip",
	group: "inline",
	inline: true,
	atom: true,
	// 禁用 NodeSelection：否则点击 chip 或从左侧按 → 会进入不可见的节点选中态
	// （SmoothCaret 隐藏、无选中样式、继续输入直接删掉整个引用 chip）。
	selectable: false,
	draggable: false,

	addAttributes() {
		return {
			kind: { default: "file" as ComposerChip["kind"] },
			raw: { default: "" },
			label: { default: "" },
		};
	},

	parseHTML() {
		return [
			{
				// 兼容两种形态：旧 chip（span.input-chip[data-raw]）与新普通文本引用
				// （span[data-raw][data-type]）——历史记录 load 回编辑器时都能重建原子节点。
				tag: "span[data-raw][data-type]",
				getAttrs: (el) => {
					if (!(el instanceof HTMLElement)) return false;
					const kind = el.getAttribute("data-type");
					const raw = el.getAttribute("data-raw");
					if (!raw || (kind !== "file" && kind !== "skill" && kind !== "session" && kind !== "quote")) {
						return false;
					}
					return {
						kind,
						raw,
						// 只按类型剥前缀（file 的 @、skill 的 /skill:）；统一剥 [@/&❝]
						// 会把引用内容自身的 / & ❝ 吃掉。
						label: stripChipDisplayPrefix(kind, el.textContent?.trim() ?? "") || raw.slice(1),
					};
				},
			},
		];
	},

	// 默认剪贴板 / getText 也必须保留 raw 引用，不能序列化展示 label 或丢掉叶节点。
	renderText({ node }) {
		return typeof node.attrs.raw === "string" ? node.attrs.raw : "";
	},

	renderHTML({ node, HTMLAttributes }) {
		// 收窄 kind 到合法枚举：attrs 来自编辑器插入/历史解析，防御性回退 file
		const rawKind = node.attrs.kind;
		const kind: ComposerChip["kind"] = rawKind === "skill" || rawKind === "session" || rawKind === "quote" ? rawKind : "file";
		const raw = String(node.attrs.raw ?? "");
		const label = String(node.attrs.label ?? raw);
		// 目录引用用文件夹图标（与技能/会话/引用块区分）。
		const isDirectoryRef = isDirectoryFileChip(raw);
		// chip 外观：类型色浅底 + 同色文字 + 12px currentColor 图标，
		// 无边框。保留 data-raw/data-type 与 contenteditable=false——点击定位
		// （closest [data-raw]）与内容再解析都依赖它们。
		// 单行截断由 timeline.css 的共用骨架统一管理，不在节点上写内联样式，
		// 否则输入框与气泡两边会逐渐不一致。
		return [
			"span",
			mergeAttributes(HTMLAttributes, {
				class: `input-chip input-chip--${kind}`,
				"data-type": kind,
				"data-raw": raw,
				contenteditable: "false",
				title: raw,
			}),
			chipIconDomSpec(kind, { isDirectory: isDirectoryRef }),
			// 展示文本与气泡侧同源（formatChipDisplayLabel）：只 file 保留 @，
			// 其余交给图标表达；attrs.label 保持纯文本，重建后统一推导展示文本。
			["span", { class: "input-chip__label" }, formatChipDisplayLabel(kind, label)],
		];
	},

	addCommands() {
		return {
			insertMentionChip:
				(attrs) =>
				({ commands }) =>
					commands.insertContent({
						type: this.name,
						attrs,
					}),
		};
	},

	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: mentionChipBehaviorKey,
				props: {
					handleKeyDown(view, event) {
						if (event.key !== "End" || event.ctrlKey || event.metaKey || event.altKey) return false;
						const targetPos = findLineEndAfterLeadingChip(view);
						if (targetPos === null) return false;
						const { state } = view;
						const anchor = event.shiftKey ? state.selection.anchor : targetPos;
						event.preventDefault();
						view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, targetPos)).scrollIntoView());
						return true;
					},
					handleTextInput(view, from, to, text) {
						// 引用 token（#q<hex>）前后有词边界约束：紧贴引用 chip 输入字母/数字/符号会破坏 token，
						// 导致发送时无法展开或草稿重解析成原始 #q... 文本。自动保留一个空格分隔，不干扰中文与普通空格输入。
						if (from !== to || !text || view.composing) return false;
						const { state } = view;
						const $pos = state.doc.resolve(from);
						const before = $pos.nodeBefore;
						if (before?.type.name === "mentionChip" && before.attrs.kind === "quote" && /^[0-9a-zA-Z]/.test(text)) {
							const after = $pos.nodeAfter;
							if (after?.isText && after.text?.startsWith(" ")) {
								const insertAt = from + 1;
								const tr = state.tr.insertText(text, insertAt, insertAt);
								tr.setSelection(TextSelection.create(tr.doc, insertAt + text.length));
								view.dispatch(tr.scrollIntoView());
								return true;
							}
							const tr = state.tr.insertText(` ${text}`, from, to);
							tr.setSelection(TextSelection.create(tr.doc, from + 1 + text.length));
							view.dispatch(tr.scrollIntoView());
							return true;
						}
						const after = $pos.nodeAfter;
						if (after?.type.name === "mentionChip" && after.attrs.kind === "quote" && /[\w.#]$/.test(text)) {
							const tr = state.tr.insertText(`${text} `, from, to);
							// 光标留在新字与空格之间，连续打字自然拼成完整单词
							tr.setSelection(TextSelection.create(tr.doc, from + text.length));
							view.dispatch(tr.scrollIntoView());
							return true;
						}
						return false;
					},
				},
			}),
		];
	},
});
