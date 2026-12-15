/**
 * 输入框「打字机」手感：平滑光标 + 新字墨迹淡入。
 *
 * - 平滑光标：隐藏原生 caret（view.dom 上的 data-smooth-caret，不走 class——class 归
 *   editorProps.attributes 管，会被 updateAttrs 覆盖），在 EditorContent 容器里画一根绝对定位的
 *   光标，按 coordsAtPos 平移、CSS transition 滑过去；移动期间暂停闪烁。
 * - 墨迹淡入：普通键入插入的文本挂短命 inline decoration（CSS 动画），动画结束后统一摘掉。
 *
 * 输入法合成是红线（issue #455）：合成期间不加/不摘装饰、不接管光标（回退原生 caret），
 * 合成产出的文本在 compositionend 之后才补一次淡入。
 * 系统「减弱动态效果」或设置里的「减弱动效」（:root[data-motion="reduced"]）下整体停用。
 */

import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/** 新字淡入时长（ms），须与 CSS `composer-ink-in` 动画一致。 */
export const SMOOTH_TYPING_FADE_MS = 180;
/** 单笔事务插入超过这么多字符就不算「打字」（粘贴 / 整体替换草稿），不做淡入。 */
export const SMOOTH_TYPING_MAX_INSERT = 24;
/** 光标停止移动多久后恢复闪烁（ms）。 */
const CARET_IDLE_BLINK_MS = 520;
/** compositionend 后等 ProseMirror 收尾 flush 完再补淡入（ms）。 */
const COMPOSITION_COMMIT_DELAY_MS = 40;
const INK_CLASS = "composer-ink-fresh";

export type SmoothTypingRange = { from: number; to: number };
type InkMeta = { type: "expire"; before: number } | { type: "commit" };
type InkState = { decos: DecorationSet; pending: SmoothTypingRange | null };

export const smoothTypingKey = new PluginKey<InkState>("composerSmoothTyping");

