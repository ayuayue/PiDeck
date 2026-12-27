/**
 * agent-memory 高频聚类 → 技能沉淀提案（纯函数 + 主进程专属提示词，零 Electron 依赖）。
 *
 * 仅读取 failures.md / MEMORY.md（跳过个人偏好 user 与用户手写常驻规则 standing），
 * 聚类提炼可复用工作流；输出沿用 Stage 1 / Stage 2 JSON 契约，绝不自动写入技能目录。
 */

import type { AgentMemoryEntryList } from "../../shared/types/agentMemory";
import type { ExistingSkillSummary } from "./sedimentPrompts";

export const MEMORY_CLUSTER_MAX_DIGEST_CHARS = 12_000;
const MEMORY_CLUSTER_MAX_ENTRY_CHARS = 600;

export const SKILL_SEDIMENT_MEMORY_STAGE1_SYSTEM_PROMPT = `你是 PiDeck 的长期记忆聚类分析器（Stage 1：记忆→技能升维）。
输入是用户长期记忆中的高频教训（failure）与经验条目（memory），以及当前已有技能清单（仅含 name、description、managed）。
你的任务是严格判断：这些条目中是否**多次出现或聚合成一套值得固化为可复用 Skill（SKILL.md）的程序性工作流/排错手册**。

## 核心准则（Be VERY selective）
1. 只升维「可复现流程 + 踩坑分支 + 验证方式」；零散偏好、单点事实或孤立一次性记录一律 skip。
2. 若现有 managed=true 技能已覆盖该主题，优先输出 decision="update" 并填写 targetSkill；命中 managed=false 手写技能时输出 skip。
3. name 使用小写 kebab-case（class-level 命名），不带日期、PR/issue 号或项目绝对路径。

## 输出格式（严格单个 JSON 对象，不要任何解释文字）
{
  "decision": "create | update | skip",
  "reason": "一句话说明聚类依据或为何跳过",
  "confidence": "high | medium | low",
  "scope": "project | global",
  "name": "kebab-case-skill-slug",
  "description": "触发导向的一句话描述：什么场景用、什么场景不要用",
  "targetSkill": "已有受管技能名（仅 decision=update 时必填）",
  "evidenceQuotes": [{ "quote": "被引用的记忆摘要" }]
}
当 decision="skip" 时，仅需返回 decision 与 reason。`;

export type MemoryClusterDigest = {
	entryCount: number;
	failureCount: number;
	digest: string;
};

/** 汇总 failure 与 memory 条目（failure 优先），排除 user 与 standing，上限 12,000 字符。 */
export function collectMemoryClusterDigest(list: AgentMemoryEntryList, filterProjectKey?: string): MemoryClusterDigest {
	const failures: string[] = [];
	const memories: string[] = [];
	for (const group of list.groups) {
		if (group.target !== "failure" && group.target !== "memory") continue;
		if (filterProjectKey && group.scope === "project" && group.projectId !== filterProjectKey) continue;
		if (filterProjectKey && group.scope === "device") continue;
		const scopeLabel = group.scope === "global" ? "global" : group.scope === "project" ? `project:${group.projectName || group.projectId}` : "device";
		for (const entry of group.entries) {
			const clean = entry.content.replace(/\s+/g, " ").trim().slice(0, MEMORY_CLUSTER_MAX_ENTRY_CHARS);
			if (!clean) continue;
			const line = `- [${group.target}|${scopeLabel}${entry.category ? `|${entry.category}` : ""}] ${clean}`;
			if (group.target === "failure") failures.push(line);
			else memories.push(line);
		}
	}
	const ordered = [...failures, ...memories];
	const lines: string[] = [];
	let totalChars = 0;
	for (const line of ordered) {
		const next = totalChars + line.length + (lines.length > 0 ? 1 : 0);
		if (next > MEMORY_CLUSTER_MAX_DIGEST_CHARS) break;
		lines.push(line);
		totalChars = next;
	}
	return { entryCount: ordered.length, failureCount: failures.length, digest: lines.join("\n") };
}

/** 拼装记忆聚类 Stage 1 用户提示词。 */
export function buildMemoryStage1UserPrompt(input: { digest: string; existingSkills: readonly ExistingSkillSummary[]; projectName?: string }): string {
	const lines: string[] = [];
	if (input.projectName) lines.push(`目标项目：${input.projectName}`);
	if (input.existingSkills.length > 0) {
		lines.push("已有技能清单（name | managed | description）：");
		for (const skill of input.existingSkills.slice(0, 80)) {
			const desc = skill.description.replace(/\s+/g, " ").trim().slice(0, 160);
			lines.push(`- ${skill.name} | managed=${skill.managed ? "true" : "false"} | ${desc}`);
		}
	} else {
		lines.push("已有技能清单：（空）");
	}
	lines.push("", "长期记忆条目（failure 优先，已排除 user 与 standing）：", input.digest);
	return lines.join("\n");
}
