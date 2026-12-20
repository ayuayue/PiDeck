import { formatSideContextBlock, looksLikeExpandedRefBlockTitle, replaceExpandedRefBlocksWithLabels, textForSessionTitle } from "../../../shared/expandedRefBlocks";

export type SideChatContextMessage = {
	role: string;
	text: string;
};

export type BuildSideChatContextOptions = {
	/** 最多携带最近多少条 user/assistant 消息（默认 12，超出取最新）。 */
	maxMessages?: number;
	/** 上下文块总字符上限（默认 6000；超出从最早的消息开始丢弃）。 */
	maxChars?: number;
	/** 上下文块标题（调用方传 i18n 文案；无标题则为纯对话块）。 */
	title?: string;
	/** 消息角色前缀（调用方传 i18n 文案，默认 "用户"/"助手"）。 */
	userLabel?: string;
	/** 消息角色前缀（调用方传 i18n 文案，默认 "用户"/"助手"）。 */
	assistantLabel?: string;
};

const DEFAULT_MAX_MESSAGES = 12;
const DEFAULT_MAX_CHARS = 6000;
const SINGLE_LINE_CHARS = 200;

/**
 * 从主会话消息列表构建侧边对话的只读背景上下文块。
 * - 只取 user/assistant 有正文的消息；保留最近 maxMessages 条，按旧→新输出；
 * - 总量超 maxChars 时从最早消息起丢弃，单行仍超限则截断；
 * - 无有效内容返回 null。
 */
export function buildSideChatContextBlock(messages: readonly SideChatContextMessage[] | null | undefined, options?: BuildSideChatContextOptions): string | null {
	const maxMessages = options?.maxMessages ?? DEFAULT_MAX_MESSAGES;
	const maxChars = options?.maxChars ?? DEFAULT_MAX_CHARS;
	const userLabel = options?.userLabel ?? "用户";
	const assistantLabel = options?.assistantLabel ?? "助手";

	const candidates = (messages ?? []).filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim().length > 0).slice(-maxMessages);
	if (candidates.length === 0) return null;

	const roles: Record<string, string> = { user: userLabel, assistant: assistantLabel };
	const lines: string[] = [];
	let total = 0;
	for (const message of candidates) {
		const line = `${roles[message.role] ?? message.role}：${message.text.trim()}`;
		lines.push(line);
		total += line.length;
	}
	while (lines.length > 1 && total > maxChars) {
		total -= lines[0].length;
		lines.shift();
	}
	if (total > maxChars) {
		const lastIndex = lines.length - 1;
		lines[lastIndex] = `${lines[lastIndex].slice(0, SINGLE_LINE_CHARS)}…`;
	}

	const block = lines.join("\n");
	return options?.title ? `${options.title}\n${block}` : block;
}

/**
 * 解析侧边提问展示标题：
 * - 显式重命名或干净的 catalog 标题（非默认占位名、非 `<quoted_context ...>` 脏名）优先；
 * - 否则从首条用户消息提炼干净标题（剥离隐藏块与引用全文），兜底回默认名。
 */
export function resolveSideChatDisplayTitle(recordTitle: string | undefined, messages: readonly SideChatContextMessage[] | undefined, defaultTitle: string): string {
	const trimmed = recordTitle?.trim();
	if (trimmed && trimmed !== defaultTitle && !looksLikeExpandedRefBlockTitle(trimmed)) {
		return trimmed;
	}
	const firstUser = messages?.find((message) => message.role === "user" && typeof message.text === "string" && message.text.trim().length > 0);
	if (firstUser) {
		const clean = textForSessionTitle(firstUser.text).trim();
		if (clean) return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
	}
	return defaultTitle;
}

/**
 * 查找可复用的侧边对话目标：
 * - forceNew 时总是新建（返回 null）；
 * - 若来源本身就是侧边会话（在侧边分栏内划选），原地复用该会话；
 * - 若当前激活或既有同源侧边会话仍是「尚未发送的草稿」，复用它把多次划选聚成一条问题；
 * - 若既有同源侧边会话均已发出过消息，返回 null 自动新开一个侧边 Tab，避免打乱已有支线。
 */
export function resolveSideChatTarget(input: { originSessionId?: string | null; sideTaskIds: readonly string[]; originBySideTaskId: Readonly<Record<string, string>>; activeSideChatId?: string | null; hasMessagesById?: Readonly<Record<string, boolean>>; forceNew?: boolean }): string | null {
	if (input.forceNew || !input.originSessionId) return null;
	if (input.sideTaskIds.includes(input.originSessionId)) return input.originSessionId;
	const isReusableDraft = (id: string) => input.originBySideTaskId[id] === input.originSessionId && !input.hasMessagesById?.[id];
	if (input.activeSideChatId && input.sideTaskIds.includes(input.activeSideChatId) && isReusableDraft(input.activeSideChatId)) {
		return input.activeSideChatId;
	}
	for (let i = input.sideTaskIds.length - 1; i >= 0; i -= 1) {
		const id = input.sideTaskIds[i];
		if (isReusableDraft(id)) return id;
	}
	return null;
}

/** 将 `@path:range` 引用规范化追加到草稿末尾（与主区 composer-attach-refs 同口径）。 */
export function appendFileRefToDraft(draft: string, fileRef: string): string {
	const trimmedRef = fileRef.trim();
	if (!trimmedRef) return draft;
	const prefix = draft.length === 0 || draft.endsWith(" ") || draft.endsWith("\n") ? "" : " ";
	return `${draft}${prefix}${trimmedRef} `;
}

