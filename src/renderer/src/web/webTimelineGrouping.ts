import { groupHeaderActivity } from "../../../shared/toolActivityCategory";
import { endsAnswer, historyKey, storedEntryId } from "../../../shared/historyIdentity";
/**
 * webTimelineGrouping — Web 时间线分组纯函数（叶子模块，无 React 依赖，vm 沙箱可单测）。
 *
 * 桌面端对应物：groupAgentRuns + buildTurnDisplay（SessionRecord → run → 段落聚合）。
 * Web 端数据源是 AI SDK UIMessage 扁平数组，这里把它聚合成「用户气泡 / 助手回合」交替序列，
 * 提升规则与桌面 buildTurnDisplay 逐条对齐（差异仅在数据形状，语义相同）。
 */
import type { UIMessage } from "ai";
import { isHistoryError, uiMessageEndedAt, uiMessageModel, uiMessageTimestamp } from "./webMessageParts";

export type WebToolPart = {
	type: string;
	toolName?: string;
	toolCallId?: string;
	state?: string;
	input?: unknown;
	output?: unknown;
	errorText?: string;
	aborted?: boolean;
};

/** 回合内一段过程内容：合并后的思考块 / 工具调用 / 中间回复。思考块 running 取块内最后一个 reasoning part 的流式状态（AI SDK state 字段），不再用整轮流式标志。 */
export type TurnSegment = { kind: "thinking"; id: string; texts: string[]; running?: boolean } | { kind: "tool"; id: string; part: WebToolPart } | { kind: "interim"; id: string; text: string };

/** 一轮助手回合：用户消息之后的连续 assistant 消息聚合（对齐桌面 run 语义）。 */
export interface AssistantTurn {
	/** 仅含旧档案隐藏记录，占用原消息位置但不绘制回复。 */
	addressOnly?: boolean;
	historyKey?: string;
	/** Pi search returns raw record IDs, including non-leading assistant rows. */
	entryAliases?: string[];
	/** 回合内首条消息 id（容器 key/锚点） */
	id: string;
	/** 回合内全部消息 id（含首条；锚点补偿用） */
	messageIds: string[];
	/** 过程内容（不含常驻正文），按原始顺序 */
	segments: TurnSegment[];
	/** 最后一段非空正文：常驻折叠容器外；仅在回合结束后提升（见 groupTimelineEntries） */
	finalText: string;
	/** A pending snapshot may precede stream attachment. */
	stoppedTools?: boolean;
	/** 流式中的末段正文段 id：挂折叠容器外常显（打字机），不提升为 finalText。
	 * 对齐桌面 buildTurnDisplay 的 liveInterimId 语义（末条 Live 正文挂在折叠容器外）。 */
	liveTextId?: string;
	toolCount: number;
	/** 思考段数（合并后块内 texts 总数，对齐桌面「N 次思考」） */
	thinkingCount: number;
	/** 中间回复段数（不含 final） */
	interimCount: number;
	/** 回合墙钟时间与模型：数据来自 UIMessage.metadata（见 webApi.chatMessagesToUiMessages），
	 *  渲染为行头时间与轮尾「耗时 | 模型」（桌面 TurnAuthorHeader / TurnRowActions 同源）。 */
	/**
	 * 回合墙钟起点（触发本回合的用户消息时间；窗口内没有用户消息时回退首条 assistant
	 * 的时间）。与桌面 groupToolMessages 的 startedAt 同口径。
	 */
	startedAt?: number;
	/** 回合墙钟结束点（最后一条消息的 meta.endedAt，缺失回退 timestamp）。 */
	endedAt?: number;
	/** 本轮实际使用的模型（最后一条带 model 的 assistant 消息）；缺失不显示。 */
	model?: { provider: string; modelId: string };
}

export type TimelineEntry = { kind: "user"; id: string; message: UIMessage } | { kind: "error"; id: string; message: UIMessage } | { kind: "turn"; id: string; turn: AssistantTurn };

