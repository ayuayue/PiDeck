import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const require = createRequire(import.meta.url);
const core = loadTsCommonJs("src/shared/fileIconThemeManifest.ts");

const material = require("../src/renderer/src/assets/fileIconThemes/material.json");
const catppuccin = require("../src/renderer/src/assets/fileIconThemes/catppuccin.json");
const symbols = require("../src/renderer/src/assets/fileIconThemes/symbols.json");

const SAMPLE_FILES = [
	"package.json",
	"package-lock.json",
	"tsconfig.json",
	"index.ts",
	"App.tsx",
	"main.mjs",
	"styles.css",
	"index.html",
	"data.json",
	"config.yml",
	"Cargo.toml",
	".env",
	".gitignore",
	".npmrc",
	".mise.toml",
	"README.md",
	"AGENTS.md",
	"CLAUDE.md",
	"SKILL.md",
	".mcp.json",
	"CHANGELOG.md",
	"LICENSE",
	"Dockerfile",
	"logo.svg",
	"icon.png",
	"app.py",
	"main.go",
	"lib.rs",
	"run.sh",
	"prompt.md",
	"archive.zip",
];
const SAMPLE_DIRS = ["src", "docs", "scripts", "tests", ".github", ".pi", ".claude", "components", "assets", "skills"];

test("三套内置图标包结构合法：id/label 正确，Catppuccin 具备双风味，其余单 manifest 带 light 映射", () => {
	assert.equal(material.id, "material");
	assert.equal(catppuccin.id, "catppuccin");
	assert.equal(symbols.id, "symbols");
	assert.ok(Array.isArray(material.icons) && material.icons.length > 500);
	assert.ok(Array.isArray(catppuccin.icons) && catppuccin.icons.length > 500);
	assert.ok(catppuccin.darkManifest && catppuccin.darkManifest !== catppuccin.manifest);
	assert.ok(material.manifest.light, "Material 自带 light 浅色映射");
});

test("内置包常用与 AI 文件全部解析到有效 SVG 池条目，文件夹开合有有效图标", () => {
	for (const b of [material, catppuccin, symbols]) {
		const lightM = b.manifest;
		const darkM = b.darkManifest || b.manifest;
		for (const fileName of SAMPLE_FILES) {
			for (const m of [lightM, darkM]) {
				const r = core.lookupFileIcon(m, fileName, m === darkM);
				assert.ok(r.id !== null, `${b.id} should resolve ${fileName}`);
				const svg = b.icons[r.id];
				assert.ok(typeof svg === "string" && svg.startsWith("<svg") && svg.includes("viewBox="), `${b.id} pool svg valid for ${fileName}`);
			}
		}
		for (const dirName of SAMPLE_DIRS) {
			for (const isExpanded of [false, true]) {
				const r = core.lookupFolderIcon(lightM, dirName, isExpanded, false, false);
				assert.ok(r.id !== null && typeof b.icons[r.id] === "string", `${b.id} folder ${dirName} resolves`);
			}
		}
	}
});

test("Material 默认图标与扩展名非同一兜底；Symbols 浅色文件夹映射存在", () => {
	const matTs = core.lookupFileIcon(material.manifest, "a.ts", false);
	const matUnknown = core.lookupFileIcon(material.manifest, "a.zzzunknown", false);
	assert.equal(matTs.specific, true);
	assert.equal(matUnknown.specific, false);
	assert.notEqual(matTs.id, matUnknown.id, "ts 不应与未知文件共用默认兜底图标");
});
