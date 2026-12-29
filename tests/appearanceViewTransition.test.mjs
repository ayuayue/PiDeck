import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

const { applyAppearanceWithTransition } = loadTsCommonJs("src/renderer/src/hooks/appearance/appearanceTransition.ts");

function createTransitionHost({ visibilityState = "visible", onStart } = {}) {
	return {
		visibilityState,
		startViewTransition(update) {
			onStart?.();
			update();
			return {
				ready: Promise.resolve(),
			};
		},
	};
}

test("startup appearance updates stay direct until authoritative settings have a baseline", () => {
	let applyCount = 0;
	let transitionCount = 0;
	const host = createTransitionHost({ onStart: () => transitionCount++ });

	applyAppearanceWithTransition({
		host,
		apply: () => applyCount++,
		settingsLoaded: false,
		hasAppliedAuthoritativeAppearance: false,
		prefersReducedMotion: false,
	});
	applyAppearanceWithTransition({
		host,
		apply: () => applyCount++,
		settingsLoaded: true,
		hasAppliedAuthoritativeAppearance: false,
		prefersReducedMotion: false,
	});

	assert.equal(applyCount, 2);
	assert.equal(transitionCount, 0);
});

test("a later visible appearance update consumes a skipped transition rejection", () => {
	let applyCount = 0;
	let rejectionHandlerAttached = 0;
	const host = {
		visibilityState: "visible",
		startViewTransition(update) {
			update();
			return {
				ready: {
					catch(handler) {
						rejectionHandlerAttached++;
						handler(new DOMException("Transition was skipped", "AbortError"));
						return Promise.resolve();
					},
				},
			};
		},
	};

	applyAppearanceWithTransition({
		host,
		apply: () => applyCount++,
		settingsLoaded: true,
		hasAppliedAuthoritativeAppearance: true,
		prefersReducedMotion: false,
	});

	assert.equal(applyCount, 1);
	assert.equal(rejectionHandlerAttached, 1);
});

test("hidden documents and reduced-motion preference bypass view transitions", () => {
	for (const scenario of [
		{ visibilityState: "hidden", prefersReducedMotion: false },
		{ visibilityState: "visible", prefersReducedMotion: true },
	]) {
		let applyCount = 0;
		let transitionCount = 0;
		const host = createTransitionHost({ visibilityState: scenario.visibilityState, onStart: () => transitionCount++ });

		applyAppearanceWithTransition({
			host,
			apply: () => applyCount++,
			settingsLoaded: true,
			hasAppliedAuthoritativeAppearance: true,
			prefersReducedMotion: scenario.prefersReducedMotion,
		});

		assert.equal(applyCount, 1);
		assert.equal(transitionCount, 0);
	}
});

test("a synchronous View Transition API failure falls back to a direct update", () => {
	let applyCount = 0;
	const host = {
		visibilityState: "visible",
		startViewTransition() {
			throw new DOMException("Document is not active", "InvalidStateError");
		},
	};

	applyAppearanceWithTransition({
		host,
		apply: () => applyCount++,
		settingsLoaded: true,
		hasAppliedAuthoritativeAppearance: true,
		prefersReducedMotion: false,
	});

	assert.equal(applyCount, 1);
});

test("App passes settings readiness into the appearance lifecycle", () => {
	const appSource = rendererAppSource;
	assert.match(appSource, /useAppAppearance\(\{\s*settings,\s*systemLanguage,\s*settingsLoaded,?\s*\}\)/);
});

