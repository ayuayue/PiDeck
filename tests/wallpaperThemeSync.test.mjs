import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as esbuild from "esbuild";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

/**
 * issue #297 回归：主题「跟随系统」+ 图片背景时，系统深浅色切换后界面不同步。
 *
 * 根因：明暗监听只直接改 data-theme，壁纸注入 effect（依赖数组只有 settings 字段）
 * 不重跑——上一主题明暗烤进 root.style 的 inline 壁纸 token（color-mix 基色、遮罩 rgb）
 * 压过样式表，界面卡死在旧主题；点一次「保存」改变 settings 才恢复。
 *
 * 后续回归（自定义主题 + 壁纸亮暗切换）：
 * 1. `applyAppearanceWithTransition` 在启用 View Transition 时会异步执行 `apply`，
 *    若把壁纸注入拆成第二个同步 effect，它会在 `data-theme` 翻转前先读 `getComputedStyle(root)`
 *    的旧 `--color-bg-app`，把暗色纯黑烤进浅色壁纸（或把浅色纯白烤进暗色壁纸），
 *    造成黑字压黑底 / 白字压白底。
 * 2. 设置页实时预览与取消回滚若只调 `applyAppearanceAttributes` + `applyCustomThemeTokens`
 *    而不刷新 `applyWallpaperTokens`，在设置页里切亮/暗主题同样会只翻文字色、不翻壁纸底色。
 * 3. 设置/工作区页面以绝对定位盖在会话列上，壁纸模式下若不隐藏底层会话节点，聊天正文会穿透半透明设置页。
 */

// 外观域已从 App.tsx 迁到 hooks/appearance/useAppAppearance.ts（useAppAppearance）
const app = readFileSync("src/renderer/src/hooks/appearance/useAppAppearance.ts", "utf8");
const settingsModal = settingsModalSource;
const settingsPreview = readFileSync("src/renderer/src/components/app/settings/useSettingsAppearancePreview.ts", "utf8");
const appTsx = readFileSync("src/renderer/src/App.tsx", "utf8");

async function loadAppearanceHelpers() {
	const stubs = {
		react: `export const useRef = (v) => ({ current: v });
export const useState = (v) => [typeof v === "function" ? v() : v, () => {}];
export const useReducer = (_r, v) => [v, () => {}];
export const useEffect = (fn) => { fn(); };
export const useLayoutEffect = (fn) => { fn(); };`,
		themeAppearance: `export const applyAppearanceAttributes = (root, s) => { root.dataset.theme = s.theme === "dark" ? "dark" : "light"; };`,
		themeSchedule: `export const resolveAppColorScheme = (s) => (s.theme === "dark" ? "dark" : "light"); export const msUntilNextThemeBoundary = () => 1e9;`,
		i18n: `export const ensureI18nLocale = async () => {}; export const isI18nLocaleLoaded = () => true; export const setI18nLocale = () => {}; export const resolveLocale = () => "zh-CN";`,
		appearanceTransition: `export const applyAppearanceWithTransition = ({ apply }) => apply();`,
	};
	const bundled = await esbuild.build({
		entryPoints: ["src/renderer/src/hooks/appearance/useAppAppearance.ts"],
		bundle: true,
		format: "esm",
		platform: "neutral",
		write: false,
		logLevel: "silent",
		plugins: [
			{
				name: "stubs",
				setup(b) {
					b.onResolve({ filter: /^react$|themeAppearance$|themeSchedule$|i18n$|appearanceTransition$/ }, (args) => ({ path: args.path, namespace: "stub" }));
					b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
						const key = Object.keys(stubs).find((k) => args.path === k || args.path.endsWith(k));
						return { contents: stubs[key], loader: "js" };
					});
				},
			},
		],
	});
	const code = bundled.outputFiles[0].text;
	const mod = await import(`data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`);
	return mod;
}

function createThemedDom() {
	const style = new Map();
	const dataset = {};
	const lightTokens = {
		"--color-bg-app": "#ffffff",
		"--color-bg-sidebar": "#f7f7f7",
		"--color-bg-panel": "#ffffff",
		"--color-bg-page": "#ffffff",
		"--color-background": "#ffffff",
		"--color-card": "#ffffff",
		"--color-chat-card-bg": "#ffffff",
		"--color-chat-muted-bg": "#f4f4f4",
		"--color-chat-control-bg": "#ffffff",
		"--color-chat-table-bg": "#ffffff",
	};
	const darkTokens = {
		"--color-bg-app": "#121212",
		"--color-bg-sidebar": "#141414",
		"--color-bg-panel": "#1a1a1a",
		"--color-bg-page": "#1a1a1a",
		"--color-background": "#121212",
		"--color-card": "#1a1a1a",
		"--color-chat-card-bg": "#1a1a1a",
		"--color-chat-muted-bg": "#262626",
		"--color-chat-control-bg": "#1a1a1a",
		"--color-chat-table-bg": "#1a1a1a",
	};
	const root = {
		dataset,
		style: {
			setProperty: (k, v) => style.set(k, v),
			removeProperty: (k) => style.delete(k),
			getPropertyValue: (k) => style.get(k) ?? "",
		},
	};
	const getComputedStyle = () => ({
		getPropertyValue: (k) => {
			if (style.has(k)) return style.get(k);
			const table = dataset.theme === "dark" ? darkTokens : lightTokens;
			return table[k] ?? "";
		},
	});
	return { root, style, dataset, getComputedStyle };
}