function motionAllowed(): boolean {
	if (typeof window === "undefined" || typeof document === "undefined") return false;
	if (document.documentElement?.dataset.motion === "reduced") return false;
	return !(typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/** 事务里每一步新插入的区间，映射到事务结束后的文档坐标。 */
export function collectInsertedRanges(tr: Transaction): SmoothTypingRange[] {
	const ranges: SmoothTypingRange[] = [];
	tr.steps.forEach((step, index) => {
		const rest = tr.mapping.slice(index + 1);
		step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => {
			if (newEnd <= newStart) return;
			const from = rest.map(newStart, 1);
			const to = rest.map(newEnd, -1);
			if (to > from) ranges.push({ from, to });
		});
	});
	return ranges;
}

/** 只给文本节点挂淡入：chip 等原子节点自带样式，包一层 span 会破坏其 DOM。 */
export function textRangesWithin(doc: ProseMirrorNode, ranges: SmoothTypingRange[]): SmoothTypingRange[] {
	const out: SmoothTypingRange[] = [];
	for (const range of ranges) {
		const from = Math.max(0, range.from);
		const to = Math.min(doc.content.size, range.to);
		if (to <= from) continue;
		doc.nodesBetween(from, to, (node, pos) => {
			if (!node.isText) return true;
			const start = Math.max(from, pos);
			const end = Math.min(to, pos + node.nodeSize);
			if (end > start) out.push({ from: start, to: end });
			return false;
		});
	}
	return out;
}

function rangeSize(ranges: SmoothTypingRange[]): number {
	return ranges.reduce((sum, range) => sum + (range.to - range.from), 0);
}

function unionRange(a: SmoothTypingRange | null, ranges: SmoothTypingRange[]): SmoothTypingRange | null {
	let out = a;
	for (const range of ranges) out = out ? { from: Math.min(out.from, range.from), to: Math.max(out.to, range.to) } : { ...range };
	return out;
}

function addInk(decos: DecorationSet, doc: ProseMirrorNode, ranges: SmoothTypingRange[]): DecorationSet {
	if (ranges.length === 0 || rangeSize(ranges) > SMOOTH_TYPING_MAX_INSERT) return decos;
	const born = typeof performance !== "undefined" ? performance.now() : Date.now();
	const added = textRangesWithin(doc, ranges).map((range) => Decoration.inline(range.from, range.to, { class: INK_CLASS }, { born }));
	return added.length > 0 ? decos.add(doc, added) : decos;
}

/** 插件状态迁移：纯函数（除 motionAllowed / 时间戳），单测直接驱动。 */
export function applySmoothTyping(tr: Transaction, prev: InkState): InkState {
	const meta = tr.getMeta(smoothTypingKey) as InkMeta | undefined;
	let decos = prev.decos.map(tr.mapping, tr.doc);
	let pending: SmoothTypingRange | null = null;
	if (prev.pending) {
		const from = tr.mapping.map(prev.pending.from, -1);
		const to = tr.mapping.map(prev.pending.to, 1);
		pending = to > from ? { from, to } : null;
	}
	if (meta?.type === "expire") {
		const stale = decos.find(undefined, undefined, (spec: { born?: number }) => (spec.born ?? 0) <= meta.before);
		if (stale.length > 0) decos = decos.remove(stale);
	}
	const inserted = tr.docChanged ? collectInsertedRanges(tr) : [];
	if (tr.getMeta("composition")) {
		// 合成中只记账，不碰 DOM 装饰：给合成中的文本节点包 span 会打断输入法。
		return { decos, pending: unionRange(pending, inserted) };
	}
	if (pending && (meta?.type === "commit" || tr.docChanged)) {
		if (motionAllowed()) decos = addInk(decos, tr.doc, [pending]);
		pending = null;
	}
	const uiEvent = tr.getMeta("uiEvent");
	if (inserted.length > 0 && uiEvent !== "paste" && uiEvent !== "drop" && motionAllowed()) decos = addInk(decos, tr.doc, inserted);
	return { decos, pending };
}

class SmoothCaretView {
	private readonly caret: HTMLDivElement;
	private frame = 0;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private expireTimer: ReturnType<typeof setTimeout> | null = null;
	private commitTimer: ReturnType<typeof setTimeout> | null = null;
	private visible = false;
	private lastX = Number.NaN;
	private lastY = Number.NaN;
	private readonly resizeObserver: ResizeObserver | null;

	constructor(private view: EditorView) {
		this.caret = document.createElement("div");
		this.caret.className = "composer-smooth-caret";
		this.caret.setAttribute("aria-hidden", "true");
		this.caret.dataset.visible = "false";
		const dom = view.dom;
		dom.addEventListener("scroll", this.schedule, { passive: true });
		dom.addEventListener("focus", this.schedule);
		dom.addEventListener("blur", this.schedule);
		dom.addEventListener("compositionstart", this.schedule);
		dom.addEventListener("compositionend", this.onCompositionEnd);
		window.addEventListener("resize", this.schedule);
		window.addEventListener("focus", this.schedule);
		window.addEventListener("blur", this.schedule);
		this.resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(this.schedule) : null;
		this.resizeObserver?.observe(dom);
		this.schedule();
	}

	update(view: EditorView): void {
		this.view = view;
		this.schedule();
		this.scheduleExpire();
	}

	destroy(): void {
		const dom = this.view.dom;
		dom.removeEventListener("scroll", this.schedule);
		dom.removeEventListener("focus", this.schedule);
		dom.removeEventListener("blur", this.schedule);
		dom.removeEventListener("compositionstart", this.schedule);
		dom.removeEventListener("compositionend", this.onCompositionEnd);
		window.removeEventListener("resize", this.schedule);
		window.removeEventListener("focus", this.schedule);
		window.removeEventListener("blur", this.schedule);
		this.resizeObserver?.disconnect();
		if (this.frame) cancelAnimationFrame(this.frame);
		for (const timer of [this.idleTimer, this.expireTimer, this.commitTimer]) if (timer) clearTimeout(timer);
		delete dom.dataset.smoothCaret;
		this.caret.remove();
	}

	private readonly schedule = (): void => {
		if (this.frame) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			this.sync();
		});
	};

	private readonly onCompositionEnd = (): void => {
		this.schedule();
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.commitTimer = setTimeout(() => {
			this.commitTimer = null;
			const view = this.view;
			// 紧接着又开始合成：pending 留着，与下一段一起在其收尾时淡入。
			if (view.isDestroyed || view.composing || !smoothTypingKey.getState(view.state)?.pending) return;
			view.dispatch(view.state.tr.setMeta(smoothTypingKey, { type: "commit" } satisfies InkMeta).setMeta("addToHistory", false));
		}, COMPOSITION_COMMIT_DELAY_MS);
	};

	private scheduleExpire(): void {
		if (this.expireTimer) return;
		const state = smoothTypingKey.getState(this.view.state);
		if (!state || state.decos.find().length === 0) return;
		this.expireTimer = setTimeout(() => {
			this.expireTimer = null;
			const view = this.view;
			if (view.isDestroyed) return;
			// 合成中摘装饰会重绘相邻文本节点，推迟到合成结束。
			if (view.composing) return this.scheduleExpire();
			view.dispatch(
				view.state.tr
					.setMeta(smoothTypingKey, {
						type: "expire",
						before: performance.now() - SMOOTH_TYPING_FADE_MS,
					} satisfies InkMeta)
					.setMeta("addToHistory", false),
			);
		}, SMOOTH_TYPING_FADE_MS + 60);
	}

	private hide(): void {
		if (!this.visible) return;
		this.visible = false;
		this.caret.dataset.visible = "false";
		delete this.view.dom.dataset.smoothCaret;
	}

	private sync(): void {
		const view = this.view;
		if (view.isDestroyed) return;
		const parent = view.dom.parentElement;
		if (!parent) return this.hide();
		// EditorContent 挂载/卸载时会整体搬移 view.dom 的兄弟节点，这里每次对齐一次父节点。
		if (this.caret.parentElement !== parent) parent.appendChild(this.caret);
		const { selection } = view.state;
		const focused = view.hasFocus() && (typeof document.hasFocus !== "function" || document.hasFocus());
		if (!motionAllowed() || !view.editable || !focused || view.composing || !selection.empty) return this.hide();
		let coords: { left: number; top: number; bottom: number };
		try {
			coords = view.coordsAtPos(selection.head);
		} catch {
			return this.hide();
		}
		const box = view.dom.getBoundingClientRect();
		if (coords.bottom <= box.top || coords.top >= box.bottom) return this.hide();
		const host = (this.caret.offsetParent as HTMLElement | null) ?? parent;
		const hostRect = host.getBoundingClientRect();
		const x = Math.round((coords.left - hostRect.left - host.clientLeft + host.scrollLeft) * 2) / 2;
		const y = Math.round((coords.top - hostRect.top - host.clientTop + host.scrollTop) * 2) / 2;
		const height = Math.max(1, coords.bottom - coords.top);
		const appearing = !this.visible;
		if (appearing) this.caret.style.transition = "none";
		this.caret.style.transform = `translate3d(${x}px, ${y}px, 0)`;
		this.caret.style.height = `${height}px`;
		if (appearing) {
			// 首次出现直接落位，不从上一次的位置滑过来。
			void this.caret.offsetWidth;
			this.caret.style.transition = "";
			this.visible = true;
			this.caret.dataset.visible = "true";
			view.dom.dataset.smoothCaret = "on";
		}
		if (appearing || x !== this.lastX || y !== this.lastY) {
			this.lastX = x;
			this.lastY = y;
			this.caret.classList.add("is-moving");
			if (this.idleTimer) clearTimeout(this.idleTimer);
			this.idleTimer = setTimeout(() => {
				this.idleTimer = null;
				this.caret.classList.remove("is-moving");
			}, CARET_IDLE_BLINK_MS);
		}
	}
}

export function createSmoothTypingPlugin(): Plugin<InkState> {
	return new Plugin<InkState>({
		key: smoothTypingKey,
		state: {
			init: () => ({ decos: DecorationSet.empty, pending: null }),
			apply: (tr, prev) => applySmoothTyping(tr, prev),
		},
		props: {
			decorations: (state) => smoothTypingKey.getState(state)?.decos,
		},
		view: (view) => new SmoothCaretView(view),
	});
}

export const SmoothTyping = Extension.create({
	name: "composerSmoothTyping",
	addProseMirrorPlugins() {
		return [createSmoothTypingPlugin()];
	},
});
