import { tr } from "../i18n";
import { DEFAULT_FONT_MONO, DEFAULT_FONT_SANS, DEFAULT_THEME, LAYOUT, MOTION, THEME_OPTIONS, normalizeThemeId, paletteFor, type Palette, type ThemeId } from "../theme";
import { DEFAULT_FONT_CHOICE, fontStack, normalizeFontChoice } from "./fontModel";
import { AI_PLUGIN_IDS, AI_PLUGIN_INFO } from "./aiWorkflows";
import { readContributions, type Contributions } from "./contributions";

/** 「外观」及其各设置项在 uiPluginPrefs 中的存储键。 */
export const APPEARANCE_PLUGIN = "pideck.appearance";
export const THEME_PLUGIN = "pideck.appearance.theme";
export const BACKGROUND_PLUGIN = "pideck.appearance.background";
export const TRANSPARENCY_PLUGIN = "pideck.appearance.transparency";
export const MOTION_PLUGIN = "pideck.appearance.motion";
export const TABS_PLUGIN = "pideck.appearance.tabs";
export const TAB_WIDTH_PLUGIN = "pideck.appearance.tab-width";
export const CONTENT_WIDTH_PLUGIN = "pideck.appearance.content-width";
export const FONT_SANS_PLUGIN = "pideck.appearance.font-sans";
export const FONT_MONO_PLUGIN = "pideck.appearance.font-mono";

export const APPEARANCE_PREF_KEYS = [
  THEME_PLUGIN,
  BACKGROUND_PLUGIN,
  TRANSPARENCY_PLUGIN,
  MOTION_PLUGIN,
  TABS_PLUGIN,
  TAB_WIDTH_PLUGIN,
  CONTENT_WIDTH_PLUGIN,
  FONT_SANS_PLUGIN,
  FONT_MONO_PLUGIN,
] as const;

const LEGACY_PREF_MAP: Record<string, string> = {
  "pideck.theme": THEME_PLUGIN,
  "pideck.motion": MOTION_PLUGIN,
  "pideck.tabs": TABS_PLUGIN,
  "pideck.tab-width": TAB_WIDTH_PLUGIN,
  "pideck.content-width": CONTENT_WIDTH_PLUGIN,
};

export type TabOpenMode = "fixed" | "preview";
export type PluginPrefs = Record<string, { enabled: boolean; choice: string }>;
export interface PluginFiles { manifests: unknown[]; errors: string[] }
export type MotionLevel = "off" | "normal" | "ultimate";
export type Channel = "typing" | "window" | "tab";
export const durations = {
  off: { typing: 0, window: 0, tab: 0 },
  normal: { typing: MOTION.fast, window: MOTION.base, tab: MOTION.fast },
  ultimate: { typing: MOTION.slow, window: MOTION.slow, tab: MOTION.base },
};

interface Choice {
  id: string;
  label: string;
  theme?: ThemeId;
  colors?: Partial<Palette>;
  motion?: Partial<Record<Channel, MotionLevel>>;
  titleBadge?: string;
  commands?: string[];
}
export interface Plugin {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  choices: Choice[];
  permissions?: string[];
  contributes?: Contributions;
}

const APPEARANCE_DESC = "主题配色、界面与代码字体、界面动效和标签布局集中在这里调整，更改立即生效并自动保存。";

const builtins: Plugin[] = [
  {
    id: APPEARANCE_PLUGIN, builtin: true, name: "外观",
    get description() { return tr(APPEARANCE_DESC); },
    choices: [],
  },
  ...AI_PLUGIN_IDS.map((id): Plugin => ({ id, builtin: true, ...AI_PLUGIN_INFO[id], choices: [] })),
];

/** 兼容旧的五个内置插件 id：映射到外观插件的子键。 */
export function canonicalPrefId(id: string): string {
  return LEGACY_PREF_MAP[id] ?? id;
}

/** 把旧版 5 个独立内置插件的 uiPluginPrefs 合并迁移到新外观子键；新键优先，旧键删除。 */
export function migratePluginPrefs(raw: PluginPrefs): PluginPrefs {
  const next: PluginPrefs = { ...raw };
  for (const [legacy, target] of Object.entries(LEGACY_PREF_MAP)) {
    if (next[target] === undefined && next[legacy] !== undefined) next[target] = next[legacy];
    delete next[legacy];
  }
  return next;
}