test("system color-scheme change feeds a state, not a direct attribute write", () => {
	// matchMedia change 监听必须经 setState 驱动派生明暗，才能让壁纸 effect 感知翻转
	assert.match(app, /setSystemPrefersDark\(Boolean\(media\.matches\)\)/);
	// resolvedTheme 由 resolveAppColorScheme 派生，携带 systemPrefersDark
	assert.match(app, /resolveAppColorScheme\(\{[\s\S]{0,200}?systemPrefersDark,\s*\n\s*now: scheduleNow/s);
});

test("appearance, custom theme, and wallpaper token injection run atomically in one effect tracking resolvedTheme", () => {
	// 三步必须在同一个 apply() 回调内按顺序执行，避免 View Transition 异步写入 data-theme 导致壁纸采样旧底色
	const unifiedEffect = app.match(/const apply = \(\) => \{\s*applyAppearanceAttributes\(document\.documentElement, settings, systemPrefersDark\);\s*applyCustomThemeTokens\(root, settings, isDark\);\s*applyWallpaperTokens\(root, settings, isDark\);\s*\};[\s\S]*?\}, \[([^\]]*)\]\);/);
	assert.ok(unifiedEffect, "unified atomic appearance + wallpaper effect not found");
	assert.match(unifiedEffect[1], /resolvedTheme/);
	assert.match(unifiedEffect[1], /settings\.backgroundImage/);
	assert.match(unifiedEffect[1], /settings\.backgroundImageOpacity/);
});

test("token injection derives isDark from resolvedTheme, not the deferred dataset.theme", () => {
	assert.match(app, /const isDark = resolvedTheme === "dark";/);
	assert.doesNotMatch(app, /isDark = root\.dataset\.theme === "dark"/);
});

test("SettingsModal live preview and snapshot restore both refresh wallpaper tokens", () => {
	assert.match(settingsModal, /useSettingsAppearancePreview\(/);
	assert.match(settingsPreview, /applyAppearanceAttributes\(root, draftSettings[\s\S]{0,220}?applyCustomThemeTokens\(root, draftSettings, isDark\);\s*applyWallpaperTokens\(root, draftSettings, isDark\);/);
	assert.match(settingsPreview, /applyAppearanceAttributes\(root, baseSnapshotRef\.current[\s\S]{0,360}?applyCustomThemeTokens\(root, baseSnapshotRef\.current, isDark\);\s*applyWallpaperTokens\(root, baseSnapshotRef\.current, isDark\);/);
});

test("App hides underlying chat session node while a workspace or plugin page overlay is active", () => {
	assert.match(appTsx, /activeWorkspacePage \|\| hostPluginPageTab \? "invisible pointer-events-none[^"]*"/);
});

test("applyWallpaperTokens switches cleanly between dark and light bases without stale bake-in", async () => {
	const { applyWallpaperTokens } = await loadAppearanceHelpers();
	const dom = createThemedDom();
	const prevGetComputedStyle = globalThis.getComputedStyle;
	globalThis.getComputedStyle = dom.getComputedStyle;
	try {
		const slice = {
			backgroundImage: "sunset.jpg",
			backgroundImageOpacity: 0.8,
			weWorkshopDir: "",
			weWallpaperId: "",
		};

		// 1. 暗色壁纸启动
		dom.dataset.theme = "dark";
		applyWallpaperTokens(dom.root, slice, true);
		assert.equal(dom.style.get("--wallpaper-base"), "#121212");
		assert.match(dom.style.get("--app-bg-mask"), /rgba\(0,0,0,0\.(2|19)/);
		assert.equal(dom.style.get("--color-bg-panel"), "color-mix(in srgb, #121212 30%, transparent)");
		assert.equal(dom.style.get("--color-bg-hover"), "rgba(255, 255, 255, 0.08)");
		assert.equal(dom.style.get("--color-bg-input"), "rgba(255, 255, 255, 0.07)");

		// 2. 切到浅色：旧的 #121212 inline token 必须先移除再采样，新基色为 #ffffff
		dom.dataset.theme = "light";
		applyWallpaperTokens(dom.root, slice, false);
		assert.equal(dom.style.get("--wallpaper-base"), "#ffffff");
		assert.match(dom.style.get("--app-bg-mask"), /rgba\(255,255,255,0\.(2|19)/);
		assert.equal(dom.style.get("--color-bg-panel"), "color-mix(in srgb, #ffffff 30%, transparent)");
		assert.equal(dom.style.get("--color-bg-hover"), "rgba(15, 23, 42, 0.06)");
		assert.equal(dom.style.get("--color-bg-input"), "rgba(255, 255, 255, 0.76)");

		// 3. 再切回暗色：不能残留浅色 #ffffff
		dom.dataset.theme = "dark";
		applyWallpaperTokens(dom.root, slice, true);
		assert.equal(dom.style.get("--wallpaper-base"), "#121212");
		assert.match(dom.style.get("--app-bg-mask"), /rgba\(0,0,0,0\.(2|19)/);
		assert.equal(dom.style.get("--color-bg-panel"), "color-mix(in srgb, #121212 30%, transparent)");
		assert.equal(dom.style.get("--color-bg-hover"), "rgba(255, 255, 255, 0.08)");
	} finally {
		if (prevGetComputedStyle === undefined) delete globalThis.getComputedStyle;
		else globalThis.getComputedStyle = prevGetComputedStyle;
	}
});
