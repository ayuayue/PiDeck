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

test("上方插入把钉住的行推走 4302px 时要补，不能当成过期钉", () => {
	// 实测失败帧：期望偏移 0，行被推到 -4302（远超声称的一屏半）。行的文档坐标
	// 因为上方插入而移动了，scrollTop 没被用户碰过 —— 必须补。
	assert.equal(pin.isStaleBrowsePin({ driftPx: -4302, rowDocShiftPx: -4302, viewportHeight: 422 }), false);
});

test("行的文档坐标没动却离得很远，才是用户自己滚过（过期钉）", () => {
	// 补页期间用户自己滚：行的文档坐标不变，漂移全是 scrollTop 造成的，放弃旧偏移。
	assert.equal(pin.isStaleBrowsePin({ driftPx: 2486, rowDocShiftPx: 0, viewportHeight: 422 }), true);
	assert.equal(pin.isStaleBrowsePin({ driftPx: -2486, rowDocShiftPx: 3, viewportHeight: 422 }), true);
});

test("小漂移永远不算过期钉", () => {
	assert.equal(pin.isStaleBrowsePin({ driftPx: 12, rowDocShiftPx: 0, viewportHeight: 422 }), false);
	assert.equal(pin.isStaleBrowsePin({ driftPx: -300, rowDocShiftPx: 0, viewportHeight: 422 }), false);
});

test("没有上一帧可比时（首帧）一律按被动位移补，不判过期钉", () => {
	// 钉刚建立，不存在「用户已经滚过」的历史。这里若判过期，一次大的被动位移就会在
	// 首帧把期望偏移改错，之后再也修不回来（实测 -4302，视口停在 44 轮之后）。
	assert.equal(pin.isStaleBrowsePin({ driftPx: 3000, rowDocShiftPx: null, viewportHeight: 422 }), false);
	assert.equal(pin.isStaleBrowsePin({ driftPx: -4302, rowDocShiftPx: null, viewportHeight: 422 }), false);
});

test("容器总高不是判据：估值换实测会先增后减，文档坐标才是准的", () => {
	// 实测失败帧的基准高度 20251 比当前 20213 还大 38px。若用「长高了吗」判，
	// 这一帧会被判成「用户自己滚过」，4302px 的被动位移就漏掉了。
	const drift = -4302;
	const rowDocShift = -4302;
	assert.equal(pin.isStaleBrowsePin({ driftPx: drift, rowDocShiftPx: rowDocShift, viewportHeight: 422 }), false);
});
