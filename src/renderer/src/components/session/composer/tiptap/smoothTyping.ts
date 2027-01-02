import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

const GLYPH_DURATION_MS = 145;
const MAX_STAGGER_MS = 160;
const SETTLE_MS = 50;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const SMOOTH_TYPING_MAX_INSERT = 24;
/** 光标停止移动多久后恢复闪烁（ms）。 */
const CARET_IDLE_BLINK_MS = 520;
const INK_CLASS = "composer-ink-fresh";

/**
 * 输入框打字机动画（平滑光标 + 新字展开）总开关。
 *
 * 产品决策：Windows 上系统关掉动画时输入框光标/新字表现异常（用户反馈），先把这段动画
 * 在代码里整体关掉，也不在设置里开放开关——恢复只需把这里改回 true，
 * createComposerExtensions 会自动重新挂上 SmoothTyping 扩展，CSS 与测试都保留。
 */
export const COMPOSER_SMOOTH_TYPING_ENABLED = false;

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

/** 只拆文本字素，chip 等原子节点不包装饰。 */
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
			const text = node.text?.slice(start - pos, end - pos) ?? "";
			for (const { index, segment } of segmenter.segment(text)) out.push({ from: start + index, to: start + index + segment.length });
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
	const glyphs = textRangesWithin(doc, ranges);
	const stagger = Math.min(42, MAX_STAGGER_MS / Math.max(1, glyphs.length - 1));
	const start = performance.now();
	const added = glyphs.map(({ from, to }, index) => {
		const delay = Math.round(index * stagger);
		return Decoration.inline(from, to, { class: INK_CLASS }, { start, delay });
	});
	return added.length > 0 ? decos.add(doc, added) : decos;
}

/** 插件状态迁移：纯函数（除 motionAllowed / 时间戳），单测直接驱动。 */
export function applySmoothTyping(tr: Transaction, prev: InkState): InkState {
	const meta = tr.getMeta(smoothTypingKey) as InkMeta | undefined;
	let decos = prev.decos.map(tr.mapping, tr.doc);
	const composing = tr.getMeta("composition") !== undefined;
	let pending: SmoothTypingRange | null = null;
	if (prev.pending) {
		const from = tr.mapping.map(prev.pending.from, composing ? -1 : 1);
		const to = tr.mapping.map(prev.pending.to, composing ? 1 : -1);
		pending = to > from ? { from, to } : null;
	}
	if (meta?.type === "expire") {
		const stale = decos.find(undefined, undefined, (spec: { start: number; delay: number }) => spec.start + spec.delay + GLYPH_DURATION_MS <= meta.before);
		if (stale.length > 0) decos = decos.remove(stale);
	}
	const inserted = tr.docChanged ? collectInsertedRanges(tr) : [];
	if (composing) {
		// 合成中只记账，不碰 DOM 装饰：给合成中的文本节点包 span 会打断输入法。
		return { decos, pending: unionRange(pending, inserted) };
	}
	if (pending && (meta?.type === "commit" || tr.docChanged)) {
		if (motionAllowed()) decos = addInk(decos, tr.doc, [pending]);
		pending = null;
	}
	const uiEvent = tr.getMeta("uiEvent");
	if (inserted.length > 0 && uiEvent !== "paste" && uiEvent !== "drop" && !tr.getMeta("preventUpdate") && !isHistoryTransaction(tr) && motionAllowed()) decos = addInk(decos, tr.doc, inserted);
	return { decos, pending };
}

/**
 * 解析平滑光标坐标；在紧贴不可编辑原子节点（如末尾无空格的引用 chip）时，
 * Chromium 的 coordsAtPos 可能返回高度为 0 的退化矩形——借相邻节点盒模型恢复高度与位置，
 * 避免 SmoothCaret 画成 1px 不可见小点同时又把原生 caret 置透明。
 */
