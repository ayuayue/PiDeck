import { resolveEnhanceTargetModel, type EnhanceModelSelection } from "../../shared/enhanceModelPreference";
import type { AutomationDraftProposal, AutomationSchedule, AutomationTaskMode, GenerateAutomationDraftInput, GenerateAutomationDraftResult, RewriteAutomationPromptInput, RewriteAutomationPromptResult } from "../../shared/types";
import type { EnhancePromptService } from "../pi/enhance/EnhancePromptService";
import { parseAutomationCron, previewAutomationCron } from "./automationCron";

/**
 * 自动任务 AI 草稿生成与提示词改写服务（docs/host-boundaries.md 例外四）。
 *
 * 复用一次性补全侧车 `pi-enhance-host.mjs` 的独立实例 `"automation-draft"`：
 * - `systemPrompt` 固定为主进程常量，渲染层禁传；
 * - 输出严格经主进程 JSON 提取 + 项目/智能体白名单 + `parseAutomationCron` 校验后返回；
 * - 仅生成确认草稿，不直接落盘任务（由用户在前端点「确认并启用」或「先试跑一次」决定）。
 */

export type AutomationDraftProjectRef = { id: string; name: string };
export type AutomationDraftAgentRef = { id: string; name: string; description?: string };

export type AutomationDraftServiceDeps = {
	completionService: EnhancePromptService;
	listProjects: () => AutomationDraftProjectRef[];
	listAgents: () => AutomationDraftAgentRef[];
	resolveFallbackModel: (preferred?: { provider: string; modelId: string }) => Promise<EnhanceModelSelection | null> | EnhanceModelSelection | null;
};

const DRAFT_SYSTEM_PROMPT = [
	"你是 PiDeck 桌面工作台的自动任务规划助手。",
	"用户会用一句话描述想自动执行的任务。请把它转换成一个严格合法的 JSON 对象（不要输出任何 Markdown 代码围栏或额外解释文字）。",
	"JSON 字段规范：",
	"- name: string，简短清晰的任务名称（≤ 28 字）",
	"- projectId: string，必须从给定的 projects 列表里选一个 id（若上下文指定了默认项目且用户未点名其他项目，则沿用默认项目）",
	'- scheduleType: "cron" | "manual"',
	'- cron: string（仅 scheduleType="cron" 时提供），标准 5 段本地时间 Cron（分 时 日 月 周），例如 "0 9 * * 1-5"、"30 18 * * *"、"0 * * * *"。若用户未提具体时间但提到每天/工作日，默认工作日 09:00（"0 9 * * 1-5"）。',
	"- prompt: string，把用户的需求改写成「脱离当前聊天上下文也能独立跑通」的完整可执行指令，包含检查步骤、关注重点和简洁输出格式；若是巡检/监控/告警类任务，末尾加上：若无异常或无需处理，首行仅回复「无发现」。",
	'- mode: "normal" | "plan" | "goal"（默认 "normal"；纯分析只读计划用 "plan"；多步骤自主闭环目标用 "goal"）',
	"- agentId: string | null，可选从给定 agents 列表里挑一个最匹配的智能体 id，没有特别匹配则填 null",
	"- quietWhenClean: boolean，巡检/检查类任务为 true，日报/固定汇总类任务为 false",
].join("\n");

const REWRITE_SYSTEM_PROMPT = [
	"你是 PiDeck 自动任务指令优化专家。",
	"请把用户的简短任务说明改写为一段可直接交给后台全新 AI Agent 会话独立执行的清晰 Prompt。",
	"要求：",
	"1. 不依赖任何当前聊天上下文，明确执行范围、核查要点与期望输出格式；",
	"2. 保持精炼、结构清晰、可直接落地，不要虚构不存在的脚本名或网址；",
	"3. 若任务属于巡检/监控/排查类，在末尾补充「若无异常，首行直接输出『无发现』」；",
	"4. 只输出改写后的 Prompt 正文，不要加前言、引号或 Markdown 围栏。",
].join("\n");

function runSingleCompletion(service: EnhancePromptService, input: { text: string; systemPrompt: string; provider: string; modelId: string }): Promise<string> {
	return new Promise((resolve, reject) => {
		let settled = false;
		let buffer = "";
		void service
			.enhance(
				{
					userText: input.text,
					provider: input.provider,
					modelId: input.modelId,
					systemPrompt: input.systemPrompt,
				},
				{
					onDelta: (delta) => {
						buffer += delta;
					},
					onDone: (finalText) => {
						if (settled) return;
						settled = true;
						resolve((finalText || buffer).trim());
					},
					onAborted: () => {
						if (settled) return;
						settled = true;
						reject(new Error("AI 请求已取消"));
					},
					onError: (_kind, message) => {
						if (settled) return;
						settled = true;
						reject(new Error(message || "AI 生成失败"));
					},
				},
			)
			.then((accepted) => {
				if (!accepted.ok && !settled) {
					settled = true;
					reject(new Error(accepted.message || "AI 侧车暂不可用"));
				}
			})
			.catch((error) => {
				if (settled) return;
				settled = true;
				reject(error);
			});
	});
}

