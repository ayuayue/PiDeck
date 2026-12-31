import { tr } from "../i18n";
import { DEFAULT_THEME, LAYOUT, MOTION, THEME_OPTIONS, paletteFor, type Palette, type ThemeId } from "../theme";

export const THEME_PLUGIN = "pideck.theme";
export const MOTION_PLUGIN = "pideck.motion";
export const TABS_PLUGIN = "pideck.tabs";
export const TAB_WIDTH_PLUGIN = "pideck.tab-width";
export const CONTENT_WIDTH_PLUGIN = "pideck.content-width";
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
}
export interface Plugin {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  choices: Choice[];
}

const builtins: Plugin[] = [
  {
    id: THEME_PLUGIN, builtin: true, name: "工作台主题",
    description: "设置工作台、侧栏和对话框的配色。停用后恢复亮白色。",
    choices: THEME_OPTIONS.map(({ id, label }) => ({ id, label, theme: id })),
  },
  {
    id: MOTION_PLUGIN, builtin: true, name: "界面动效",
    description: "输入时点亮边框（极致档启用平滑光标与拖影），打开和关闭窗口、切换标签时平滑过渡。",
    choices: (["off", "normal", "ultimate"] as const).map((level) => ({
      id: level, label: { normal: "一般", off: "关闭", ultimate: "极致" }[level],
      motion: { typing: level, window: level, tab: level },
    })),
  },
  {
    id: TABS_PLUGIN, builtin: true, name: "标签打开方式",
    description: "固定打开保留每个会话；预览打开复用临时标签，双击标签或开始输入后保留。停用后恢复固定打开。",
    choices: [{ id: "fixed", label: "固定" }, { id: "preview", label: "预览" }],
  },
  {
    id: TAB_WIDTH_PLUGIN, builtin: true, name: "标签宽度",
    description: "调整单个会话标签的最大宽度，长标题自动省略；固定标签更紧凑。停用后恢复标准宽度。",
    choices: [{ id: "standard", label: "标准" }, { id: "compact", label: "紧凑" }, { id: "wide", label: "宽松" }],
  },
  {
    id: CONTENT_WIDTH_PLUGIN, builtin: true, name: "会话宽度",
    description: "正文、输入框与交互卡片共用宽度上限；铺满当前中栏，保留边距。左右分栏仍可拖拽。停用后恢复标准。",
    choices: [{ id: "standard", label: "标准 720" }, { id: "wide", label: "宽屏 960" }, { id: "full", label: "铺满" }],
  },
];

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
function readChoice(value: unknown): Choice {
  if (!object(value) || !safeId(value.id) || !line(value.label, 24)) throw Error("选项标识或名称无效");
  const choice: Choice = { id: value.id, label: value.label };
  for (const [key, entry] of Object.entries(value)) {
    if (key === "id" || key === "label") continue;
    if (key === "colors" && object(entry)) {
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
  if (!choice.colors && !choice.motion && !choice.titleBadge) throw Error("没有可用的界面扩展");
  return choice;
}

export function registerPlugins(files?: PluginFiles) {
  const plugins = [...builtins];
  const errors = [...(files?.errors ?? [])];
  const invalid: { id: string | null; index: number; message: string }[] = [];
  for (const [i, raw] of (files?.manifests ?? []).entries()) {
    const id = object(raw) && safeId(raw.id) ? raw.id : null;
    try {
      if (!object(raw) || raw.apiVersion !== 1) throw Error("仅支持 apiVersion 1");
      if (Object.keys(raw).some((key) => !["apiVersion", "id", "name", "description", "choices"].includes(key))) throw Error("不支持的清单字段");
      if (!id || id.startsWith("pideck.") || plugins.some((plugin) => plugin.id === id)) throw Error("标识无效、重复或保留");
      if (!line(raw.name, 32) || !line(raw.description, 120)) throw Error("名称或说明无效");
      if (!Array.isArray(raw.choices) || raw.choices.length < 1 || raw.choices.length > 8) throw Error("需要 1–8 个选项");
      const choices = raw.choices.map(readChoice);
      if (new Set(choices.map((choice) => choice.id)).size !== choices.length) throw Error("选项标识重复");
      plugins.push({ id, name: raw.name, description: raw.description, builtin: false, choices });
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
  const saved = prefs[plugin.id];
  const selected = saved?.choice ?? (plugin.id === MOTION_PLUGIN ? "normal" : undefined);
  const choice = plugin.choices.find((item) => item.id === selected) ?? plugin.choices[0];
  return { enabled: saved?.enabled ?? plugin.builtin, choice };
}

/** Recompute from defaults, so disabling/removing a plugin cannot leave stale contributions. */
export function resolvePlugins(plugins: Plugin[], prefs: PluginPrefs) {
  let theme = DEFAULT_THEME;
  const colors: Partial<Palette> = {};
  let titleBadge = "";
  let tabOpenMode: TabOpenMode = "fixed";
  let tabWidths: { regular: number; pinned: number } = LAYOUT.sessionTabWidths.standard;
  let contentMax: number | undefined = LAYOUT.contentMax;
  const motion: Record<Channel, MotionLevel> = { typing: "off", window: "off", tab: "off" };
  let motionEnabled = false;
  for (const plugin of plugins) {
    const { enabled, choice } = preference(plugin, prefs);
    if (!enabled) continue;
    if (plugin.id === TABS_PLUGIN) tabOpenMode = choice.id === "preview" ? "preview" : "fixed";
    if (plugin.id === TAB_WIDTH_PLUGIN) {
      tabWidths = LAYOUT.sessionTabWidths[choice.id === "compact" || choice.id === "wide" ? choice.id : "standard"];
    }
    if (plugin.id === CONTENT_WIDTH_PLUGIN) {
      contentMax = choice.id === "full" ? undefined : choice.id === "wide" ? LAYOUT.contentWide : LAYOUT.contentMax;
    }
    if (choice.theme) theme = choice.theme;
    if (choice.titleBadge) titleBadge = choice.titleBadge;
    if (choice.colors) Object.assign(colors, choice.colors);
    if (plugin.id === MOTION_PLUGIN) motionEnabled = choice.id !== "off";
    if (motionEnabled && choice.motion) Object.assign(motion, choice.motion);
  }
  return { theme, palette: { ...paletteFor(theme), ...colors }, key: theme + JSON.stringify(colors), titleBadge, motion, tabOpenMode,
    layout: { tabMaxWidth: tabWidths.regular, pinnedTabMaxWidth: tabWidths.pinned, contentMax } };
}
