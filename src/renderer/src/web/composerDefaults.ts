/**
 * 手机端输入框的模型/思考展示与创建载荷。
 * ACP、生图、生视频不借用 pi 的模型身份；dsh 只带思考档位。
 */
import type { AgentBackend, SessionModelPreference } from "../../../shared/types";

export type RuntimeModelFields = { provider?: string; modelId?: string; modelName?: string; thinkingLevel?: string };

const NON_PI_MODEL = new Set<AgentBackend>(["acp", "imagegen", "videogen"]);

export function runtimeModelPreference(runtime: RuntimeModelFields | null | undefined): SessionModelPreference | undefined {
	if (!runtime?.provider || !runtime.modelId) return undefined;
	return { provider: runtime.provider, modelId: runtime.modelId, ...(runtime.modelName ? { modelName: runtime.modelName } : {}) };
}

/** 记录优先，其次草稿期点选，最后用正在跑的 runtime。非 pi/dsh 不回填 runtime，避免把 pi 模型画到 ACP 上。 */
export function resolveComposerModel(input: { backend?: AgentBackend; sessionModel?: SessionModelPreference | null; pendingModel?: SessionModelPreference | null; runtime?: RuntimeModelFields | null }): SessionModelPreference | undefined {
	if (input.backend && NON_PI_MODEL.has(input.backend)) return input.sessionModel ?? undefined;
	return input.sessionModel ?? input.pendingModel ?? runtimeModelPreference(input.runtime) ?? undefined;
}

export function resolveComposerThinking(input: { backend?: AgentBackend; sessionThinking?: string | null; pendingThinking?: string | null; runtimeThinking?: string | null }): string | undefined {
	if (input.backend && NON_PI_MODEL.has(input.backend)) return undefined;
	return input.sessionThinking ?? input.pendingThinking ?? input.runtimeThinking ?? undefined;
}

/** 创建草稿时带上的偏好。ACP/生图不把 pi 选择写进 catalog。 */
export function launchPreferencesForCreate(input: { backend?: AgentBackend; model?: SessionModelPreference | null; thinkingLevel?: string | null }): { model?: SessionModelPreference; thinkingLevel?: string } {
	if (input.backend && NON_PI_MODEL.has(input.backend)) return {};
	if (input.backend === "dsh") return input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {};
	return {
		...(input.model ? { model: input.model } : {}),
		...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
	};
}
