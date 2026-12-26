/**
 * 内置浏览器批注的页面脚本：全部自包含（toString 后注入 guest），不引用模块作用域。
 * 页面内容一律当不可信数据：只读、定量、截断，绝不捕获 password/输入值/脚本内容。
 */
import type { BrowserAnnotationPin } from "../../shared/types/browserAnnotation";

export const BROWSER_ANNOTATION_WORLD_ID = 1002;

export function collectBrowserAnnotationInPage(input: { kind?: string; x?: number; y?: number; selector?: string; direction?: string; compact?: boolean; scrollIntoView?: boolean }): unknown {
	const doc = document;
	const win = window;
	const compact = input.compact === true;
	const truncate = (value: unknown, max: number): string => {
		const text = String(value ?? "")
			.replace(/\s+/g, " ")
			.trim();
		if (text.length <= max) return text;
		return text.slice(0, Math.max(0, max - 1)) + "…";
	};
	const page = () => ({
		url: location.href,
		title: doc.title,
		viewport: { width: win.innerWidth, height: win.innerHeight },
		scroll: { x: win.scrollX, y: win.scrollY },
		devicePixelRatio: win.devicePixelRatio,
	});
	const isVisible = (el: Element): boolean => {
		try {
			const style = win.getComputedStyle(el);
			if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0;
		} catch {
			return false;
		}
	};
	const firstVisibleChild = (el: Element): Element | null => {
		let node: Element | null = el;
		if (node === doc.documentElement) node = doc.body;
		if (!node) return null;
		const children = node.children || [];
		for (let i = 0; i < children.length; i += 1) {
			if (isVisible(children[i])) return children[i];
		}
		return null;
	};
	const resolveBySelector = (rawSelector: string): Element | null => {
		const segments = rawSelector.split(" >>> ");
		if (segments.length === 0 || segments.length > 8) return null;
		let root: ParentNode | null = doc;
		let found: Element | null = null;
		for (let i = 0; i < segments.length; i += 1) {
			const part = segments[i].trim();
			if (!part || !root) return null;
			try {
				found = root.querySelector(part);
			} catch {
				return null;
			}
			if (!found) return null;
			if (i < segments.length - 1) {
				root = found.shadowRoot;
			}
		}
		return found;
	};
	const getShadowHost = (node: Element): Element | null => {
		const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
		if (root && typeof (root as ShadowRoot).host === "object" && (root as ShadowRoot).host) {
			return (root as ShadowRoot).host;
		}
		return null;
	};
	const resolveElement = (): Element | null => {
		if (input.kind === "selector") {
			const selector = typeof input.selector === "string" ? input.selector : "";
			if (!selector || selector.length > 400) return null;
			let el = resolveBySelector(selector);
			if (!el) return null;
			if (input.direction === "parent") {
				const parent = el.parentElement ?? getShadowHost(el);
				if (parent && parent !== doc.documentElement) el = parent;
			} else if (input.direction === "child") {
				const shadowChild = el.shadowRoot ? firstVisibleChild(el.shadowRoot as unknown as Element) : null;
				const child = shadowChild ?? firstVisibleChild(el);
				if (child) el = child;
			} else if (input.scrollIntoView === true) {
				try {
					el.scrollIntoView({ block: "center", inline: "center" });
				} catch {
					// 滚动失败仍返回当前元素信息。
				}
			}
			return el;
		}
		const x = Number(input.x) * win.innerWidth;
		const y = Number(input.y) * win.innerHeight;
		let el: Element | null = doc.elementFromPoint(x, y);
		for (let hop = 0; el && hop < 8; hop += 1) {
			const shadow = el.shadowRoot;
			if (!shadow || typeof shadow.elementFromPoint !== "function") break;
			const inner = shadow.elementFromPoint(x, y);
			if (!inner || inner === el) break;
			el = inner;
		}
		return el;
	};
	const el = resolveElement();
	if (!el) return { ...page(), target: null };

	const escapeId = (value: string): string => {
		const cssApi = (win as unknown as { CSS?: { escape?: (raw: string) => string } }).CSS;
		if (cssApi && typeof cssApi.escape === "function") return cssApi.escape(value);
		return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => "\\" + ch);
	};
	const attrValue = (value: string): string => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	const isUniqueInRoot = (selector: string, node: Element, root: ParentNode): boolean => {
		try {
			const found = root.querySelectorAll(selector);
			return found.length === 1 && found[0] === node;
		} catch {
			return false;
		}
	};
	const stableAnchor = (node: Element, root: ParentNode): string | null => {
		const id = node.getAttribute("id");
		if (id && id.length <= 80 && !/^\d/.test(id)) {
			const candidate = "#" + escapeId(id);
			if (isUniqueInRoot(candidate, node, root)) return candidate;
		}
		const testId = node.getAttribute("data-testid");
		if (testId && testId.length <= 100) {
			const candidate = '[data-testid="' + attrValue(testId) + '"]';
			if (isUniqueInRoot(candidate, node, root)) return candidate;
		}
		return null;
	};
	const buildPathInRoot = (node: Element, root: ParentNode, anchorAncestors: boolean): string => {
		const parts: string[] = [];
		let current: Element | null = node;
		let depth = 0;
		while (current && current.nodeType === 1 && current !== doc.documentElement && depth < 20) {
			if (anchorAncestors && current !== node) {
				const anchor = stableAnchor(current, root);
				if (anchor) {
					parts.unshift(anchor);
					break;
				}
			}
			let part = current.tagName.toLowerCase();
			const parent: Element | null = current ? current.parentElement : null;
			if (parent) {
				let same = 0;
				let index = 0;
				const siblings = parent.children || [];
				for (let i = 0; i < siblings.length; i += 1) {
					if (siblings[i].tagName === current.tagName) {
						same += 1;
						if (siblings[i] === current) index = same;
					}
				}
				if (same > 1) part += ":nth-of-type(" + index + ")";
			}
			parts.unshift(part);
			if (parent === doc.body) {
				parts.unshift("body");
				break;
			}
			current = parent;
			depth += 1;
		}
		return truncate(parts.join(" > "), 400);
	};
	const buildPath = (node: Element): string => {
		const root: ParentNode = (typeof node.getRootNode === "function" ? node.getRootNode() : doc) as ParentNode;
		const local = buildPathInRoot(node, root, false);
		const host = getShadowHost(node);
		if (host) return truncate(buildPath(host) + " >>> " + local, 400);
		return local;
	};
	const makeLocalSelector = (node: Element, root: ParentNode): string => {
		const direct = stableAnchor(node, root);
		if (direct) return direct;
		const anchoredPath = buildPathInRoot(node, root, true);
		if (anchoredPath && isUniqueInRoot(anchoredPath, node, root)) return anchoredPath.slice(0, 400);
		const path = buildPathInRoot(node, root, false);
		if (path && isUniqueInRoot(path, node, root)) return path.slice(0, 400);
		return (anchoredPath || path || node.tagName.toLowerCase()).slice(0, 400);
	};
	const makeSelector = (node: Element, depth = 0): string => {
		const rootNode = typeof node.getRootNode === "function" ? node.getRootNode() : doc;
		const host = depth < 8 ? getShadowHost(node) : null;
		const root: ParentNode = host ? (rootNode as ParentNode) : doc;
		const local = makeLocalSelector(node, root);
		if (host) {
			const combined = makeSelector(host, depth + 1) + " >>> " + local;
			return combined.slice(0, 400);
		}
		return local;
	};
	const roleOf = (node: Element): string => {
		const explicit = node.getAttribute("role");
		if (explicit) return truncate(explicit, 40);
		const tag = node.tagName.toLowerCase();
		if (tag === "a") return "link";
		if (tag === "button" || tag === "summary") return "button";
		if (tag === "textarea") return "textbox";
		if (tag === "select") return "combobox";
		if (tag === "label") return "text";
		if (tag === "input") {
			const type = (node.getAttribute("type") || "text").toLowerCase();
			if (type === "checkbox") return "checkbox";
			if (type === "radio") return "radio";
			if (type === "submit" || type === "button" || type === "reset") return "button";
			if (type === "search") return "searchbox";
			return "textbox";
		}
		return tag;
	};
	const rawText = (node: Element): string => {
		const tag = node.tagName.toLowerCase();
		// 表单输入控件不读取正文/初始值（防泄漏密码或敏感 textarea 内容）。
		if (tag === "textarea" || tag === "input" || tag === "select") return "";
		try {
			const hasSensitiveDescendant = typeof node.querySelector === "function" && Boolean(node.querySelector("textarea,script,style,noscript,template"));
			if (hasSensitiveDescendant && typeof node.cloneNode === "function") {
				const clone = node.cloneNode(true) as Element;
				const drop = clone.querySelectorAll("textarea,script,style,noscript,template,[hidden],[aria-hidden='true']");
				for (let i = 0; i < drop.length; i += 1) drop[i].remove();
				return clone.textContent || "";
			}
			const tc = node.textContent || "";
			// 完整批注（点击锁定）总是取可见文本；hover 紧凑探测遇到超大容器才退 textContent，避免每帧强制整页布局。
			if (!compact || tc.length <= 4000) return (node as HTMLElement).innerText || tc;
			return tc;
		} catch {
			return "";
		}
	};
	const nameOf = (node: Element): string => {
		const ariaLabel = node.getAttribute("aria-label");
		if (ariaLabel && ariaLabel.trim()) return truncate(ariaLabel, 120);
		const labelledBy = node.getAttribute("aria-labelledby");
		if (labelledBy) {
			const firstId = labelledBy.split(/\s+/)[0];
			const labelNode = firstId ? doc.getElementById(firstId) : null;
			if (labelNode && labelNode.innerText) return truncate(labelNode.innerText, 120);
		}
		const tag = node.tagName.toLowerCase();
		if (tag === "input" || tag === "textarea" || tag === "select") {
			const labels = (node as HTMLInputElement).labels;
			if (labels && labels.length > 0 && labels[0].innerText) return truncate(labels[0].innerText, 120);
		}
		const placeholder = node.getAttribute("placeholder");
		if (placeholder && placeholder.trim()) return truncate(placeholder, 120);
		const title = node.getAttribute("title");
		if (title && title.trim()) return truncate(title, 120);
		const alt = node.getAttribute("alt");
		if (alt && alt.trim()) return truncate(alt, 120);
		return truncate(rawText(node), 120);
	};
	const sanitizeHtml = (node: Element): string => {
		if (compact) return "";
		try {
			const clone = node.cloneNode(true) as Element;
			const forbidden = clone.querySelectorAll("script,style,noscript,template,iframe,object,embed,textarea,[hidden],[aria-hidden='true']");
			for (let i = 0; i < forbidden.length; i += 1) forbidden[i].remove();
			const all: Element[] = [clone, ...Array.from(clone.querySelectorAll("*"))];
			// 内联隐藏的子树也不进入 HTML 片段（先判 style，后面会统一删 style 属性）。
			for (let i = 1; i < all.length; i += 1) {
				const inline = (all[i].getAttribute("style") || "").replace(/\s+/g, "").toLowerCase();
				if (inline.includes("display:none") || inline.includes("visibility:hidden")) all[i].remove();
			}
			if (clone.tagName.toLowerCase() === "textarea") clone.textContent = "";
			const dropAttrs = new Set(["value", "src", "srcset", "href", "action", "formaction", "style", "srcdoc", "poster", "data", "xlink:href"]);
			for (let i = 0; i < all.length; i += 1) {
				const attrs = Array.from(all[i].attributes || []);
				for (let j = 0; j < attrs.length; j += 1) {
					const attr = attrs[j];
					const name = attr.name.toLowerCase();
					if (name.startsWith("on") || dropAttrs.has(name) || /token|secret|password|passwd|auth|session|cookie|api[-_]?key|signature/.test(name)) {
						all[i].removeAttribute(attr.name);
					}
				}
			}
			return truncate(clone.outerHTML || "", 3000);
		} catch {
			return "";
		}
	};
	const styleWhitelist = [
		"display",
		"position",
		"width",
		"height",
		"box-sizing",
		"color",
		"background-color",
		"font-family",
		"font-size",
		"font-weight",
		"line-height",
		"text-align",
		"margin-top",
		"margin-right",
		"margin-bottom",
		"margin-left",
		"padding-top",
		"padding-right",
		"padding-bottom",
		"padding-left",
		"border-top-width",
		"border-right-width",
		"border-bottom-width",
		"border-left-width",
		"border-radius",
		"gap",
		"flex-direction",
		"justify-content",
		"align-items",
		"overflow",
	];
	const styles: Record<string, string> = {};
	if (!compact) {
		try {
			const computed = win.getComputedStyle(el);
			for (let i = 0; i < styleWhitelist.length; i += 1) {
				const key = styleWhitelist[i];
				const value = computed.getPropertyValue(key);
				if (value) styles[key] = truncate(value, 100);
			}
		} catch {
			// 样式读取失败不影响其他字段。
		}
	}
	const isFixedAnchored = (node: Element): boolean => {
		let current: Element | null = node;
		let hops = 0;
		while (current && current !== doc.documentElement && hops < 32) {
			try {
				const pos = win.getComputedStyle(current).position;
				if (pos === "fixed" || pos === "sticky") return true;
			} catch {
				// 忽略样式读取失败，继续向上检查。
			}
			current = current.parentElement ?? getShadowHost(current);
			hops += 1;
		}
		return false;
	};
	const rect = el.getBoundingClientRect();
	const fixed = isFixedAnchored(el);
	const target: Record<string, unknown> = {
		kind: "element",
		selector: makeSelector(el),
		elementPath: buildPath(el),
		tag: el.tagName.toLowerCase(),
		role: roleOf(el),
		name: nameOf(el),
		rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
		documentRect: { x: rect.x + win.scrollX, y: rect.y + win.scrollY, width: rect.width, height: rect.height },
		fixed,
	};
	if (!compact) {
		target.text = truncate(rawText(el), 200);
		target.cssClasses = truncate(el.getAttribute("class") || "", 200);
		const html = sanitizeHtml(el);
		if (html) target.outerHTML = html;
		if (Object.keys(styles).length > 0) target.computedStyles = styles;
	}
	return { ...page(), target };
}

