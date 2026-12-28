import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadAnnotationsModule() {
	return loadTsCommonJs("src/renderer/src/atoms/code-review-annotations-atoms.ts", {
		stubs: {
			"../components/session/composer/chips": {
				formatFilePathRef: (p) => `@${p.replace(/\\/g, "/")}`,
			},
		},
	});
}

test("code review annotation atoms normalize ranges, ignore empty comments, update, remove, and clear", () => {
	const mod = loadAnnotationsModule();
	const store = createStore();

	assert.equal(store.get(mod.codeReviewAnnotationsAtom).length, 0);
	assert.equal(store.set(mod.addCodeReviewAnnotationAtom, { filePath: "src/a.ts", startLine: 5, endLine: 5, comment: "   " }), null);
	assert.equal(store.get(mod.codeReviewAnnotationsAtom).length, 0);

	const first = store.set(mod.addCodeReviewAnnotationAtom, {
		filePath: "src/a.ts",
		startLine: 10,
		endLine: 4,
		side: "deletions",
		comment: "  avoid hardcoding  ",
	});
	assert.ok(first);
	assert.equal(first.startLine, 4);
	assert.equal(first.endLine, 10);
	assert.equal(first.comment, "avoid hardcoding");

	const second = store.set(mod.addCodeReviewAnnotationAtom, {
		filePath: "src/b.ts",
		startLine: 2,
		endLine: 2,
		comment: "extract helper",
	});
	assert.equal(store.get(mod.codeReviewAnnotationsAtom).length, 2);

	assert.equal(store.set(mod.updateCodeReviewAnnotationAtom, { id: first.id, comment: " " }), false);
	assert.equal(store.set(mod.updateCodeReviewAnnotationAtom, { id: first.id, comment: "use constant" }), true);
	assert.equal(store.get(mod.codeReviewAnnotationsAtom)[0].comment, "use constant");

	store.set(mod.clearCodeReviewAnnotationsAtom, "src/b.ts");
	assert.equal(store.get(mod.codeReviewAnnotationsAtom).length, 1);
	assert.equal(store.get(mod.codeReviewAnnotationsAtom)[0].id, first.id);

	store.set(mod.removeCodeReviewAnnotationAtom, first.id);
	assert.equal(store.get(mod.codeReviewAnnotationsAtom).length, 0);
	assert.ok(second);
});

test("formatCodeReviewAnnotationsPrompt formats single lines, ranges, deletion side, and returns empty for no items", () => {
	const { formatCodeReviewAnnotationsPrompt } = loadAnnotationsModule();
	const labels = { header: "请按以下行内批注处理代码：", deletedSide: "删除侧" };

	assert.equal(formatCodeReviewAnnotationsPrompt([], labels), "");
	const text = formatCodeReviewAnnotationsPrompt(
		[
			{ id: "1", filePath: "src/utils/retryPolicy.ts", startLine: 4, endLine: 10, side: "deletions", comment: "保留旧参数\n并补单测", createdAt: 1 },
			{ id: "2", filePath: "src\\app.ts", startLine: 8, endLine: 8, side: "additions", comment: "改成异步", createdAt: 2 },
		],
		labels,
	);
	assert.equal(text, ["请按以下行内批注处理代码：", "", "1. @src/utils/retryPolicy.ts:4-10 (删除侧)", "   保留旧参数", "   并补单测", "", "2. @src/app.ts:8", "   改成异步"].join("\n"));
});
