import assert from "node:assert/strict";
import test from "node:test";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { remarkRecoverCjkBold } = loadTsCommonJs("src/renderer/src/utils/markdownRecoverCjkBold.ts");
const { stabilizeStreamingMarkdownTail } = loadTsCommonJs("src/renderer/src/components/session/markdown/streamingMarkdownTail.ts");
const { createStreamFadeTracker, STREAM_FADE_BUCKET_MS, STREAM_FORMAT_DURATION_MS } = loadTsCommonJs("src/renderer/src/components/session/markdown/streamFadePlugin.ts");

function parseWithGfm(markdown, withCjkBold) {
	const processor = unified().use(remarkParse).use(remarkGfm, { singleTilde: false });
	if (withCjkBold) processor.use(remarkRecoverCjkBold);
	const tree = processor.parse(markdown);
	return processor.runSync(tree, { value: markdown });
}

function collectStrongTexts(node, out = []) {
	if (!node || typeof node !== "object") return out;
	if (node.type === "strong") {
		const flatten = (n) => (typeof n.value === "string" ? n.value : Array.isArray(n.children) ? n.children.map(flatten).join("") : "");
		out.push(flatten(node));
		return out;
	}
	if (Array.isArray(node.children)) {
		for (const child of node.children) collectStrongTexts(child, out);
	}
	return out;
}

test("remarkRecoverCjkBold 恢复中文/全角标点紧邻场景下的双星号加粗，消除连续加粗错配", () => {
	const cases = [
		["这是**「引用」**后面的字", ["「引用」"]],
		["这是**文字（说明）**紧跟中文", ["文字（说明）"]],
		["**加粗：**后面", ["加粗："]],
		["这是**“弯引号”**后面的字", ["“弯引号”"]],
		["看**（括号）**和**测试（1）**吧", ["（括号）", "测试（1）"]],
		["这是**「一」**、**「二」**和**「三」**结束", ["「一」", "「二」", "「三」"]],
		["\\[1\\] **「前有转义」**后面", ["「前有转义」"]],
		["费用是 **100％**达成", ["100％"]],
	];

	for (const [markdown, expected] of cases) {
		const tree = parseWithGfm(markdown, true);
		assert.deepEqual(collectStrongTexts(tree), expected, `未能正确识别加粗：${markdown}`);
	}
});

test("remarkRecoverCjkBold 严守 GFM 边界：不放宽 ASCII 标点，不误伤转义/代码/内侧空白与下划线", () => {
	// 与纯 GFM 对照：ASCII 标点紧邻场景必须与标准 GFM 完全一致，绝不额外变粗
	const gfmParityCases = ["foo**bar.**baz", "x**$5**y", "a**-b**c", "foo**bar:**baz", 'foo**"bar"**baz', "foo**bar**baz", "这是\\*\\*不是加粗\\*\\*后面", "行内代码 `**不加粗**` 保持原样", "a ** b ** c 不是加粗", "变量 snake_case_name 与 foo_「bar」_baz", "未闭合 **加粗文本"];
	for (const markdown of gfmParityCases) {
		const gfmStrong = collectStrongTexts(parseWithGfm(markdown, false));
		const pluginStrong = collectStrongTexts(parseWithGfm(markdown, true));
		assert.deepEqual(pluginStrong, gfmStrong, `偏离标准 GFM 语义：${markdown}`);
	}
	// 明确确认三类典型 ASCII 标点反例保持不加粗
	for (const nonBold of ["foo**bar.**baz", "x**$5**y", "a**-b**c"]) {
		assert.deepEqual(collectStrongTexts(parseWithGfm(nonBold, true)), [], `不应偏离 GFM 加粗：${nonBold}`);
	}
});

test("stabilizeStreamingMarkdownTail 提前收敛未闭合格式，消除粗→斜→粗抽搐与长 URL 撑宽塌陷", () => {
	// 裸开符号保持原样，留给 streamFadePlugin 做淡态 pending
	assert.equal(stabilizeStreamingMarkdownTail("这是**"), "这是**");
	assert.equal(stabilizeStreamingMarkdownTail("这是`"), "这是`");
	assert.equal(stabilizeStreamingMarkdownTail("### "), "###", "空标题尾空格暂压掉，避免提前撑出空 h3 高度");

	// 未闭合粗体 + 闭合半个星号 + 英文词间空格
	assert.equal(stabilizeStreamingMarkdownTail("这是**重"), "这是**重**");
	assert.equal(stabilizeStreamingMarkdownTail("这是**重要结论*"), "这是**重要结论**");
	assert.equal(stabilizeStreamingMarkdownTail("This is **very "), "This is **very** ");

	// 未闭合行内代码（含外层粗体嵌套）
	assert.equal(stabilizeStreamingMarkdownTail("调用 `useSmooth"), "调用 `useSmooth`");
	assert.equal(stabilizeStreamingMarkdownTail("**粗体 `code"), "**粗体 `code`**");

	// 未闭合链接 URL 折叠为纯文案；闭合后完整保留
	assert.equal(stabilizeStreamingMarkdownTail("查看 [构建文档](https://example.com/a/b/c"), "查看 构建文档");
	assert.equal(stabilizeStreamingMarkdownTail("查看 [构建文档](https://example.com/a/b/c)"), "查看 [构建文档](https://example.com/a/b/c)");

	// 未闭合图片隐藏
	assert.equal(stabilizeStreamingMarkdownTail("见图 ![架构](https://example.com/a"), "见图 ");

	// 未闭合代码围栏内部绝不改写
	const openFence = "```ts\nconst x = **1;\nconst y = `raw";
	assert.equal(stabilizeStreamingMarkdownTail(openFence), openFence);
});

