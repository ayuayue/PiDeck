import { Core } from "pideck-core";

/** 通过 Rust pideck-core 路由读取系统已安装字体族名（只读，不触碰字体文件）。 */
export async function fetchSystemFonts(): Promise<string[]> {
  const raw = await Core.request("fonts.list", "{}");
  const parsed = JSON.parse(raw) as { fonts?: unknown };
  if (!Array.isArray(parsed.fonts)) return [];
  const names = parsed.fonts.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return [...new Set(names)];
}
