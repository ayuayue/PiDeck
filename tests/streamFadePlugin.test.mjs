/**
 * 流式出字淡入插件（streamFadePlugin）行为测试。
 *
 * 验证在不拖慢 TPS / 不按字拆成百上千 span 的前提下：
 * - 中文（无空格 CJK）与英文增量都能按时间桶包成极少量 <span data-sd-animate>；
 * - 同一帧双渲染（StrictMode）幂等；
 * - 超过淡入时长后自动折叠回纯文本节点（0 span）；
 * - 多行列表里已显形的旧行退回纯文本，仅活跃行淡入增量；
 * - 切页回来（seedExisting=true）不重淡已有正文，只淡入后续新字；
 * - 跳过 pre/code/svg/math/annotation 与结构性空白节点；
 * - 超长无换行段落触发批量裁剪并用负 --sd-delay 无缝衔接；
 * - 多实例 plugin.name 唯一（避免 Streamdown ProcessorCache 碰撞）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createStreamFadeTracker, STREAM_FADE_BUCKET_MS, STREAM_FADE_DURATION_MS, STREAM_FADE_MAX_BOUNDARIES } = loadTsCommonJs("src/renderer/src/components/session/markdown/streamFadePlugin.ts");

function paragraph(text) {
	return {
		type: "root",
		children: [{ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: text }] }],
	};
}

function run(tracker, tree) {
	tracker.rehypePlugin()(tree);
	return tree;
}

test("中文与英文增量按时间桶生成少量 data-sd-animate span，同桶内合并、跨桶独立", () => {
	let now = 1000;
	const tracker = createStreamFadeTracker({ now: () => now });
	assert.ok(tracker.sync(true, "0:0", false));

	// 第 1 帧：你好
	const t1 = run(tracker, paragraph("你好"));
	assert.equal(t1.children[0].children.length, 1);
	assert.equal(t1.children[0].children[0].properties["data-sd-animate"], true);
	assert.equal(t1.children[0].children[0].children[0].value, "你好");

	// 12ms 后（< BUCKET_MS）：合并进同一个 span，不额外增 DOM 节点
	now += Math.floor(STREAM_FADE_BUCKET_MS / 2);
	const t2 = run(tracker, paragraph("你好，世界"));
	assert.equal(t2.children[0].children.length, 1);
	assert.equal(t2.children[0].children[0].children[0].value, "你好，世界");

	// 跨过时间桶后（>= BUCKET_MS）：新开第 2 个 span
	now += STREAM_FADE_BUCKET_MS;
	const t3 = run(tracker, paragraph("你好，世界 Hello"));
	assert.equal(t3.children[0].children.length, 2);
	assert.equal(t3.children[0].children[0].children[0].value, "你好，世界");
	assert.equal(t3.children[0].children[1].children[0].value, " Hello");
	assert.equal(t3.children[0].children[1].properties["data-sd-animate"], true);
});

test("StrictMode 双渲染（同文本重跑）幂等，不重复追加 span", () => {
	let now = 1000;
	const tracker = createStreamFadeTracker({ now: () => now });
	tracker.sync(true, "0:0", false);

	const first = run(tracker, paragraph("测试文本"));
	const second = run(tracker, paragraph("测试文本"));
	assert.equal(first.children[0].children.length, 1);
	assert.equal(second.children[0].children.length, 1);
	assert.equal(second.children[0].children[0].children[0].value, "测试文本");
});

test("淡入结束后整体退回纯文本节点（0 span），列表中已完成项不留 span", () => {
	let now = 1000;
	const tracker = createStreamFadeTracker({ now: () => now });
	tracker.sync(true, "0:0", false);

	const makeList = (item1, item2) => ({
		type: "root",
		children: [
			{
				type: "element",
				tagName: "ul",
				properties: {},
				children: [{ type: "text", value: "\n" }, { type: "element", tagName: "li", properties: {}, children: [{ type: "text", value: item1 }] }, { type: "text", value: "\n" }, ...(item2 ? [{ type: "element", tagName: "li", properties: {}, children: [{ type: "text", value: item2 }] }] : [])],
			},
		],
	});

	run(tracker, makeList("第一条完成", ""));

	// 超过淡入时长 + margin 后追加第二条：第一条应退回纯文本节点，仅第二条淡入；ul 下的 "\n" 绝不被包 span
	now += STREAM_FADE_DURATION_MS + 60;
	const list = run(tracker, makeList("第一条完成", "第二条新字"));
	const ulChildren = list.children[0].children;
	assert.equal(ulChildren[0].type, "text", "ul 内结构性空白不得被包裹 span");
	assert.equal(ulChildren[1].children.length, 1);
	assert.equal(ulChildren[1].children[0].type, "text", "已显形完毕的旧列表项必须退回纯文本节点");
	assert.equal(ulChildren[3].children.length, 1);
	assert.equal(ulChildren[3].children[0].type, "element");
	assert.equal(ulChildren[3].children[0].properties["data-sd-animate"], true);

	// 再次超过淡入时长且无新字：整棵树退回纯文本
	now += STREAM_FADE_DURATION_MS + 60;
	const settled = run(tracker, makeList("第一条完成", "第二条新字"));
	assert.equal(settled.children[0].children[3].children[0].type, "text");
});

test("切页恢复（seedExisting=true）不重淡已有正文，仅淡入后续新字", () => {
	let now = 2000;
	const tracker = createStreamFadeTracker({ now: () => now });
	tracker.sync(true, "0:0", true);

	// 首次渲染：已有较长文本保持纯文本节点，0 个动画 span
	const hydrated = run(tracker, paragraph("这是一段切换回来前就已经显示在屏幕上的内容"));
	assert.equal(hydrated.children[0].children.length, 1);
	assert.equal(hydrated.children[0].children[0].type, "text");

	// 后续追加新字：旧文本保持纯文本节点，仅新字包 data-sd-animate
	now += 30;
	const next = run(tracker, paragraph("这是一段切换回来前就已经显示在屏幕上的内容，新字"));
	assert.equal(next.children[0].children.length, 2);
	assert.equal(next.children[0].children[0].type, "text");
	assert.equal(next.children[0].children[0].value, "这是一段切换回来前就已经显示在屏幕上的内容");
	assert.equal(next.children[0].children[1].properties["data-sd-animate"], true);
	assert.equal(next.children[0].children[1].children[0].value, "，新字");
});

test("冻结边界前移（tailKey 变化）时清空旧状态，新块首字正常淡入", () => {
	let now = 3000;
	const tracker = createStreamFadeTracker({ now: () => now });
	tracker.sync(true, "0:0", true);
	run(tracker, paragraph("第一段已有内容跳过淡入，等待下一段"));

	// 第一段冻进 prefix，新块 tailKey 变为 0:40：新块内容应立刻淡入
	now += 40;
	tracker.sync(true, "0:40", true);
	const secondBlock = run(tracker, paragraph("第二段首字"));
	assert.equal(secondBlock.children[0].children.length, 1);
	assert.equal(secondBlock.children[0].children[0].properties["data-sd-animate"], true);
});

test("跳过 pre / code / svg / math / annotation，不破坏代码与公式节点", () => {
	let now = 4000;
	const tracker = createStreamFadeTracker({ now: () => now });
	tracker.sync(true, "0:0", false);

	const tree = {
		type: "root",
		children: [
			{ type: "element", tagName: "pre", properties: {}, children: [{ type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "const x = 1;" }] }] },
			{ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: "普通正文" }] },
			{ type: "element", tagName: "math", properties: {}, children: [{ type: "text", value: "E=mc^2" }] },
		],
	};
	run(tracker, tree);
	assert.equal(tree.children[0].children[0].children[0].type, "text", "pre/code 内不得插 span");
	assert.equal(tree.children[1].children[0].properties["data-sd-animate"], true, "正文正常淡入");
	assert.equal(tree.children[2].children[0].type, "text", "math 内不得插 span");
});

test("单段超长连续输出超过上限时批量折叠已显形前缀，活跃段带负 --sd-delay 衔接", () => {
	let now = 5000;
	const tracker = createStreamFadeTracker({ now: () => now });
	tracker.sync(true, "0:0", false);

	let text = "";
	for (let i = 0; i <= STREAM_FADE_MAX_BOUNDARIES + 5; i += 1) {
		now += STREAM_FADE_BUCKET_MS + 2;
		text += "字";
		run(tracker, paragraph(text));
	}

	const tree = run(tracker, paragraph(`${text}尾`));
	const children = tree.children[0].children;
	assert.ok(children.length < STREAM_FADE_MAX_BOUNDARIES / 2, `批量裁剪后节点数应收敛，实际 ${children.length}`);
	assert.equal(children[0].type, "text", "被折叠的已显形前缀应合并为单个纯文本节点");
	const animated = children.filter((node) => node.type === "element" && node.properties?.["data-sd-animate"] === true);
	assert.ok(animated.length > 0);
	assert.ok(
		animated.some((node) => String(node.properties.style).includes("--sd-delay:-")),
		"裁剪保留的活跃段应携带负 --sd-delay 无缝衔接当前透明度",
	);
});

test("不同 tracker 实例拥有唯一 plugin.name，防止 Streamdown ProcessorCache 碰撞", () => {
	const a = createStreamFadeTracker();
	const b = createStreamFadeTracker();
	assert.notEqual(a.rehypePlugin.name, b.rehypePlugin.name);
	assert.match(a.rehypePlugin.name, /^rehypeStreamFade\$\d+$/);
	assert.equal(a.sync(false, "0:0", false), undefined);
});
