import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildPendingAgentDraftPrefs, nextOverrideAfterModelClear, nextOverrideAfterModelPick, nextOverrideAfterThinkingPick, resolvePendingAgentForGuide, resolvePendingAgentGuideModel, resolvePendingAgentGuideThinking } = loadTsCommonJs("src/renderer/src/utils/pendingAgentLaunch.ts");

const { GUIDE_BOOTSTRAP_SESSION_ID } = loadTsCommonJs("src/renderer/src/utils/chatSessionBootstrap.ts");

const AGENT = {
	id: "agent-think",
	name: "深度分析",
	description: "",
	icon: "🤖",
	systemPrompt: "仔细分析",
	category: "analysis",
	model: { provider: "openai", modelId: "gpt-5" },
	thinkingLevel: "high",
	createdAt: 1,
	updatedAt: 1,
	usageCount: 0,
};

const CATALOG = [
	{ provider: "openai", id: "gpt-5", name: "GPT-5", thinkingLevels: ["off", "low", "medium", "high"] },
	{ provider: "deepseek", id: "deepseek-chat", name: "DeepSeek Chat", thinkingLevels: ["off", "medium"] },
];

test("resolvePendingAgentForGuide 只在引导页且 pendingAgentId 有效时命中", () => {
	assert.equal(resolvePendingAgentForGuide("real-session", "agent-think", [AGENT]), undefined);
	assert.equal(resolvePendingAgentForGuide(GUIDE_BOOTSTRAP_SESSION_ID, null, [AGENT]), undefined);
	assert.equal(resolvePendingAgentForGuide(GUIDE_BOOTSTRAP_SESSION_ID, [], [AGENT]), undefined);
	assert.equal(resolvePendingAgentForGuide(GUIDE_BOOTSTRAP_SESSION_ID, "missing", [AGENT]), undefined);
	assert.equal(resolvePendingAgentForGuide(GUIDE_BOOTSTRAP_SESSION_ID, "agent-think", [AGENT])?.id, "agent-think");
});

test("resolvePendingAgentGuideModel：pi 优先套用智能体模型并补全显示名，目录无该模型时回退欢迎页偏好", () => {
	const welcome = { provider: "anthropic", modelId: "claude-4", modelName: "Claude 4" };
	assert.deepEqual(JSON.parse(JSON.stringify(resolvePendingAgentGuideModel({ pendingAgent: undefined, override: null, isDsh: false, models: CATALOG, welcomeModel: welcome }))), { model: welcome, fromPendingAgent: false });
	assert.deepEqual(JSON.parse(JSON.stringify(resolvePendingAgentGuideModel({ pendingAgent: AGENT, override: null, isDsh: false, models: CATALOG, welcomeModel: welcome }))), { model: { provider: "openai", modelId: "gpt-5", modelName: "GPT-5" }, fromPendingAgent: true });
	assert.deepEqual(JSON.parse(JSON.stringify(resolvePendingAgentGuideModel({ pendingAgent: AGENT, override: null, isDsh: false, models: [CATALOG[1]], welcomeModel: welcome }))), { model: welcome, fromPendingAgent: false });
	// DSH 不套用 pi 智能体模型，但本次手动覆写生效。
	assert.deepEqual(JSON.parse(JSON.stringify(resolvePendingAgentGuideModel({ pendingAgent: AGENT, override: null, isDsh: true, models: CATALOG, welcomeModel: welcome }))), { model: welcome, fromPendingAgent: false });
	const dshPick = { provider: "route-a", modelId: "m1", modelName: "M1" };
	assert.deepEqual(JSON.parse(JSON.stringify(resolvePendingAgentGuideModel({ pendingAgent: AGENT, override: { agentId: AGENT.id, model: dshPick }, isDsh: true, models: CATALOG, welcomeModel: welcome }))), { model: dshPick, fromPendingAgent: true });
	// 显式清除模型时（model: null）不回退到智能体模型或 welcomeModel。
	const clearedResult = resolvePendingAgentGuideModel({ pendingAgent: AGENT, override: { agentId: AGENT.id, model: null }, isDsh: false, models: CATALOG, welcomeModel: welcome });
	assert.equal(clearedResult.model, undefined);
	assert.equal(clearedResult.fromPendingAgent, true);
});

