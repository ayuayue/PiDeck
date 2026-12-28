import type { ChatMessage } from "../../shared/types";

/**
 * 自动任务结果摘要与「无异常静默」判定（纯函数，无 Electron 依赖）。
 *
 * 运行结束后，从会话最后一条非空助手文本中提取简明摘要写入 AutomationRun.summary，
 * 供收件箱审阅；同时以「宁可多提醒、绝不漏告警」为原则判断本次运行是否属于「无发现（clean）」。
 */

const MAX_SUMMARY_CHARS = 480;
const MAX_CLEAN_CHARS = 140;

/** 显式“无发现/无异常”短句模式（允许常见前缀如列表符/结论冒号，以及简短安抚尾巴）。 */
const CLEAN_LINE_PREFIX_RE = /^(?:[-*•]\s*)?(?:(?:结论|结果|总结|状态|summary|result|status)\s*[:：]\s*)?(?:[✅✓✔]\s*)?/i;
const CLEAN_OUTCOME_PATTERNS = [/^(?:无发现|未发现(?:任何)?(?:异常|问题|风险|变更|回归|故障)|一切正常|无异常|无新变更|无需处理)(?:[。！!.,，\s]|[:：][^。！!\n]{0,60})*$/i, /^(?:no findings?|nothing to report|all clear|no issues?(?:\s+were)?\s+found|no anomalies?|no changes?)(?:[.!,\s]|[:：][^.!\n]{0,80})*$/i];

/** 只要全文含转折或问题/故障词，一律判为 finding，绝不因为首行写「无变更」就吞掉后文告警。 */
const PROBLEM_SIGNAL_RE = /(?:但是|不过|然而|但发现|发现\s*\d+|发现以下|存在(?:异常|问题|风险|漏洞|故障|回归)|失败|报错|告警|高危|漏洞|未通过|崩溃|\b(?:however|but|failed|failure|error|errors|warning|warnings|alert|vulnerability|vulnerabilities|regression|broken|critical)\b)/i;

function extractMessageText(message: ChatMessage): string {
	const primary = typeof message.textWithoutThinking === "string" && message.textWithoutThinking.trim() ? message.textWithoutThinking : message.text;
	return typeof primary === "string" ? primary.trim() : "";
}

function stripMarkdownNoise(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, (block) => {
			const inner = block
				.replace(/^```[^\n]*\n?/, "")
				.replace(/\n?```$/, "")
				.trim();
			return inner.length <= 120 ? inner : `${inner.slice(0, 120)}…`;
		})
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\r\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function isSafeCleanOutcome(normalized: string): boolean {
	if (normalized.length > MAX_CLEAN_CHARS) return false;
	const lines = normalized
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length === 0 || lines.length > 2) return false;
	if (PROBLEM_SIGNAL_RE.test(normalized)) return false;
	const firstLine = lines[0].replace(CLEAN_LINE_PREFIX_RE, "").trim();
	return CLEAN_OUTCOME_PATTERNS.some((pattern) => pattern.test(firstLine));
}

export function extractAutomationRunOutcome(messages: readonly ChatMessage[]): { summary?: string; outcome?: "finding" | "clean" } {
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (msg.role !== "assistant") continue;
		const raw = extractMessageText(msg);
		if (!raw) continue;
		const normalized = stripMarkdownNoise(raw);
		if (!normalized) continue;
		const isClean = isSafeCleanOutcome(normalized);
		const summary = normalized.length > MAX_SUMMARY_CHARS ? `${normalized.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…` : normalized;
		return {
			summary,
			outcome: isClean ? "clean" : "finding",
		};
	}
	return {};
}