const choiceIds = (values: readonly string[]) => new Set(values);

const VALID_CHOICES: Record<string, Set<string>> = {
  [THEME_PLUGIN]: choiceIds(THEME_OPTIONS.map(({ id }) => id)),
  [MOTION_PLUGIN]: choiceIds(["off", "normal", "ultimate"]),
  [TABS_PLUGIN]: choiceIds(["fixed", "preview"]),
  [TAB_WIDTH_PLUGIN]: choiceIds(["standard", "compact", "wide"]),
  [CONTENT_WIDTH_PLUGIN]: choiceIds(["standard", "wide", "full"]),
};

export function isAppearancePrefKey(id: string): boolean {
  return (APPEARANCE_PREF_KEYS as readonly string[]).includes(id);
}

/** 校验外观子键的 choice；字体键接受 "default" 或清洗后的字体族名（返回清洗后的字符串）。 */
export function cleanAppearanceChoice(key: string, choice: string): string | null {
  if (key === TRANSPARENCY_PLUGIN) return /^(100|[1-9]?\d)$/.test(choice) ? choice : null;
  if (key === BACKGROUND_PLUGIN) {
    if (choice === "none") return choice;
    return choice.length <= 4096 && !/[\x00-\x1f\x7f]/.test(choice)
      && /^(?:[a-z]:[\\/]|\/(?!\/)).+\.(?:png|jpe?g|webp)$/i.test(choice) ? choice : null;
  }
  if (key === FONT_SANS_PLUGIN || key === FONT_MONO_PLUGIN) {
    const value = normalizeFontChoice(choice);
    // normalizeFontChoice 对非法输入回退 default；显式输入非法值时应拒绝而非静默改默认。
    if (choice !== DEFAULT_FONT_CHOICE && value === DEFAULT_FONT_CHOICE) return null;
    return value;
  }
  return VALID_CHOICES[key]?.has(choice) ? choice : null;
}

export function defaultAppearanceChoice(key: string): string {
  if (key === BACKGROUND_PLUGIN) return "none";
  if (key === TRANSPARENCY_PLUGIN) return "88";
  if (key === MOTION_PLUGIN) return "normal";
  if (key === THEME_PLUGIN) return DEFAULT_THEME;
  if (key === FONT_SANS_PLUGIN || key === FONT_MONO_PLUGIN) return DEFAULT_FONT_CHOICE;
  return key === TABS_PLUGIN ? "fixed" : "standard";
}

function subChoice(prefs: PluginPrefs, key: string, fallback: string): string {
  const saved = prefs[key];
  if (!saved || saved.enabled === false) return fallback;
  return cleanAppearanceChoice(key, saved.choice) ?? fallback;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function safeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(value) && value !== "constructor" && value !== "prototype";
}
function line(value: unknown, max: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
}
// Only inert data crosses this boundary. No component props, asset URLs, actions or code.
function readChoice(value: unknown, allowCommands = false): Choice {
  if (!object(value) || !safeId(value.id) || !line(value.label, 24)) throw Error("选项标识或名称无效");
  const choice: Choice = { id: value.id, label: value.label };
  for (const [key, entry] of Object.entries(value)) {
    if (key === "id" || key === "label") continue;
    if (key === "commands" && allowCommands) {
      if (!Array.isArray(entry) || entry.some((command) => !safeId(command))) throw Error("选项命令列表无效");
      choice.commands = entry as string[];
    } else if (allowCommands) throw Error("不支持的选项字段");
    else if (key === "colors" && object(entry)) {
      const colors: Partial<Palette> = {};
      for (const [token, color] of Object.entries(entry)) {
        if (token !== "brand" && token !== "brandHover" && token !== "onBrand" && token !== "brandSoft" && token !== "brandBorder" && token !== "rail" && token !== "canvas" && token !== "paper") throw Error("不支持的配色令牌");
        if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) throw Error("颜色应为 #RRGGBB");
        colors[token] = color;
      }
      if (Object.keys(colors).length) choice.colors = colors;
    } else if (key === "motion" && object(entry)) {
      const motion: Choice["motion"] = {};
      for (const [channel, level] of Object.entries(entry)) {
        if (channel !== "typing" && channel !== "window" && channel !== "tab") throw Error("未知动效类型");
        if (level !== "off" && level !== "normal" && level !== "ultimate") throw Error("未知动效级别");
        motion[channel] = level;
      }
      if (Object.keys(motion).length) choice.motion = motion;
    } else if (key === "titleBadge" && line(entry, 16)) choice.titleBadge = entry;
    else throw Error("不支持的选项字段");
  }
  if (!choice.colors && !choice.motion && !choice.titleBadge && !choice.commands) throw Error("没有可用的界面扩展");
  return choice;
}

