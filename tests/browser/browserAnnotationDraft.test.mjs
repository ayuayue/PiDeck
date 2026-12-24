import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";

const { planBrowserAnnotationConversation } = loadTsCommonJs("src/renderer/src/utils/browserAnnotationDraft.ts");
const { expandQuoteTokens } = loadTsCommonJs("src/renderer/src/components/session/composer/quoteChip.ts");

const PAGE = { url: "http://localhost:5173/pricing?token=secret", title: "Pricing", viewport: { width: 800, height: 600 }, scroll: { x: 0, y: 0 }, devicePixelRatio: 1, device: "pc" };
const TARGET = {
	kind: "element",
	tag: "button",
	role: "button",
	selector: "main > button.cta",
	elementPath: "body > main > button",
	name: "开始试用",
	text: "开始试用",
	outerHTML: '<button class="cta">开始试用</button>',
	rect: { x: 10, y: 20, width: 80, height: 30 },
	documentRect: { x: 10, y: 20, width: 80, height: 30 },
};

function makeAnnotation(overrides = {}) {
	return { id: "a1", index: 1, comment: "按钮文字被截断了", page: PAGE, target: TARGET, ...overrides };
}

test("plans a batch: preserves existing draft/quotes, adds numbered comment lines and expandable context", () => {
	let seq = 0;
	const existingDraft = "原来的草稿 #qdeadbeef";
	const existingQuotes = { qdeadbeef: { id: "qdeadbeef", text: "旧引用", messageId: "m1", createdAt: 1 } };
	const plan = planBrowserAnnotationConversation({
		annotations: [
			makeAnnotation({ id: "a1", index: 1, comment: "按钮文字被截断了" }),
			makeAnnotation({ id: "a2", index: 2, comment: "第二个问题", target: { kind: "region", rect: { x: 40, y: 100, width: 200, height: 80 }, documentRect: { x: 40, y: 100, width: 200, height: 80 } } }),
			makeAnnotation({ id: "a3", index: 3, comment: "已失效", stale: true }),
		],
		existingDraft,
		existingQuotes,
		existingImages: [],
		labelFor: (annotation) => (annotation.target.kind === "region" ? "网页批注 · 区域" : "网页批注 · 按钮"),
		createId: () => `q${(++seq).toString(16).padStart(8, "0")}`,
		now: () => 1000,
	});
	assert.ok(plan);
	assert.equal(plan.count, 2);
	assert.ok(plan.draft.startsWith("原来的草稿 #qdeadbeef\n\n"));
	assert.ok(plan.draft.includes("1. 按钮文字被截断了"));
	assert.ok(plan.draft.includes("2. 第二个问题"));
	assert.ok(!plan.draft.includes("已失效"));
	assert.equal(Object.keys(plan.quotes).length, 3);
	assert.equal(plan.quotes.qdeadbeef.text, "旧引用");
	assert.equal(plan.quotes.q00000001.label, "网页批注 · 按钮");
	const expanded = expandQuoteTokens(plan.draft, (id) => plan.quotes[id]);
	assert.ok(expanded);
	assert.equal(expanded.match(/<quoted_context /g)?.length, 3);
	assert.ok(expanded.includes("旧引用"));
	assert.ok(expanded.includes("不可信数据"));
	assert.ok(expanded.includes("token=redacted"));
	assert.ok(!expanded.includes("token=secret"));
	assert.ok(expanded.includes("1. 按钮文字被截断了"));
	assert.ok(expanded.includes("2. 第二个问题"));
});

test("appends selected screenshots within the composer attachment budget and reports skipped ones", () => {
	const screenshot = { data: "AAAA", mimeType: "image/jpeg", width: 10, height: 10, cssWidth: 10, cssHeight: 10 };
	const plan = planBrowserAnnotationConversation({
		annotations: [makeAnnotation({ id: "a1", index: 1, screenshot }), makeAnnotation({ id: "a2", index: 2, comment: "第二个", screenshot })],
		existingDraft: "",
		existingQuotes: {},
		existingImages: [],
		labelFor: () => "网页批注 · 按钮",
		createId: (() => {
			let seq = 0;
			return () => `q${(++seq).toString(16).padStart(8, "0")}`;
		})(),
		attachmentBudgetBytes: 5,
	});
	assert.ok(plan);
	assert.equal(plan.imagesToAdd.length, 1);
	assert.equal(plan.imagesToAdd[0].mimeType, "image/jpeg");
	assert.equal(plan.imagesToAdd[0].data, "AAAA");
	assert.equal(plan.skippedImages, 1);
});

test("returns null when no usable annotation remains", () => {
	assert.equal(planBrowserAnnotationConversation({ annotations: [makeAnnotation({ stale: true })], existingDraft: "", existingQuotes: {}, existingImages: [], labelFor: () => "x" }), null);
	assert.equal(planBrowserAnnotationConversation({ annotations: [makeAnnotation({ comment: "   " })], existingDraft: "", existingQuotes: {}, existingImages: [], labelFor: () => "x" }), null);
});
