import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：落位锚点的选择必须区分「折叠隐藏」与「这一帧还没布局」。
 *
 * 事故（2026-12 用户原话「运行时跳转是乱的，上下文」）：
 * 旧实现只看 element.getClientRects().length > 0。流式中刚插入的行第一帧同样
 * 没有盒子，于是被判成「折叠隐藏」，落位退到 .turn-row 的顶部——用户点的是中间
 * 那条消息，看到的是这一轮的提问，读起来就是「上下文不对」。
 *
 * 反例（能红）：把 hiddenByCollapse=false 的分支也返回 "turn-row"（即旧行为）。
 */

const load = () => loadTsCommonJs("src/renderer/src/components/session/timeline/jumpTarget.ts");

// 两个布尔输入的完整枚举：布尔格上只有这 4 个元素，逐项判，不抽样。
const table = [
	{ hasBox: true, hiddenByCollapse: true, want: "element", why: "有几何就说明没被藏住" },
	{ hasBox: true, hiddenByCollapse: false, want: "element", why: "常规可见目标" },
	{ hasBox: false, hiddenByCollapse: true, want: "turn-row", why: "折叠隐藏：退到所属轮次行" },
	{ hasBox: false, hiddenByCollapse: false, want: "element", why: "布局未就绪：目标仍是它自己" },
];

for (const row of table) {
	test("chooseJumpScrollAnchor " + JSON.stringify({ hasBox: row.hasBox, hidden: row.hiddenByCollapse }) + " -> " + row.want + "（" + row.why + "）", () => {
		const { chooseJumpScrollAnchor } = load();
		assert.equal(chooseJumpScrollAnchor({ hasBox: row.hasBox, hiddenByCollapse: row.hiddenByCollapse }), row.want);
	});
}

test("折叠隐藏但已无盒子之外的判据：只有 hiddenByCollapse 与 hasBox 两个输入参与，签名不接受第三参", () => {
	const { chooseJumpScrollAnchor } = load();
	// 多余字段被忽略：调用点不该靠额外状态隐式改判。
	assert.equal(chooseJumpScrollAnchor({ hasBox: false, hiddenByCollapse: false, collapsed: true }), "element");
	assert.equal(chooseJumpScrollAnchor({ hasBox: false, hiddenByCollapse: true, collapsed: false }), "turn-row");
});
