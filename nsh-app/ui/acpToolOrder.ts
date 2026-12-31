// 自动发现的工具首次保存后会排到未保存工具之前。仅在设置列表按预设顺序归位，
// 不修改工作台用于选择默认工具的原始顺序。
export function orderedAcpTools<T extends { id: string }>(tools: readonly T[], presets: readonly { id: string }[]): T[] {
  const rank = new Map(presets.map((preset, index) => [`local-acp-${preset.id}`, index]));
  return [...tools].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}