test("resolvePendingAgentGuideThinking：ACP 忽略，本次手动覆写 > 智能体预设 > 欢迎页偏好", () => {
	assert.equal(resolvePendingAgentGuideThinking({ pendingAgent: AGENT, override: null, backend: "acp", welcomeThinking: "low" }), undefined);
	assert.equal(resolvePendingAgentGuideThinking({ pendingAgent: AGENT, override: null, backend: "pi", welcomeThinking: "low" }), "high");
	assert.equal(resolvePendingAgentGuideThinking({ pendingAgent: AGENT, override: null, backend: "dsh", welcomeThinking: "low" }), "high");
	assert.equal(resolvePendingAgentGuideThinking({ pendingAgent: AGENT, override: { agentId: AGENT.id, thinkingLevel: "minimal" }, backend: "pi", welcomeThinking: "low" }), "minimal");
	assert.equal(resolvePendingAgentGuideThinking({ pendingAgent: { ...AGENT, thinkingLevel: undefined }, override: null, backend: "pi", welcomeThinking: "low" }), "low");
});

test("buildPendingAgentDraftPrefs：与底栏显示同源构造 createDraft 入参", () => {
	const welcomeModel = { provider: "anthropic", modelId: "claude-4", modelName: "Claude 4" };
	assert.deepEqual(JSON.parse(JSON.stringify(buildPendingAgentDraftPrefs({ pendingAgent: AGENT, override: null, backend: "pi", welcomeModel, welcomeThinking: "low" }))), { model: { provider: "openai", modelId: "gpt-5", modelName: "gpt-5" }, welcomeModel, thinkingLevel: "high" });
	assert.deepEqual(JSON.parse(JSON.stringify(buildPendingAgentDraftPrefs({ pendingAgent: AGENT, override: null, backend: "dsh", welcomeModel, welcomeThinking: "low" }))), { model: welcomeModel, thinkingLevel: "high" });
	assert.deepEqual(JSON.parse(JSON.stringify(buildPendingAgentDraftPrefs({ pendingAgent: AGENT, override: null, backend: "acp", welcomeModel, welcomeThinking: "low" }))), {});
	assert.deepEqual(JSON.parse(JSON.stringify(buildPendingAgentDraftPrefs({ pendingAgent: AGENT, override: { agentId: AGENT.id, model: null, thinkingLevel: "off" }, backend: "pi", welcomeModel, welcomeThinking: "low" }))), { thinkingLevel: "off" });
});

test("nextOverrideAfterModelPick/Clear/ThinkingPick：只更新本次覆写，换模型自动收敛思考强度", () => {
	const picked = nextOverrideAfterModelPick({
		agentId: AGENT.id,
		currentOverride: null,
		model: { provider: "deepseek", modelId: "deepseek-chat", modelName: "DeepSeek Chat" },
		currentThinkingLevel: "high",
		allowedThinkingLevels: ["off", "medium"],
	});
	assert.deepEqual(JSON.parse(JSON.stringify(picked)), {
		agentId: AGENT.id,
		model: { provider: "deepseek", modelId: "deepseek-chat", modelName: "DeepSeek Chat" },
		thinkingLevel: "medium",
	});
	const cleared = nextOverrideAfterModelClear({ agentId: AGENT.id, currentOverride: picked });
	assert.deepEqual(JSON.parse(JSON.stringify(cleared)), {
		agentId: AGENT.id,
		model: null,
		thinkingLevel: "medium",
	});
	const thought = nextOverrideAfterThinkingPick({ agentId: AGENT.id, currentOverride: cleared, level: "off" });
	assert.deepEqual(JSON.parse(JSON.stringify(thought)), {
		agentId: AGENT.id,
		model: null,
		thinkingLevel: "off",
	});
});