/** 在当前文档内安装/替换批注编号层（closed shadow DOM，不拦截页面事件）。 */
export function renderBrowserAnnotationPinsInPage(rawPins: unknown): boolean {
	const pins = Array.isArray(rawPins) ? rawPins : [];
	const HOST_ID = "__pideck_annotation_overlay";
	const old = document.getElementById(HOST_ID);
	if (old) old.remove();
	if (pins.length === 0) return true;
	const doc = document;
	const host = doc.createElement("div");
	host.id = HOST_ID;
	host.style.setProperty("all", "initial", "important");
	host.style.setProperty("display", "block", "important");
	host.style.setProperty("position", "absolute", "important");
	host.style.setProperty("left", "0", "important");
	host.style.setProperty("top", "0", "important");
	host.style.setProperty("width", "0", "important");
	host.style.setProperty("height", "0", "important");
	host.style.setProperty("z-index", "2147483647", "important");
	host.style.setProperty("pointer-events", "none", "important");
	host.style.setProperty("visibility", "visible", "important");
	host.style.setProperty("opacity", "1", "important");
	const shadow = host.attachShadow({ mode: "closed" });
	const style = doc.createElement("style");
	style.textContent =
		".pideck-ann-pin{position:absolute;box-sizing:border-box;display:flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 4px;border-radius:999px;background:#18181b;color:#fff;font:600 10px/1 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;border:1.5px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.3);pointer-events:auto;cursor:pointer;white-space:nowrap;letter-spacing:0;transition:transform .12s ease;}.pideck-ann-pin:hover{transform:scale(1.12);z-index:2;}.pideck-ann-pin[data-fixed='1']{position:fixed;}.pideck-ann-tip{position:absolute;left:22px;top:50%;transform:translateY(-50%);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 7px;border-radius:6px;background:rgba(24,24,27,.92);color:#fff;font:500 11px/1.3 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.2);opacity:0;pointer-events:none;transition:opacity .12s ease;}.pideck-ann-pin:hover .pideck-ann-tip{opacity:1;}";
	shadow.appendChild(style);
	for (let i = 0; i < pins.length && i < 200; i += 1) {
		const pin = pins[i] || {};
		const index = Number(pin.index);
		const rect = pin.rect || {};
		if (!Number.isFinite(index) || index <= 0) continue;
		const x = Number(rect.x);
		const y = Number(rect.y);
		const width = Number(rect.width);
		const height = Number(rect.height);
		if (![x, y, width, height].every(Number.isFinite)) continue;
		const marker = doc.createElement("div");
		marker.className = "pideck-ann-pin";
		if (pin.fixed === true) marker.setAttribute("data-fixed", "1");
		marker.textContent = String(Math.round(index));
		if (typeof pin.summary === "string" && pin.summary.trim()) {
			const tip = doc.createElement("span");
			tip.className = "pideck-ann-tip";
			tip.textContent = pin.summary.trim();
			marker.appendChild(tip);
		}
		marker.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
		});
		marker.style.left = Math.max(2, x + width - 9) + "px";
		marker.style.top = Math.max(2, y - 9) + "px";
		shadow.appendChild(marker);
	}
	(doc.documentElement || doc.body).appendChild(host);
	return true;
}

