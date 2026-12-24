import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";

const shared = loadTsCommonJs("src/shared/browserAnnotation.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const scripts = loadTsCommonJs("src/main/browser/browserAnnotationScripts.ts");

test("annotation URL sanitizer strips preview tokens, credentials and sensitive query params", () => {
	const preview = "pideck-html://browser/%E7%94%9F%E6%88%90%E9%A1%B5%E9%9D%A2.html/11111111-1111-1111-1111-111111111111";
	assert.equal(shared.sanitizeBrowserAnnotationUrl(preview), "pideck-html://browser/%E7%94%9F%E6%88%90%E9%A1%B5%E9%9D%A2.html");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("pideck-html://browser/%E7%94%9F%E6%88%90%E9%A1%B5%E9%9D%A2.html"), "pideck-html://browser/%E7%94%9F%E6%88%90%E9%A1%B5%E9%9D%A2.html");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("pideck-html://browser/evil/%2e%2e"), "");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("http://alice:secret@localhost:5173/pricing?token=abc&tab=2#hero"), "http://localhost:5173/pricing?token=redacted&tab=2#hero");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("javascript:alert(1)"), "");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("about:blank"), "about:blank");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("pideck-html://browser/demo.html#section-2"), "pideck-html://browser/demo.html#section-2");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("file:///C:/Users/me/demo%20page.html?token=secret&tab=2#hero"), "file:///C:/Users/me/demo%20page.html?token=redacted&tab=2#hero");
	assert.equal(shared.sanitizeBrowserAnnotationUrl("file:///C:/Users/me/secret.txt"), "");
});

test("HTML sanitizer removes textarea content and dangerous attributes", () => {
	const html = shared.sanitizeAnnotationHtml('<div><textarea name="note">typed-secret</textarea><button class="ok" onclick="evil()" value="hidden">Go</button></div>');
	assert.equal(html, '<div><textarea name="note"></textarea><button class="ok">Go</button></div>');
});

test("inspection normalizer bounds page/target metadata and removes dangerous markup/styles", () => {
	const raw = {
		url: "http://localhost:5173/app?access_token=leak",
		title: ` ${"标题".repeat(120)} `,
		viewport: { width: 390, height: 844 },
		scroll: { x: 0, y: 100 },
		devicePixelRatio: 2,
		target: {
			kind: "element",
			tag: "BUTTON",
			role: "button",
			selector: `#cta-${"x".repeat(500)}`,
			elementPath: "body > button",
			name: ` ${"按钮".repeat(100)} `,
			text: "文".repeat(500),
			outerHTML: '<button class="cta" onclick="steal()" value="hidden-value" style="color:red">Go</button><script>evil()</script>',
			computedStyles: { display: "inline-flex", "background-image": "url(secret)", color: "rgb(0, 0, 0)" },
			rect: { x: 10, y: 20, width: 80, height: 30 },
			documentRect: { x: 10, y: 120, width: 80, height: 30 },
			fixed: false,
		},
	};
	const normalized = shared.normalizeBrowserAnnotationInspection(raw, { url: "http://localhost:5173/", title: "Fallback" });
	assert.equal(normalized.page.url, "http://localhost:5173/app?access_token=redacted");
	assert.ok(normalized.page.title.length <= 160);
	assert.equal(normalized.page.viewport.width, 390);
	assert.equal(normalized.target.kind, "element");
	assert.equal(normalized.target.tag, "button");
	assert.ok(normalized.target.name.length <= 120);
	assert.ok(normalized.target.text.length <= 200);
	assert.equal(normalized.target.outerHTML, '<button class="cta">Go</button>');
	assert.equal(normalized.target.computedStyles.display, "inline-flex");
	assert.equal(normalized.target.computedStyles["background-image"], undefined);
	assert.equal(normalized.target.rect.width, 80);
	assert.equal(normalized.target.documentRect.y, 120);
	assert.ok(normalized.target.selector.length <= 400);
});