test("stabilizeStreamingMarkdownTail 正确处理嵌套强调、跨行未闭合行内代码、公式与 URL 边界", () => {
	// 1. 合法嵌套强调：*** 必须按剩余分隔符拆分消费栈顶，不得补出多余星号
	assert.equal(stabilizeStreamingMarkdownTail("**bold *italic***"), "**bold *italic***");
	assert.equal(stabilizeStreamingMarkdownTail("*italic **bold***"), "*italic **bold***");
	assert.equal(stabilizeStreamingMarkdownTail("这是**粗体*斜体***"), "这是**粗体*斜体***");
	assert.equal(stabilizeStreamingMarkdownTail("**a*b**"), "**a*b**");
	// 嵌套强调流式未完全闭合态：仅补齐真正缺失的星号
	assert.equal(stabilizeStreamingMarkdownTail("**bold *italic*"), "**bold *italic***");
	assert.equal(stabilizeStreamingMarkdownTail("**bold *italic**"), "**bold *italic***");
	assert.equal(stabilizeStreamingMarkdownTail("***both** still italic"), "***both** still italic*");
	assert.equal(stabilizeStreamingMarkdownTail("***both* still bold"), "***both* still bold**");

	// 2. 未闭合跨行行内代码：整体跳过，绝不改写其中的星号或链接
	assert.equal(stabilizeStreamingMarkdownTail("调用 `foo\nbar*baz"), "调用 `foo\nbar*baz");
	assert.equal(stabilizeStreamingMarkdownTail("调用 `foo\nbar[doc](https://example.com/a"), "调用 `foo\nbar[doc](https://example.com/a");

	// 3. 行内/块级公式与相邻公式边界：保护公式内 `*`，且 `$x$$y$` 不误判为未闭合 `$$`
	assert.equal(stabilizeStreamingMarkdownTail("$a*b$"), "$a*b$");
	assert.equal(stabilizeStreamingMarkdownTail("$$a*b$$"), "$$a*b$$");
	assert.equal(stabilizeStreamingMarkdownTail("$x$$y$"), "$x$$y$");
	assert.equal(stabilizeStreamingMarkdownTail("$$a*b"), "$$a*b$$");
	assert.equal(stabilizeStreamingMarkdownTail("$$\nx * y"), "$$\nx * y\n$$");

	// 4. 裸 URL、自动链接与 Markdown 链接目标中的 `*` 必须受保护，且不影响外层强调闭合
	assert.equal(stabilizeStreamingMarkdownTail("https://x/a*b/c"), "https://x/a*b/c");
	assert.equal(stabilizeStreamingMarkdownTail("<https://x/a*b/c>"), "<https://x/a*b/c>");
	assert.equal(stabilizeStreamingMarkdownTail("[docs](https://x/a*b/c)"), "[docs](https://x/a*b/c)");
	assert.equal(stabilizeStreamingMarkdownTail("**https://x/a*b/c**"), "**https://x/a*b/c**");
	assert.equal(stabilizeStreamingMarkdownTail("**https://x/a*b/c"), "**https://x/a*b/c**");
});

test("streamFadePlugin 流式收敛：裸开符号淡态占位 → 闭合时平滑淡出原符号且不重播旧字动画", () => {
	let now = 1000;
	const tracker = createStreamFadeTracker({ now: () => now });
	assert.ok(tracker.sync(true, "0:0", false));

	const run = (tree) => {
		tracker.rehypePlugin()(tree);
		return tree;
	};

	// 第 1 帧：普通正文
	const t1 = run({
		type: "root",
		children: [{ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: "这是" }] }],
	});
	assert.equal(t1.children[0].children[0].properties["data-sd-animate"], true);

	// 第 2 帧：末尾出现裸 `**` → 标为 pending 淡态且不改变正文字符计数
	now += STREAM_FADE_BUCKET_MS + 6;
	const t2 = run({
		type: "root",
		children: [{ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: "这是**" }] }],
	});
	assert.equal(t2.children[0].children.length, 2);
	assert.equal(t2.children[0].children[1].properties["data-md-pending-syntax"], true);
	assert.equal(t2.children[0].children[1].children[0].value, "**");

	// 第 3 帧：闭合为 <strong>重</strong> → strong 携带格式入场与 `**` 滑出淡出，旧字补负 --sd-delay 防闪回 opacity:0
	now += STREAM_FADE_BUCKET_MS + 6;
	const t3 = run({
		type: "root",
		children: [
			{
				type: "element",
				tagName: "p",
				properties: {},
				children: [
					{ type: "text", value: "这是" },
					{ type: "element", tagName: "strong", properties: {}, children: [{ type: "text", value: "重" }] },
				],
			},
		],
	});
	const strong = t3.children[0].children[1];
	assert.equal(strong.properties["data-md-format-in"], "inline");
	assert.equal(strong.properties["data-md-syntax-out"], "**");
	assert.match(String(t3.children[0].children[0].properties.style), /--sd-delay:-/, "格式结构变化时旧活跃片段应带负 delay 衔接当前透明度");

	// 超过格式动画窗口后，属性自动清理，不留冗余 DOM 属性
	now += STREAM_FORMAT_DURATION_MS + 100;
	const t4 = run({
		type: "root",
		children: [
			{
				type: "element",
				tagName: "p",
				properties: {},
				children: [
					{ type: "text", value: "这是" },
					{ type: "element", tagName: "strong", properties: {}, children: [{ type: "text", value: "重要" }] },
				],
			},
		],
	});
	assert.equal(t4.children[0].children[1].properties["data-md-syntax-out"], undefined);
});
