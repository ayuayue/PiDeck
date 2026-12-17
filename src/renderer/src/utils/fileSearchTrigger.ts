/**
 * 文件面板「进入搜索」的按键判定（issue #215 补入口）。
 *
 * 背景：抽屉文件面板此前只有工具行上一个 6px 的放大镜图标作为搜索入口，面板本身既不响应
 * Ctrl/Cmd+F，也不能「直接敲字符开始搜索」；叠加 projectId 未接线导致按钮根本没渲染，
 * 用户完全找不到搜索。这里把「什么时候进入搜索」抽成与 React 无关的纯函数，便于单测兜住规则
 * （面板只负责转发事件）。
 */

import type { FindKeyLike as KeyLike } from "./editorFindShortcut";

// 文件树优先转交当前文件，两条路径必须认同一组按键（不含会话内查找）。
export { isEditorFindShortcut as isFileSearchShortcut, type FindKeyLike as KeyLike } from "./editorFindShortcut";

/**
 * 输入即搜索：无修饰键的单个可打印字符。
 * 空格排除（文件树里空格常用于翻页/展开，且几乎没人用空格开头搜文件名）；IME 组字中不劫持。
 */
export function isTypeToSearchKey(event: KeyLike): boolean {
	if (event.ctrlKey || event.metaKey || event.altKey) return false;
	if (event.isComposing) return false;
	return event.key.length === 1 && event.key !== " ";
}

/**
 * 事件目标是否为可编辑元素：输入框/文本域/下拉/contenteditable 内敲键不能被劫持成搜索。
 * 用鸭子类型而非 instanceof HTMLElement —— 该判定要能在没有 DOM 的 node 测试环境里直接跑。
 */
export function isEditableTarget(target: unknown): boolean {
	if (!target || typeof target !== "object") return false;
	const element = target as { tagName?: unknown; isContentEditable?: unknown };
	if (typeof element.tagName === "string") {
		const tag = element.tagName.toUpperCase();
		if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	}
	return element.isContentEditable === true;
}
