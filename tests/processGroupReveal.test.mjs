import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const MODULE_PATH = "src/renderer/src/components/session/turn/processGroupReveal.ts";

function loadModule() {
	return createTsSandbox()(MODULE_PATH);
}

test("组底已在视口内（含呼吸间距）不滚动", () => {
	const { revealScrollTopForGroupBottom, PROCESS_GROUP_REVEAL_INSET_PX } = loadModule();
	// viewportBottom=500, inset=8 → 组底 <= 492 视为已露出。
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 480, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: 1000 }), null);
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 500 - PROCESS_GROUP_REVEAL_INSET_PX, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: 1000 }), null);
});

test("组底超出视口时只补溢出的最小滚动量，并保留呼吸间距", () => {
	const { revealScrollTopForGroupBottom } = loadModule();
	// 组底 600、视口底 500、inset 8 → 溢出 108；scrollTop 100 → 208，组底落在 492。
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 600, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: 1000 }), 208);
	// 自定义 inset 同样生效。
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 600, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: 1000, insetPx: 0 }), 200);
});

test("滚动目标被最大可滚位置夹住；无可滚余量或几何非法返回 null", () => {
	const { revealScrollTopForGroupBottom } = loadModule();
	// 溢出 300，但最多只能再滚 50 → 返回 maxScrollTop，不越界。
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 800, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: 150 }), 150);
	// 已在最大滚动位置（组底仍被裁切，例如虚拟器尚未重测）→ 不重复写入。
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 800, viewportBottomPx: 500, scrollTop: 150, maxScrollTop: 150 }), null);
	// 非法数值不驱动滚动。
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: Number.NaN, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: 1000 }), null);
	assert.equal(revealScrollTopForGroupBottom({ groupBottomPx: 600, viewportBottomPx: 500, scrollTop: 100, maxScrollTop: Number.POSITIVE_INFINITY }), null);
});
