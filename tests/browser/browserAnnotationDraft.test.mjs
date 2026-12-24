import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";

const { planBrowserQuoteInsertion, planBrowserAnnotationSubmission } = loadTsCommonJs("src/renderer/src/utils/browserAnnotationDraft.ts");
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

test("planBrowserQuoteInsertion inserts quote token and preserves existing draft and referenced quotes", () => {
	const plan = planBrowserQuoteInsertion({
		target: TARGET,
		page: PAGE,
		existingDraft: "先看看这个 #qdeadbeef",
		existingQuotes: { qdeadbeef: { id: "qdeadbeef", text: "旧引用", messageId: "m1", createdAt: 1 } },
		label: '<button> "开始试用" · localhost:5173',
		createId: () => "q00000001",
		now: () => 2000,
	});
	assert.equal(plan.id, "q00000001");
	assert.equal(plan.draft, "先看看这个 #qdeadbeef #q00000001 ");
	assert.equal(Object.keys(plan.quotes).length, 2);
	assert.equal(plan.quotes.qdeadbeef.text, "旧引用");
	assert.equal(plan.quotes.q00000001.label, '<button> "开始试用" · localhost:5173');
	const expanded = expandQuoteTokens(plan.draft, (id) => plan.quotes[id]);
	assert.ok(expanded);
	assert.ok(expanded.includes("token=redacted"));
	assert.ok(!expanded.includes("token=secret"));
});

test("planBrowserAnnotationSubmission bundles comments with or without user message and redacts URLs", () => {
	const onlyAnns = planBrowserAnnotationSubmission({
		annotations: [
			makeAnnotation({ id: "a1", index: 1, comment: "按钮文字被截断了" }),
			makeAnnotation({ id: "a2", index: 2, comment: "第二个问题", target: { kind: "region", rect: { x: 40, y: 100, width: 200, height: 80 }, documentRect: { x: 40, y: 100, width: 200, height: 80 } } }),
			makeAnnotation({ id: "a3", index: 3, comment: "已失效", stale: true }),
		],
		message: "",
		existingImages: [],
		labelFor: (annotation) => (annotation.target.kind === "region" ? "网页批注 · 区域" : "网页批注 · 按钮"),
	});
	assert.ok(onlyAnns);
	assert.equal(onlyAnns.count, 2);
	assert.equal(onlyAnns.message.match(/<quoted_context /g)?.length, 2);
	assert.ok(onlyAnns.message.includes("1. 按钮文字被截断了"));
	assert.ok(onlyAnns.message.includes("2. 第二个问题"));
	assert.ok(!onlyAnns.message.includes("已失效"));
	assert.ok(onlyAnns.message.includes("不可信数据"));
	assert.ok(onlyAnns.message.includes("token=redacted"));
	assert.ok(!onlyAnns.message.includes("token=secret"));

	const withText = planBrowserAnnotationSubmission({
		annotations: [makeAnnotation()],
		message: "帮我一起修了",
		existingImages: [],
		labelFor: () => "网页批注 · 按钮",
	});
	assert.ok(withText);
	assert.ok(withText.message.startsWith("帮我一起修了\n\n<quoted_context "));
});

test("planBrowserAnnotationSubmission enforces attachment budget and returns null when empty", () => {
	const screenshot = { data: "AAAA", mimeType: "image/jpeg", width: 10, height: 10, cssWidth: 10, cssHeight: 10 };
	const plan = planBrowserAnnotationSubmission({
		annotations: [makeAnnotation({ id: "a1", index: 1, screenshot }), makeAnnotation({ id: "a2", index: 2, comment: "第二个", screenshot })],
		message: "",
		existingImages: [],
		labelFor: () => "网页批注 · 按钮",
		attachmentBudgetBytes: 5,
	});
	assert.ok(plan);
	assert.equal(plan.imagesToAdd.length, 1);
	assert.equal(plan.skippedImages, 1);
	assert.equal(planBrowserAnnotationSubmission({ annotations: [makeAnnotation({ stale: true })], message: "", existingImages: [], labelFor: () => "x" }), null);
	assert.equal(planBrowserAnnotationSubmission({ annotations: [makeAnnotation({ comment: "   " })], message: "", existingImages: [], labelFor: () => "x" }), null);
});
