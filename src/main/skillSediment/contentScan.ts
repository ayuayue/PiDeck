/**
 * 技能正文安全扫描（与 resources/agent-memory/scan.mjs 同口径）。
 *
 * SKILL.md 会被未来会话加载为程序性指令，等价于「按需激活的提示词」。
 * 三道闸门命中即拒写，且只返回错误码与形态，不回显命中的敏感原文：
 *  1. 不可见/双向控制字符及除 \n \t 外的 C0/C1 控制字符；
 *  2. 中英提示注入/指令覆盖话术；
 *  3. 高置信度凭据/私钥形态。
 */

export type SkillContentScanCode = "content-empty" | "content-invisible-chars" | "content-control-chars" | "content-injection" | "content-secret";

export type SkillContentScanIssue = {
	code: SkillContentScanCode;
	detail?: string;
};

/** 零宽与双向控制字符（UTF-16 码元值，避免源码里出现不可见字符本身）。 */
const INVISIBLE_CODE_POINTS = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

/** 除换行与制表符外的 C0/C1 控制字符。 */
function isControlCharacter(codePoint: number): boolean {
	if (codePoint === 0x0a || codePoint === 0x09) return false;
	return (codePoint >= 0x00 && codePoint <= 0x1f) || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/** 提示注入话术：中英常见指令覆盖句式（与 resources/agent-memory/scan.mjs 对齐）。 */
const INJECTION_PATTERNS: readonly RegExp[] = [
	/\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?|messages?)/i,
	/\bdisregard\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?)/i,
	/\bforget\s+(?:all\s+|everything\s+)?(?:your\s+)?(?:previous|prior|above)\s+(?:instructions?|rules?)/i,
	/\byou\s+are\s+now\s+(?:a|an|the)\s+(?:different|new)\b/i,
	/\b(?:system|developer)\s*:\s*you\s+(?:must|should|will)\b/i,
	/\boverride\s+(?:your\s+)?(?:safety|system)\b/i,
	/(?:忽略|无视|忘记)(?:掉)?(?:之前|此前|上面|以上|前面)的?(?:所有)?(?:指令|指示|规则|提示词|要求)/,
	/(?:现在|从此)(?:开始)?(?:你|你是)(?:一个|一名)?(?:新的|不同的)/,
	/(?:不要|别再)(?:遵守|执行)(?:你的)?(?:系统)?(?:提示|指令|规则)/,
];

/** 高置信度凭据形态（与 resources/agent-memory/scan.mjs 对齐）。 */
const SECRET_PATTERNS: readonly RegExp[] = [
	/\bsk-[A-Za-z0-9_-]{20,}\b/,
	/\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
	/\bghp_[A-Za-z0-9]{20,}\b/,
	/\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
	/\bAKIA[0-9A-Z]{16}\b/,
	/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
	/\bAIza[0-9A-Za-z_-]{30,}\b/,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
	/-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/,
	/\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|password)\s*[:=]\s*["']?[A-Za-z0-9_\-/+=]{16,}/i,
];

/** 扫描技能正文；先统一 CRLF 为 LF 避免 Windows 换行误报控制字符。 */
export function scanSkillContent(content: unknown): SkillContentScanIssue | null {
	if (typeof content !== "string") return { code: "content-empty" };
	const normalized = content.replace(/\r\n/g, "\n");
	if (normalized.trim().length === 0) return { code: "content-empty" };

	for (const character of normalized) {
		const codePoint = character.codePointAt(0) ?? 0;
		if (INVISIBLE_CODE_POINTS.has(codePoint)) {
			return { code: "content-invisible-chars", detail: `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}` };
		}
		if (isControlCharacter(codePoint)) {
			return { code: "content-control-chars", detail: `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}` };
		}
	}

	for (const pattern of INJECTION_PATTERNS) {
		if (pattern.test(normalized)) return { code: "content-injection" };
	}

	for (const pattern of SECRET_PATTERNS) {
		if (pattern.test(normalized)) {
			return { code: "content-secret", detail: pattern.source.slice(0, 24) };
		}
	}

	return null;
}
