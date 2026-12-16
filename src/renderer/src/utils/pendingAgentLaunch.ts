import { createSessionModelPreference } from "../../../shared/modelDisplayName";
import type { AgentBackend, AgentProfile, AvailableModel, SessionModelPreference } from "../../../shared/types";
import { GUIDE_BOOTSTRAP_SESSION_ID } from "./chatSessionBootstrap";
import { clampThinkingLevelToAllowed } from "./thinkingDisplay";

/**
 * 引导页「待绑定智能体」期间用户在底栏做的临时覆写（仅本次会话有效，不写入全局 localStorage）。
 * - model: undefined = 未手改（跟随智能体或欢迎页偏好）；null = 显式清除模型；对象 = 显式选定模型
 * - thinkingLevel: undefined = 未手改（跟随智能体或欢迎页偏好）；string = 显式选定思考强度
 */
export type PendingAgentLaunchOverride = {
	agentId: string;
	model?: SessionModelPreference | null;
	thinkingLevel?: string;
};

function matchingOverride(override: PendingAgentLaunchOverride | null | undefined, agentId: string): PendingAgentLaunchOverride | undefined {
	if (!override || typeof override !== "object" || Array.isArray(override)) return undefined;
	return override.agentId === agentId ? override : undefined;
}

/** 仅在引导页虚拟会话（GUIDE_BOOTSTRAP_SESSION_ID）下解析待绑定智能体，兼容测试桩返回的非字符串值。 */
export function resolvePendingAgentForGuide(sessionId: string, pendingAgentId: string | null | undefined, agents: readonly AgentProfile[]): AgentProfile | undefined {
	if (sessionId !== GUIDE_BOOTSTRAP_SESSION_ID) return undefined;
	if (typeof pendingAgentId !== "string" || !pendingAgentId) return undefined;
	if (!Array.isArray(agents)) return undefined;
	return agents.find((profile) => profile.id === pendingAgentId);
}

/**
 * 计算引导页展示与生效的偏好模型（待绑定智能体的模型 > 欢迎页 localStorage 偏好）。
 * DSH 后端模型属于 host route，不套用智能体上的 pi 模型；本次在引导页手动点选/清除始终优先。
 */
export function resolvePendingAgentGuideModel(input: { pendingAgent: AgentProfile | undefined; override: PendingAgentLaunchOverride | null | undefined; isDsh: boolean; models: readonly AvailableModel[]; welcomeModel: SessionModelPreference | undefined }): {
	model: SessionModelPreference | undefined;
	fromPendingAgent: boolean;
} {
	const { pendingAgent, override, isDsh, models, welcomeModel } = input;
	if (!pendingAgent) return { model: welcomeModel, fromPendingAgent: false };
	const activeOverride = matchingOverride(override, pendingAgent.id);
	if (activeOverride && activeOverride.model !== undefined) {
		return { model: activeOverride.model ?? undefined, fromPendingAgent: true };
	}
	if (isDsh) return { model: welcomeModel, fromPendingAgent: false };
	const agentModel = pendingAgent.model;
	if (agentModel) {
		if (models.length > 0) {
			const matched = models.find((item) => item.provider === agentModel.provider && item.id === agentModel.modelId);
			if (matched) return { model: createSessionModelPreference(matched.provider, matched.id, matched.name), fromPendingAgent: true };
			return { model: welcomeModel, fromPendingAgent: false };
		}
		return { model: createSessionModelPreference(agentModel.provider, agentModel.modelId, undefined), fromPendingAgent: true };
	}
	return { model: welcomeModel, fromPendingAgent: false };
}

