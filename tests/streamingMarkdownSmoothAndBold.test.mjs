import assert from "node:assert/strict";
import test from "node:test";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { remarkRecoverCjkBold } = loadTsCommonJs("src/renderer/src/utils/markdownRecoverCjkBold.ts");
const { stabilizeStreamingMarkdownTail } = loadTsCommonJs("src/renderer/src/components/session/markdown/streamingMarkdownTail.ts");
const { createStreamFadeTracker, STREAM_FADE_BUCKET_MS, STREAM_FORMAT_DURATION_MS } = loadTsCommonJs("src/renderer/src/components/session/markdown/streamFadePlugin.ts");
const { getToolPhrase } = loadTsCommonJs("src/renderer/src/components/session/timeline/toolPhrase.ts");

function parseWithCjkBold(markdown) {
	const processor = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(remarkRecoverCjkBold);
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

test("remarkRecoverCjkBold 恢复中文/标点/行内代码紧邻场景下的双星号加粗", () => {
	const cases = [
		["这是**「引用」**后面的字", ["「引用」"]],
		["这是**文字（说明）**紧跟中文", ["文字（说明）"]],
		["**加粗：**后面", ["加粗："]],
		["这是**foo:**bar", ["foo:"]],
		['这是**"quoted"**text', ['"quoted"']],
		["这是**`code`**后面", ["code"]],
		["看**（括号）**和**测试（1）**吧", ["（括号）", "测试（1）"]],
		["这是**「一」**、**「二」**和**「三」**结束", ["「一」", "「二」", "「三」"]],
		["\\[1\\] **「前有转义」**后面", ["「前有转义」"]],
		["费用是 **100%**达成", ["100%"]],
	];

	for (const [markdown, expected] of cases) {
		const tree = parseWithCjkBold(markdown);
		assert.deepEqual(collectStrongTexts(tree), expected, `未能正确识别加粗：${markdown}`);
	}
});

test("remarkRecoverCjkBold 严守边界：不误伤转义星号、代码、内侧空白与下划线标识符", () => {
	const untouched = ["这是\\*\\*不是加粗\\*\\*后面", "行内代码 `**不加粗**` 保持原样", "a ** b ** c 不是加粗", "变量 snake_case_name 与 foo_「bar」_baz", "未闭合 **加粗文本"];
	for (const markdown of untouched) {
		const tree = parseWithCjkBold(markdown);
		assert.deepEqual(collectStrongTexts(tree), [], `不应误判为加粗：${markdown}`);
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

	// 未闭合行内代码
	assert.equal(stabilizeStreamingMarkdownTail("调用 `useSmooth"), "调用 `useSmooth`");

	// 未闭合链接 URL 折叠为纯文案；闭合后完整保留
	assert.equal(stabilizeStreamingMarkdownTail("查看 [构建文档](https://example.com/a/b/c"), "查看 构建文档");
	assert.equal(stabilizeStreamingMarkdownTail("查看 [构建文档](https://example.com/a/b/c)"), "查看 [构建文档](https://example.com/a/b/c)");

	// 未闭合图片隐藏
	assert.equal(stabilizeStreamingMarkdownTail("见图 ![架构](https://example.com/a"), "见图 ");

	// 未闭合代码围栏内部绝不改写
	const openFence = "```ts\nconst x = **1;\nconst y = `raw";
	assert.equal(stabilizeStreamingMarkdownTail(openFence), openFence);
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

test("ACP execute 与原版 Pi 对齐：优先标题、无标题回退完整原始指令（溢出截断交由行内 CSS truncate）", () => {
	// 1. 显式人类标题（toolSummary / description）：优先展示完整标题
	const fromSummary = getToolPhrase("run_command", { CommandLine: "npm run typecheck", toolSummary: "检查全部单元测试并验证样式是否包含全部新动画" }, "execute");
	assert.equal(fromSummary.verb, "执行");
	assert.equal(fromSummary.object, "检查全部单元测试并验证样式是否包含全部新动画");

	// 2. ACP update.title 本身就是人类标题：优先展示完整标题
	const fromHumanTitle = getToolPhrase("检查构建产物并验证全部动画样式是否已经写入产物", { command: "node scripts/verify.mjs" }, "execute");
	assert.equal(fromHumanTitle.verb, "执行");
	assert.equal(fromHumanTitle.object, "检查构建产物并验证全部动画样式是否已经写入产物");

	// 3. 无标题（通用占位名 / 反引号包命令行 / 标题等于原始命令）：完整返回原始指令，由 CSS truncate 按屏幕宽度截断
	const longCmd = "Select-String -Path src/renderer/src/styles/timeline.css -Pattern responding-indicator";
	const fromCmdLine = getToolPhrase("run_command", { CommandLine: longCmd }, "execute");
	assert.equal(fromCmdLine.verb, "执行");
	assert.equal(fromCmdLine.object, longCmd);

	const fromBacktickCmd = getToolPhrase("`git status --short --branch`", {}, "execute");
	assert.equal(fromBacktickCmd.verb, "执行");
	assert.equal(fromBacktickCmd.object, "git status --short --branch");

	const sameAsCommand = getToolPhrase("npm run typecheck", { command: "npm run typecheck" }, "execute");
	assert.equal(sameAsCommand.object, "npm run typecheck");

	const genericOnly = getToolPhrase("run_command", {}, "execute");
	assert.equal(genericOnly.verb, "执行");
	assert.equal(genericOnly.object, undefined);

	const opaqueId = getToolPhrase("call_a1b2c3d4e5", {}, "execute");
	assert.equal(opaqueId.object, undefined);
});