/**
 * 把扁平 messages 聚合成「用户气泡 / 助手回合」交替序列（桌面 groupToolMessages +
 * buildTurnDisplay 的 Web 版，提升规则与其逐条对齐）。
 *
 * - 连续 assistant 消息归为一个回合，跨消息的连续 reasoning part 合并成同一思考块
 *   （修复：一轮里被拆成多个思考卡片）；
 * - 最终回答：仅当「回合已完成（!isStreaming）且末段是正文」时才提升为 finalText
 *   常驻折叠容器外——桌面同款门控（buildTurnDisplay 的 isRunTail && stop==="stop"，
 *   流式中不提升）。旧版把流式中的末段正文直接当 finalText，工具回合继续后它被降回
 *   过程组，造成「先看到中间回复、过程组才出现在其上方」的跳动；
 * - 流式中（isStreaming 的末尾回合）：末段正文不提升，改记 liveTextId 挂在折叠
 *   容器外常显（桌面 liveInterimId 同款）：打字机可见；工具在其后开跑时末段变工具，
 *   liveTextId 清空、正文落回容器内（容器流式中自动展开，视觉上只是从容器下方
 *   移到容器内末尾，不再有提升/降级跳动）；
 * - 末段是工具/思考（非正文）时：无论是否流式都不提升——全部正文都是中间回复
 *   （对齐桌面「工具回合中阶段性文本不具备最终回答资格」）；
 * - 纯函数，行为由 tests/webTimelineGrouping.test.mjs 锁定。
 */
