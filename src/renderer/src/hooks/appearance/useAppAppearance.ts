import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { applyAppearanceAttributes } from "../../themeAppearance";
import { msUntilNextThemeBoundary, resolveAppColorScheme } from "../../../../shared/themeSchedule";
import { ensureI18nLocale, isI18nLocaleLoaded, resolveLocale, setI18nLocale } from "../../i18n";
import type { AppSettings } from "../../../../shared/types";
import { applyAppearanceWithTransition } from "./appearanceTransition";
import { isVideoWallpaperActive } from "./videoWallpaper";

// 壁纸模式已注入的 token 键（effect 重跑/清除设置时需要跨运行保留，避免漏清）
let injectedWallpaperTokens = new Set<string>();
// 自定义外观主题（customThemeOverrides / customTheme 快照）已注入的 token 键：切换主题时先清后注，防残留
let injectedCustomTokens = new Set<string>();
// 壁纸模式最近一次注入的 token 值：applyCustomThemeTokens 会用自定义主题的不透明色覆盖
// 同名 --color-bg-* 壁纸 token（设置弹窗预览/取消回滚都会调它），注入后据此恢复半透明，
// 否则打开再关闭设置弹窗后面板变成不透明、盖住背景图（issue #398）。
const injectedWallpaperValues = new Map<string, string>();

/** 壁纸设置子集：静态图、透明度、Wallpaper Engine 视频壁纸 */
export type WallpaperSettingsSlice = Pick<AppSettings, "backgroundImage" | "backgroundImageOpacity" | "weWorkshopDir" | "weWallpaperId">;

/**
 * 换肤背景图 / 视频壁纸 token 注入：App 持久化应用与设置页实时预览 / 取消回滚共用。
 *
 * 必须在 `applyAppearanceAttributes` 与 `applyCustomThemeTokens` **之后同步执行**：
 * 采样前先移除上一轮注入的壁纸 inline token，使 `getComputedStyle(root)` 读到的是
 * 当前明暗与配色（含自定义主题）的真实 `--color-bg-app`，避免把旧主题底色烤死在新主题上。
 */