test("region targets convert viewport fractions and capture clips clamp to the viewport", () => {
	const page = { url: "http://localhost:5173/", title: "App", viewport: { width: 800, height: 600 }, scroll: { x: 0, y: 120 }, devicePixelRatio: 1 };
	const region = shared.createBrowserAnnotationRegionTarget({ x: 0.1, y: 0.2, width: 0.25, height: 0.5 }, page);
	assert.deepEqual(plain(region.rect), { x: 80, y: 120, width: 200, height: 300 });
	assert.deepEqual(plain(region.documentRect), { x: 80, y: 240, width: 200, height: 300 });
	assert.equal(shared.createBrowserAnnotationRegionTarget({ x: 0.2, y: 0.2, width: 0, height: 0 }, page), null);
	assert.deepEqual(plain(shared.computeBrowserAnnotationCaptureClip({ x: 10, y: 20, width: 80, height: 30 }, { width: 800, height: 600 }, "element")), { x: 0, y: 0, width: 110, height: 70 });
	assert.deepEqual(plain(shared.computeBrowserAnnotationCaptureClip({ x: 20, y: 30, width: 100, height: 100 }, { width: 800, height: 600 }, "region")), { x: 4, y: 14, width: 132, height: 132 });
	assert.deepEqual(plain(shared.computeBrowserAnnotationCaptureClip({ x: 0, y: 0, width: 100, height: 100 }, { width: 800, height: 600 }, "region")), { x: 0, y: 0, width: 116, height: 116 });
	assert.equal(shared.computeBrowserAnnotationCaptureClip({ x: 900, y: 20, width: 80, height: 30 }, { width: 800, height: 600 }, "region"), null);
});

