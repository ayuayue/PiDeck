/**
 * PiDeck · Ink Workbench 设计令牌（NSH 重构版）
 *
 * 温暖纸白 / 曜石黑墨阶 + 极克制的赤陶品牌强调色（与 P 字标橙芯同源）、
 * 透明墨线、纸白浮卡（仅 Composer 与激活胶囊轻浮）、连续超椭圆圆角（squircle）、
 * 社论衬线展示标题 + 清晰系统正文。
 */

import { setTheme } from "nsh";
import manifest from "../nsh.json";
import { tr } from "./i18n";
import geistBold from "../assets/fonts/Geist-Bold.woff2";
import geistMedium from "../assets/fonts/Geist-Medium.woff2";
import geistRegular from "../assets/fonts/Geist-Regular.woff2";
import geistSemiBold from "../assets/fonts/Geist-SemiBold.woff2";
import geistMonoMedium from "../assets/fonts/GeistMono-Medium.woff2";
import geistMonoRegular from "../assets/fonts/GeistMono-Regular.woff2";
import geistMonoSemiBold from "../assets/fonts/GeistMono-SemiBold.woff2";
import pideckSansSCBold from "../assets/fonts/PiDeckSansSC-Bold.woff2";
import pideckSansSCMedium from "../assets/fonts/PiDeckSansSC-Medium.woff2";
import pideckSansSCRegular from "../assets/fonts/PiDeckSansSC-Regular.woff2";
import pideckSansSCSemiBold from "../assets/fonts/PiDeckSansSC-SemiBold.woff2";

// 保持各字重静态字体被打包并注册到同一字体族（Windows RichEdit 不兼容私有可变字体）。
// 中文随包 Noto Sans SC 子集（GB2312 + 常用标点符号，4 个静态字重约 4 MB，三端字形一致）；
// 子集外的生僻字/扩展区仍回退到系统字体。子集脚本见 scripts/subset-pideck-sans-sc.py。
const _registeredFontFaces = [
  geistMedium,
  geistSemiBold,
  geistBold,
  geistMonoMedium,
  geistMonoSemiBold,
  pideckSansSCMedium,
  pideckSansSCSemiBold,
  pideckSansSCBold,
];
void _registeredFontFaces;

export interface Palette {
  paper: string;
  rail: string;
  canvas: string;
  canvasRaised: string;
  ash: string;
  ashHover: string;
  ashActive: string;
  ink: string;
  inkStrong: string;
  inkSoft: string;
  charcoal: string;
  slate: string;
  graphite: string;
  mist: string;
  hairline: string;
  hairlineStrong: string;
  hairlineBold: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  brand: string;
  brandHover: string;
  onBrand: string;
  brandSoft: string;
  brandBorder: string;
  danger: string;
  dangerBg: string;
  success: string;
  successBg: string;
  warning: string;
  warningBg: string;
  warningBorder: string;
  /** 会话运行中/启动中统一状态点颜色（明快黄色）。 */
  statusRunning: string;
  info: string;
  thinking: string;
  thinkingBg: string;
  codeSurface: string;
  codeInk: string;
  bubbleBorder: string;
  bubbleBg: string;
  shadowComposer: string;
  shadowComposerLift: string;
  shadowSegment: string;
  shadowCard: string;
  shadowPopover: string;
  shadowModal: string;
  scrollThumb: string;
  overlay: string;
}

export type ThemeId = "bright-white" | "light" | "parchment" | "spring-red" | "dark";

export interface ThemeOption {
  id: ThemeId;
  label: string;
  desc: string;
  scheme: "light" | "dark";
  swatch: string;
  railSwatch: string;
}

export const DEFAULT_THEME: ThemeId = "bright-white";

export const THEME_OPTIONS: ThemeOption[] = [
  { id: "bright-white", label: "亮白色", desc: "纯净白底，清晰利落", scheme: "light", swatch: "#ffffff", railSwatch: "#f7f7f8" },
  { id: "light", label: "亮色", desc: "柔和中性灰白，层次分明", scheme: "light", swatch: "#f8f9fb", railSwatch: "#eef0f4" },
  { id: "parchment", label: "羊毛纸", desc: "温润纸白，柔和护眼", scheme: "light", swatch: "#faf9f6", railSwatch: "#f3f2ee" },
  { id: "spring-red", label: "春节红", desc: "朱红点金，暖白宣纸", scheme: "light", swatch: "#fff8ec", railSwatch: "#ffe2d4" },
  { id: "dark", label: "暗色", desc: "曜石黑墨阶，低眩光", scheme: "dark", swatch: "#1a1917", railSwatch: "#141413" },
];

