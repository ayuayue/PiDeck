/**
 * 技能沉淀提示词常量、JSON 解析、YAML frontmatter 转义修复与确定性 SKILL.md 渲染。
 *
 * systemPrompt 只能由本文件（主进程）注入，渲染层永远无权传入。
 */

import {
	SKILL_SEDIMENT_MAX_BODY_BYTES,
	SKILL_SEDIMENT_MAX_BODY_LINES,
	SKILL_SEDIMENT_MAX_REFERENCE_BYTES,
	SKILL_SEDIMENT_MAX_REFERENCE_LINES,
	SKILL_SEDIMENT_MAX_REFERENCES,
	type SkillSedimentConfidence,
	type SkillSedimentDraft,
	type SkillSedimentEvidenceQuote,
	type SkillSedimentProposalAction,
	type SkillSedimentReferenceFile,
} from "../../shared/types/skillSediment";
import { scanSkillContent } from "./contentScan";
import { computeApprovalHash, isValidReferenceFilename, isValidSkillSlug, normalizeSkillSlug } from "./sedimentRules";

export const SKILL_DESCRIPTION_MAX_CHARS = 1024;
const EVIDENCE_MAX_ITEMS = 4;
const EVIDENCE_MAX_CHARS = 240;

export const SKILL_SEDIMENT_STAGE1_SYSTEM_PROMPT = `你是 PiDeck 的技能沉淀分析器（Stage 1：轻量判别）。
输入是一段 AI 编程助手与用户的会话转录，以及当前已有技能清单（仅含 name、description、managed）。
你的任务是严格判断：这次会话是否沉淀出了**值得保存为可复用 Skill（SKILL.md）的程序性工作流**。

## 核心准则（Be VERY selective，大多数会话都应输出 skip）
1. **Memory vs Skill 分流**：一句事实、个人偏好、单点仓库约定（如「用 npm 不用 pnpm」「提交不加 -A」）属于长期记忆，不属于 Skill → 输出 skip。
2. **只收程序性知识**：多步可复用流程、关键命令序列、真实排错/踩坑路径与验证标准，且已在本次会话里验证跑通。
3. **坚决 skip**：简单问答、翻译、纯信息检索、1-2 步琐碎改动、未验证成功的猜测、一次性临时故障/事故流水账、AGENTS.md 已写明的红线。
4. **Class-level 命名**：name 必须描述一类可复现任务（小写 kebab-case），不要写 PR 号、issue 号、日期或一次性文件名。
5. **优先更新受管技能**：若现有列表中 managed=true 的技能已覆盖该主题、只需补坑或补分支，优先输出 decision="update" 并填写 targetSkill。若命中 managed=false 的用户手写技能，不要提议覆盖，直接输出 skip。

## 输出格式（严格单个 JSON 对象，不要任何解释文字）
{
  "decision": "create | update | skip",
  "reason": "一句话说明为什么值得沉淀或为何跳过",
  "confidence": "high | medium | low",
  "scope": "project | global",
  "name": "kebab-case-skill-slug",
  "description": "触发导向的一句话描述：什么场景用、什么场景不要用",
  "targetSkill": "已有受管技能名（仅 decision=update 时必填）",
  "evidenceQuotes": [{ "quote": "简短原话或现象", "turnRange": [3, 7] }]
}
当 decision="skip" 时，仅需返回 decision 与 reason。`;

export const SKILL_SEDIMENT_STAGE2_SYSTEM_PROMPT = `你是 PiDeck 的技能草稿生成器（Stage 2：结构化合成）。
输入是会话转录与 Stage 1 确认的技能意图；若为更新已有受管技能，还会附带原 SKILL.md 正文。
请提炼去除弯路后的最短正确路径、真实踩坑点与验证步骤，输出严格 JSON 对象，不要输出 Markdown 围栏外的解释文字。

## 硬性约束
1. 不写日期、PR/issue 号、会话 ID、个人绝对路径或任何密钥/令牌。
2. 精简干练，保证渲染后的 SKILL.md 正文不超过 200 行、8 KiB。
3. 若为更新模式，在保留原有有效内容的前提下做增量合并，不要无故删掉已有验证步骤。
4. description 必须是触发导向的一句话（推荐 ≤ 200 字符，硬上限 1024）。
5. references 为可选字段，默认省略或 []；仅当存在较长可复用模板/检查清单、放进 SKILL.md 会超 200 行时，才拆出最多 4 个 references/ 文件（文件名小写字母/数字/点/下划线/短横线，扩展名限定 md/txt/json/yaml/yml/sh/ps1，单文件 ≤ 16 KiB / 400 行）。

## 输出格式（严格单个 JSON 对象）
{
  "name": "kebab-case-skill-slug",
  "description": "触发导向描述",
  "whenToUse": "适用场景与不适用边界",
  "procedure": ["步骤 1（含关键命令）", "步骤 2"],
  "pitfalls": ["坑与规避方式"],
  "verification": ["验证命令与期望结果"],
  "references": [{ "filename": "checklist.md", "content": "..." }]
}`;

