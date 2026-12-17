import { z } from "zod";
import {
	AGENT_PROFILE_BACKENDS,
	AGENT_PROFILE_CATEGORIES,
	AGENT_PROFILE_DESCRIPTION_MAX_CHARS,
	AGENT_PROFILE_ICON_MAX_CHARS,
	AGENT_PROFILE_NAME_MAX_CHARS,
	AGENT_PROFILE_SYSTEM_PROMPT_MAX_CHARS,
	AGENT_PROFILE_THINKING_LEVELS,
	type AgentProfileBackend,
	type AgentProfileCategory,
	type AgentThinkingLevel,
} from "../../shared/types/agentProfile";

export const id = z
	.string()
	.min(1)
	.max(200)
	.regex(/^[^\u0000-\u001f]+$/);

// ── 智能体写工具的参数（上限与编辑器/存储共用同一组常量，避免三处漂移）──
// 枚举走 shared 常量：新增分类/后端/思考强度时这里自动跟随，不会出现「UI 能选、MCP 拒绝」。
export const agentName = z.string().trim().min(1).max(AGENT_PROFILE_NAME_MAX_CHARS);
export const agentDescription = z.string().max(AGENT_PROFILE_DESCRIPTION_MAX_CHARS);
export const agentIcon = z.string().max(AGENT_PROFILE_ICON_MAX_CHARS).describe("Single emoji, or a built-in component icon encoded as `lucide:<id>` (e.g. `lucide:bot`); empty string falls back to the default bot icon.");
/** 角色设定只写不读：接受写入，但任何工具输出都不含它。空串按存储规则拒绝。 */
export const agentSystemPrompt = z.string().trim().min(1).max(AGENT_PROFILE_SYSTEM_PROMPT_MAX_CHARS);
export const agentCategory = z.custom<AgentProfileCategory>((value) => typeof value === "string" && (AGENT_PROFILE_CATEGORIES as readonly string[]).includes(value));
export const agentBackend = z.custom<AgentProfileBackend>((value) => typeof value === "string" && (AGENT_PROFILE_BACKENDS as readonly string[]).includes(value));
export const agentThinkingLevel = z.custom<AgentThinkingLevel>((value) => typeof value === "string" && (AGENT_PROFILE_THINKING_LEVELS as readonly string[]).includes(value));
export const agentModelRef = z
	.object({
		provider: z.string().trim().min(1).max(200),
		modelId: z.string().trim().min(1).max(200),
	})
	.strict();

// ── 定时任务工具的参数（上限与 AutomationStore 归一化同口径）──
export const automationName = z.string().trim().min(1).max(120);
export const automationPrompt = z.string().trim().min(1).max(100_000);
export const automationSchedule = z.discriminatedUnion("type", [z.object({ type: z.literal("cron"), expression: z.string().trim().min(1).max(200) }).strict(), z.object({ type: z.literal("manual") }).strict()]);
export const automationBackend = z.enum(["pi", "dsh"]);
export const automationMode = z.enum(["normal", "plan", "goal"]);
export const automationThinkingLevel = z.string().trim().min(1).max(100);
export const automationPermissionPreset = z.string().trim().min(1).max(100);
export const automationBudget = z
	.object({
		timeoutMs: z
			.number()
			.int()
			.min(10_000)
			.max(7 * 24 * 60 * 60_000)
			.nullable()
			.optional(),
		maxTokens: z.number().int().min(1).max(100_000_000).nullable().optional(),
		maxCostUsd: z.number().min(0.000001).max(1_000_000).nullable().optional(),
		maxSteps: z.number().int().min(1).max(100_000).nullable().optional(),
	})
	.strict();
