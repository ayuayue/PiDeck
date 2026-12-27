import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { applyAppearanceAttributes } = loadTsCommonJs("src/renderer/src/themeAppearance.ts", {
	stubs: {
		"./themePresets": { PALETTE_PRESETS: [] },
		"../../shared/themeSchedule": {
			resolveAppColorScheme: ({ theme }) => (theme === "dark" ? "dark" : "light"),
		},
	},
});

function fakeRoot() {
	return { dataset: {} };
}

test("applyAppearanceAttributes 把图标主题与尺寸写入 <html> dataset（驱动图标组件实时刷新）", () => {
	const root = fakeRoot();
	applyAppearanceAttributes(
		root,
		{
			theme: "light",
			themeScheduleLightStart: "07:00",
			themeScheduleDarkStart: "19:00",
			themeStyle: "classic",
			themePalette: "warm-beige",
			accent: "default",
			fileIconTheme: "catppuccin",
			fileIconSize: 24,
		},
		false,
	);
	assert.equal(root.dataset.fileIconTheme, "catppuccin");
	assert.equal(root.dataset.fileIconSize, "24");
	assert.equal(root.dataset.palette, "warm-beige");
	assert.equal(root.dataset.theme, "light");

	applyAppearanceAttributes(
		root,
		{
			theme: "dark",
			themeScheduleLightStart: "07:00",
			themeScheduleDarkStart: "19:00",
			themeStyle: "classic",
			themePalette: "warm-beige",
			accent: "default",
			fileIconTheme: "symbols",
			fileIconSize: 16,
		},
		true,
	);
	assert.equal(root.dataset.fileIconTheme, "symbols");
	assert.equal(root.dataset.fileIconSize, "16");
	assert.equal(root.dataset.theme, "dark");
});

test("applyAppearanceAttributes 缺省图标字段时回落 material 与 20px", () => {
	const root = fakeRoot();
	applyAppearanceAttributes(
		root,
		{
			theme: "light",
			themeScheduleLightStart: "07:00",
			themeScheduleDarkStart: "19:00",
			themeStyle: "classic",
			themePalette: "classic-green",
			accent: "default",
		},
		false,
	);
	assert.equal(root.dataset.fileIconTheme, "material");
	assert.equal(root.dataset.fileIconSize, "20");
});