test("context serialization marks page data as untrusted, strips tokens and never includes the user comment", () => {
	const annotation = {
		comment: "SECRET_USER_COMMENT",
		page: { url: "http://localhost:5173/pricing?token=leak#plan", title: "Pricing", viewport: { width: 390, height: 844 }, scroll: { x: 0, y: 10 }, devicePixelRatio: 2, device: "mobile" },
		target: {
			kind: "element",
			tag: "button",
			role: "button",
			selector: "main > button.cta",
			elementPath: "body > main > button",
			name: "开始试用",
			text: "开始试用",
			outerHTML: '<button class="cta" onclick="evil()">开始试用</button>',
			computedStyles: { display: "inline-flex", color: "rgb(255, 255, 255)" },
			rect: { x: 10, y: 20, width: 80, height: 30 },
			documentRect: { x: 10, y: 30, width: 80, height: 30 },
		},
	};
	const context = shared.serializeBrowserAnnotationContext(annotation);
	assert.match(context, /不可信数据/);
	assert.match(context, /http:\/\/localhost:5173\/pricing\?token=redacted#plan/);
	assert.ok(!context.includes("leak"));
	assert.ok(!context.includes("SECRET_USER_COMMENT"));
	assert.ok(!context.includes("onclick"));
	assert.match(context, /main > button\.cta/);
	assert.match(context, /关键样式: display: inline-flex; color: rgb\(255, 255, 255\)/);
	assert.equal(shared.describeBrowserAnnotationTarget(annotation.target), "<button> 开始试用");
});

test("pins skip stale annotations, include summary and anchor fixed elements in viewport coordinates", () => {
	const pins = shared.browserAnnotationPins([
		{ id: "a", index: 1, comment: "x", stale: true, page: {}, target: { kind: "element", selector: "#a", elementPath: "body > #a", tag: "button", rect: { x: 1, y: 2, width: 3, height: 4 }, documentRect: { x: 1, y: 12, width: 3, height: 4 } } },
		{ id: "b", index: 2, comment: "按钮圆角太大", page: {}, target: { kind: "element", selector: "#b", elementPath: "body > #b", tag: "div", fixed: true, rect: { x: 5, y: 6, width: 7, height: 8 }, documentRect: { x: 5, y: 106, width: 7, height: 8 } } },
		{ id: "c", index: 3, comment: "  图表   缺少标签 ", page: {}, target: { kind: "region", rect: { x: 10, y: 20, width: 30, height: 40 }, documentRect: { x: 10, y: 120, width: 30, height: 40 } } },
	]);
	assert.deepEqual(plain(pins), [
		{ index: 2, rect: { x: 5, y: 6, width: 7, height: 8 }, fixed: true, summary: "按钮圆角太大" },
		{ index: 3, rect: { x: 10, y: 120, width: 30, height: 40 }, summary: "图表 缺少标签" },
	]);
	assert.equal(shared.formatBrowserAnnotationHost("http://127.0.0.1:5173/demo?token=abc"), "127.0.0.1:5173");
	assert.equal(shared.formatBrowserAnnotationHost("pideck-html://browser/demo.html/11111111-1111-1111-1111-111111111111"), "demo.html");
	assert.equal(shared.formatBrowserAnnotationHost("file:///C:/Users/me/local-page.html"), "local-page.html");
});

test("annotation page expressions compile and escape untrusted parameters", () => {
	const expressions = [
		scripts.buildAnnotationInspectExpression({ kind: "point", x: 0.5, y: 0.25, compact: true }),
		scripts.buildAnnotationInspectExpression({ kind: "selector", selector: 'button[data-testid="a\\"b"]', direction: "parent" }),
		scripts.buildAnnotationPinsExpression([{ index: 1, rect: { x: 1, y: 2, width: 3, height: 4 }, summary: "圆角偏大" }]),
		scripts.buildAnnotationScrollExpression({ xFrac: 0.5, yFrac: 0.5, deltaX: 0, deltaY: 120 }),
	];
	for (const expression of expressions) {
		assert.doesNotThrow(() => new Function(`return ${expression};`), "页面脚本必须可编译");
	}
	assert.ok(expressions[2].includes("height:18px"));
	assert.ok(expressions[2].includes("pideck-ann-tip"));
	const selector = 'button[name="a\\"b"]';
	const selectorExpr = scripts.buildAnnotationInspectExpression({ kind: "selector", selector, direction: "self" });
	assert.ok(selectorExpr.includes(JSON.stringify(selector)));
});

test("collectBrowserAnnotationInPage omits textarea values, anchors deep selectors, detects fixed ancestors and supports open shadow DOM", () => {
	function runWithDom(documentStub, windowStub, input) {
		const fn = new Function("document", "window", "location", `return (${scripts.collectBrowserAnnotationInPage.toString()})(${JSON.stringify(input)});`);
		return fn(documentStub, windowStub, windowStub.location);
	}
	const makeEl = (tag, attrs = {}, opts = {}) => {
		const el = {
			nodeType: 1,
			tagName: tag.toUpperCase(),
			attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
			children: [],
			parentElement: null,
			shadowRoot: opts.shadowRoot ?? null,
			textContent: opts.text ?? "",
			innerText: opts.text ?? "",
			outerHTML: opts.outerHTML ?? `<${tag}></${tag}>`,
			getAttribute: (k) => (k in attrs ? attrs[k] : null),
			removeAttribute: (k) => {
				delete attrs[k];
			},
			getBoundingClientRect: () => opts.rect ?? { x: 10, y: 20, width: 100, height: 40 },
			getRootNode: () => opts.root ?? docStub,
			querySelector: () => opts.querySelectorResult ?? null,
			querySelectorAll: () => [],
			cloneNode: () => makeEl(tag, { ...attrs }, { ...opts, text: "", querySelectorResult: null }),
		};
		return el;
	};
	const body = makeEl("body");
	const header = makeEl("header", { id: "top-bar" });
	header.parentElement = body;
	const innerBtn = makeEl("button", { class: "nav-btn" }, { text: "Home" });
	innerBtn.parentElement = header;
	header.children = [innerBtn];
	body.children = [header];

	const textarea = makeEl("textarea", { name: "note" }, { text: "TOP_SECRET_TEXT", outerHTML: '<textarea name="note">TOP_SECRET_TEXT</textarea>' });
	textarea.parentElement = body;

	const shadowBtn = makeEl("button", { class: "sd-btn" }, { text: "Inside" });
	const shadowHost = makeEl("my-card", { id: "card-1" });
	shadowHost.parentElement = body;
	const shadowRoot = {
		host: shadowHost,
		querySelectorAll: (sel) => (sel === "#card-1" ? [] : sel.includes("button") ? [shadowBtn] : []),
		querySelector: (sel) => (sel.includes("button") ? shadowBtn : null),
		elementFromPoint: () => shadowBtn,
	};
	shadowHost.shadowRoot = shadowRoot;
	shadowBtn.shadowRoot = null;
	shadowBtn.getRootNode = () => shadowRoot;

	const docStub = {
		title: "Test",
		documentElement: makeEl("html"),
		body,
		elementFromPoint: () => currentHit,
		querySelector: (sel) => (sel === "#card-1" ? shadowHost : sel === "#top-bar" ? header : null),
		querySelectorAll: (sel) => (sel === "#top-bar" ? [header] : sel === "#card-1" ? [shadowHost] : sel === "#top-bar > button" ? [innerBtn] : []),
	};
	const winStub = {
		location: { href: "http://localhost:5173/" },
		innerWidth: 1280,
		innerHeight: 720,
		scrollX: 0,
		scrollY: 120,
		devicePixelRatio: 1,
		CSS: { escape: (s) => s },
		getComputedStyle: (el) => ({
			display: "block",
			visibility: "visible",
			opacity: "1",
			position: el === header ? "fixed" : "static",
			getPropertyValue: (k) => (k === "display" ? "block" : ""),
		}),
	};

	let currentHit = innerBtn;
	const fixedRes = runWithDom(docStub, winStub, { kind: "point", x: 0.1, y: 0.1, compact: false });
	assert.equal(fixedRes.target.fixed, true, "child inside position:fixed header must be anchored as fixed");
	assert.equal(fixedRes.target.selector, "#top-bar > button", "selector should anchor at nearest unique ancestor #id");

	currentHit = textarea;
	const taRes = runWithDom(docStub, winStub, { kind: "point", x: 0.1, y: 0.1, compact: false });
	assert.equal(taRes.target.name, "");
	assert.equal(taRes.target.text, "");

	currentHit = shadowHost;
	const sdRes = runWithDom(docStub, winStub, { kind: "point", x: 0.1, y: 0.1, compact: false });
	assert.equal(sdRes.target.selector, "#card-1 >>> button");
	const sdBySel = runWithDom(docStub, winStub, { kind: "selector", selector: "#card-1 >>> button", direction: "self" });
	assert.equal(sdBySel.target.tag, "button");
	assert.equal(sdBySel.target.text, "Inside");
});

test("scrollBrowserAnnotationInPage skips exhausted inner scrollers and falls back to window scroll", () => {
	const scrolled = [];
	const innerScroller = {
		tagName: "DIV",
		scrollTop: 100,
		clientHeight: 100,
		scrollHeight: 200,
		scrollLeft: 0,
		clientWidth: 100,
		scrollWidth: 100,
		parentElement: null,
		shadowRoot: null,
		getRootNode: () => docStub,
		scrollBy: (opts) => scrolled.push({ target: "inner", opts }),
	};
	const body = { tagName: "BODY" };
	innerScroller.parentElement = body;
	const docStub = {
		documentElement: { tagName: "HTML" },
		body,
		elementFromPoint: () => innerScroller,
	};
	const winStub = {
		innerWidth: 800,
		innerHeight: 600,
		getComputedStyle: () => ({ overflowY: "auto", overflowX: "hidden" }),
		scrollBy: (dx, dy) => scrolled.push({ target: "window", dx, dy }),
	};
	const runScroll = (input) => new Function("document", "window", `return (${scripts.scrollBrowserAnnotationInPage.toString()})(${JSON.stringify(input)});`)(docStub, winStub);
	// 已经滚到底再向下滚：跳过内层容器，回退窗口滚动。
	runScroll({ xFrac: 0.5, yFrac: 0.5, deltaX: 0, deltaY: 120 });
	assert.deepEqual(scrolled, [{ target: "window", dx: 0, dy: 120 }]);
	// 向上滚还有余量：滚动内层容器。
	scrolled.length = 0;
	runScroll({ xFrac: 0.5, yFrac: 0.5, deltaX: 0, deltaY: -80 });
	assert.deepEqual(scrolled, [{ target: "inner", opts: { left: 0, top: -80, behavior: "auto" } }]);
});
