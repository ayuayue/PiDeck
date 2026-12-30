import { parseAccelerator } from "../../../shared/shortcuts";
import { isEditorFindShortcut } from "./editorFindShortcut";
import { isEditableTarget } from "./fileSearchTrigger";

// 桥不依赖 @pierre/diffs：预览态也能响应查找，编辑器仍由 Suspense 按需加载。
const editors = new Map<HTMLElement, () => void>();
type FileView = { showSource: () => void; pending: boolean };
const files = new Map<HTMLElement, FileView>();

// 点击会话正文等不可聚焦区域后 activeElement 会退回 body。此时仍应尊重用户最后点击的栏。
let lastPointerTarget: Element | null = null;
function rememberPointerTarget(event: PointerEvent) {
	lastPointerTarget = event.target instanceof Element ? event.target : null;
}

/** 文件树、文件标签打开文件后焦点可能还在原处。其他面板有焦点时不跨栏抢键。 */
function ownsFind(root: HTMLElement, target: Element | null) {
	if (!root.isConnected || !root.checkVisibility() || isEditableTarget(target)) return false;
	if (target === document.body && lastPointerTarget?.isConnected) target = lastPointerTarget;
	return !target || target === document.body || root.contains(target) || !!target.closest('.files-panel, [data-close-scope="editor"][data-close-id]');
}

/** 只有活动文本标签登记；切标签、重读或卸载会一并丢弃尚未兑现的查找。 */
export function registerFileFind(root: HTMLElement, showSource: () => void) {
	files.set(root, { showSource, pending: false });
	lastPointerTarget = null;
	window.addEventListener("pointerdown", rememberPointerTarget, true);
	window.addEventListener("keydown", handleGlobalFindShortcut);
	return () => {
		files.delete(root);
		if (files.size) return;
		lastPointerTarget = null;
		window.removeEventListener("pointerdown", rememberPointerTarget, true);
		window.removeEventListener("keydown", handleGlobalFindShortcut);
	};
}

/** 懒加载完成后只由请求所在文件的编辑器接单，不依赖挂载先后或定时器。 */
export function registerEditorFind(dom: HTMLElement, open: () => void) {
	editors.set(dom, open);
	for (const [root, file] of files) {
		if (!file.pending || !root.contains(dom)) continue;
		file.pending = false;
		if (ownsFind(root, document.activeElement)) open();
	}
	return () => {
		editors.delete(dom);
	};
}

/** 主进程已吞掉 keydown 时，必须先识别编辑器（CodeMirror 与 @pierre/diffs shadowRoot 里的 contenteditable）。 */
export function requestEditorFind(): boolean {
	const target = document.activeElement;
	const inEditorHost = Boolean(target?.closest('.cm-content, .pierre-editor-host, .code-diff-view, diffs-container, [data-pierre-search-bar="true"]'));
	if (isEditableTarget(target) && !inEditorHost) return false;
	for (const [dom, open] of editors) {
		if (!dom.contains(target) || !dom.isConnected || !dom.checkVisibility()) continue;
		open();
		return true;
	}
	for (const [root, file] of files) {
		if (!ownsFind(root, target)) continue;
		for (const [dom, open] of editors) {
			if (!root.contains(dom) || !dom.checkVisibility()) continue;
			open();
			return true;
		}
		file.pending = true;
		file.showSource();
		return true;
	}
	return false;
}

/** openSearch 广播只有动作 id；改绑到其他键时保留原会话搜索语义。 */
export function shouldOpenSessionSearch(binding: string | undefined, platform: string): boolean {
	const key = parseAccelerator(binding ?? "CmdOrCtrl+F", platform);
	if (key && isEditorFindShortcut({ key: key.key, ctrlKey: key.ctrl, metaKey: key.meta, altKey: key.alt, shiftKey: key.shift }) && requestEditorFind()) return false;
	return !isEditableTarget(document.activeElement);
}

/** 全局搜索改键后 Ctrl/Cmd+F 直接到达页面；已经由 CM 或文件树处理的不重复打开。 */
function handleGlobalFindShortcut(event: KeyboardEvent) {
	if (isEditorFindShortcut(event) && requestEditorFind()) event.preventDefault();
}
