import { tr } from "../i18n";

export type FontTarget = "sans" | "mono";
export const DEFAULT_FONT_CHOICE = "default";
const MAX_FONT_NAME_CHARS = 80;

/**
 * 清洗用户输入的字体族名：去掉首尾空白与成对包裹的引号，拒绝 CSS 注入与不可见控制字符。
 * 返回 null 表示非法输入。
 */
export function cleanFontFamilyInput(raw: string): string | null {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  if (!value || [...value].length > MAX_FONT_NAME_CHARS) return null;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127 || ch === '"' || ch === "'" || ch === "\\" || ch === ";" || ch === "{" || ch === "}") {
      return null;
    }
  }
  return value;
}

/** 把 uiPluginPrefs 中的字体 choice 归一成 "default" 或合法字体族名。 */
export function normalizeFontChoice(value: unknown): string {
  if (typeof value !== "string" || value === DEFAULT_FONT_CHOICE) return DEFAULT_FONT_CHOICE;
  return cleanFontFamilyInput(value) ?? DEFAULT_FONT_CHOICE;
}

/** 构造 CSS fontFamily 列表：首选自定义字体族名，缺字形时依次回退默认字体栈。 */
export function fontStack(choice: string, fallback: string): string {
  if (!choice || choice === DEFAULT_FONT_CHOICE) return fallback;
  const clean = cleanFontFamilyInput(choice);
  return clean ? `"${clean}", ${fallback}` : fallback;
}

export interface FontRecommendation {
  id: string;
  /** 默认填入的字体族名（传给 fontFamily 的真实族名）。 */
  family: string;
  /** 展示用名称：中文族名在英文界面显示罗马字母名。 */
  readonly title: string;
  /** 系统安装时可能出现的其他注册族名。 */
  aliases?: string[];
  target: FontTarget;
  url: string;
  readonly tag: string;
  readonly desc: string;
}

interface RecommendationSeed {
  id: string;
  family: string;
  aliases?: string[];
  target: FontTarget;
  url: string;
  desc: string;
}

function recommendation(seed: RecommendationSeed): FontRecommendation {
  return {
    id: seed.id,
    family: seed.family,
    get title() { return tr(seed.family); },
    aliases: seed.aliases,
    target: seed.target,
    url: seed.url,
    get tag() { return tr(seed.target === "mono" ? "代码字体" : "界面字体"); },
    get desc() { return tr(seed.desc); },
  };
}

export const FONT_RECOMMENDATIONS: FontRecommendation[] = [
  recommendation({
    id: "misans", family: "MiSans", target: "sans", desc: "小米现代黑体，字形简洁利落，中文屏幕阅读清晰",
    url: "https://hyperos.mi.com/font/download",
  }),
  recommendation({
    id: "lxgw-wenkai", family: "霞鹜文楷", aliases: ["LXGW WenKai"], target: "sans", desc: "温润开源楷体，有书写温度，适合阅读与写作",
    url: "https://github.com/lxgw/LxgwWenKai/releases",
  }),
  recommendation({
    id: "harmonyos-sans", family: "HarmonyOS Sans SC", aliases: ["HarmonyOS Sans"], target: "sans", desc: "华为终端黑体，笔画舒展，中英文混排协调",
    url: "https://developer.huawei.com/consumer/en/doc/design-guides/font-0000001828772001",
  }),
  recommendation({
    id: "noto-sans-sc", family: "Noto Sans SC", aliases: ["思源黑体"], target: "sans", desc: "思源黑体的 Google 发行版，完整覆盖简体中文",
    url: "https://fonts.google.com/noto/specimen/Noto+Sans+SC",
  }),
  recommendation({
    id: "jetbrains-mono", family: "JetBrains Mono", target: "mono", desc: "经典开发者等宽字体，字形区分度高、字腔清晰",
    url: "https://www.jetbrains.com/lp/mono/",
  }),
  recommendation({
    id: "maple-mono", family: "Maple Mono", target: "mono", desc: "圆润现代的开源等宽字体，支持编程连字",
    url: "https://github.com/subframe7536/maple-font/releases",
  }),
];

export function isRecommendedInstalled(item: FontRecommendation, installed: string[]): boolean {
  const names = [item.family, ...(item.aliases ?? [])].map((n) => n.toLowerCase());
  return installed.some((font) => names.includes(font.toLowerCase()));
}

/** 若已安装则返回系统里的实际族名（兼容别名），否则返回默认 family 名。 */
export function resolveRecommendedFamily(item: FontRecommendation, installed: string[]): string {
  const names = [item.family, ...(item.aliases ?? [])].map((n) => n.toLowerCase());
  return installed.find((font) => names.includes(font.toLowerCase())) ?? item.family;
}