test("useAppAppearance ignores cloned customTheme and customThemeOverrides with identical content", async () => {
	const calls = [];
	const prevWindow = globalThis.window;
	const prevDocument = globalThis.document;
	const prevGetComputedStyle = globalThis.getComputedStyle;
	const root = {
		dataset: {},
		lang: "",
		style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" },
	};
	globalThis.window = { matchMedia: () => ({ matches: false }), setTimeout, clearTimeout };
	globalThis.document = { documentElement: root };
	globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#ffffff" });
	globalThis.__vtTestHarness = {
		refs: [],
		states: [],
		effects: [],
		refIdx: 0,
		stateIdx: 0,
		effectIdx: 0,
		record(opts) {
			calls.push({ settingsLoaded: opts.settingsLoaded, hasApplied: opts.hasAppliedAuthoritativeAppearance });
			opts.apply();
		},
	};
	const stubs = {
		react: `const h = () => globalThis.__vtTestHarness;
export const useRef = (v) => { const s = h(); const i = s.refIdx++; if (!(i in s.refs)) s.refs[i] = { current: v }; return s.refs[i]; };
export const useState = (v) => { const s = h(); const i = s.stateIdx++; if (!(i in s.states)) s.states[i] = typeof v === "function" ? v() : v; return [s.states[i], () => {}]; };
export const useReducer = (_r, v) => [v, () => {}];
export const useLayoutEffect = (fn) => { fn(); };
export const useEffect = (fn, deps) => {
  const s = h();
  const i = s.effectIdx++;
  const prev = s.effects[i];
  const changed = !prev || !deps || deps.length !== prev.length || deps.some((d, idx) => !Object.is(d, prev[idx]));
  s.effects[i] = deps;
  if (changed) fn();
};`,
		themeAppearance: `export const applyAppearanceAttributes = (el) => { el.dataset.theme = "light"; };`,
		themeSchedule: `export const resolveAppColorScheme = () => "light"; export const msUntilNextThemeBoundary = () => 1e9;`,
		i18n: `export const ensureI18nLocale = async () => {}; export const isI18nLocaleLoaded = () => true; export const setI18nLocale = () => {}; export const resolveLocale = () => "zh-CN";`,
		appearanceTransition: `export const applyAppearanceWithTransition = (opts) => globalThis.__vtTestHarness.record(opts);`,
	};
	try {
		const result = await build({
			entryPoints: ["src/renderer/src/hooks/appearance/useAppAppearance.ts"],
			bundle: true,
			write: false,
			format: "esm",
			platform: "neutral",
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
		const mod = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text, "utf8").toString("base64")}`);
		const render = (settings, settingsLoaded) => {
			globalThis.__vtTestHarness.refIdx = 0;
			globalThis.__vtTestHarness.stateIdx = 0;
			globalThis.__vtTestHarness.effectIdx = 0;
			mod.useAppAppearance({ settings, systemLanguage: null, settingsLoaded });
		};
		const makeSettings = (overrides = {}, customTheme) => ({
			theme: "light",
			themeScheduleLightStart: "07:00",
			themeScheduleDarkStart: "19:00",
			accent: "default",
			themeStyle: "classic",
			themePalette: "classic-green",
			fileIconTheme: "material",
			fileIconSize: 20,
			customTheme,
			customThemeOverrides: overrides,
			backgroundImage: "",
			backgroundImageOpacity: 0.8,
			weWorkshopDir: "",
			weWallpaperId: "",
			language: "zh-CN",
			fontSize: "medium",
			fontFamilyBase: "system",
			fontFamilyBaseCustom: "",
			fontFamilyMono: "system-mono",
			fontFamilyMonoCustom: "",
		});
		const themeObj = () => ({ id: "t1", name: "T1", light: { "bg-app": "#fafafa" }, dark: { "bg-app": "#111111" } });

		render(makeSettings({}, themeObj()), false);
		render(makeSettings({}, themeObj()), true);
		assert.deepEqual(calls, [
			{ settingsLoaded: false, hasApplied: false },
			{ settingsLoaded: true, hasApplied: false },
		]);

		// 新对象引用但外观内容完全相同（如切换会话/保存无关设置后回读 settings）
		render(makeSettings({}, themeObj()), true);
		assert.equal(calls.length, 2);

		// 实际修改覆盖项 -> 触发过渡
		render(makeSettings({ "bg-app": "#f4f4f4" }, themeObj()), true);
		assert.equal(calls.length, 3);
		assert.equal(calls[2].hasApplied, true);

		// 再次克隆相同非空覆盖项 -> 不重触发
		render(makeSettings({ "bg-app": "#f4f4f4" }, themeObj()), true);
		assert.equal(calls.length, 3);

		// 清空覆盖项 -> 触发过渡并移除注入值
		render(makeSettings({}, themeObj()), true);
		assert.equal(calls.length, 4);
	} finally {
		delete globalThis.__vtTestHarness;
		if (prevWindow === undefined) delete globalThis.window;
		else globalThis.window = prevWindow;
		if (prevDocument === undefined) delete globalThis.document;
		else globalThis.document = prevDocument;
		if (prevGetComputedStyle === undefined) delete globalThis.getComputedStyle;
		else globalThis.getComputedStyle = prevGetComputedStyle;
	}
});