export function applyWallpaperTokens(root: HTMLElement, settings: WallpaperSettingsSlice, isDark: boolean): void {
	const BG_TOKENS = [
		"--color-bg-app",
		"--color-bg-sidebar",
		"--color-bg-panel",
		// 会话画布档：壁纸下与 panel 同批转半透明，侧栏/会话区/抽屉透出的图保持同档
		"--color-bg-page",
		"--color-background",
		"--color-card",
		// Markdown/表格使用 chat 专属 token；未注入时会继续显示固定白色代码块。
		"--color-chat-card-bg",
		"--color-chat-muted-bg",
		"--color-chat-control-bg",
		"--color-chat-table-bg",
	];
	// 交互与输入面不与面板共压同色：浅色叠白会变磨砂灰白补丁，暗色叠黑会完全隐形；
	// 改用与当前明暗方向一致的轻墨水/玻璃透色，保证悬停、选中、输入框在壁纸下始终清晰。
	const INTERACTIVE_TOKENS: ReadonlyArray<readonly [string, string]> = isDark
		? [
				["--color-bg-hover", "rgba(255, 255, 255, 0.08)"],
				["--color-bg-active", "rgba(255, 255, 255, 0.14)"],
				["--color-bg-muted", "rgba(255, 255, 255, 0.06)"],
				["--color-bg-input", "rgba(255, 255, 255, 0.07)"],
			]
		: [
				["--color-bg-hover", "rgba(15, 23, 42, 0.06)"],
				["--color-bg-active", "rgba(15, 23, 42, 0.11)"],
				["--color-bg-muted", "rgba(15, 23, 42, 0.05)"],
				["--color-bg-input", "rgba(255, 255, 255, 0.76)"],
			];

	// 2. 换肤背景图：遮罩同色渐变（浅白/暗黑）+ 壁纸模式 token 半透明注入。
	//    存储语义=图片可见度（0=全遮，1=图全显）；滑块 80% → 遮罩 0.2 → 图 80% 透出。
	// Wallpaper Engine 视频壁纸与静态图共用同一套壁纸模式（面板透明度档位/遮罩），
	// 视频本身由 WallpaperVideoLayer 渲染；视频生效时不再挂静态图，避免两层同时解码。
	const videoWallpaper = isVideoWallpaperActive(settings);
	root.dataset.bgImage = settings.backgroundImage ? "on" : "off";
	if (videoWallpaper) root.dataset.bgImage = "on";
	if (settings.backgroundImage || videoWallpaper) {
		// 采样前先摘掉上一轮注入的壁纸 token：inline style 在 cascade 上压过
		// :root[data-theme="dark"] 样式表，不摘的话 getComputedStyle 读到的是
		// 上一轮主题烤进的旧值，重注入又基于旧值——背景被永久焊死在注入时的
		// 明暗（暗色启动后亮色坏、亮色启动后暗色坏，即主题互相「打架」的根因）。
		for (const k of injectedWallpaperTokens) root.style.removeProperty(k);
		injectedWallpaperTokens.clear();
		injectedWallpaperValues.clear();
		if (settings.backgroundImage && !videoWallpaper) root.style.setProperty("--app-bg-image", `url("pideck-bg://local/${encodeURIComponent(settings.backgroundImage)}")`);
		else root.style.removeProperty("--app-bg-image");
		const alpha = Math.min(1, Math.max(0, 1 - settings.backgroundImageOpacity));
		// 面板不透明度与遮罩同步并加 10% 基础偏移（面板更实一点，可读性更好）：
		// 滑块 80% → 面板 30%；100% → 10%（图完整显示）；0% → 100%（纯色）
		const panelMix = Math.min(100, Math.round(alpha * 100) + 10);
		const rgb = isDark ? "0,0,0" : "255,255,255";
		root.style.setProperty("--app-bg-mask", `linear-gradient(rgba(${rgb},${alpha}), rgba(${rgb},${alpha}))`);
		// 半透明 token：getComputedStyle 取当前计算值（含皮肤覆盖）→ 静态 color-mix，无循环引用。
		// 壁纸模式下所有面板统一用 --color-bg-app 作基色 + 同一个 panelMix，
		// 保证侧栏/会话区/抽屉透出的图片明暗完全一致
		const cs = getComputedStyle(root);
		const base = cs.getPropertyValue("--color-bg-app").trim();
		const resolvedBase = base || (isDark ? "#121212" : "#ffffff");
		// 供弹窗覆盖规则使用：纯色基色 + 面板不透明度（弹窗 = 面板 + 10% 更实）
		root.style.setProperty("--wallpaper-base", resolvedBase);
		root.style.setProperty("--wallpaper-panel-alpha", `${panelMix}%`);
		for (const k of BG_TOKENS) {
			const v = cs.getPropertyValue(k).trim();
			if (v) {
				const wallpaperValue = base ? `color-mix(in srgb, ${base} ${panelMix}%, transparent)` : `color-mix(in srgb, ${resolvedBase} ${panelMix}%, transparent)`;
				root.style.setProperty(k, wallpaperValue);
				injectedWallpaperTokens.add(k);
				injectedWallpaperValues.set(k, wallpaperValue);
			}
		}
		for (const [k, v] of INTERACTIVE_TOKENS) {
			root.style.setProperty(k, v);
			injectedWallpaperTokens.add(k);
			injectedWallpaperValues.set(k, v);
		}
		// Select/Dropdown/Popover 会 portal 到 body，不能继承 DialogContent 的局部变量。
		// 单独给浮层保留 92% 以上的底色，避免半透明面板 token 让菜单内容透出并误读为“透明坏了”。
		const floatingMix = Math.max(92, Math.min(100, panelMix + 40));
		const popoverValue = `color-mix(in srgb, ${resolvedBase} ${floatingMix}%, transparent)`;
		root.style.setProperty("--color-bg-popover", popoverValue);
		root.style.setProperty("--wallpaper-floating-alpha", `${floatingMix}%`);
		injectedWallpaperTokens.add("--color-bg-popover");
		injectedWallpaperValues.set("--color-bg-popover", popoverValue);
	} else {
		root.style.removeProperty("--app-bg-image");
		root.style.removeProperty("--app-bg-mask");
		// 只清本 effect 注入过的壁纸 token，绝不误清皮肤设置的 bg 键
		for (const k of injectedWallpaperTokens) root.style.removeProperty(k);
		injectedWallpaperTokens.clear();
		injectedWallpaperValues.clear();
		root.style.removeProperty("--wallpaper-base");
		root.style.removeProperty("--wallpaper-panel-alpha");
		root.style.removeProperty("--wallpaper-floating-alpha");
	}
}

