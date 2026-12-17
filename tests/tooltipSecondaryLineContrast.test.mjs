import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * 回归：反色 Tooltip 上的次要文字不能用普通页面文字色。
 *
 * 根因是 token 用错了面：ui-shadcn/tooltip.tsx 的 TooltipContent 是**反色面**
 * （bg-foreground + text-background）——浅色主题下近黑底（--color-text-primary #202124）、
 * 暗色主题下近白底（#ecece7）。在反色面上写 `text-muted-foreground`
 * （= --color-text-secondary：#4a4a4a / #b8b8b2）等于拿「页面次要文字色」画反色面：
 *   - 浅色：#4a4a4a on #202124 ≈ 2.0:1
 *   - 暗色：#b8b8b2 on #ecece7 ≈ 1.6:1
 * 两者都远低于 WCAG AA 4.5:1。正确写法是从反色面前景 token 派生：`text-background/75`
 * （与首行 text-background 同族，只降低不透明度），两种主题下都保持可读。
 *
 * 例外：SurfaceComponents 的 ctx-detail-tooltip 用 `!bg-popover !text-popover-foreground`
 * 把面换成了普通面板，那里的 text-muted-foreground 属于面板语义，合法（见下方 surfaceOverridden）。
 */

const RENDERER_SRC = "src/renderer/src";

/** 递归收集渲染层源码文件（跳过 i18n 文案目录）。 */
function rendererSources(dir = RENDERER_SRC) {
	const files = [];
	for (const entry of readdirSync(dir)) {
		const full = path.join(dir, entry);
		if (statSync(full).isDirectory()) {
			if (full.includes("i18n")) continue;
			files.push(...rendererSources(full));
		} else if (/\.tsx?$/.test(full)) {
			files.push({ name: full.replace(/\\/g, "/"), source: readFileSync(full, "utf8") });
		}
	}
	return files;
}

/**
 * 抽出所有 TooltipContent 区块（含开标签，便于判断该块是否自行换掉了反色面）。
 * 非贪婪 + 允许任意空白，格式化变更不会让断言失效；`ChartTooltipContent` 这类
 * 更长的组件名不会被 `<TooltipContent\b` 命中。
 */
function tooltipBlocks(source) {
	return [...source.matchAll(/<TooltipContent\b[\s\S]*?<\/TooltipContent>/g)].map((match) => match[0]);
}

/**
 * 去掉块内 JSX 注释再断言：注释里可能为了说明问题而引用被禁 token 名（例如
 * `text-muted-foreground`），断言只应针对真正生效的 className。
 */
function stripJsxComments(block) {
	return block.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}

/** 反色面上会与底色同值/近似同值的「页面文字色」token。 */
const PAGE_TEXT_TOKENS = ["text-foreground", "text-muted-foreground", "text-text-secondary", "text-text-primary"];

test("Tooltip 反色面上不得使用页面文字色 token", () => {
	const offenders = [];
	for (const { name, source } of rendererSources()) {
		for (const block of tooltipBlocks(source)) {
			const code = stripJsxComments(block);
			// 该块把面换成了普通面板（popover）时，块内回归面板 token 语义。
			if (code.includes("!bg-popover")) continue;
			for (const token of PAGE_TEXT_TOKENS) {
				if (code.includes(token)) offenders.push(`${name}: ${token}`);
			}
		}
	}
	assert.deepEqual(offenders, [], `TooltipContent 反色面上出现页面文字色（会与近黑/近白底撞色）：\n${offenders.join("\n")}`);
});
