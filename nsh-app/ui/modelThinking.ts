import type { ModelConfigItem, ThinkingLevelMap } from "./api";

export const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
type Capability = Pick<ModelConfigItem, "reasoning" | "thinkingLevelMap">;

export function supportedLevels(model?: Capability | null, allowed = PI_LEVELS): string[] {
  // 目录外的临时选择尚无模型元数据，保留预选，等待 Pi 回读。
  if (model?.reasoning === undefined) return allowed;
  if (!model.reasoning) return ["off"];
  const levels = PI_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    return allowed.includes(level) && mapped !== null &&
      (level !== "xhigh" && level !== "max" || typeof mapped === "string");
  });
  return levels.length ? levels : ["off"];
}

// Pi 先向更高档位查找，再向下回退，不能用过滤后列表的下标代替。
export function clampLevel(level: string, levels: string[]): string {
  const index = PI_LEVELS.indexOf(level);
  return levels.find((item) => PI_LEVELS.indexOf(item) >= index) ?? levels[levels.length - 1] ?? "off";
}

export function editLevel(model: ModelConfigItem, level: string, value: string | null | undefined): ModelConfigItem {
  const levels = supportedLevels(model);
  const hiding = value === null || (value === undefined && (level === "xhigh" || level === "max"));
  if (hiding && levels.length === 1 && levels[0] === level) return model;
  const map: ThinkingLevelMap = { ...model.thinkingLevelMap };
  if (value === undefined) delete map[level];
  else map[level] = value;
  const next = { ...model, thinkingLevelMap: Object.keys(map).length ? map : null };
  if (next.defaultThinkingLevel && !supportedLevels(next).includes(next.defaultThinkingLevel)) next.defaultThinkingLevel = null;
  return next;
}
