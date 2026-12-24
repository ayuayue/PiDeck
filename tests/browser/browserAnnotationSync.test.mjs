import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";

const { revalidateBrowserAnnotationItems } = loadTsCommonJs("src/renderer/src/components/app/browserAnnotation/browserAnnotationSync.ts");
const { assignAnnotationIndices, normalizeAnnotationComment, saveAnnotationTab, getAnnotationTab, clearAnnotationTab, createAnnotationId } = loadTsCommonJs("src/renderer/src/components/app/browserAnnotation/browserAnnotationStorage.ts");

const PAGE = { url: "http://localhost:5173/a", title: "A", viewport: { width: 800, height: 600 }, scroll: { x: 0, y: 0 }, devicePixelRatio: 1, device: "pc" };
const TARGET = {
	kind: "element",
	tag: "button",
	selector: "#go",
	elementPath: "body > button",
	name: "Go",
	rect: { x: 10, y: 20, width: 80, height: 30 },
	documentRect: { x: 10, y: 20, width: 80, height: 30 },
};

function makeElementAnnotation(overrides = {}) {
	return { id: "a1", index: 1, comment: "x", page: PAGE, target: TARGET, ...overrides };
}

function okInspect(target, page = {}) {
	return { ok: true, page: { ...PAGE, ...page }, target };
}

test("revalidation refreshes matching targets and marks changed/missing elements stale, keeping regions intact", async () => {
	const region = { id: "r1", index: 2, comment: "area", page: PAGE, target: { kind: "region", rect: { x: 1, y: 2, width: 3, height: 4 }, documentRect: { x: 1, y: 2, width: 3, height: 4 } } };
	const moved = { ...TARGET, rect: { x: 15, y: 25, width: 80, height: 30 }, documentRect: { x: 15, y: 25, width: 80, height: 30 } };
	const results = await revalidateBrowserAnnotationItems(
		async (input) => {
			if (input.direction !== "self") throw new Error("unexpected direction");
			return okInspect(moved, { title: "A2" });
		},
		[makeElementAnnotation(), region],
	);
	assert.equal(results[0].stale, false);
	assert.equal(results[0].target.rect.x, 15);
	assert.equal(results[0].page.title, "A2");
	assert.equal(results[0].page.device, "pc");
	assert.equal(results[1], region);

	const changed = await revalidateBrowserAnnotationItems(async () => okInspect({ ...TARGET, tag: "a" }), [makeElementAnnotation()]);
	assert.equal(changed[0].stale, true);

	const renamed = await revalidateBrowserAnnotationItems(async () => okInspect({ ...TARGET, name: "完全不同" }), [makeElementAnnotation()]);
	assert.equal(renamed[0].stale, true);

	const missing = await revalidateBrowserAnnotationItems(async () => ({ ok: true, page: PAGE, target: null }), [makeElementAnnotation()]);
	assert.equal(missing[0].stale, true);

	const failed = await revalidateBrowserAnnotationItems(async () => ({ ok: false, code: "page_script_error", message: "loading" }), [makeElementAnnotation()]);
	assert.equal(failed[0].stale, undefined);
	assert.equal(failed[0].target, TARGET);

	// 切换设备模式（pc -> mobile）后：区域坐标标 stale，元素更新为当前设备。
	const deviceSwitched = await revalidateBrowserAnnotationItems(async () => okInspect(moved, { viewport: { width: 390, height: 844 } }), [makeElementAnnotation(), region], "mobile");
	assert.equal(deviceSwitched[0].stale, false);
	assert.equal(deviceSwitched[0].page.device, "mobile");
	assert.equal(deviceSwitched[1].stale, true);
});

test("overlay pick keys ignore external inputs, textareas, tray controls and menus", () => {
	const { shouldHandleAnnotationPickKey } = loadTsCommonJs("src/renderer/src/components/app/browserAnnotation/BrowserAnnotationOverlay.tsx");
	const { shouldHandleAnnotationEscape } = loadTsCommonJs("src/renderer/src/components/app/browserAnnotation/useBrowserAnnotationLifecycle.ts");
	const overlay = { contains: (node) => node === overlayChild };
	const overlayChild = { nodeType: 1, tagName: "DIV", closest: () => null };
	const externalInput = { nodeType: 1, tagName: "TEXTAREA", closest: (sel) => (sel.includes("textarea") ? externalInput : null) };
	const trayBtn = { nodeType: 1, tagName: "BUTTON", closest: (sel) => (sel.includes("data-browser-annotation-tray") ? trayBtn : null) };
	const bodyNode = { nodeType: 1, tagName: "BODY", closest: () => null };
	assert.equal(shouldHandleAnnotationPickKey(overlayChild, overlay), true);
	assert.equal(shouldHandleAnnotationPickKey(bodyNode, overlay), true);
	assert.equal(shouldHandleAnnotationPickKey(externalInput, overlay), false);
	assert.equal(shouldHandleAnnotationPickKey(trayBtn, overlay), false);

	const composerNode = { nodeType: 1, tagName: "DIV", closest: (sel) => (sel.includes(".composer") ? composerNode : null) };
	const panelNode = { nodeType: 1, tagName: "BUTTON", closest: (sel) => (sel.includes(".browser-panel") ? panelNode : null) };
	assert.equal(shouldHandleAnnotationEscape(composerNode), false);
	assert.equal(shouldHandleAnnotationEscape(panelNode), true);
	assert.equal(shouldHandleAnnotationEscape(bodyNode), true);
});

test("annotation storage keeps non-stale indices contiguous per tab and normalizes comments", () => {
	const items = assignAnnotationIndices([makeElementAnnotation({ id: "a", stale: true }), makeElementAnnotation({ id: "b" }), makeElementAnnotation({ id: "c" })]);
	assert.deepEqual(
		Array.from(items, (item) => [item.id, item.index]),
		[
			["a", 0],
			["b", 1],
			["c", 2],
		],
	);
	clearAnnotationTab("tab-a");
	saveAnnotationTab("tab-a", "http://localhost:5173/a", items);
	assert.equal(getAnnotationTab("tab-a")?.url, "http://localhost:5173/a");
	assert.equal(getAnnotationTab("tab-a")?.items.length, 3);
	clearAnnotationTab("tab-a");
	assert.equal(getAnnotationTab("tab-a"), undefined);
	assert.equal(getAnnotationTab("tab-other"), undefined);

	assert.equal(normalizeAnnotationComment("  line1\r\nline2  "), "line1\nline2");
	assert.equal(normalizeAnnotationComment("x".repeat(5000)).length, 4000);
	assert.match(createAnnotationId(), /^ann-/);
});