export function normalizeThemeId(value?: string | null): ThemeId {
  return THEME_OPTIONS.find((item) => item.id === value)?.id ?? DEFAULT_THEME;
}

export function themeOption(id: ThemeId): ThemeOption {
  return THEME_OPTIONS.find((item) => item.id === id) ?? THEME_OPTIONS[0];
}

export const BRIGHT_WHITE: Palette = {
  paper: "#ffffff",
  rail: "#f7f7f8",
  canvas: "#ffffff",
  canvasRaised: "#fafafa",
  ash: "#f1f2f4",
  ashHover: "#e8eaed",
  ashActive: "#dfe2e7",
  ink: "#111317",
  inkStrong: "#090a0c",
  inkSoft: "#e5e7eb",
  charcoal: "#1f2329",
  slate: "#4b525c",
  graphite: "#666e7a",
  mist: "#939ba7",
  hairline: "rgba(13,13,13,0.075)",
  hairlineStrong: "rgba(13,13,13,0.12)",
  hairlineBold: "rgba(13,13,13,0.18)",
  accent: "#111317",
  accentSoft: "rgba(17,19,23,0.05)",
  accentBorder: "rgba(17,19,23,0.18)",
  brand: "#c9512a",
  brandHover: "#b24420",
  onBrand: "#fefefe",
  brandSoft: "rgba(201,81,42,0.08)",
  brandBorder: "rgba(201,81,42,0.26)",
  danger: "#dc2626",
  dangerBg: "rgba(220,38,38,0.075)",
  success: "#16794b",
  successBg: "rgba(22,121,75,0.08)",
  warning: "#b45309",
  warningBg: "rgba(180,83,9,0.08)",
  warningBorder: "rgba(180,83,9,0.24)",
  statusRunning: "#e5a00d",
  info: "#2563eb",
  thinking: "#7c5cbf",
  thinkingBg: "rgba(124,92,191,0.07)",
  codeSurface: "#f7f7f8",
  codeInk: "#1f2329",
  bubbleBorder: "rgba(13,13,13,0.08)",
  bubbleBg: "#f3f4f6",
  shadowComposer: "0 1px 2px rgba(15,23,42,0.04), 0 4px 16px rgba(15,23,42,0.05)",
  shadowComposerLift: "0 2px 6px rgba(15,23,42,0.06), 0 12px 32px rgba(15,23,42,0.08)",
  shadowSegment: "0 1px 2px rgba(15,23,42,0.08), 0 0 0 0.5px rgba(15,23,42,0.04)",
  shadowCard: "0 1px 2px rgba(15,23,42,0.04)",
  shadowPopover: "0 4px 12px rgba(15,23,42,0.08), 0 16px 36px rgba(15,23,42,0.12)",
  shadowModal: "0 8px 24px rgba(15,23,42,0.12), 0 28px 64px rgba(15,23,42,0.18)",
  scrollThumb: "rgba(13,13,13,0.15)",
  overlay: "rgba(15,23,42,0.26)",
};