/** CDP 不可用时的滚动降级：命中点所在可滚动祖先优先，否则滚文档。 */
export function scrollBrowserAnnotationInPage(input: { xFrac?: number; yFrac?: number; deltaX?: number; deltaY?: number }): boolean {
	const clamp = (value: unknown, min: number, max: number): number => {
		const n = Number(value);
		return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
	};
	const x = clamp(input.xFrac, 0, 1) * window.innerWidth;
	const y = clamp(input.yFrac, 0, 1) * window.innerHeight;
	const dx = clamp(input.deltaX, -1200, 1200);
	const dy = clamp(input.deltaY, -1200, 1200);
	let el: Element | null = document.elementFromPoint(x, y);
	for (let hop = 0; el && hop < 8; hop += 1) {
		const shadow = el.shadowRoot;
		if (!shadow || typeof shadow.elementFromPoint !== "function") break;
		const inner = shadow.elementFromPoint(x, y);
		if (!inner || inner === el) break;
		el = inner;
	}
	const nextAncestor = (node: Element): Element | null => {
		if (node.parentElement) return node.parentElement;
		const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
		if (root && typeof (root as ShadowRoot).host === "object" && (root as ShadowRoot).host) return (root as ShadowRoot).host;
		return null;
	};
	while (el && el !== document.documentElement && el !== document.body) {
		try {
			const style = window.getComputedStyle(el);
			const canScrollY = /(auto|scroll|overlay)/.test(style.overflowY) && ((dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) || (dy < 0 && el.scrollTop > 1));
			const canScrollX = /(auto|scroll|overlay)/.test(style.overflowX) && ((dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) || (dx < 0 && el.scrollLeft > 1));
			if (canScrollY || canScrollX) {
				el.scrollBy({ left: dx, top: dy, behavior: "auto" });
				return true;
			}
		} catch {
			// 继续向上找。
		}
		el = nextAncestor(el);
	}
	window.scrollBy(dx, dy);
	return true;
}

export function buildAnnotationInspectExpression(input: { kind?: string; x?: number; y?: number; selector?: string; direction?: string; compact?: boolean; scrollIntoView?: boolean }): string {
	return `(${collectBrowserAnnotationInPage.toString()})(${JSON.stringify(input)})`;
}

export function buildAnnotationPinsExpression(pins: readonly BrowserAnnotationPin[]): string {
	return `(${renderBrowserAnnotationPinsInPage.toString()})(${JSON.stringify(pins)})`;
}

export function buildAnnotationScrollExpression(input: { xFrac: number; yFrac: number; deltaX: number; deltaY: number }): string {
	return `(${scrollBrowserAnnotationInPage.toString()})(${JSON.stringify(input)})`;
}