export function groupTimelineEntries(messages: UIMessage[], options: { isStreaming?: boolean } = {}): TimelineEntry[] {
	const isStreaming = options.isStreaming === true;
	const entries: TimelineEntry[] = [];
	let messageIds: string[] = [];
	let entryAliases: string[] = [];
	let segments: TurnSegment[] = [];
	let finalText = "";
	let liveTextId: string | undefined;
	let turnId = "";
	let turnKey = "";
	/** 回合时间/模型：与桌面 TurnRow 的 startedAt / endedAt / turnModel 同口径。 */
	let turnStartedAt: number | undefined;
	let turnEndedAt: number | undefined;
	let turnModel: AssistantTurn["model"];
	/** 最近一条用户消息的墙钟时间：下一个回合的起点。 */
	let lastUserTimestamp: number | undefined;
	let stopped = false;
	let pending = false;
	/** 回合收口。complete：用户消息断开（必完整）或末尾回合且已结束（!isStreaming）。 */
	const flush = (complete: boolean, atEnd = false) => {
		if (!messageIds.length) return;
		const id = turnId || messageIds[0];
		const tail = segments.at(-1);
		if (complete) {
			// 回合结束：仅末段是正文时提升为最终回答（对齐桌面 isRunTail 判定）
			if (tail && tail.kind === "interim") {
				finalText = tail.text;
			}
		} else {
			// 流式中：不提升；末段正文挂容器外常显（打字机）
			liveTextId = tail && tail.kind === "interim" ? tail.id : undefined;
		}
		// 提升的 final 段从过程组剔除（只按位置剔除末段，保留同名的中间段）；liveText 保留在
		// segments 里（计数包含它），渲染层按 liveTextId 排除避免双显
		const processSegments = complete && tail?.kind === "interim" ? segments.slice(0, -1) : segments;
		entries.push({
			kind: "turn",
			id,
			turn: {
				id,
				...(turnId ? { historyKey: turnKey } : { addressOnly: true }),
				...(entryAliases.length ? { entryAliases } : {}),
				messageIds,
				segments: processSegments,
				finalText,
				...(complete && !(atEnd && pending) && segments.some((s) => s.kind === "tool" && webToolActivity(s.part).status === "running") ? { stoppedTools: true } : {}),
				...(liveTextId ? { liveTextId } : {}),
				toolCount: processSegments.filter((segment) => segment.kind === "tool").length,
				thinkingCount: processSegments.reduce((sum, segment) => sum + (segment.kind === "thinking" ? segment.texts.length : 0), 0),
				interimCount: processSegments.filter((segment) => segment.kind === "interim").length,
				...(turnStartedAt !== undefined ? { startedAt: turnStartedAt } : {}),
				...(turnEndedAt !== undefined ? { endedAt: turnEndedAt } : {}),
				...(turnModel ? { model: turnModel } : {}),
			},
		});
		stopped = false;
		pending = false;
		messageIds = [];
		entryAliases = [];
		segments = [];
		finalText = "";
		liveTextId = undefined;
		turnId = "";
		turnStartedAt = undefined;
		turnEndedAt = undefined;
		turnModel = undefined;
	};
	const usedPartPrefixes = new Map<string, number>();
	for (const message of messages) {
		const diagnostic = isHistoryError(message);
		if (message.role !== "assistant" || diagnostic) {
			flush(true);
			usedPartPrefixes.clear();
			lastUserTimestamp = diagnostic ? undefined : uiMessageTimestamp(message);
			entries.push({ kind: diagnostic ? "error" : "user", id: message.id, message });
			continue;
		}
		// 与桌面一致：历史已明确收尾时，下一段输出不必等新提问落盘才分轮。
		// 空占位（含旧 ACP 隐藏文件）只保留定位，不能消耗这个边界。
		const meta = message.metadata as { ptcNested?: boolean; stopReason?: string } | undefined;
		if (stopped && message.parts.length && meta?.ptcNested !== true) {
			flush(true);
			usedPartPrefixes.clear();
			lastUserTimestamp = undefined;
		}
		messageIds.push(message.id);
		const stored = storedEntryId(message.metadata);
		if (stored && stored !== message.id) entryAliases.push(stored);
		// 隐藏文件记录保留定位别名，不能决定可见回复的折叠键或起止时间。
		if (meta?.ptcNested === true) continue;
		if (meta?.stopReason) pending = meta.stopReason === "pending";
		if (endsAnswer(meta?.stopReason)) stopped = true;
		if (!turnId) {
			turnId = message.id;
			turnKey = historyKey(message.id, message.metadata);
		}
		const ordinal = usedPartPrefixes.get(message.id) ?? 0;
		usedPartPrefixes.set(message.id, ordinal + 1);
		const prefix = ordinal ? message.id + ":duplicate:" + ordinal : message.id;
		// 回合时间/模型：起点取触发本轮的用户消息时间（无用户消息时回退首条 assistant），
		// 终点取最后一条消息的结束点（pi 终态 meta.endedAt 才是真实结束时刻）。
		const messageTimestamp = uiMessageTimestamp(message);
		if (turnStartedAt === undefined) turnStartedAt = lastUserTimestamp ?? messageTimestamp;
		const messageEndedAt = uiMessageEndedAt(message);
		if (messageEndedAt !== undefined && (turnEndedAt === undefined || messageEndedAt > turnEndedAt)) turnEndedAt = messageEndedAt;
		const messageModel = uiMessageModel(message);
		if (messageModel) turnModel = messageModel;
		for (let index = 0; index < message.parts.length; index += 1) {
			const part = message.parts[index];
			if (part.type === "reasoning") {
				const text = part.text ?? "";
				if (!text.trim()) continue;
				const running = (part as { state?: "streaming" | "done" }).state === "streaming";
				const last = segments.at(-1);
				if (last && last.kind === "thinking") {
					last.texts.push(text);
					// 合并块的流式状态以最后一个 part 为准：新 part 还在流 → 块继续 sweep；新 part 已 done → 块停
					last.running = running;
				} else {
					segments.push({ kind: "thinking", id: `${prefix}:p${index}`, texts: [text], running });
				}
			} else if (part.type === "dynamic-tool" || (typeof part.type === "string" && part.type.startsWith("tool-"))) {
				const toolPart = part as unknown as WebToolPart;
				segments.push({ kind: "tool", id: toolPart.toolCallId ?? `${prefix}:p${index}`, part: toolPart });
			} else if (part.type === "text") {
				const text = part.text ?? "";
				if (!text.trim()) continue;
				const id = `${prefix}:p${index}`;
				segments.push({ kind: "interim", id, text });
			}
		}
	}
	// 末尾回合：isStreaming 时它仍在流式（不提升），否则按完成收口
	flush(!isStreaming, true);
	return entries;
}

/* ── 回合前缀缓存（2027-02 性能治理，WebTimeline 流式分组只用尾部） ──────────────
 *
 * 背景：useChat 在流式期间每个 delta 重建整个 messages 数组，groupTimelineEntries
 * 全量重跑会铸造全新 turn 对象，memo(WebAssistantTurn) 对所有历史回合失效——
 * 长会话打字机期每帧 O(全部消息) 分组 + O(全部回合) 重渲染。消息数组的前缀部分
 * 引用稳定（AI SDK 只重建流式尾消息），已完成回合的分组结果可以按引用判据复用。
 *
 * 边界安全性：缓存前缀必须结束在「回合边界」——即下一条消息是 user（或数组
 * 末尾）。流式期边界取最后一条 user 消息下标（当前回合起点），收流后取全量。
 */

/** 前缀缓存：覆盖 messages[0..consumed) 的分组条目（consumed 落在回合边界上）。 */
export type TurnPrefixCache = { messages: UIMessage[]; entries: TimelineEntry[]; consumed: number };

