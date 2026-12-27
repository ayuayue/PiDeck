/**
 * PiDeck · Ink Workbench 设计令牌（NSH 重构版）
 *
 * 温暖纸白 / 曜石黑墨阶 + 极克制的赤陶品牌强调色（与 P 字标橙芯同源）、
 * 透明墨线、纸白浮卡（仅 Composer 与激活胶囊轻浮）、连续超椭圆圆角（squircle）、
 * 社论衬线展示标题 + 清晰系统正文。
 */

import geistMono from "../assets/fonts/GeistMono-Variable.woff2";
import geistSans from "../assets/fonts/Geist-Variable.woff2";
import miSans from "../assets/fonts/MiSansVF.ttf";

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

export const LIGHT: Palette = {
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
  info: "#2563eb",
  thinking: "#7c5cbf",
  thinkingBg: "rgba(124,92,191,0.07)",
  codeSurface: "#171716",
  codeInk: "#e3e1da",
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

export const FONT_SANS = `${quoteFont(geistSans)}, ${quoteFont(miSans)}, "PingFang SC", "Segoe UI Variable Text", "Microsoft YaHei UI", "Noto Sans SC", system-ui, sans-serif`;
export const FONT_SERIF = `${quoteFont(geistSans)}, ${quoteFont(miSans)}, "PingFang SC", "Segoe UI Variable Display", "Microsoft YaHei UI", system-ui, sans-serif`;
export const FONT_MONO = `${quoteFont(geistMono)}, ${quoteFont(miSans)}, "Cascadia Mono", "SF Mono", Consolas, monospace`;

/** 统一字阶与行高节奏：micro 11 / caption 12 / control 13 / body 14 / chat 15/26 / display 30/38。 */
export const TYPE = {
  micro: 11,
  caption: 12,
  control: 13,
  body: 14,
  title: 16,
  heading: 20,
  display: 30,
  chat: 15,
  chatLine: 26,
} as const;

/** 4px 基数空间尺度（与 NSH Design Guides 空间语法对齐）。 */
export const SPACE = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const RADIUS = { xs: 4, control: 8, panel: 12, card: 14, composer: 20, pill: 999 } as const;
export const CONTROL = { sm: 28, md: 32, lg: 36 } as const;
export const LAYOUT = { contentMax: 720, gutter: 28, actionMin: 288 } as const;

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

export function paletteFor(scheme: "light" | "dark"): Palette {
  return scheme === "dark" ? DARK : LIGHT;
}

/** 相对时间（毫秒或秒时间戳兼容）。 */
export function relTime(ts: number, now = Date.now()): string {
  if (!ts) return "—";
  const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
  const diff = Math.max(0, now - ms);
  if (diff < 45_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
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