import { buildComposerPromptSubmission } from "../../renderer/src/composerBehavior";
import type { AutomationTask } from "../../shared/types";

const QUIET_CLEAN_HINT = "If there are no findings or issues to report, start your final reply with a single short line: 无发现 (or No findings).";

/** 构造 pi 后端的自动任务隐藏指令（含可选智能体角色设定与无异常静默约定）。 */
export function buildAutomationAgentMessage(task: AutomationTask, agentPersona?: string, quietWhenClean?: boolean): string {
	const parts = [`[Automation: ${task.name}] Please complete this task autonomously without waiting for follow-up inputs.`];
	if (quietWhenClean) parts.push(QUIET_CLEAN_HINT);
	if (agentPersona?.trim()) parts.push(`[Agent Role]\n${agentPersona.trim()}`);
	const instruction = parts.join("\n\n");
	const { message, agentMessage } = buildComposerPromptSubmission(task.prompt, task.mode ?? "normal");
	// pi 扩展从首字符识别模式标记。普通提示词和斜线命令沿用宿主指令在前的格式。
	return agentMessage ? `${agentMessage}\n\n${instruction}` : `${instruction}\n\n${message}`;
}

/** 构造 DSH 后端的自动任务用户消息（DSH 不支持隐藏 agentMessage，仅按需拼接角色与静默约定）。 */
export function buildAutomationDshMessage(prompt: string, agentPersona?: string, quietWhenClean?: boolean): string {
	const parts: string[] = [];
	if (agentPersona?.trim()) parts.push(`[Agent Role]\n${agentPersona.trim()}`);
	if (quietWhenClean) parts.push(QUIET_CLEAN_HINT);
	parts.push(prompt);
	return parts.join("\n\n");
}