export function registerPlugins(files?: PluginFiles) {
  const plugins = [...builtins];
  const errors = [...(files?.errors ?? [])];
  const invalid: { id: string | null; index: number; message: string }[] = [];
  for (const [i, raw] of (files?.manifests ?? []).entries()) {
    const id = object(raw) && safeId(raw.id) ? raw.id : null;
    try {
      if (!object(raw) || (raw.apiVersion !== 1 && raw.apiVersion !== 2)) throw Error("仅支持 apiVersion 1 或 2");
      const version = raw.apiVersion;
      const allowed = version === 1 ? ["apiVersion", "id", "name", "description", "choices"] : ["apiVersion", "id", "name", "description", "contributes", "permissions", "choices"];
      if (Object.keys(raw).some((key) => !allowed.includes(key))) throw Error("不支持的清单字段");
      if (!id || id.startsWith("pideck.") || plugins.some((plugin) => plugin.id === id)) throw Error("标识无效、重复或保留");
      if (!line(raw.name, 32) || !line(raw.description, 120)) throw Error("名称或说明无效");
      if (version === 1) {
        if (!Array.isArray(raw.choices) || raw.choices.length < 1 || raw.choices.length > 8) throw Error("需要 1–8 个选项");
        const choices = raw.choices.map((choice) => readChoice(choice));
        if (new Set(choices.map((choice) => choice.id)).size !== choices.length) throw Error("选项标识重复");
        plugins.push({ id, name: raw.name, description: raw.description, builtin: false, choices });
      } else {
        const allowed = ["composer.insert", "storage.project", "context.project", "context.session"];
        if (raw.permissions !== undefined && (!Array.isArray(raw.permissions) || raw.permissions.some(permission => !allowed.includes(permission)) ||
            new Set(raw.permissions).size !== raw.permissions.length)) throw Error("插件权限无效或重复");
        const permissions = (raw.permissions ?? []) as string[];
        const contributes = readContributions(raw.contributes, permissions);
        const choicesRaw = raw.choices;
        let choices: Choice[] = [{ id: "default", label: "默认" }];
        if (choicesRaw !== undefined) {
          if (!Array.isArray(choicesRaw) || choicesRaw.length < 1 || choicesRaw.length > 8) throw Error("需要 1–8 个选项");
          choices = choicesRaw.map((choice) => readChoice(choice, true));
          if (new Set(choices.map((choice) => choice.id)).size !== choices.length) throw Error("选项标识重复");
          for (const choice of choices) {
            const ids = choice.commands;
            if (!ids?.length || new Set(ids).size !== ids.length) throw Error("选项命令列表无效");
            if (ids.some(cmd => !contributes.commands.some(c => c.id === cmd && c.locations.length))) throw Error("选项只能引用有入口的命令");
          }
        }
        plugins.push({ id, name: raw.name, description: raw.description, builtin: false, choices, permissions, contributes });
      }
    } catch (error) {
      invalid.push({ id, index: i + 1, message: error instanceof Error ? error.message : "清单无效" });
    }
  }
  return { plugins, get errors() {
    return [...new Set([...errors, ...invalid.map(({ id, index, message }) =>
      tr("%{plugin}：%{error}", { plugin: id ?? tr("插件 %{count}", { count: index }), error: tr(message) }))])];
  } };
}

