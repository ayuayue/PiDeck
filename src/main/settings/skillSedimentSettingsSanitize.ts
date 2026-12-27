/**
 * 技能沉淀设置清洗（读盘 + patch 两道入口）。
 *
 * 与 webRemoteSettingsSanitize.ts 同构：脏值一律退回安全默认值，
 * `autoProposeEnabled` 只有显式字面 `true` 才会开启。
 */

import type { AppSettings } from "../../shared/types";
import { SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, type SkillSedimentModelRef, type SkillSedimentSettings } from "../../shared/types/skillSediment";

const MODEL_ID_MAX_CHARS = 200;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidModelToken(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MODEL_ID_MAX_CHARS) return false;
	if (trimmed !== value) return false;
	for (let i = 0; i < trimmed.length; i += 1) {
		const code = trimmed.charCodeAt(i);
		if (code <= 0x20 || code === 0x7f) return false;
	}
	return true;
}

/** 校验固定模型引用；非法形态一律归一为 null（跟随默认）。 */
export function sanitizeSkillSedimentModel(raw: unknown): SkillSedimentModelRef | null {
	if (!isPlainRecord(raw)) return null;
	const provider = raw.provider;
	const modelId = raw.modelId;
	if (!isValidModelToken(provider) || !isValidModelToken(modelId)) return null;
	return { provider, modelId };
}

function clampMinToolCalls(raw: unknown, fallback: number): number {
	const value = typeof raw === "number" ? raw : Number.NaN;
	if (!Number.isFinite(value)) return fallback;
	return Math.min(SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, Math.max(SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, Math.round(value)));
}

/** 全量归一化技能沉淀配置。 */
export function normalizeSkillSedimentSettings(raw: unknown, fallback: SkillSedimentSettings): SkillSedimentSettings {
	if (!isPlainRecord(raw)) {
		return {
			autoProposeEnabled: fallback.autoProposeEnabled === true,
			minToolCalls: clampMinToolCalls(fallback.minToolCalls, 8),
			model: sanitizeSkillSedimentModel(fallback.model),
		};
	}
	return {
		autoProposeEnabled: typeof raw.autoProposeEnabled === "boolean" ? raw.autoProposeEnabled : fallback.autoProposeEnabled === true,
		minToolCalls: clampMinToolCalls(raw.minToolCalls, fallback.minToolCalls),
		model: "model" in raw ? sanitizeSkillSedimentModel(raw.model) : sanitizeSkillSedimentModel(fallback.model),
	};
}

/** 读盘：把 settings.json 里的 skillSediment 字段清洗进 target。 */
export function applySkillSedimentSettingsFromDisk(target: AppSettings, source: Partial<AppSettings>, defaults: AppSettings): void {
	const normalized = normalizeSkillSedimentSettings(source.skillSediment, defaults.skillSediment);
	// 严格保守：读盘时只有显式字面 true 才能打开自动提案。
	const raw = isPlainRecord(source.skillSediment) ? source.skillSediment : null;
	target.skillSediment = {
		...normalized,
		autoProposeEnabled: raw?.autoProposeEnabled === true,
	};
}

/** patch：清洗渲染层提交的 skillSediment；非对象直接丢弃，对象按字段清洗并与当前值合并。 */
export function sanitizeSkillSedimentSettingsPatch(patch: Partial<AppSettings>, current: AppSettings): void {
	if (!("skillSediment" in patch)) return;
	const raw: unknown = patch.skillSediment;
	if (!isPlainRecord(raw)) {
		delete patch.skillSediment;
		return;
	}
	const base = normalizeSkillSedimentSettings(current.skillSediment, { autoProposeEnabled: false, minToolCalls: 8, model: null });
	patch.skillSediment = normalizeSkillSedimentSettings(raw, base);
}