/**
 * 自定义 token 注入（主题包快照 + 手写 overrides）：App 持久化应用与设置弹窗实时预览共用。
 * 先清后注、幂等；快照仅在配色为 `custom` 时生效（颜色完全来自主题包），
 * 切到任何内置配色都不残留；overrides 沿袭历史行为始终叠加（inline 样式压过 [data-palette] 样式表）。
 */
type CustomThemeSettingsSlice = Pick<AppSettings, "themePalette" | "customTheme" | "customThemeOverrides" | "fontFamilyBase" | "fontFamilyBaseCustom" | "fontFamilyMono" | "fontFamilyMonoCustom">;

/**
 * 当前生效的主题包快照：配色为 `custom` 时生效。
 *
 * 样式与配色已拆开，主题包的 `base` 只决定应用时绑定哪套样式（形状 chrome），
 * 颜色本身与样式正交——因此之后手动切换样式不应让主题包颜色失效。
 */
function activeCustomTheme(settings: CustomThemeSettingsSlice): CustomThemeSettingsSlice["customTheme"] {
	const theme = settings.customTheme;
	if (!theme) return undefined;
	return settings.themePalette === "custom" ? theme : undefined;
}

/** 用户输入的自定义字体统一追加 CJK 回退（只填西文字体时中文不能落到 SimSun 小字挤压） */
const CJK_FONT_FALLBACK = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Hiragino Sans GB", "Noto Sans CJK SC"';

/**
 * 字体族 token：主题包字体（当前皮肤匹配快照时）先落，再用用户显式自定义字体覆盖。
 *
 * 为什么和颜色注入分开：两者写的是同一批 inline style，用户「设置里选的字体」必须压过
 * 主题包默认值；如果各自 removeProperty，先跑的会把后跑的覆盖结果抹掉（切主题/改字体时
 * 互相打架）。这里集中算一次最终值，谁调用都得到同一结果，天然幂等。
 */
export function applyFontFamilyTokens(root: HTMLElement, settings: CustomThemeSettingsSlice, isDark: boolean): void {
	const theme = activeCustomTheme(settings);
	const themeTokens = theme ? (isDark ? theme.dark : theme.light) : {};
	const themeFont = (cssVar: string): string | undefined => themeTokens[cssVar] ?? themeTokens[cssVar.slice("--".length)];
	const apply = (cssVar: string, userChoice: string, userValue: string, tail: string) => {
		const fromTheme = themeFont(cssVar);
		if (userChoice === "custom" && userValue.trim()) {
			root.style.setProperty(cssVar, `${userValue.trim()}, ${tail}`);
		} else if (fromTheme) {
			root.style.setProperty(cssVar, fromTheme);
		} else {
			root.style.removeProperty(cssVar);
		}
	};
	apply("--font-family-base", settings.fontFamilyBase, settings.fontFamilyBaseCustom, `${CJK_FONT_FALLBACK}, sans-serif`);
	apply("--font-family-mono", settings.fontFamilyMono, settings.fontFamilyMonoCustom, CJK_FONT_FALLBACK);
	// Markdown 专用字体：主题包独有（皮肤自己在样式表里给等宽值），没有就交回样式表
	const mdFont = themeFont("--font-family-md");
	if (mdFont) root.style.setProperty("--font-family-md", mdFont);
	else root.style.removeProperty("--font-family-md");
}

