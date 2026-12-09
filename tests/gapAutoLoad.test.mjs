import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { shouldAutoLoadGap, gapScrollCompensation, compensateAfterAppend } = loadTsCommonJs("src/renderer/src/hooks/session/timeline/useGapAutoLoad.ts");

/**
 * 断层占位该不该自动补页。
 *
 * 为什么单独测这个：向下补页的判据是「离底部不足一屏」，缺口在页面中间时
 * 离底部好几屏，那条永远不成立。这条判据是缺口唯一的自动加载入口，
 * 写错了就退化成「必须自己点按钮」，而这个退化在界面上看不出红。
 */
const viewport = { top: 100, bottom: 900 };

test("缺口在视口里就补页", () => {
	assert.equal(shouldAutoLoadGap({ gapRect: { top: 400, bottom: 440 }, viewportRect: viewport, hasNewer: true, loading: false, alreadyFired: false }), true);
});

test("缺口在视口下方很远时不补", () => {
	assert.equal(shouldAutoLoadGap({ gapRect: { top: 3000, bottom: 3040 }, viewportRect: viewport, hasNewer: true, loading: false, alreadyFired: false }), false);
});

test("提前一屏预取：给 rootMargin 时，视口下方一屏内也算", () => {
	// 默认提前量是 240px：缺口底边在 950 时已进预取区，触发。
	assert.equal(shouldAutoLoadGap({ gapRect: { top: 950, bottom: 990 }, viewportRect: viewport, hasNewer: true, loading: false, alreadyFired: false }), true);
	// 把提前量归零：缺口整段在视口下方，不该触发。
	assert.equal(shouldAutoLoadGap({ gapRect: { top: 950, bottom: 990 }, viewportRect: viewport, hasNewer: true, loading: false, alreadyFired: false, rootMarginPx: 0 }), false);
});

test("三个闸各自都能挡住", () => {
	const base = { gapRect: { top: 400, bottom: 440 }, viewportRect: viewport, hasNewer: true, loading: false, alreadyFired: false };
	// 没有下页
	assert.equal(shouldAutoLoadGap({ ...base, hasNewer: false }), false);
	// 正在加载
	assert.equal(shouldAutoLoadGap({ ...base, loading: true }), false);
	// 这个缺口已经补过一次（失败重试交给人）
	assert.equal(shouldAutoLoadGap({ ...base, alreadyFired: true }), false);
});

test("补页后把读者钉回原位：内容长多少，scrollTop 就加多少", () => {
	// 缺口在读者上方，新内容插在那里，读者正在看的那一行被撑下去。
	// 补偿量必须恰好等于长高的部分，多补会把读者往下推，少补就留在被推开的位置。
	assert.equal(gapScrollCompensation({ scrollHeightBefore: 2000, scrollHeightAfter: 2600, scrollTop: 500 }), 1100);
});

test("内容没长高时不补", () => {
	// 补页失败或返回空页：高度不变，动 scrollTop 就是无缘无故跳一下。
	assert.equal(gapScrollCompensation({ scrollHeightBefore: 2000, scrollHeightAfter: 2000, scrollTop: 500 }), null);
	assert.equal(gapScrollCompensation({ scrollHeightBefore: 2000, scrollHeightAfter: 1900, scrollTop: 500 }), null);
});

test("追加后补偿：浏览器没挪过就按高度差补回原位", () => {
	// 缺口在上方、内容长高 600px：读者正读的那一行被撑下去 600px，要补回来。
	assert.equal(
		compensateAfterAppend({
			scrollHeightBefore: 2000,
			scrollHeightAfter: 2600,
			scrollTopBefore: 500,
			scrollTopAfter: 500,
		}),
		1100,
	);
});

test("追加后补偿：浏览器已原生锚定就别补第二次", () => {
	// scrollTop 自己加了 600，说明插入点在下方或浏览器已锚定；再补就跳了。
	assert.equal(
		compensateAfterAppend({
			scrollHeightBefore: 2000,
			scrollHeightAfter: 2600,
			scrollTopBefore: 500,
			scrollTopAfter: 1100,
		}),
		null,
	);
});

test("追加后补偿：内容没长高就不动", () => {
	assert.equal(
		compensateAfterAppend({
			scrollHeightBefore: 2000,
			scrollHeightAfter: 2000,
			scrollTopBefore: 500,
			scrollTopAfter: 500,
		}),
		null,
	);
});
