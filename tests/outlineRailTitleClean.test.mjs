import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

function compile(filePath) {
	const output = ts.transpileModule(readFileSync(filePath, "utf8"), {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(output, {
		module,
		exports: module.exports,
		require: () => ({}),
	});
	return module.exports;
}

const { cleanOutlineTickTitle } = compile("src/renderer/src/components/session/timeline/outlineRailTicks.ts");

// 真实样本：2026-12 会话里某条回答的首行是 40 个全角横线（Ralph 卡片的分隔线），
// 刻度 aria-label 原样显示成一串「─」——用户看不出这根刻度指向哪一轮。
test("全角横线标题：退回时间戳", () => {
	assert.equal(cleanOutlineTickTitle("─".repeat(40), "11:24"), "11:24");
});

test("ASCII 分隔线：退回时间戳", () => {
	assert.equal(cleanOutlineTickTitle("---", "11:24"), "11:24");
});

test("Markdown 标题符剥掉，留正文", () => {
	assert.equal(cleanOutlineTickTitle("## 第 2 轮完成"), "第 2 轮完成");
});

test("引用块符号剥掉", () => {
	assert.equal(cleanOutlineTickTitle("> 已完整读取 Ralph skill"), "已完整读取 Ralph skill");
});

test("首行为空行：取第一个有内容的行", () => {
	assert.equal(cleanOutlineTickTitle("\n\n正文第一行\n第二行"), "正文第一行");
});

test("整条没有字母数字：退回 fallback，不返回符号串", () => {
	assert.equal(cleanOutlineTickTitle("* * *\n=====", "11:24"), "11:24");
	assert.equal(cleanOutlineTickTitle("", ""), "");
});

test("超长正文截断到 40 字符以内且带省略号", () => {
	const long = "很长的标题".repeat(20);
	const cleaned = cleanOutlineTickTitle(long);
	assert.equal(cleaned.length, 40);
	assert.ok(cleaned.endsWith("…"));
});
