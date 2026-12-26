/**
 * ACP 线格式宽容层：各 CLI 对 session/update 字段位形的实测偏差收拢于此。
 *
 * 目录（按 CLI 归因，改动前先看对应实测注释）：
 * - parseUsageUpdate：usage_update 是 ACP v1 规范字段（used/size/cost），但实现间有偏差：
 *   字段在顶层或 usage 子对象、cost 是数字或 {amount,currency}；`_meta.usage.model_calls`
 *   是 CodeBuddy ≥2.184 的非标准扩展（需 initialize 声明 modelCallMetrics 才下发）。
 * - readAcpCommandsUpdate：available_commands_update 的命令数组，规范字段是 availableCommands
 *   （SDK SessionUpdate / ACP v1 schema）；兼容旧实现/草稿的 commands 键。
 * - readAcpSessionTitle：session_info_update 的标题键 title | sessionTitle 双读
 *   ——实现间遗留两种命名。
 * - readAcpPlanEntries：plan 的条目键 entries | plan 双读（规范字段是 entries）。
 *
 * 原则：只做只读兼容，不改出站协议；读不出的字段按缺省处理（不抛错、不告警）。
 * 投影器（AcpEventProjector）是唯一消费方。
 */
import type { PiCommand } from "../../shared/types/app";
import type { AcpModelCallMetric } from "../../shared/types/acp";

/** usage_update 的宽容读取：字段位形在实现间不完全一致（顶层 or usage 子对象）。 */
export type AcpSessionUsage = {
	used?: number;
	size?: number;
	costAmount?: number;
	costCurrency?: string;
	/** 逐次模型调用明细（#560 ③）：CodeBuddy ≥2.184 放在 `update._meta.usage.model_calls`。 */
	modelCalls?: AcpModelCallMetric[];
};

/** 读 `_meta.usage.model_calls`：非数组/空数组/坏条目一律按「agent 没给」处理。 */
function readModelCalls(update: Record<string, unknown>): AcpModelCallMetric[] | undefined {
	const meta = update._meta && typeof update._meta === "object" ? (update._meta as Record<string, unknown>) : undefined;
	const usage = meta?.usage && typeof meta.usage === "object" ? (meta.usage as Record<string, unknown>) : undefined;
	const raw = usage?.model_calls;
	if (!Array.isArray(raw)) return undefined;
	const calls: AcpModelCallMetric[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const record = item as Record<string, unknown>;
		const num = (key: string): number | undefined => (typeof record[key] === "number" && Number.isFinite(record[key]) ? (record[key] as number) : undefined);
		const text = (key: string): string | undefined => (typeof record[key] === "string" && record[key] ? (record[key] as string) : undefined);
		const metric: AcpModelCallMetric = {
			...(num("attempt_no") !== undefined ? { attempt: num("attempt_no") } : {}),
			...(num("duration_ms") !== undefined ? { durationMs: num("duration_ms") } : {}),
			...(num("time_to_first_token_ms") !== undefined ? { firstTokenMs: num("time_to_first_token_ms") } : {}),
			...(text("model") ? { model: text("model") } : {}),
			...(text("result") ? { result: text("result") } : {}),
			...(text("finish_reason") ? { finishReason: text("finish_reason") } : {}),
			...(num("output_tokens") !== undefined ? { outputTokens: num("output_tokens") } : {}),
		};
		// 一个字段都解析不出来的条目（脏形状）直接丢，别在 UI 里留一行全是未知的空调用。
		if (Object.keys(metric).length > 0) calls.push(metric);
	}
	return calls.length > 0 ? calls : undefined;
}

export function parseUsageUpdate(update: Record<string, unknown>): AcpSessionUsage | undefined {
	const nested = typeof update.usage === "object" && update.usage !== null ? (update.usage as Record<string, unknown>) : undefined;
	const pick = (key: string): unknown => update[key] ?? nested?.[key];
	const used = pick("used");
	const size = pick("size");
	const costRaw = pick("cost");
	let costAmount: number | undefined;
	let costCurrency: string | undefined;
	if (typeof costRaw === "object" && costRaw !== null) {
		const cost = costRaw as Record<string, unknown>;
		if (typeof cost.amount === "number" && Number.isFinite(cost.amount)) costAmount = cost.amount;
		if (typeof cost.currency === "string" && cost.currency) costCurrency = cost.currency;
	} else if (typeof costRaw === "number" && Number.isFinite(costRaw)) {
		costAmount = costRaw;
	}
	const usage: AcpSessionUsage = {};
	if (typeof used === "number" && Number.isFinite(used)) usage.used = used;
	if (typeof size === "number" && Number.isFinite(size) && size > 0) usage.size = size;
	if (costAmount !== undefined) usage.costAmount = costAmount;
	if (costCurrency) usage.costCurrency = costCurrency;
	const modelCalls = readModelCalls(update);
	if (modelCalls) usage.modelCalls = modelCalls;
	return usage.used !== undefined || usage.size !== undefined || usage.costAmount !== undefined || usage.modelCalls !== undefined ? usage : undefined;
}