export function resolveSmoothCaretCoords(view: EditorView, pos: number, tracking: boolean): { left: number; top: number; bottom: number } | null {
	let coords: { left: number; top: number; bottom: number };
	const glyph = tracking ? view.domAtPos(pos, -1).node.parentElement : null;
	if (glyph?.classList.contains(INK_CLASS)) {
		const { top, bottom } = view.coordsAtPos(pos, -1);
		coords = { top, bottom, left: glyph.getBoundingClientRect().right };
	} else {
		coords = view.coordsAtPos(pos);
	}
	if (coords.bottom - coords.top >= 2) return coords;

	const $pos = view.state.doc.resolve(pos);
	const before = $pos.nodeBefore;
	if (before?.isInline && before.isAtom) {
		const el = view.nodeDOM(pos - before.nodeSize);
		if (el && typeof (el as HTMLElement).getBoundingClientRect === "function") {
			const rect = (el as HTMLElement).getBoundingClientRect();
			if (rect.height >= 2) {
				if (coords.top >= rect.bottom - 2 && coords.left < rect.left + 8) {
					const parsedLineHeight = typeof getComputedStyle === "function" ? Number.parseFloat(getComputedStyle(view.dom).lineHeight) : Number.NaN;
					const lineHeight = Number.isFinite(parsedLineHeight) && parsedLineHeight >= 2 ? parsedLineHeight : rect.height;
					return { left: coords.left, top: rect.bottom, bottom: rect.bottom + lineHeight };
				}
				return { left: Math.max(coords.left, rect.right + 1), top: rect.top, bottom: rect.bottom };
			}
		}
	}
	const after = $pos.nodeAfter;
	if (after?.isInline && after.isAtom) {
		const el = view.nodeDOM(pos);
		if (el && typeof (el as HTMLElement).getBoundingClientRect === "function") {
			const rect = (el as HTMLElement).getBoundingClientRect();
			if (rect.height >= 2) {
				return { left: Math.min(coords.left, rect.left), top: rect.top, bottom: rect.bottom };
			}
		}
	}
	return null;
}

