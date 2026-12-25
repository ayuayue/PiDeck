/**
 * PiDeck · Ink Workbench 设计令牌（NSH 重构版）
 *
 * 来源：DESIGN.md（单色墨阶 + 可替换主题色、透明墨线、纸白卡片浮于画布、
 * 11/13/14/16 四档字号、会话正文 16/26 独立轨道、静默界面无渐变无玻璃拟态）。
 * TSX 里统一通过 palette() 取当前外观的颜色，避免零散硬编码色值。
 */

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
  shadowPopover: string;
  shadowModal: string;
  scrollThumb: string;
  overlay: string;
}

export const LIGHT: Palette = {
  paper: "#ffffff",
  rail: "#f7f7f7",
  canvas: "#ffffff",
  canvasRaised: "#fafafa",
  ash: "#f4f4f4",
  ashHover: "#eaeaea",
  ashActive: "#e4e4e4",
  ink: "#18181b",
  inkStrong: "#09090b",
  inkSoft: "#e5e7eb",
  charcoal: "#202124",
  slate: "#4a4a4a",
  graphite: "#666666",
  mist: "#9a9a9a",
  hairline: "rgba(13,13,13,0.10)",
  hairlineStrong: "rgba(13,13,13,0.13)",
  hairlineBold: "rgba(13,13,13,0.17)",
  accent: "#18181b",
  accentSoft: "rgba(24,24,27,0.06)",
  accentBorder: "rgba(24,24,27,0.22)",
  brand: "#4f46e5",
  brandHover: "#4338ca",
  onBrand: "#ffffff",
  brandSoft: "rgba(79,70,229,0.08)",
  brandBorder: "rgba(79,70,229,0.24)",
  danger: "#b42318",
  dangerBg: "rgba(180,35,24,0.07)",
  success: "#14703a",
  successBg: "rgba(20,112,58,0.08)",
  warning: "#854d0e",
  warningBg: "rgba(133,77,14,0.08)",
  warningBorder: "rgba(133,77,14,0.25)",
  info: "#1d4ed8",
  thinking: "#6366f1",
  thinkingBg: "rgba(99,102,241,0.07)",
  codeSurface: "#111418",
  codeInk: "#d1d5db",
  bubbleBorder: "rgba(13,13,13,0.14)",
  bubbleBg: "#f1f1f4",
  shadowComposer: "0 1px 2px rgba(9,9,11,0.06)",
  shadowComposerLift: "0 2px 12px rgba(9,9,11,0.07)",
  shadowPopover: "0 8px 28px rgba(9,9,11,0.14)",
  shadowModal: "0 24px 64px rgba(9,9,11,0.22)",
  scrollThumb: "rgba(13,13,13,0.16)",
  overlay: "rgba(13,13,13,0.28)",
};

export const DARK: Palette = {
  paper: "#1e1e20",
  rail: "#171717",
  canvas: "#141414",
  canvasRaised: "#19191b",
  ash: "#232326",
  ashHover: "#2b2b2f",
  ashActive: "#34343a",
  ink: "#f4f4f5",
  inkStrong: "#ffffff",
  inkSoft: "#2c2c31",
  charcoal: "#e9e9ec",
  slate: "#b6b6bd",
  graphite: "#9b9ba3",
  mist: "#6d6d76",
  hairline: "rgba(255,255,255,0.10)",
  hairlineStrong: "rgba(255,255,255,0.14)",
  hairlineBold: "rgba(255,255,255,0.18)",
  accent: "#f4f4f5",
  accentSoft: "rgba(244,244,245,0.07)",
  accentBorder: "rgba(244,244,245,0.28)",
  brand: "#818cf8",
  brandHover: "#a5b4fc",
  onBrand: "#13131a",
  brandSoft: "rgba(129,140,248,0.14)",
  brandBorder: "rgba(129,140,248,0.34)",
  danger: "#f87171",
  dangerBg: "rgba(248,113,113,0.12)",
  success: "#4ade80",
  successBg: "rgba(74,222,128,0.10)",
  warning: "#fbbf24",
  warningBg: "rgba(251,191,36,0.10)",
  warningBorder: "rgba(251,191,36,0.28)",
  info: "#60a5fa",
  thinking: "#818cf8",
  thinkingBg: "rgba(129,140,248,0.12)",
  codeSurface: "#0d1014",
  codeInk: "#d1d5db",
  bubbleBorder: "rgba(255,255,255,0.14)",
  bubbleBg: "#2a2a2f",
  shadowComposer: "0 1px 2px rgba(0,0,0,0.35)",
  shadowComposerLift: "0 2px 14px rgba(0,0,0,0.38)",
  shadowPopover: "0 10px 32px rgba(0,0,0,0.5)",
  shadowModal: "0 24px 64px rgba(0,0,0,0.6)",
  scrollThumb: "rgba(255,255,255,0.16)",
  overlay: "rgba(0,0,0,0.5)",
};

export const FONT_SANS =
  '"Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", system-ui, sans-serif';
export const FONT_MONO =
  '"Cascadia Mono", "Cascadia Code", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace';

/** 四档字号（DESIGN.md）：micro 11 / caption 12 / control 13 / body 14 / title 16；会话正文单独 16/26。 */
export const TYPE = {
  micro: 11,
  caption: 12,
  control: 13,
  body: 14,
  title: 16,
  heading: 20,
  display: 24,
  chat: 16,
  chatLine: 26,
} as const;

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