function tryParseObject(text: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(text);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** 跳过字符串字面量与转义符，扫描所有平衡的 `{ ... }` 片段并尝试解析为 JSON 对象。 */
function extractFirstBalancedJsonObject(text: string): Record<string, unknown> | null {
	for (let start = 0; start < text.length; start++) {
		if (text[start] !== "{") continue;
		let depth = 0;
		let inString = false;
		let escaped = false;
		for (let i = start; i < text.length; i++) {
			const ch = text[i];
			if (inString) {
				if (escaped) escaped = false;
				else if (ch === "\\") escaped = true;
				else if (ch === '"') inString = false;
				continue;
			}
			if (ch === '"') {
				inString = true;
			} else if (ch === "{") {
				depth += 1;
			} else if (ch === "}") {
				depth -= 1;
				if (depth === 0) {
					const parsed = tryParseObject(text.slice(start, i + 1));
					if (parsed) return parsed;
					break;
				}
			}
		}
	}
	return null;
}

/** 从模型输出中稳健提取首个合法 JSON 对象（优先 fenced json 块，再走字符串感知括号配对）。 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const direct = tryParseObject(trimmed);
	if (direct) return direct;

	const fencedMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi);
	for (const match of fencedMatches) {
		const candidate = match[1]?.trim();
		if (!candidate) continue;
		const parsed = tryParseObject(candidate) ?? extractFirstBalancedJsonObject(candidate);
		if (parsed) return parsed;
	}

	return extractFirstBalancedJsonObject(trimmed);
}

/** 将模型返回的原始 JSON 经项目/智能体白名单与 Cron 解析校验后转换为安全草稿。 */
export function normalizeGeneratedDraft(
	raw: string,
	context: {
		instruction: string;
		defaultProjectId: string;
		projects: readonly AutomationDraftProjectRef[];
		agents: readonly AutomationDraftAgentRef[];
		timezone: string;
	},
): AutomationDraftProposal | null {
	const parsed = extractJsonObject(raw);
	if (!parsed) return null;

	const projectIds = new Set(context.projects.map((p) => p.id));
	const agentIds = new Set(context.agents.map((a) => a.id));

	const rawName = typeof parsed.name === "string" ? parsed.name.trim() : "";
	const fallbackName = context.instruction.trim().slice(0, 28) || "自动任务";
	const name = (rawName || fallbackName).slice(0, 80);

	const rawProjectId = typeof parsed.projectId === "string" ? parsed.projectId.trim() : "";
	const projectId = projectIds.has(rawProjectId) ? rawProjectId : context.defaultProjectId;

	const rawPrompt = typeof parsed.prompt === "string" ? parsed.prompt.trim() : "";
	const prompt = rawPrompt || context.instruction.trim();

	let schedule: AutomationSchedule;
	let cronFallbackWarning: string | undefined;
	const rawType = parsed.scheduleType === "manual" ? "manual" : "cron";
	if (rawType === "manual") {
		schedule = { type: "manual" };
	} else {
		const candidateCron = typeof parsed.cron === "string" ? parsed.cron.trim() : "";
		let validCron = "0 9 * * 1-5";
		if (candidateCron) {
			try {
				parseAutomationCron(candidateCron);
				validCron = candidateCron;
			} catch {
				// 模型偶发给出非五段表达式时安全回退到工作日 9:00，并透出告警供用户核对
				cronFallbackWarning = candidateCron;
			}
		}
		schedule = { type: "cron", expression: validCron };
	}

	const rawMode = parsed.mode;
	const mode: AutomationTaskMode | undefined = rawMode === "plan" || rawMode === "goal" || rawMode === "normal" ? rawMode : undefined;

	const rawAgentId = typeof parsed.agentId === "string" ? parsed.agentId.trim() : "";
	const agentId = rawAgentId && agentIds.has(rawAgentId) ? rawAgentId : undefined;

	const quietWhenClean = typeof parsed.quietWhenClean === "boolean" ? parsed.quietWhenClean : true;
	let nextRuns: number[] = [];
	if (schedule.type === "cron") {
		try {
			nextRuns = previewAutomationCron(schedule.expression, new Date(), 3).map((d) => d.getTime());
		} catch {
			nextRuns = [];
		}
	}

	return {
		name,
		projectId,
		prompt,
		schedule,
		...(mode && mode !== "normal" ? { mode } : {}),
		...(agentId ? { agentId } : {}),
		quietWhenClean,
		nextRuns,
		timezone: context.timezone,
		...(cronFallbackWarning ? { cronFallbackWarning } : {}),
	};
}

export class AutomationDraftService {
	/** 同一单飞道内的串行队列：防止并发调用 generateDraft 与 rewritePrompt 互相打断。 */
	private requestChain: Promise<unknown> = Promise.resolve();

	constructor(private readonly deps: AutomationDraftServiceDeps) {}

	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const next = this.requestChain.catch(() => undefined).then(work);
		this.requestChain = next.catch(() => undefined);
		return next;
	}

	generateDraft(input: GenerateAutomationDraftInput): Promise<GenerateAutomationDraftResult> {
		return this.enqueue(async () => {
			const instruction = (input.instruction ?? "").trim();
			if (!instruction) return { ok: false, message: "请输入你想自动化的任务描述" };

			const projects = this.deps.listProjects();
			if (projects.length === 0) return { ok: false, message: "请先添加一个项目后再创建自动任务" };

			const defaultProjectId = input.projectId && projects.some((p) => p.id === input.projectId) ? input.projectId : projects[0].id;
			const model = await this.resolveModel(input.preferredModel);
			if (!model) return { ok: false, message: "未找到可用模型，请先在设置中配置模型后再使用 AI 生成" };

			const agents = this.deps.listAgents();
			const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
			const userPayload = JSON.stringify(
				{
					instruction,
					defaultProjectId,
					timezone,
					nowIso: new Date().toISOString(),
					projects: projects.slice(0, 40),
					agents: agents.slice(0, 30).map((a) => ({ id: a.id, name: a.name, description: a.description?.slice(0, 120) })),
				},
				null,
				2,
			);

			try {
				const raw = await runSingleCompletion(this.deps.completionService, {
					text: userPayload,
					systemPrompt: DRAFT_SYSTEM_PROMPT,
					provider: model.provider,
					modelId: model.modelId,
				});
				const draft = normalizeGeneratedDraft(raw, {
					instruction,
					defaultProjectId,
					projects,
					agents,
					timezone,
				});
				if (!draft) return { ok: false, message: "AI 返回格式异常，请重试或直接手动配置" };
				return { ok: true, draft };
			} catch (error) {
				return { ok: false, message: error instanceof Error ? error.message : String(error) };
			}
		});
	}

	rewritePrompt(input: RewriteAutomationPromptInput): Promise<RewriteAutomationPromptResult> {
		return this.enqueue(async () => {
			const prompt = (input.prompt ?? "").trim();
			if (!prompt) return { ok: false, message: "请先输入任务描述或指令" };

			const model = await this.resolveModel(input.preferredModel);
			if (!model) return { ok: false, message: "未找到可用模型，请先在设置中配置模型" };

			const text = input.name?.trim() ? `任务名称：${input.name.trim()}\n原始说明：${prompt}` : prompt;
			try {
				const rewritten = await runSingleCompletion(this.deps.completionService, {
					text,
					systemPrompt: REWRITE_SYSTEM_PROMPT,
					provider: model.provider,
					modelId: model.modelId,
				});
				const cleaned = rewritten
					.replace(/^```(?:\w+)?\s*/i, "")
					.replace(/\s*```$/i, "")
					.trim();
				if (!cleaned) return { ok: false, message: "AI 返回为空，请重试" };
				return { ok: true, prompt: cleaned };
			} catch (error) {
				return { ok: false, message: error instanceof Error ? error.message : String(error) };
			}
		});
	}

	private async resolveModel(preferred?: { provider: string; modelId: string }): Promise<EnhanceModelSelection | null> {
		const trimmedPreferred = preferred && typeof preferred.provider === "string" && typeof preferred.modelId === "string" && preferred.provider.trim() && preferred.modelId.trim() ? { provider: preferred.provider.trim(), modelId: preferred.modelId.trim() } : undefined;
		if (trimmedPreferred) return trimmedPreferred;
		const fallback = await this.deps.resolveFallbackModel(undefined);
		const trimmedFallback = fallback && typeof fallback.provider === "string" && typeof fallback.modelId === "string" && fallback.provider.trim() && fallback.modelId.trim() ? { provider: fallback.provider.trim(), modelId: fallback.modelId.trim() } : null;
		return resolveEnhanceTargetModel({
			configured: undefined,
			fallback: trimmedFallback,
		});
	}
}
