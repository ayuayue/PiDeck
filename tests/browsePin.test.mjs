import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

function compile(filePath) {
	const output = ts.transpileModule(readFileSync(filePath, "utf8"), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(output, { module, exports: module.exports, require: () => ({}) });
	return module.exports;
}

const pin = compile("src/renderer/src/hooks/timeline/browsePin.ts");

test("browse pin adds only the anchored row's viewport drift to scrollTop", () => {
	// 上方插入 600px 后，钉住的行从 80 被推到 680；scrollTop 应加 600，不是整页增高。
	assert.equal(pin.browsePinDrift(680, 80), 600);
	assert.equal(pin.browsePinScrollTop(40, 680, 80), 640);
	// 无漂移：不改 scrollTop
	assert.equal(pin.browsePinScrollTop(240, 80, 80), 240);
	// 行顶在视口上方（负偏移）同样按差补偿
	assert.equal(pin.browsePinScrollTop(100, -20, -80), 160);
});

test("browse pin does not compensate while following or when the row is gone", () => {
	assert.equal(
		pin.shouldCompensateBrowsePin({
			following: true,
			currentViewportTop: 680,
			expectedViewportTop: 80,
		}),
		false,
	);
	assert.equal(
		pin.shouldCompensateBrowsePin({
			following: false,
			currentViewportTop: null,
			expectedViewportTop: 80,
		}),
		false,
	);
	assert.equal(
		pin.shouldCompensateBrowsePin({
			following: false,
			currentViewportTop: 80.2,
			expectedViewportTop: 80,
		}),
		false,
	);
	assert.equal(
		pin.shouldCompensateBrowsePin({
			following: false,
			currentViewportTop: 680,
			expectedViewportTop: 80,
		}),
		true,
	);
});

test("user scroll updates the expected offset instead of gluing the old row", () => {
	const next = pin.followBrowsePinAfterUserScroll({ messageId: "run-4", expectedViewportTop: 80 }, -40);
	assert.equal(next.messageId, "run-4");
	assert.equal(next.expectedViewportTop, -40);
	const missing = pin.followBrowsePinAfterUserScroll({ messageId: "run-4", expectedViewportTop: 80 }, null);
	assert.equal(missing.expectedViewportTop, 80);
});

test("container height-delta is not the browse-pin contract", () => {
	const source = readFileSync("src/renderer/src/hooks/timeline/browsePin.ts", "utf8");
	assert.match(source, /browsePinScrollTop/);
	assert.match(source, /expectedViewportTop/);
	assert.doesNotMatch(source, /function browsePin[\s\S]*scrollHeight/);
});

test("上方插入内容把钉住的行推走时要补，不能当成过期钉", () => {
	// 实测场景：跳转到第 100 轮后，上方加载/换实测高度让容器 17997 → 20213，
	// 钉住的行被推走 4302px（远超声称的一屏半）。旧闸门只看漂移量就判过期，
	// 把期望偏移改写成 -4302，等于承认错位是对的，跳转位置再也拉不回来。
	assert.equal(pin.isStaleBrowsePin({ driftPx: -4302, heightGrew: true, viewportHeight: 422 }), false);
});

test("容器没长高却离得很远，才判过期钉（用户自己滚过）", () => {
	// 补页期间用户自己滚了一次：高度不变，漂移是用户造成的，放弃旧偏移。
	assert.equal(pin.isStaleBrowsePin({ driftPx: 2486, heightGrew: false, viewportHeight: 422 }), true);
	assert.equal(pin.isStaleBrowsePin({ driftPx: -2486, heightGrew: false, viewportHeight: 422 }), true);
});

test("小漂移永远不算过期钉", () => {
	assert.equal(pin.isStaleBrowsePin({ driftPx: 12, heightGrew: false, viewportHeight: 422 }), false);
	assert.equal(pin.isStaleBrowsePin({ driftPx: -300, heightGrew: false, viewportHeight: 422 }), false);
});

test("基准高度还没建立时（0）不采信「长高」，按漂移量走旧规则", () => {
	// 调用方用 pinFallbackHeightRef > 0 作为「基准有效」的前置条件：
	// 首帧 from=0 → to=18567 不是真的插入内容，不能据此认定必须补。
	const from = 0;
	assert.equal(from > 0, false);
	assert.equal(pin.isStaleBrowsePin({ driftPx: 3000, heightGrew: from > 0 && 18567 > from, viewportHeight: 422 }), true);
});
