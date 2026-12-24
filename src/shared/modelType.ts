/**
 * models.json 模型类型归一化（对齐 pi 1.11.0 core/model-config.js：`type` 缺省 = chat）。
 *
 * 1.11.0 起 models 条目按 `(type, id)` 唯一，同一供应商可同时有 chat 与 classifier 同 id 条目：
 * - chat：聊天模型，进会话模型选择器、`modelOverrides`、hiddenModels / modelThinkingLevels；
 * - image / classifier：各自独立的 `api` 与 override 映射（`imageModelOverrides` /
 *   `classifierModelOverrides`），不进聊天选择器，也不能套用聊天能力补全。
 */
export type PiModelType = "chat" | "image" | "classifier";

/** 官方仅显式标注 image / classifier，其余（含缺省与未知值）归为 chat；未知值的拒绝交给写入校验。 */
export function normalizeModelType(value: unknown): PiModelType {
	return value === "image" || value === "classifier" ? value : "chat";
}

export function isChatModel(model: { type?: unknown } | null | undefined): boolean {
	return normalizeModelType(model?.type) === "chat";
}

/**
 * 模型身份键：chat 沿用 id（既有 choice 键 / 设置键形状不变），非 chat 带类型前缀。
 * 只用于「同一 provider 的 models 数组里定位条目」这类需要区分 (type, id) 的场合。
 */
export function modelIdentityKey(model: { id: string; type?: unknown }): string {
	const type = normalizeModelType(model.type);
	return type === "chat" ? model.id : `${type}:${model.id}`;
}

/**
 * 合并两批 models 条目并保留已有非聊天模型（pi 1.11.0）：
 * 供只表达聊天模型的写入方（DSH 迁移、批量写入）使用，避免整份替换 models 时丢掉
 * 用户手写的 image / classifier 条目；同 (type, id) 的新条目优先。
 */
export function mergeModelsKeepingNonChat<T extends { id: string; type?: unknown }>(incoming: readonly T[], existing: readonly T[] | undefined): T[] {
	const incomingKeys = new Set(incoming.map(modelIdentityKey));
	const preserved = (existing ?? []).filter((model) => !isChatModel(model) && !incomingKeys.has(modelIdentityKey(model)));
	return [...incoming, ...preserved];
}