export function preference(plugin: Plugin, prefs: PluginPrefs) {
  if (plugin.id === APPEARANCE_PLUGIN) return { enabled: true, choice: { id: "custom", label: tr("外观") } };
  const saved = prefs[plugin.id];
  const selected = saved?.choice;
  const choice = plugin.choices.find((item) => item.id === selected) ?? plugin.choices[0];
  return { enabled: saved?.enabled ?? plugin.builtin, choice };
}

export function resolveAppearance(prefs: PluginPrefs) {
  const theme = normalizeThemeId(subChoice(prefs, THEME_PLUGIN, DEFAULT_THEME));
  const background = subChoice(prefs, BACKGROUND_PLUGIN, "none");
  const transparency = Number(subChoice(prefs, TRANSPARENCY_PLUGIN, defaultAppearanceChoice(TRANSPARENCY_PLUGIN)));
  const motionLevel = subChoice(prefs, MOTION_PLUGIN, "normal") as MotionLevel;
  const motionEnabled = prefs[MOTION_PLUGIN]?.enabled !== false && motionLevel !== "off";
  const motion: Record<Channel, MotionLevel> = motionEnabled
    ? { typing: motionLevel, window: motionLevel, tab: motionLevel }
    : { typing: "off", window: "off", tab: "off" };
  const tabMode = subChoice(prefs, TABS_PLUGIN, "fixed");
  const tabWidthId = subChoice(prefs, TAB_WIDTH_PLUGIN, "standard");
  const tabWidths = LAYOUT.sessionTabWidths[tabWidthId === "compact" || tabWidthId === "wide" ? tabWidthId : "standard"];
  const contentChoice = subChoice(prefs, CONTENT_WIDTH_PLUGIN, "standard");
  const contentMax = contentChoice === "full" ? undefined : contentChoice === "wide" ? LAYOUT.contentWide : LAYOUT.contentMax;
  const fontSansFamily = normalizeFontChoice(prefs[FONT_SANS_PLUGIN]?.choice);
  const fontMonoFamily = normalizeFontChoice(prefs[FONT_MONO_PLUGIN]?.choice);
  return {
    theme,
    backgroundPath: background === "none" ? "" : background,
    transparency,
    motion,
    motionEnabled,
    tabOpenMode: (tabMode === "preview" ? "preview" : "fixed") as TabOpenMode,
    layout: { tabMaxWidth: tabWidths.regular, pinnedTabMaxWidth: tabWidths.pinned, contentMax: contentMax as number | undefined },
    fontSansFamily,
    fontMonoFamily,
    fontSans: fontStack(fontSansFamily, DEFAULT_FONT_SANS),
    fontMono: fontStack(fontMonoFamily, DEFAULT_FONT_MONO),
  };
}

/** Recompute from defaults, so disabling/removing a local plugin cannot leave stale contributions. */
export function resolvePlugins(plugins: Plugin[], prefs: PluginPrefs) {
  const base = resolveAppearance(prefs);
  let theme = base.theme;
  const colors: Partial<Palette> = {};
  let titleBadge = "";
  const motion: Record<Channel, MotionLevel> = { ...base.motion };
  const motionEnabled = base.motionEnabled;
  for (const plugin of plugins) {
    if (!plugin.choices.length) continue;
    const { enabled, choice } = preference(plugin, prefs);
    if (!enabled) continue;
    if (choice.theme) theme = choice.theme;
    if (choice.titleBadge) titleBadge = choice.titleBadge;
    if (choice.colors) Object.assign(colors, choice.colors);
    if (motionEnabled && choice.motion) Object.assign(motion, choice.motion);
  }
  const key = theme + JSON.stringify(colors) + "|" + base.fontSans + "|" + base.fontMono;
  return {
    theme,
    palette: { ...paletteFor(theme), ...colors },
    backgroundPath: base.backgroundPath,
    transparency: base.transparency,
    key,
    titleBadge,
    motion,
    tabOpenMode: base.tabOpenMode,
    layout: base.layout,
    fontSansFamily: base.fontSansFamily,
    fontMonoFamily: base.fontMonoFamily,
    fontSans: base.fontSans,
    fontMono: base.fontMono,
  };
}