export type ExistingSkillSummary = {
	name: string;
	description: string;
	managed: boolean;
};

export type ParsedStage1Result =
	| { decision: "skip"; reason: string }
	| {
			decision: SkillSedimentProposalAction;
			reason: string;
			confidence: SkillSedimentConfidence;
			scope: "project" | "global";
			name: string;
			description: string;
			targetSkill?: string;
			evidenceQuotes: SkillSedimentEvidenceQuote[];
	  };

export type ParsedStage2Result = {
	name: string;
	description: string;
	whenToUse: string;
	procedure: string[];
	pitfalls: string[];
	verification: string[];
	references?: SkillSedimentReferenceFile[];
};

export type SkillMarkdownValidation = { ok: true; name: string; description: string; body: string } | { ok: false; code: string; detail?: string };

/** 拼装 Stage 1 用户输入（不传受保护的内置技能）。 */
export function buildStage1UserPrompt(input: { transcript: string; existingSkills: readonly ExistingSkillSummary[]; projectName?: string }): string {
	const lines: string[] = [];
	if (input.projectName) lines.push(`当前项目：${input.projectName}`);
	if (input.existingSkills.length > 0) {
		lines.push("已有技能清单（name | managed | description）：");
		for (const skill of input.existingSkills.slice(0, 80)) {
			const desc = skill.description.replace(/\s+/g, " ").trim().slice(0, 160);
			lines.push(`- ${skill.name} | managed=${skill.managed ? "true" : "false"} | ${desc}`);
		}
	} else {
		lines.push("已有技能清单：（空）");
	}
	lines.push("", "会话转录：", input.transcript);
	return lines.join("\n");
}

/** 拼装 Stage 2 用户输入。 */
export function buildStage2UserPrompt(input: { transcript: string; proposal: { action: SkillSedimentProposalAction; name: string; description: string; reason: string; targetSkill?: string }; existingContent?: string }): string {
	const lines: string[] = [`动作：${input.proposal.action}`, `目标技能名：${input.proposal.name}`, `目标描述：${input.proposal.description}`, `沉淀理由：${input.proposal.reason}`];
	if (input.proposal.action === "update" && input.existingContent) {
		lines.push("", "原 SKILL.md 正文：", input.existingContent);
	}
	lines.push("", "会话转录：", input.transcript);
	return lines.join("\n");
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	try {
		const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** 模型文本可能被记录为跳过原因或再传给下一阶段，只抛稳定码。 */
function checkModelText(...fields: unknown[]): void {
	for (const field of fields) {
		if (typeof field !== "string" || !field.trim()) continue;
		const issue = scanSkillContent(field);
		if (issue) throw new Error(issue.code);
	}
}

/** 折叠空白可能拼出完整的凭据标记，截断则可能破坏标记。两次扫描都在截断前。 */
function parseSummaryText(raw: unknown): string {
	if (typeof raw !== "string") return "";
	const text = raw.replace(/\s+/g, " ").trim();
	checkModelText(raw);
	if (text !== raw) checkModelText(text);
	return text;
}

function parseEvidenceQuotes(raw: unknown): SkillSedimentEvidenceQuote[] {
	if (!Array.isArray(raw)) return [];
	const out: SkillSedimentEvidenceQuote[] = [];
	for (const item of raw) {
		if (out.length >= EVIDENCE_MAX_ITEMS) break;
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as Record<string, unknown>;
		const quote = parseSummaryText(rec.quote).slice(0, EVIDENCE_MAX_CHARS);
		if (!quote) continue;
		const range = Array.isArray(rec.turnRange) && rec.turnRange.length === 2 && Number.isFinite(rec.turnRange[0]) && Number.isFinite(rec.turnRange[1]) ? ([Math.floor(Number(rec.turnRange[0])), Math.floor(Number(rec.turnRange[1]))] as [number, number]) : undefined;
		out.push(range ? { quote, turnRange: range } : { quote });
	}
	return out;
}

/** 解析 Stage 1 判别结果；格式不符返回 null（调用方不推进水位）。 */
export function parseStage1Output(raw: string): ParsedStage1Result | null {
	const obj = extractJsonObject(raw);
	if (!obj) return null;
	const decision = typeof obj.decision === "string" ? obj.decision.trim() : "";
	const reason = parseSummaryText(obj.reason).slice(0, 400);
	if (decision === "skip") return { decision: "skip", reason: reason || "not-worthy" };
	if (decision !== "create" && decision !== "update") return null;

	const rawName = typeof obj.name === "string" ? obj.name : "";
	const name = normalizeSkillSlug(rawName);
	const description = parseSummaryText(obj.description);
	if (!name || !isValidSkillSlug(name) || !description || description.length > SKILL_DESCRIPTION_MAX_CHARS) return null;

	const scope = obj.scope === "global" ? "global" : "project";
	const confidence: SkillSedimentConfidence = obj.confidence === "high" || obj.confidence === "low" ? obj.confidence : "medium";
	const targetSkill = typeof obj.targetSkill === "string" ? normalizeSkillSlug(obj.targetSkill) : "";
	if (decision === "update" && !targetSkill) return null;
	checkModelText(rawName, obj.targetSkill, name, targetSkill);

	return {
		decision,
		reason: reason || description,
		confidence,
		scope,
		name,
		description,
		...(decision === "update" ? { targetSkill } : {}),
		evidenceQuotes: parseEvidenceQuotes(obj.evidenceQuotes),
	};
}

function parseStringList(raw: unknown, maxItems = 20): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const item of raw) {
		if (out.length >= maxItems) break;
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (trimmed) out.push(trimmed);
	}
	return out;
}