export function applyCustomThemeTokens(root: HTMLElement, settings: CustomThemeSettingsSlice, isDark: boolean): void {
	for (const v of injectedCustomTokens) root.style.removeProperty(v);
	injectedCustomTokens.clear();
	// 主题包里的字体 token 由 applyFontFamilyTokens 统一处理（它们不是 --color-* 变量）；
	// overrides 里手写的字体也一并交给它，避免这里拼出 --color-font-family-* 这种错变量。
	const isFontToken = (token: string) => token.startsWith("font-family-");
	const theme = activeCustomTheme(settings);
	if (theme) {
		const schemeTokens = isDark ? theme.dark : theme.light;
		for (const [k, v] of Object.entries(schemeTokens)) {
			if (isFontToken(k)) continue;
			const cssVar = k.startsWith("--") ? k : `--color-${k}`;
			root.style.setProperty(cssVar, v);
			injectedCustomTokens.add(cssVar);
		}
	}
	for (const [k, v] of Object.entries(settings.customThemeOverrides ?? {})) {
		if (isFontToken(k)) continue;
		const cssVar = k.startsWith("--") ? k : `--color-${k}`;
		root.style.setProperty(cssVar, v);
		injectedCustomTokens.add(cssVar);
	}
	applyFontFamilyTokens(root, settings, isDark);
	// 壁纸开启时壁纸 token 必须压在自定义色之上（与 useAppAppearance 中「先自定义、后壁纸」的顺序一致）
	for (const [k, v] of injectedWallpaperValues) root.style.setProperty(k, v);
}

/**
 * 字号档位 dataset 写入：ui/tab/chat/input 四区域 + 旧 fontSize 属性。
 * 回落链：ui ← uiFontSize ?? fontSize；tab ← tabBarFontSize ?? ui（Tab 跟界面不跟全局）；
 * chat/input ← 各自字段 ?? fontSize。设置弹窗实时预览与持久化应用共用本函数，防两处漂移。
 */
export function applyFontSizeAttributes(root: HTMLElement, settings: AppSettings): void {
	const uiFontSize = settings.uiFontSize ?? settings.fontSize;
	root.dataset.uiFontSize = uiFontSize;
	root.dataset.tabFontSize = settings.tabBarFontSize ?? uiFontSize;
	root.dataset.chatFontSize = settings.chatFontSize ?? settings.fontSize;
	// 会话正文行距（#547）：三档 dataset，CSS 只覆盖 --line-height-chat；代码块/表格另钉固定值。
	root.dataset.chatLineHeight = settings.chatLineHeight;
	root.dataset.inputFontSize = settings.inputFontSize ?? settings.fontSize;
	// 旧属性保留，兼容外部依赖或测试仍读取 dataset.fontSize 的场景
	root.dataset.fontSize = settings.fontSize;
}

/**
 * 应用外观域：明暗/时间表主题解析、data 属性应用、壁纸与自定义皮肤 token 注入、
 * 字号/字体 data 属性与自定义字体注入、i18n locale 与 document.lang 同步。
 * 全部副作用自包含，无返回值；settings 变化即重算（纯函数 of props）。
 */
