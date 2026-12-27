import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const require = createRequire(import.meta.url);
const materialBundle = require("../src/renderer/src/assets/fileIconThemes/material.json");
const catppuccinBundle = require("../src/renderer/src/assets/fileIconThemes/catppuccin.json");
const symbolsBundle = require("../src/renderer/src/assets/fileIconThemes/symbols.json");
const bundles = { material: materialBundle, catppuccin: catppuccinBundle, symbols: symbolsBundle };

function loadFileTypeIcon(options = {}) {
	const activeTheme = options.theme ?? "material";
	const activeSize = options.size ?? 20;
	const customMap = options.customPacks ?? new Map();
	return loadTsCommonJs("src/renderer/src/fileIconTheme/FileTypeIcon.tsx", {
		stubs: {
			"../assets/fileIconThemes": { BUILTIN_ICON_THEME_BUNDLES: bundles },
			"./runtimeState": {
				subscribeFileIconRuntime: () => () => undefined,
				getFileIconRuntimeToken: () => `${activeTheme}|${activeSize}|light|1`,
				getServerFileIconToken: () => `${activeTheme}|${activeSize}|light|1`,
				getActiveFileIconThemeSetting: () => activeTheme,
				getActiveFileIconSize: () => activeSize,
				isDarkAppearance: () => Boolean(options.dark),
				getCustomPackByValue: (v) => customMap.get(v),
				ensureCustomIconThemesLoaded: async () => undefined,
				useEnsureCustomIconThemes: () => undefined,
			},
		},
	});
}

test("fileIcons 门面导出 <FileTypeIcon> 与 getFileTypeLabel，常用扩展名标签保持正确", () => {
	const facade = loadTsCommonJs("src/renderer/src/fileIcons.ts", {
		stubs: { "./fileIconTheme/FileTypeIcon": { FileTypeIcon: () => null } },
	});
	assert.equal(typeof facade.FileTypeIcon, "function");
	assert.equal(facade.getFileTypeLabel("src/App.tsx"), "React TSX");
	assert.equal(facade.getFileTypeLabel("package.json"), "npm");
	assert.equal(facade.getFileTypeLabel("README.md"), "README");
});

test("<FileTypeIcon> 三套内置主题均输出真实多色 <img>（不使用 fill-current 或内联 SVG HTML），尺寸跟随设置", () => {
	for (const theme of ["material", "catppuccin", "symbols"]) {
		const { FileTypeIcon } = loadFileTypeIcon({ theme, size: 20 });
		const html = renderToStaticMarkup(React.createElement(FileTypeIcon, { name: "package.json" }));
		assert.match(html, /^<span[^>]*file-type-icon[^>]*><img /, `${theme} 输出容器 + img`);
		assert.match(html, /src="data:image\/svg%2Bxml;charset%3Dutf-8,|src="data:image\/svg\+xml;charset=utf-8,/, `${theme} img src 为 data URI`);
		assert.doesNotMatch(html, /fill-current|dangerouslySetInnerHTML/);
		assert.match(html, /width="20"/);
	}
});

test("<FileTypeIcon> 目录开合状态与自定义尺寸生效", () => {
	const closed = loadFileTypeIcon({ theme: "material", size: 16 });
	const open = loadFileTypeIcon({ theme: "material", size: 16 });
	const h1 = renderToStaticMarkup(React.createElement(closed.FileTypeIcon, { name: "src", isDirectory: true, isExpanded: false }));
	const h2 = renderToStaticMarkup(React.createElement(open.FileTypeIcon, { name: "src", isDirectory: true, isExpanded: true }));
	assert.notEqual(h1, h2, "文件夹闭合与展开图标不同");
	assert.match(h1, /width="16"/);

	const custom = loadFileTypeIcon({ theme: "material", size: 24 });
	const h3 = renderToStaticMarkup(React.createElement(custom.FileTypeIcon, { name: "a.ts", size: 18 }));
	assert.match(h3, /width="18"/, "显式 size 覆盖设置尺寸");
});

test("<FileTypeIcon> 第三方导入包使用 pideck-icon-theme:// 协议 URL；未加载到包时安全回退默认主题", () => {
	const customEntry = {
		key: "custom-pack",
		value: "custom:custom-pack",
		label: "Custom",
		packLabel: "Custom",
		baseUrl: "pideck-icon-theme://custom-pack/",
		manifest: { file: "f1", fileExtensions: { ts: "f1" } },
		assets: { f1: "assets/a0.svg" },
	};
	const customMap = new Map([[customEntry.value, customEntry]]);
	const withCustom = loadFileTypeIcon({ theme: customEntry.value, size: 20, customPacks: customMap });
	const html = renderToStaticMarkup(React.createElement(withCustom.FileTypeIcon, { name: "x.ts" }));
	assert.ok(html.includes('src="pideck-icon-theme://custom-pack/assets/a0.svg"'), `应使用本地协议 URL，实际：${html.slice(0, 200)}`);

	const missingPack = loadFileTypeIcon({ theme: "custom:deleted-pack", size: 20, customPacks: new Map() });
	const fallbackHtml = renderToStaticMarkup(React.createElement(missingPack.FileTypeIcon, { name: "x.ts" }));
	assert.ok(fallbackHtml.includes('src="data:image/'), "导入包不存在时回退内置默认图标");
});

test("GitResourceTree 的 FileIcon 直接消费 <FileTypeIcon>，Git 行高槽位保持", () => {
	const { FileIcon } = loadTsCommonJs("src/renderer/src/components/app/git/GitResourceTree.tsx", {
		stubs: {
			"../../../fileIcons": {
				FileTypeIcon: (props) => React.createElement("img", { "data-test-icon": props.name, className: "file-type-icon" }),
			},
		},
	});
	const html = renderToStaticMarkup(React.createElement(FileIcon, { name: "a.ts" }));
	assert.match(html, /data-test-icon="a\.ts"/);
	assert.match(html, /size-5/);
});