/**
 * 校验缓存前缀在当前 messages 上仍逐引用稳定（编辑/删除/重排会让引用变化）。
 * 引用稳定仍需核对回合边界。追加助手片段或重新起流时，从原尾轮的提问开始重算。
 */
export function validTurnPrefix(cache: TurnPrefixCache, messages: UIMessage[], isStreaming = false): { entries: TimelineEntry[]; consumed: number } | null {
	if (cache.consumed > messages.length || cache.consumed !== cache.messages.length) return null;
	// An assistant suffix can extend the last cached turn, even when a later
	// user is in the same batch. Its timestamp also depends on the original question.
	const reopen = messages[cache.consumed]?.role === "assistant" || (isStreaming && cache.consumed === messages.length);
	const consumed = reopen ? turnPrefixBoundary(cache.messages, true) : cache.consumed;
	if (!consumed) return null;
	for (let index = 0; index < consumed; index++) {
		if (messages[index] !== cache.messages[index]) return null;
	}
	const entries = reopen ? sliceEntriesToBoundary(cache.entries, consumed) : cache.entries;
	return entries ? { entries, consumed } : null;
}

/**
 * 可缓存边界：流式中 = 最后一条 user 消息下标（其后的当前回合每帧在变，不缓存）；
 * 非流式 = 数组全长（本轮分组即终态，全部可缓存）。0 表示没有可缓存前缀。
 */
export function turnPrefixBoundary(messages: UIMessage[], isStreaming: boolean): number {
	if (!isStreaming) return messages.length;
	for (let index = messages.length - 1; index > 0; index--) {
		if (messages[index].role !== "assistant") return index;
	}
	return 0;
}

/**
 * 从全量 entries 裁出恰好覆盖 messages[0..boundary) 的前缀条目：从首条开始按每条
 * entry 覆盖的消息数（user/error=1、turn=messageIds.length）累计。边界不落在 entry 交界
 * 上（不应发生——boundary 一定是回合边界）返回 null，调用方放弃本次缓存。
 */
export function sliceEntriesToBoundary(entries: TimelineEntry[], boundary: number): TimelineEntry[] | null {
	if (boundary <= 0) return null;
	let need = boundary;
	let cut = 0;
	while (need > 0 && cut < entries.length) {
		const entry = entries[cut];
		if (!entry) return null;
		need -= entry.kind !== "turn" ? 1 : entry.turn.messageIds.length;
		cut += 1;
	}
	if (need !== 0) return null;
	return entries.slice(0, cut);
}

export function webToolActivity(part: WebToolPart) {
	const name = part.toolName || (part.type.startsWith("tool-") ? part.type.slice(5) : "tool");
	const state = part.state ?? "input-streaming";
	const status: "running" | "error" | "aborted" | "done" = part.aborted ? "aborted" : state === "output-error" || state === "error" || part.errorText ? "error" : state === "input-streaming" || state === "input-available" ? "running" : "done";
	return { name, status };
}
export function webGroupActivity(steps: readonly TurnSegment[], liveTail = false, stopped = false) {
	const thinking = liveTail && steps.at(-1)?.kind === "thinking";
	let pending: ReturnType<typeof webToolActivity> | undefined;
	let failure: ReturnType<typeof webToolActivity> | undefined;
	for (let i = steps.length - 1; i >= 0; i--) {
		const step = steps[i];
		if (step.kind !== "tool") continue;
		const activity = webToolActivity(step.part);
		if (activity.status === "running") {
			if (!stopped) pending ??= activity;
		} else if (activity.status !== "done") failure ??= activity;
		if (pending && !thinking) break;
	}
	return groupHeaderActivity(pending, failure, thinking);
}

/** Prose separates tool and reasoning groups; keep it in the original turn. */
export function groupWebProcessSegments(segments: readonly TurnSegment[]) {
	type Step = Exclude<TurnSegment, { kind: "interim" }>;
	type Group = { kind: "group"; id: string; steps: Step[] };
	const result: Array<Group | Extract<TurnSegment, { kind: "interim" }>> = [];
	for (const segment of segments) {
		if (segment.kind === "interim") {
			result.push(segment);
			continue;
		}
		const last = result.at(-1);
		if (last?.kind === "group") last.steps.push(segment);
		else result.push({ kind: "group", id: "web-group:" + segment.id, steps: [segment] });
	}
	return result;
}