/** available_commands_update 的命令数组：规范字段 availableCommands；兼容旧实现/草稿的 commands。 */
export function readAcpCommandsUpdate(update: Record<string, unknown>): Array<{ name?: unknown; description?: unknown }> {
	const raw = update.availableCommands ?? update.commands;
	return Array.isArray(raw) ? (raw as Array<{ name?: unknown; description?: unknown }>) : [];
}

/** commands 原始条目 → PiCommand 归一化（name 缺省为空串，description 仅在非空时携带）。 */
export function toAcpCommands(raw: Array<{ name?: unknown; description?: unknown }>): PiCommand[] {
	return raw
		.map((command) => ({
			// 规范要求命令名不带前导 `/`（菜单展示时统一拼 `/`）；个别实现带 `/` 时归一掉，避免菜单出现 `//name`。
			name: typeof command?.name === "string" ? command.name.trim().replace(/^\/+/, "") : "",
			...(typeof command?.description === "string" && command.description ? { description: command.description } : {}),
			source: "acp",
		}))
		.filter((command) => command.name.length > 0);
}

/** session_info_update 标题双键读（title | sessionTitle）；空串/非字符串视为未提供。 */
export function readAcpSessionTitle(update: Record<string, unknown>): string | undefined {
	const title = update.title ?? update.sessionTitle;
	if (typeof title === "string" && title.trim()) return title.trim();
	return undefined;
}

/** plan 条目双键读（entries | plan）。 */
export function readAcpPlanEntries(update: Record<string, unknown>): Array<{ content?: unknown; status?: unknown }> {
	const raw = update.entries ?? update.plan;
	return Array.isArray(raw) ? (raw as Array<{ content?: unknown; status?: unknown }>) : [];
}

/** ContentChunk 可选 messageId 读取（ACP SDK 规范字段；空串/非字符串视为未提供）。 */
export function readAcpChunkMessageId(update: Record<string, unknown>): string | undefined {
	const raw = update.messageId;
	return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

/** 已知零输出且不携带图片的原生斜杠命令（session/load 重放时紧跟下一条用户消息，绝不拼接）。 */
const ZERO_OUTPUT_SLASH_COMMANDS = new Set(["compact", "compress", "clear", "reset", "new"]);

/**
 * 提取文本开头的斜杠命令名（小写）；排除 `/usr/local/bin` 这类路径（首段后须为空白或结尾）。
 */
function parseSlashCommandName(text: string): string | undefined {
	const match = /^\/([a-zA-Z][a-zA-Z0-9:_-]*)(?:$|\s)/.exec(text.trim());
	return match ? match[1].toLowerCase() : undefined;
}

/**
 * 判断相邻两条 `user_message_chunk` 能否并回同一条用户气泡。
 *
 * 正常情况一条图文 prompt 会分多条 chunk 重放，需要合并；但执行 `/compact` 等零输出原生命令后，
 * CLI 在 `session/load` 重放时没有 assistant/tool 帧隔开，且部分 CLI（如 Antigravity ACP v1.5.31）
 * 不给 `user_message_chunk` 填 `messageId`，无条件拼接会把 `/compact` 与下一条用户消息粘成一条。
 */
export function canMergeAcpUserChunk(input: { previousText: string; previousHasImages: boolean; previousMessageId?: string; incomingMessageId?: string; incomingType: "text" | "image"; incomingText?: string }): boolean {
	if (input.previousMessageId !== undefined || input.incomingMessageId !== undefined) {
		return input.previousMessageId !== undefined && input.previousMessageId === input.incomingMessageId;
	}
	const previousCommand = !input.previousHasImages ? parseSlashCommandName(input.previousText) : undefined;
	if (previousCommand && ZERO_OUTPUT_SLASH_COMMANDS.has(previousCommand)) return false;
	if (input.incomingType === "image") return true;
	const incomingText = input.incomingText ?? "";
	if (previousCommand && !/[ \t]$/.test(input.previousText) && !/^[ \t]/.test(incomingText)) return false;
	const incomingCommand = parseSlashCommandName(incomingText);
	if (incomingCommand && ZERO_OUTPUT_SLASH_COMMANDS.has(incomingCommand) && input.previousText.trim().length > 0 && !/[ \t]$/.test(input.previousText) && !/^[ \t]/.test(incomingText)) {
		return false;
	}
	return true;
}