export const LIGHT: Palette = {
  paper: "#ffffff",
  rail: "#eef0f4",
  canvas: "#f8f9fb",
  canvasRaised: "#f3f5f8",
  ash: "#e7eaf0",
  ashHover: "#dde1ea",
  ashActive: "#d2d7e2",
  ink: "#14171c",
  inkStrong: "#0b0d11",
  inkSoft: "#e2e6ee",
  charcoal: "#22262e",
  slate: "#4e5562",
  graphite: "#68707e",
  mist: "#959dac",
  hairline: "rgba(13,13,13,0.075)",
  hairlineStrong: "rgba(13,13,13,0.12)",
  hairlineBold: "rgba(13,13,13,0.18)",
  accent: "#14171c",
  accentSoft: "rgba(20,23,28,0.055)",
  accentBorder: "rgba(20,23,28,0.18)",
  brand: "#c9512a",
  brandHover: "#b24420",
  onBrand: "#fefefe",
  brandSoft: "rgba(201,81,42,0.08)",
  brandBorder: "rgba(201,81,42,0.26)",
  danger: "#dc2626",
  dangerBg: "rgba(220,38,38,0.075)",
  success: "#16794b",
  successBg: "rgba(22,121,75,0.08)",
  warning: "#b45309",
  warningBg: "rgba(180,83,9,0.08)",
  warningBorder: "rgba(180,83,9,0.24)",
  statusRunning: "#e5a00d",
  info: "#2563eb",
  thinking: "#7c5cbf",
  thinkingBg: "rgba(124,92,191,0.07)",
  codeSurface: "#eef0f4",
  codeInk: "#22262e",
  bubbleBorder: "rgba(13,13,13,0.09)",
  bubbleBg: "#eceff4",
  shadowComposer: "0 1px 2px rgba(15,23,42,0.04), 0 4px 16px rgba(15,23,42,0.04)",
  shadowComposerLift: "0 2px 6px rgba(15,23,42,0.06), 0 12px 32px rgba(15,23,42,0.08)",
  shadowSegment: "0 1px 2px rgba(15,23,42,0.08), 0 0 0 0.5px rgba(15,23,42,0.04)",
  shadowCard: "0 1px 2px rgba(15,23,42,0.04)",
  shadowPopover: "0 4px 12px rgba(15,23,42,0.08), 0 16px 36px rgba(15,23,42,0.12)",
  shadowModal: "0 8px 24px rgba(15,23,42,0.12), 0 28px 64px rgba(15,23,42,0.18)",
  scrollThumb: "rgba(13,13,13,0.15)",
  overlay: "rgba(15,23,42,0.26)",
};

export const PARCHMENT: Palette = {
  paper: "#ffffff",
  rail: "#f3f2ee",
  canvas: "#faf9f6",
  canvasRaised: "#f6f5f1",
  ash: "#eceae4",
  ashHover: "#e6e3dc",
  ashActive: "#dfdcd4",
  ink: "#1c1b19",
  inkStrong: "#161514",
  inkSoft: "#e5e3dc",
  charcoal: "#282724",
  slate: "#52504b",
  graphite: "#6d6b65",
  mist: "#9e9b93",
  hairline: "rgba(13,13,13,0.075)",
  hairlineStrong: "rgba(13,13,13,0.12)",
  hairlineBold: "rgba(13,13,13,0.18)",
  accent: "#1c1b19",
  accentSoft: "rgba(28,27,25,0.055)",
  accentBorder: "rgba(28,27,25,0.18)",
  brand: "#c9512a",
  brandHover: "#b24420",
  onBrand: "#fefefe",
  brandSoft: "rgba(201,81,42,0.08)",
  brandBorder: "rgba(201,81,42,0.26)",
  danger: "#b42318",
  dangerBg: "rgba(180,35,24,0.07)",
  success: "#16794b",
  successBg: "rgba(22,121,75,0.08)",
  warning: "#9a5b13",
  warningBg: "rgba(154,91,19,0.08)",
  warningBorder: "rgba(154,91,19,0.24)",
  statusRunning: "#e5a00d",
  info: "#2563eb",
  thinking: "#7c5cbf",
  thinkingBg: "rgba(124,92,191,0.07)",
  codeSurface: "#f3f2ee",
  codeInk: "#282724",
  bubbleBorder: "rgba(13,13,13,0.09)",
  bubbleBg: "#efece6",
  shadowComposer: "0 1px 2px rgba(20,20,19,0.04), 0 4px 16px rgba(20,20,19,0.04)",
  shadowComposerLift: "0 2px 6px rgba(20,20,19,0.06), 0 12px 32px rgba(20,20,19,0.08)",
  shadowSegment: "0 1px 2px rgba(20,20,19,0.08), 0 0 0 0.5px rgba(20,20,19,0.04)",
  shadowCard: "0 1px 2px rgba(20,20,19,0.04)",
  shadowPopover: "0 4px 12px rgba(20,20,19,0.08), 0 16px 36px rgba(20,20,19,0.12)",
  shadowModal: "0 8px 24px rgba(20,20,19,0.12), 0 28px 64px rgba(20,20,19,0.18)",
  scrollThumb: "rgba(13,13,13,0.15)",
  overlay: "rgba(20,20,19,0.26)",
};