/**
 * 首轮发送时按后端注入侧边对话待发送的来源主会话上下文：
 * - pi 走隐藏 agentMessage 通道，追加在用户消息之后；
 * - DSH / ACP 无隐藏通道且 host 见到 agentMessage 会拒收，追加在 message 末尾并以 `<pideck_side_context>` 包裹，
 *   所有 UI/标题出口统一剥除该块，模型完整读取而不污染气泡与侧栏。
 */
export function composeSideChatPendingContext(input: { backend?: string; message: string; agentMessage?: string; pendingContext?: string }): { message: string; agentMessage?: string } {
	const pending = input.pendingContext?.trim();
	if (!pending) {
		return input.agentMessage !== undefined ? { message: input.message, agentMessage: input.agentMessage } : { message: input.message };
	}
	const block = formatSideContextBlock(pending);
	if (input.backend === "dsh" || input.backend === "acp") {
		return {
			message: input.message.trim() ? `${input.message}\n\n${block}` : block,
		};
	}
	const base = input.agentMessage ?? input.message;
	return {
		message: input.message,
		agentMessage: base.trim() ? `${base}\n\n${block}` : block,
	};
}

export type SideChatQaTurn = {
	question: string;
	answer: string;
	topic: string;
};

export type IncrementalSideChatSyncPayload = {
	text: string;
	deltaCount: number;
	fromTurn: number;
	toTurn: number;
	nextSyncedCount: number;
};

export type BuildIncrementalSideChatSummaryOptions = {
	formatHeader?: (input: { fromTurn: number; toTurn: number; deltaCount: number; topic: string }) => string;
	userLabel?: string;
	assistantLabel?: string;
};

/**
 * 从侧边会话消息列表提取已完成的问答轮次（按 user → 至少一条非空 assistant 归组）。
 * - 跳过 tool/system 与空白消息，合并同一轮内跨工具调用的连续 assistant 段落；
 * - 用户文本剥离 `<pideck_side_context>` 并将显式引用折叠为 `❝label`，防止嵌套 XML 污染主线引用块；
 * - 尚未收到 assistant 回复的尾部 user 消息不计入完成轮次。
 */
export function extractCompletedSideChatTurns(messages: readonly SideChatContextMessage[] | null | undefined): SideChatQaTurn[] {
	if (!messages?.length) return [];
	const turns: SideChatQaTurn[] = [];
	let currentTurn: SideChatQaTurn | null = null;
	let pendingQuestion = "";
	let pendingTopic = "";

	for (const message of messages) {
		if (typeof message.text !== "string") continue;
		if (message.role === "user") {
			const cleaned = replaceExpandedRefBlocksWithLabels(message.text).trim();
			const topic = textForSessionTitle(message.text).trim();
			if (!cleaned && !topic) continue;
			if (currentTurn) {
				turns.push(currentTurn);
				currentTurn = null;
			}
			pendingQuestion = cleaned;
			pendingTopic = topic;
			continue;
		}
		if (message.role === "assistant") {
			const answer = message.text.trim();
			if (!answer) continue;
			if (currentTurn) {
				currentTurn.answer = `${currentTurn.answer}\n\n${answer}`;
			} else {
				currentTurn = {
					question: pendingQuestion,
					answer,
					topic: pendingTopic,
				};
				pendingQuestion = "";
				pendingTopic = "";
			}
		}
	}

	if (currentTurn) turns.push(currentTurn);
	return turns;
}

/**
 * 基于已同步轮次游标生成增量「带回主线」引用正文：
 * - 只提取 `turns.slice(syncedTurnCount)`，无新增轮次时返回 `null`；
 * - 首行生成紧凑摘要标题（供 `truncateQuoteLabel` 提取为主输入框 quote chip 展示标签）。
 */
export function buildIncrementalSideChatSummary(turns: readonly SideChatQaTurn[], syncedTurnCount: number, options?: BuildIncrementalSideChatSummaryOptions): IncrementalSideChatSyncPayload | null {
	const safeSynced = Math.max(0, Math.floor(syncedTurnCount));
	const delta = turns.slice(safeSynced);
	if (delta.length === 0) return null;

	const fromTurn = safeSynced + 1;
	const toTurn = turns.length;
	const deltaCount = delta.length;
	const rawTopic = delta.find((turn) => turn.topic.trim().length > 0)?.topic ?? "";
	const topic = rawTopic.replace(/\s+/g, " ").trim().slice(0, 60);
	const header = options?.formatHeader ? options.formatHeader({ fromTurn, toTurn, deltaCount, topic }) : `${fromTurn === toTurn ? `侧边讨论（第${fromTurn}轮）` : `侧边讨论（第${fromTurn}-${toTurn}轮）`}${topic ? `：${topic}` : ""}`;

	const userLabel = options?.userLabel ?? "用户";
	const assistantLabel = options?.assistantLabel ?? "助手";
	const body = delta.map((turn) => [turn.question ? `${userLabel}：${turn.question}` : "", `${assistantLabel}：${turn.answer}`].filter(Boolean).join("\n")).join("\n\n");

	return {
		text: `${header}\n${body}`,
		deltaCount,
		fromTurn,
		toTurn,
		nextSyncedCount: toTurn,
	};
}