/** 校验落盘前的 references/ 附件集合：数量、文件名、查重、大小/行数与安全扫描。 */
export function validateReferenceFiles(references: unknown, remote = false): { ok: true; files: SkillSedimentReferenceFile[] } | { ok: false; code: string; detail?: string } {
	if (references === undefined) return { ok: true, files: [] };
	if (!Array.isArray(references)) return { ok: false, code: "reference-invalid" };
	if (remote && references.length > 0) return { ok: false, code: "remote-references-unsupported" };
	if (references.length > SKILL_SEDIMENT_MAX_REFERENCES) return { ok: false, code: "reference-too-many" };
	const seen = new Set<string>();
	const files: SkillSedimentReferenceFile[] = [];
	const entries: readonly unknown[] = references;
	for (const item of entries) {
		if (!item || typeof item !== "object" || Array.isArray(item) || !("filename" in item) || !("content" in item) || Object.keys(item).length !== 2) return { ok: false, code: "reference-invalid" };
		const filename = typeof item.filename === "string" ? item.filename.trim() : "";
		if (!isValidReferenceFilename(filename)) return { ok: false, code: "invalid-reference-name" };
		const key = filename.toLowerCase();
		if (seen.has(key)) return { ok: false, code: "duplicate-reference-name" };
		if (typeof item.content !== "string" || !item.content.trim()) return { ok: false, code: "reference-empty" };
		const normalized = item.content.replace(/\r\n/g, "\n");
		if (Buffer.byteLength(normalized, "utf8") > SKILL_SEDIMENT_MAX_REFERENCE_BYTES) return { ok: false, code: "reference-too-large" };
		if (normalized.split("\n").length > SKILL_SEDIMENT_MAX_REFERENCE_LINES) return { ok: false, code: "reference-too-many-lines" };
		const scanIssue = scanSkillContent(filename) ?? scanSkillContent(normalized);
		if (scanIssue) return { ok: false, code: scanIssue.code };
		seen.add(key);
		files.push({ filename, content: normalized });
	}
	return { ok: true, files };
}

/** 解析 Stage 2 草稿合成结果。 */
export function parseStage2Output(raw: string, remote = false): ParsedStage2Result | null {
	const obj = extractJsonObject(raw);
	if (!obj) return null;
	// 附件按整包接收，否则正文里可能留有指向已丢弃文件的链接。
	const checked = validateReferenceFiles(obj.references, remote);
	if (!checked.ok) throw new Error(checked.code);
	const references = checked.files;
	const name = normalizeSkillSlug(typeof obj.name === "string" ? obj.name : "");
	const description = parseSummaryText(obj.description);
	const whenToUse = typeof obj.whenToUse === "string" ? obj.whenToUse.trim() : "";
	const procedure = parseStringList(obj.procedure);
	const pitfalls = parseStringList(obj.pitfalls);
	const verification = parseStringList(obj.verification);
	if (!name || !isValidSkillSlug(name) || !description || description.length > SKILL_DESCRIPTION_MAX_CHARS) return null;
	if (!whenToUse || procedure.length === 0) return null;
	checkModelText(obj.name, name, whenToUse, ...procedure, ...pitfalls, ...verification);
	return { name, description, whenToUse, procedure, pitfalls, verification, ...(references.length > 0 ? { references } : {}) };
}