export const SPRING_RED: Palette = {
  ...PARCHMENT,
  paper: "#fffdf8",
  rail: "#ffe2d4",
  canvas: "#fff8ec",
  canvasRaised: "#ffefdd",
  ash: "#f9dac9",
  ashHover: "#f8ceba",
  ashActive: "#f4bea7",
  ink: "#a51116",
  inkStrong: "#890e14",
  inkSoft: "#ffdfc5",
  charcoal: "#40201b",
  slate: "#603631",
  graphite: "#704942",
  mist: "#80544b",
  hairline: "rgba(138,67,14,0.14)",
  hairlineStrong: "rgba(138,67,14,0.24)",
  hairlineBold: "rgba(138,67,14,0.42)",
  accent: "#951419",
  accentSoft: "rgba(179,21,24,0.09)",
  accentBorder: "rgba(179,21,24,0.28)",
  brand: "#b8171c",
  brandHover: "#961116",
  onBrand: "#fff3cf",
  brandSoft: "rgba(197,24,25,0.10)",
  brandBorder: "rgba(192,36,18,0.36)",
  danger: "#9c1241",
  dangerBg: "rgba(156,18,65,0.09)",
  codeSurface: "#faeddc",
  codeInk: "#40201b",
  bubbleBorder: "rgba(174,105,16,0.32)",
  bubbleBg: "#ffebbf",
  scrollThumb: "rgba(117,38,16,0.24)",
};

export const DARK: Palette = {
  paper: "#272623",
  rail: "#141413",
  canvas: "#1a1917",
  canvasRaised: "#161614",
  ash: "#21201d",
  ashHover: "#2e2d29",
  ashActive: "#383632",
  ink: "#eeede8",
  inkStrong: "#f7f6f2",
  inkSoft: "#2e2d29",
  charcoal: "#e3e1da",
  slate: "#b3b0a7",
  graphite: "#959289",
  mist: "#67645d",
  hairline: "rgba(255,255,255,0.075)",
  hairlineStrong: "rgba(255,255,255,0.12)",
  hairlineBold: "rgba(255,255,255,0.18)",
  accent: "#eeede8",
  accentSoft: "rgba(238,237,232,0.07)",
  accentBorder: "rgba(238,237,232,0.22)",
  brand: "#e06d47",
  brandHover: "#ea815d",
  onBrand: "#131211",
  brandSoft: "rgba(224,109,71,0.14)",
  brandBorder: "rgba(224,109,71,0.34)",
  danger: "#f87171",
  dangerBg: "rgba(248,113,113,0.12)",
  success: "#4ade80",
  successBg: "rgba(74,222,128,0.10)",
  warning: "#fbbf24",
  warningBg: "rgba(251,191,36,0.10)",
  warningBorder: "rgba(251,191,36,0.28)",
  statusRunning: "#facc15",
  info: "#60a5fa",
  thinking: "#a78bfa",
  thinkingBg: "rgba(167,139,250,0.12)",
  codeSurface: "#121210",
  codeInk: "#e3e1da",
  bubbleBorder: "rgba(255,255,255,0.10)",
  bubbleBg: "#2a2926",
  shadowComposer: "0 1px 2px rgba(0,0,0,0.32), 0 4px 14px rgba(0,0,0,0.22)",
  shadowComposerLift: "0 2px 8px rgba(0,0,0,0.42), 0 14px 36px rgba(0,0,0,0.36)",
  shadowSegment: "0 1px 3px rgba(0,0,0,0.38), 0 0 0 0.5px rgba(255,255,255,0.06)",
  shadowCard: "0 1px 3px rgba(0,0,0,0.28)",
  shadowPopover: "0 10px 32px rgba(0,0,0,0.52)",
  shadowModal: "0 24px 64px rgba(0,0,0,0.64)",
  scrollThumb: "rgba(255,255,255,0.15)",
  overlay: "rgba(0,0,0,0.52)",
};