export function useAppAppearance({ settings, systemLanguage, settingsLoaded }: { settings: AppSettings; systemLanguage: string | null; settingsLoaded: boolean }): void {
	// 启动默认值和首次权威 settings 都直接应用；只有此后用户/系统触发的切换才播放动画。
	const hasAppliedAuthoritativeAppearanceRef = useRef(false);
	// 系统明暗（prefers-color-scheme）与跟随时间当前时刻提为 state：驱动 resolvedTheme 重算。
	const [systemPrefersDark, setSystemPrefersDark] = useState(() => Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches));
	const [scheduleNow, setScheduleNow] = useState<Date | null>(null);
	const resolvedTheme = resolveAppColorScheme({
		theme: settings.theme,
		themeScheduleLightStart: settings.themeScheduleLightStart,
		themeScheduleDarkStart: settings.themeScheduleDarkStart,
		systemPrefersDark,
		now: scheduleNow ?? undefined,
	});

	const resolvedLocale = resolveLocale(settings.language, systemLanguage ?? undefined);
	// 词典按需加载后，切语言可能要先加载另一份 chunk：已加载时仍同步生效（绘制前），
	// 未加载时先 set（t() 回退 zh-CN），加载完再 set 一次并强制重渲染让文案落地。
	const [, bumpLocaleRender] = useReducer((n: number) => n + 1, 0);
	// i18n 是模块级单例：切语言属于外部系统副作用，必须放 effect（渲染期直写在 StrictMode 双渲染下会与其他实例竞态）；
	// 用 useLayoutEffect 保证已加载语言在首帧绘制前生效，避免旧语言闪一帧。
	useLayoutEffect(() => {
		let cancelled = false;
		setI18nLocale(resolvedLocale);
		if (isI18nLocaleLoaded(resolvedLocale)) return;
		void ensureI18nLocale(resolvedLocale)
			.catch(() => undefined)
			.then(() => {
				if (cancelled) return;
				setI18nLocale(resolvedLocale);
				bumpLocaleRender();
			});
		return () => {
			cancelled = true;
		};
	}, [resolvedLocale]);

	useEffect(() => {
		document.documentElement.lang = resolvedLocale;
	}, [resolvedLocale]);

	useEffect(() => {
		// 系统明暗翻转 → setState；resolvedTheme 重算驱动下方外观应用与壁纸注入两个 effect 重跑。
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		if (!media?.addEventListener) return;
		const onChange = () => setSystemPrefersDark(Boolean(media.matches));
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, []);

	useEffect(() => {
		// 跟随时间：睡到下一次浅色/暗色边界，到点刷新 scheduleNow 驱动重解析，避免每分钟轮询。
		if (settings.theme !== "schedule") return;
		let timer: number | undefined;
		const arm = () => {
			const delay = msUntilNextThemeBoundary(new Date(), settings.themeScheduleLightStart, settings.themeScheduleDarkStart);
			timer = window.setTimeout(() => {
				setScheduleNow(new Date());
				arm();
			}, delay);
		};
		arm();
		return () => {
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [settings.theme, settings.themeScheduleLightStart, settings.themeScheduleDarkStart]);

	// IPC 每次回读 settings（例如切换/新建会话或保存无关字段）都会返回全新的对象引用；
	// 依赖数组若直接放 customTheme / customThemeOverrides 对象本身，内容未变也会重跑外观
	// effect 并触发整窗 startViewTransition，过渡期内 ::view-transition 会吞掉指针命中。
	const customThemeKey = settings.customTheme ? JSON.stringify(settings.customTheme) : "";
	const customThemeOverridesKey = Object.keys(settings.customThemeOverrides ?? {}).length > 0 ? JSON.stringify(settings.customThemeOverrides) : "";

	// 外观属性（data-theme/appearance/palette/accent）+ 自定义主题覆盖 + 壁纸 token
	// 必须在同一个 apply() 回调内原子顺序执行：
	// `applyAppearanceWithTransition` 在启用 View Transition 时会**异步**执行回调。
	// 若把壁纸注入拆成第二个同步 effect，它会在 `startViewTransition` 改写 data-theme
	// 之前就调 `getComputedStyle(root)` 采样 `--color-bg-app`，把旧主题的纯黑/纯白底色
	// 烤死到新主题的 `--wallpaper-base` 与 `--color-bg-*` 上，导致暗↔亮切换后出现
	// 黑字压黑底或白字压白底。合并后新旧快照与采样顺序始终严格一致。
	useEffect(() => {
		const root = document.documentElement;
		const isDark = resolvedTheme === "dark";
		const apply = () => {
			applyAppearanceAttributes(document.documentElement, settings, systemPrefersDark);
			applyCustomThemeTokens(root, settings, isDark);
			applyWallpaperTokens(root, settings, isDark);
		};
		// 启动默认值 → 权威 settings 的两次应用都不做页面快照；否则窗口尚未激活时
		// Chromium 会跳过动画，并把 ready rejection 泄漏成全局「未处理异常」。
		applyAppearanceWithTransition({
			host: document,
			apply,
			settingsLoaded,
			hasAppliedAuthoritativeAppearance: hasAppliedAuthoritativeAppearanceRef.current,
			prefersReducedMotion: Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches),
		});
		if (settingsLoaded) hasAppliedAuthoritativeAppearanceRef.current = true;
		// resolvedTheme 必须进依赖：系统明暗翻转/时间边界到达时外观属性与壁纸 inline token
		// 要按新明暗重算，否则上一主题烤进的 color-mix 基色焊死在 root.style 上（issue #297）
		// eslint-disable-next-line react-hooks/exhaustive-deps -- settings 是整对象入参，列全字段反而脆弱；与既有行为一致
	}, [
		resolvedTheme,
		settings.theme,
		settings.themeScheduleLightStart,
		settings.themeScheduleDarkStart,
		settings.accent,
		settings.themeStyle,
		settings.themePalette,
		settings.fileIconTheme,
		settings.fileIconSize,
		customThemeKey,
		customThemeOverridesKey,
		settings.backgroundImage,
		settings.backgroundImageOpacity,
		settings.weWorkshopDir,
		settings.weWallpaperId,
		settingsLoaded,
		systemPrefersDark,
	]);

	// 字号与命名字体预设由 data 属性选择 CSS token；只有 custom 字体需要注入用户输入。
	useEffect(() => {
		const root = document.documentElement;
		applyFontSizeAttributes(root, settings);
		root.dataset.fontBase = settings.fontFamilyBase;
		root.dataset.fontMono = settings.fontFamilyMono;
		// 会话内 Markdown 代码块换行：CSS 只认 data 属性，别把布尔值写成 "true"/"false"
		root.dataset.codeBlockWrap = settings.codeBlockWordWrap === true ? "on" : "off";
		// 侧栏滚动条：off 时 CSS 才隐藏（settings.sidebarShowScrollbar，默认显示）
		root.dataset.sidebarScrollbar = settings.sidebarShowScrollbar === false ? "off" : "on";
		// 减弱动效：CSS 只认 data-motion="reduced"（不认 "true"），全局降级见 styles/tailwind.css。
		// 放在 dataset 而不是逐组件传 prop：全仓 20+ 处动效只需一处开关就知道该不该停。
		root.dataset.motion = settings.reduceMotion === true ? "reduced" : "on";

		// 字体族：主题包字体 + 用户显式自定义字体（CJK 回退、覆盖顺序）统一在
		// applyFontFamilyTokens 里算，这里只负责在字体设置变化时重算一次。
		applyFontFamilyTokens(root, settings, resolvedTheme === "dark");
	}, [
		settings.fontSize,
		settings.uiFontSize,
		settings.tabBarFontSize,
		settings.chatFontSize,
		settings.chatLineHeight,
		settings.inputFontSize,
		settings.fontFamilyBase,
		settings.fontFamilyBaseCustom,
		settings.fontFamilyMono,
		settings.fontFamilyMonoCustom,
		settings.codeBlockWordWrap,
		settings.reduceMotion,
		settings.themePalette,
		settings.sidebarShowScrollbar,
		customThemeKey,
		resolvedTheme,
	]);
}
