import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const core = loadTsCommonJs("src/shared/fileIconThemeManifest.ts");
const contract = loadTsCommonJs("src/shared/types/fileIconTheme.ts");

test("文件图标解析：文件名 > 复合后缀 > 普通后缀 > 语言 ID > 默认兜底", () => {
	const m = {
		file: 1,
		fileExtensions: { ts: 2, "d.ts": 3, json: 4 },
		fileNames: { "package.json": 5, ".gitignore": 6 },
		languageIds: { typescript: 7 },
	};
	assert.equal(core.lookupFileIcon(m, "package.json", true).id, 5);
	assert.equal(core.lookupFileIcon(m, "types.d.ts", true).id, 3);
	assert.equal(core.lookupFileIcon(m, "APP.TS", true).id, 2, "扩展名大小写不敏感");
	assert.equal(core.lookupFileIcon(m, ".gitignore", true).id, 6);
	assert.equal(core.lookupFileIcon({ ...m, fileNames: {} }, "types.d.ts", true).via, "ext:d.ts");
	// languageIds 兜底：把 ts 从 fileExtensions 移除后命中 typescript 语言
	assert.equal(core.lookupFileIcon({ ...m, fileExtensions: {} }, "main.ts", true).id, 7);
	assert.equal(core.lookupFileIcon(m, "unknown-ext-xyz.foo", true).id, 1);
	assert.equal(core.lookupFileIcon(m, "unknown-ext-xyz.foo", true).specific, false);
});

test("浅色 light 变体：优先级遵循 VS Code 选择器级联，暗色不受 light 污染", () => {
	const m = {
		file: 1,
		fileExtensions: { ts: 2, md: 4 },
		light: { fileExtensions: { ts: 8 }, file: 9 },
	};
	assert.equal(core.lookupFileIcon(m, "a.ts", false).id, 8);
	assert.equal(core.lookupFileIcon(m, "a.ts", true).id, 2);
	// light.file (spec 2) 低于扩展名 spec（3+），所以有扩展名命中时仍用扩展名；无扩展名才用 light.file
	assert.equal(core.lookupFileIcon(m, "Makefile_unknown_xyz", false).id, 9);
	assert.equal(core.lookupFileIcon(m, "Makefile_unknown_xyz", true).id, 1);
});

test("文件夹展开/闭合与根目录规则", () => {
	const base = { folder: 10, folderExpanded: 11, folderNames: { src: 12 }, folderNamesExpanded: { src: 13 } };
	assert.equal(core.lookupFolderIcon(base, "src", false, false, false).id, 12);
	assert.equal(core.lookupFolderIcon(base, "src", true, false, false).id, 13);

	const materialLike = { folder: 10, folderExpanded: 11, folderNames: { custom: 14 } };
	// folderExpanded 存在且 folderNamesExpanded 无该目录时按 VS Code CSS 用通用展开图标
	assert.equal(core.lookupFolderIcon(materialLike, "custom", true, false, false).id, 11);

	const symbolsLike = { folder: 10, folderNames: { src: 12 } };
	// 主题未定义 folderExpanded 时保持专属文件夹图标
	assert.equal(core.lookupFolderIcon(symbolsLike, "src", true, false, false).id, 12);

	const withRoot = { ...base, rootFolder: 20, rootFolderExpanded: 21 };
	assert.equal(core.lookupFolderIcon(withRoot, "anything", true, true, false).id, 21);
});

test("pickIconThemeAssociations 清洗非法映射与字符串数组值，jsonc 回退由查找器支持", () => {
	const valid = new Set(["ok", "light-ok"]);
	const raw = {
		file: "ok",
		bogusScalar: "ok",
		fileNames: { "README.md": ["missing", "ok"], "bad.txt": "missing" },
		fileExtensions: { TS: "ok", "A/B": "ok" },
		languageIds: { json: "ok" },
		light: { fileExtensions: { md: "light-ok" }, file: "missing" },
	};
	const clean = core.pickIconThemeAssociations(raw, (id) => (valid.has(id) ? id : null));
	assert.equal(clean.file, "ok");
	assert.deepEqual({ ...clean.fileNames }, { "readme.md": "ok" });
	assert.deepEqual({ ...clean.fileExtensions }, { ts: "ok" }, "路径键与无效 defId 被剔除");
	assert.equal(clean.light.file, undefined, "指向不存在 def 的 light 标量省略以回退基础值");
	assert.equal(clean.light.fileExtensions.md, "light-ok");
	// jsonc 缺 languageIds.jsonc 时回退 languageIds.json
	assert.equal(core.lookupFileIcon(clean, "config.jsonc", true).id, "ok");
});

test("stripJsoncText 不破坏字符串内 URL 与注释符号，支持尾逗号", () => {
	const input = `{
	// 行注释
	"a": "https://example.com/a//b", /* 块注释 */
	"b": "/* not comment */",
	"c": [1, 2,],
}`;
	const parsed = JSON.parse(core.stripJsoncText(input));
	assert.equal(parsed.a, "https://example.com/a//b");
	assert.equal(parsed.b, "/* not comment */");
	assert.deepEqual(Array.from(parsed.c), [1, 2]);
});

test("设置契约归一化：内置/自定义合法值保留，Seti 与脏值回退 material，尺寸只认档位", () => {
	assert.equal(contract.normalizeFileIconTheme("material"), "material");
	assert.equal(contract.normalizeFileIconTheme("catppuccin"), "catppuccin");
	assert.equal(contract.normalizeFileIconTheme("symbols"), "symbols");
	assert.equal(contract.normalizeFileIconTheme("custom:my-pack_1".replace("_", "-")), "custom:my-pack-1");
	assert.equal(contract.normalizeFileIconTheme("seti"), "material");
	assert.equal(contract.normalizeFileIconTheme("custom:../escape"), "material");
	assert.equal(contract.normalizeFileIconTheme("custom:UPPER"), "material");
	assert.equal(contract.normalizeFileIconTheme(null), "material");
	assert.equal(contract.normalizeFileIconSize(16), 16);
	assert.equal(contract.normalizeFileIconSize(20), 20);
	assert.equal(contract.normalizeFileIconSize(24), 24);
	assert.equal(contract.normalizeFileIconSize(15), 20);
	assert.equal(contract.normalizeFileIconSize("20"), 20);
});
