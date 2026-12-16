// 仅移动光标。不要包装或重绘刚输入的文字，尤其是输入法合成中的文本节点。
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

const CARET_IDLE_BLINK_MS = 520;
export const smoothTypingKey = new PluginKey("composerSmoothTyping");

function motionAllowed(): boolean {
	if (typeof window === "undefined" || typeof document === "undefined") return false;
	if (document.documentElement?.dataset.motion === "reduced") return false;
	return !(typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}
class SmoothCaretView {
	private readonly caret: HTMLDivElement;
	private frame = 0;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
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
		dom.addEventListener("compositionend", this.schedule);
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
	}

	destroy(): void {
		const dom = this.view.dom;
		dom.removeEventListener("scroll", this.schedule);
		dom.removeEventListener("focus", this.schedule);
		dom.removeEventListener("blur", this.schedule);
		dom.removeEventListener("compositionstart", this.schedule);
		dom.removeEventListener("compositionend", this.schedule);
		window.removeEventListener("resize", this.schedule);
		window.removeEventListener("focus", this.schedule);
		window.removeEventListener("blur", this.schedule);
		this.resizeObserver?.disconnect();
		if (this.frame) cancelAnimationFrame(this.frame);
		if (this.idleTimer) clearTimeout(this.idleTimer);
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

export function createSmoothTypingPlugin(): Plugin {
	return new Plugin({
		key: smoothTypingKey,
		view: (view) => new SmoothCaretView(view),
	});
}

export const SmoothTyping = Extension.create({
	name: "composerSmoothTyping",
	addProseMirrorPlugins() {
		return [createSmoothTypingPlugin()];
	},
});