class SmoothCaretView {
	private readonly caret: HTMLDivElement;
	private frame = 0;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private expireTimer: ReturnType<typeof setTimeout> | null = null;
	private deferredExpiry: AbortController | null = null;
	private trackingUntil = 0;
	private settledThrough = -1;
	private readonly animations = new WeakMap<HTMLElement, Animation>();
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
		dom.addEventListener("compositionstart", this.onCompositionStart);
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
		if (!view.composing) this.syncGlyphs();
	}

	private syncGlyphs(): void {
		const view = this.view;
		const glyphs = smoothTypingKey.getState(view.state)?.decos.find() ?? [];
		this.trackingUntil = 0;
		if (!glyphs.length) return;
		const animate = motionAllowed();
		for (const glyph of glyphs) {
			const { start, delay }: { start: number; delay: number } = glyph.spec;
			if (start <= this.settledThrough) continue;
			const startAt = start + delay;
			this.trackingUntil = Math.max(this.trackingUntil, startAt + GLYPH_DURATION_MS);
			const element = view.domAtPos(glyph.from, 1).node.parentElement;
			if (!element?.classList.contains(INK_CLASS)) continue;
			const previous = this.animations.get(element);
			if (previous?.startTime === startAt && animate) continue;
			previous?.cancel();
			if (!animate || startAt + GLYPH_DURATION_MS <= performance.now()) continue;
			const animation = element.animate(
				[
					{ width: "0px", textIndent: "-0.2em" },
					{ width: "max-content", textIndent: "0px" },
				],
				{ duration: GLYPH_DURATION_MS, easing: "cubic-bezier(0.22, 0.7, 0.26, 1)", fill: "backwards" },
			);
			animation.startTime = startAt;
			this.animations.set(element, animation);
		}
		this.scheduleExpire();
	}

	destroy(): void {
		const dom = this.view.dom;
		dom.removeEventListener("scroll", this.schedule);
		dom.removeEventListener("focus", this.schedule);
		dom.removeEventListener("blur", this.schedule);
		dom.removeEventListener("compositionstart", this.onCompositionStart);
		dom.removeEventListener("compositionend", this.onCompositionEnd);
		window.removeEventListener("resize", this.schedule);
		window.removeEventListener("focus", this.schedule);
		window.removeEventListener("blur", this.schedule);
		this.resizeObserver?.disconnect();
		this.deferredExpiry?.abort();
		if (this.frame) cancelAnimationFrame(this.frame);
		for (const timer of [this.idleTimer, this.expireTimer]) if (timer) clearTimeout(timer);
		delete dom.dataset.smoothCaret;
		this.caret.remove();
	}

	private readonly onCompositionStart = (): void => {
		this.hide();
		if (!this.trackingUntil) return;
		this.settledThrough = performance.now();
		this.trackingUntil = 0;
		for (const glyph of this.view.dom.querySelectorAll<HTMLElement>(`.${INK_CLASS}`)) this.animations.get(glyph)?.cancel();
	};

	private readonly onCompositionEnd = (): void => {
		queueMicrotask(() => {
			const view = this.view;
			if (view.isDestroyed || view.composing) return;
			if (smoothTypingKey.getState(view.state)?.pending) view.dispatch(view.state.tr.setMeta(smoothTypingKey, { type: "commit" } satisfies InkMeta).setMeta("addToHistory", false));
			else this.syncGlyphs();
			this.schedule();
		});
	};

	private readonly schedule = (): void => {
		if (this.frame) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			this.sync();
		});
	};

	private scheduleExpire(): void {
		this.deferredExpiry?.abort();
		this.deferredExpiry = null;
		if (this.expireTimer) return;
		const delay = Math.max(SETTLE_MS, this.trackingUntil + SETTLE_MS - performance.now());
		this.expireTimer = setTimeout(() => {
			this.expireTimer = null;
			const view = this.view;
			if (view.isDestroyed) return;
			// 合成中摘装饰会重绘相邻文本节点，推迟到合成结束。
			if (view.composing) return;
			// 方向键和拖选先改 DOM，selectionchange 稍后才把新选区写进 ProseMirror。
			// 此时派发一次纯装饰事务也会用旧 state 重建选区。让原生选区先被消费，
			// 不手动设置光标，也不靠持续轮询猜测输入何时结束。
			const doc = view.dom.ownerDocument;
			const selection = doc.getSelection();
			if (view.hasFocus() && selection?.anchorNode && selection.focusNode && view.dom.contains(selection.anchorNode) && view.dom.contains(selection.focusNode)) {
				const { anchor, head } = view.state.selection;
				if (view.posAtDOM(selection.anchorNode, selection.anchorOffset) !== anchor || view.posAtDOM(selection.focusNode, selection.focusOffset) !== head) {
					this.deferredExpiry = new AbortController();
					const { signal } = this.deferredExpiry;
					const resume = () => this.scheduleExpire();
					doc.addEventListener("selectionchange", resume, { signal });
					view.dom.addEventListener("blur", resume, { signal });
					return;
				}
			}
			view.dispatch(
				view.state.tr
					.setMeta(smoothTypingKey, {
						type: "expire",
						before: performance.now() - SETTLE_MS,
					} satisfies InkMeta)
					.setMeta("addToHistory", false),
			);
		}, delay);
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
		const tracking = this.trackingUntil > 0 && this.trackingUntil + SETTLE_MS > performance.now();
		if (tracking) this.schedule();
		let coords: { left: number; top: number; bottom: number } | null;
		try {
			coords = resolveSmoothCaretCoords(view, selection.head, tracking);
		} catch {
			return this.hide();
		}
		if (!coords) return this.hide();
		const box = view.dom.getBoundingClientRect();
		if (coords.bottom <= box.top || coords.top >= box.bottom) return this.hide();
		const host = (this.caret.offsetParent as HTMLElement | null) ?? parent;
		const hostRect = host.getBoundingClientRect();
		const x = Math.round((coords.left - hostRect.left - host.clientLeft + host.scrollLeft) * 2) / 2;
		const y = Math.round((coords.top - hostRect.top - host.clientTop + host.scrollTop) * 2) / 2;
		const height = Math.max(1, coords.bottom - coords.top);
		const appearing = !this.visible;
		this.caret.style.transition = appearing || tracking ? "none" : "";
		this.caret.style.transform = `translate3d(${x}px, ${y}px, 0)`;
		this.caret.style.height = `${height}px`;
		if (appearing) {
			// 首次出现直接落位，不从上一次的位置滑过来。
			void this.caret.offsetWidth;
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