/** 计算引导页展示与生效的思考强度（ACP 忽略；本次手动覆写 > 智能体预设 > 欢迎页偏好）。 */
export function resolvePendingAgentGuideThinking(input: { pendingAgent: AgentProfile | undefined; override: PendingAgentLaunchOverride | null | undefined; backend?: AgentBackend; welcomeThinking: string | undefined }): string | undefined {
	if (input.backend === "acp") return undefined;
	const { pendingAgent, override, welcomeThinking } = input;
	if (!pendingAgent) return welcomeThinking;
	const activeOverride = matchingOverride(override, pendingAgent.id);
	if (activeOverride && activeOverride.thinkingLevel !== undefined) return activeOverride.thinkingLevel;
	return pendingAgent.thinkingLevel ?? welcomeThinking;
}

/** 构造引导页首次发送 `createDraft` 时的模型与思考强度入参（保证底栏展示与真实创建同源）。 */
export function buildPendingAgentDraftPrefs(input: { pendingAgent: AgentProfile | undefined; override: PendingAgentLaunchOverride | null | undefined; backend: AgentBackend; welcomeModel: SessionModelPreference | undefined; welcomeThinking: string | undefined }): {
	model?: SessionModelPreference;
	welcomeModel?: SessionModelPreference;
	thinkingLevel?: string;
} {
	if (input.backend === "acp") return {};
	const { pendingAgent, override, backend, welcomeModel, welcomeThinking } = input;
	const thinkingLevel = resolvePendingAgentGuideThinking({ pendingAgent, override, backend, welcomeThinking });
	let model: SessionModelPreference | undefined;
	let fallbackWelcomeModel: SessionModelPreference | undefined;
	if (!pendingAgent) {
		if (welcomeModel) {
			if (backend === "dsh") model = welcomeModel;
			else fallbackWelcomeModel = welcomeModel;
		}
	} else {
		const activeOverride = matchingOverride(override, pendingAgent.id);
		if (activeOverride && activeOverride.model !== undefined) {
			if (activeOverride.model) model = activeOverride.model;
		} else if (backend === "dsh") {
			if (welcomeModel) model = welcomeModel;
		} else if (pendingAgent.model) {
			model = createSessionModelPreference(pendingAgent.model.provider, pendingAgent.model.modelId, undefined);
			if (welcomeModel) fallbackWelcomeModel = welcomeModel;
		} else if (welcomeModel) {
			fallbackWelcomeModel = welcomeModel;
		}
	}
	return {
		...(model ? { model } : {}),
		...(fallbackWelcomeModel ? { welcomeModel: fallbackWelcomeModel } : {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
}

/** 引导页有待绑定智能体时，点选模型更新临时覆写（并按新模型能力收敛思考档位）。 */
export function nextOverrideAfterModelPick(input: { agentId: string; currentOverride: PendingAgentLaunchOverride | null | undefined; model: SessionModelPreference; currentThinkingLevel: string | undefined; allowedThinkingLevels: readonly string[] | undefined }): PendingAgentLaunchOverride {
	const base = matchingOverride(input.currentOverride, input.agentId);
	const next: PendingAgentLaunchOverride = { ...(base ?? { agentId: input.agentId }), model: input.model };
	const clamped = clampThinkingLevelToAllowed(input.currentThinkingLevel, input.allowedThinkingLevels);
	if (input.currentThinkingLevel && clamped && clamped !== input.currentThinkingLevel) {
		next.thinkingLevel = clamped;
	}
	return next;
}

/** 引导页有待绑定智能体时，清除模型只影响本次会话覆写，不回退到智能体预设模型。 */
export function nextOverrideAfterModelClear(input: { agentId: string; currentOverride: PendingAgentLaunchOverride | null | undefined }): PendingAgentLaunchOverride {
	const base = matchingOverride(input.currentOverride, input.agentId);
	return { ...(base ?? { agentId: input.agentId }), model: null };
}

/** 引导页有待绑定智能体时，点选思考强度更新临时覆写，不写全局 localStorage。 */
export function nextOverrideAfterThinkingPick(input: { agentId: string; currentOverride: PendingAgentLaunchOverride | null | undefined; level: string }): PendingAgentLaunchOverride {
	const base = matchingOverride(input.currentOverride, input.agentId);
	return { ...(base ?? { agentId: input.agentId }), thinkingLevel: input.level };
}