const quoteFont = (name: string) =>
  name.includes(" ") && !name.startsWith('"') && !name.startsWith("'") ? `"${name}"` : name;

export const DEFAULT_FONT_SANS = `${quoteFont(geistRegular)}, ${quoteFont(pideckSansSCRegular)}, "PingFang SC", "Segoe UI Variable Text", "Microsoft YaHei UI", "Noto Sans SC", system-ui, sans-serif`;
export const DEFAULT_FONT_MONO = `${quoteFont(geistMonoRegular)}, ${quoteFont(pideckSansSCRegular)}, "PingFang SC", "Cascadia Mono", "SF Mono", Consolas, "Microsoft YaHei UI", monospace`;

// 显式字体用于富文本和编辑器；NSH 主题令牌供普通文字和原生控件使用。
export let FONT_SANS = DEFAULT_FONT_SANS;
export let FONT_MONO = DEFAULT_FONT_MONO;
export function setFontFamilies(sans: string, mono: string) {
  FONT_SANS = sans || DEFAULT_FONT_SANS;
  FONT_MONO = mono || DEFAULT_FONT_MONO;
  const { cssVars } = manifest.theme;
  setTheme({ cssVars: { ...cssVars, theme: { ...cssVars.theme, "font-sans": FONT_SANS, "font-mono": FONT_MONO } } });
}

/** 统一字阶与行高节奏：micro 11 / caption 12 / control 13 / body 14 / chat 14.5/23 / display 30/38。 */
export const TYPE = {
  micro: 11,
  caption: 12,
  control: 13,
  body: 14,
  title: 16,
  heading: 20,
  display: 30,
  chat: 14.5,
  chatLine: 23,
} as const;

export { GAP, LAYOUT, SPACE } from "./spacing";

export const RADIUS = { xs: 4, control: 8, panel: 12, card: 14, composer: 20, pill: 999 } as const;
export const CONTROL = { sm: 28, md: 32, lg: 36 } as const;

/** 等宽数字，保证计数、时长、时间戳对齐不跳动。 */
export const TABULAR_NUMS: ("tabular-nums")[] = ["tabular-nums"];

/** 动效时长（毫秒）：120 反馈 / 200 过渡 / 320 展开。 */
export const MOTION = { fast: 120, base: 200, slow: 320 } as const;

/** 统一交互过渡：颜色与透明度走缓出，避免 hover/active 硬切。 */
export const EASE_OUT = {
  transitionProperty: "background-color, border-color, opacity, color",
  transitionDuration: 160,
  transitionTimingFunction: "ease-out" as const,
};

/** 需要轻微位移/缩放的卡片过渡，带一点回弹。 */
export const SPRING_SOFT = {
  transitionProperty: "background-color, border-color, opacity, transform, box-shadow",
  transitionDuration: 220,
  transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)" as const,
};

export const THEMES: Record<ThemeId, Palette> = {
  "bright-white": BRIGHT_WHITE,
  light: LIGHT,
  parchment: PARCHMENT,
  "spring-red": SPRING_RED,
  dark: DARK,
};

export function paletteFor(themeOrScheme: ThemeId | "light" | "dark"): Palette {
  return THEMES[normalizeThemeId(themeOrScheme)];
}

/** 相对时间（毫秒或秒时间戳兼容）。 */
export function relTime(ts: number, now = Date.now()): string {
  if (!ts) return "—";
  const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
  const diff = Math.max(0, now - ms);
  if (diff < 45_000) return tr("刚刚");
  if (diff < 3_600_000) return tr("%{count} 分钟前", { count: Math.max(1, Math.floor(diff / 60_000)) });
  if (diff < 86_400_000) return tr("%{count} 小时前", { count: Math.floor(diff / 3_600_000) });
  if (diff < 7 * 86_400_000) return tr("%{count} 天前", { count: Math.floor(diff / 86_400_000) });
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatClock(ts: number): string {
  if (!ts) return "";
  const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatDuration(ms: number): string {
  if (!ms || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function tailPath(path: string, segments = 2): string {
  if (!path) return "";
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]+/);
  if (parts.length <= segments) return path;
  return `…/${parts.slice(-segments).join("/")}`;
}