/** YAML frontmatter 标量转义：折叠换行，含特殊字符时用双引号安全包裹。 */
export function sanitizeSkillFrontmatterValue(value: string): string {
	const singleLine = value.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
	const needsQuote = /[:#\[\]{}&*!|>'"%@`]/.test(singleLine) || singleLine.startsWith("-") || singleLine.startsWith("?");
	if (!needsQuote) return singleLine;
	return `"${singleLine.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** 宿主确定性渲染标准 SKILL.md（不写入任何私有 provenance frontmatter）。 */
export function renderSkillMarkdown(draft: ParsedStage2Result): string {
	const safeDesc = sanitizeSkillFrontmatterValue(draft.description);
	const lines: string[] = ["---", `name: ${draft.name}`, `description: ${safeDesc}`, "---", "", `# ${draft.name}`, "", "## When to Use", "", draft.whenToUse, "", "## Procedure", "", ...draft.procedure.map((step, index) => `${index + 1}. ${step}`)];
	if (draft.pitfalls.length > 0) {
		lines.push("", "## Pitfalls", "", ...draft.pitfalls.map((item) => `- ${item}`));
	}
	if (draft.verification.length > 0) {
		lines.push("", "## Verification", "", ...draft.verification.map((item) => `- ${item}`));
	}
	return `${lines.join("\n")}\n`;
}

/** 由 Stage 2 结构生成带 approvalHash 的完整草稿对象。 */
export function buildSedimentDraft(parsed: ParsedStage2Result, base?: { content: string; hash: string }): SkillSedimentDraft {
	const markdown = renderSkillMarkdown(parsed);
	const refs = parsed.references && parsed.references.length > 0 ? parsed.references : undefined;
	return {
		...parsed,
		...(refs ? { references: refs } : {}),
		markdown,
		approvalHash: computeApprovalHash(markdown, refs),
		...(base ? { baseContent: base.content, baseHash: base.hash } : {}),
	};
}

/** 解析 frontmatter（仅提取顶层 key: value，兼容双引号反转义）。 */
export function parseSimpleFrontmatter(raw: string): { fields: Record<string, string>; body: string } | null {
	const normalized = raw.replace(/\r\n/g, "\n");
	const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	if (!match) return null;
	const fields: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const idx = line.indexOf(":");
		if (idx <= 0) continue;
		const key = line.slice(0, idx).trim();
		let val = line.slice(idx + 1).trim();
		if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
			val = val.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
		} else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
			val = val.slice(1, -1).replace(/''/g, "'");
		}
		if (key) fields[key] = val;
	}
	return { fields, body: match[2] };
}

/** 落盘前校验渲染/编辑后的完整 SKILL.md：slug、frontmatter、8 KiB/200 行上限、安全扫描。 */
export function validateRenderedSkillMarkdown(expectedName: string, markdown: string): SkillMarkdownValidation {
	if (!isValidSkillSlug(expectedName)) return { ok: false, code: "invalid-skill-name" };
	if (typeof markdown !== "string" || !markdown.trim()) return { ok: false, code: "content-empty" };
	const normalized = markdown.replace(/\r\n/g, "\n");
	const parsed = parseSimpleFrontmatter(normalized);
	if (!parsed) return { ok: false, code: "invalid-frontmatter" };
	const fmName = (parsed.fields.name ?? "").trim();
	const fmDesc = (parsed.fields.description ?? "").trim();
	if (!isValidSkillSlug(fmName) || fmName !== expectedName) return { ok: false, code: "frontmatter-name-mismatch" };
	if (!fmDesc) return { ok: false, code: "description-required" };
	if (fmDesc.length > SKILL_DESCRIPTION_MAX_CHARS) return { ok: false, code: "description-too-long" };
	const body = parsed.body.trim();
	if (!body) return { ok: false, code: "body-empty" };
	const bodyBytes = Buffer.byteLength(body, "utf8");
	if (bodyBytes > SKILL_SEDIMENT_MAX_BODY_BYTES) return { ok: false, code: "body-too-large" };
	const bodyLines = body.split("\n").length;
	if (bodyLines > SKILL_SEDIMENT_MAX_BODY_LINES) return { ok: false, code: "body-too-long" };
	const scanIssue = scanSkillContent(normalized);
	if (scanIssue) return { ok: false, code: scanIssue.code, ...(scanIssue.detail ? { detail: scanIssue.detail } : {}) };
	return { ok: true, name: fmName, description: fmDesc, body };
}
