import type { ModelsFile } from "./configTypes";
import { isChatModel } from "../../../shared/modelType";

export interface ModelRecord {
	id: string;
	provider: string;
	name?: string;
	/** 唯一 key：provider/id 格式，避免同名模型不同供应商互相冲突 */
	fullKey: string;
}

/** 只保留聊天模型：pi 1.11.0 起 models 可声明 type: image / classifier，会话模型与 enabledModels 只认 chat。 */
export function chatModels<T extends { type?: unknown }>(models: readonly T[] | undefined): T[] {
	return (models ?? []).filter(isChatModel);
}

export function collectChatModelRecords(modelsData?: ModelsFile, discoveredModels?: Record<string, Array<{ id: string; name?: string }>>): ModelRecord[] {
	const map = new Map<string, ModelRecord>();
	if (modelsData) {
		for (const [provider, cfg] of Object.entries(modelsData.providers)) {
			for (const m of chatModels(cfg.models)) {
				const key = `${provider}/${m.id}`;
				if (!map.has(key)) {
					map.set(key, { id: m.id, provider, name: m.name, fullKey: key });
				}
			}
		}
	}
	if (discoveredModels) {
		for (const [provider, models] of Object.entries(discoveredModels)) {
			for (const m of models) {
				const key = `${provider}/${m.id}`;
				if (!map.has(key)) {
					map.set(key, { id: m.id, provider, name: m.name, fullKey: key });
				}
			}
		}
	}
	return [...map.values()];
}
