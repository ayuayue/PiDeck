/**
 * 时间线运行期状态：历史改写遮罩、滚动锚点、live 正文/思考通道、轮次折叠信号、
 * 执行过程展开记忆与过程组手风琴状态。
 *
 * 从 `session-atoms.ts` 原样搬家而来（拆分，行为零变化）：atom 与 atomFamily **搬家**
 * 而不是重建——重建会造出两套状态（改 A 处 B 处不更新）。所有家族仍按原 key 参数创建。
 * 入口 `session-atoms.ts` 用 `export *` 转出，所有既有 import 不变。
 */
import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { atomFamily } from "jotai/utils";
import { cleanAnswerText } from "../components/session/timeline/answerText";
import type { StreamingThinkingEntry } from "./session-atoms-types";

/** 时间线改写过程遮罩：停 Agent / 写 JSONL / 重载 / 激活 / fork / 重发 / 编辑 / 删除 / 回退，按 sessionId 隔离。 */
export type SessionHistoryMutationOverlayKind = "stopping" | "mutating" | "reloading" | "activating" | "forking" | "resending" | "editing" | "deleting" | "rewinding";

/** 历史消息即时反馈：正在进行的重发/编辑/删除/fork 所指向的消息（按钮 spinner 与失效依据）。 */
export type PendingHistoryMutationKind = "resend" | "edit" | "delete" | "fork";
export type PendingHistoryMutation = { sessionId: string; messageId: string; kind: PendingHistoryMutationKind };

export const sessionHistoryMutationOverlayByIdAtom = atom<Record<string, SessionHistoryMutationOverlayKind>>({});

export const setSessionHistoryMutationOverlayAtom = atom(null, (get, set, input: { sessionId: string; kind: SessionHistoryMutationOverlayKind | null }) => {
	const current = get(sessionHistoryMutationOverlayByIdAtom);
	if (input.kind === null) {
		if (!(input.sessionId in current)) return;
		const next = { ...current };
		delete next[input.sessionId];
		set(sessionHistoryMutationOverlayByIdAtom, next);
		return;
	}
	if (current[input.sessionId] === input.kind) return;
	set(sessionHistoryMutationOverlayByIdAtom, {
		...current,
		[input.sessionId]: input.kind,
	});
});
/** A branch-scoped snapshot of the shared viewport's reading position. */
export type TimelineReadingSnapshot = {
	anchors: readonly { rowId: string; offsetPx: number }[];
	entryId?: string;
	entryOffsetPx?: number;
};

// Branch keys are [sessionId, parentSessionPath]. Switching tabs must keep
// their folds, but deleting a session retires every branch owned by it.
export const closedScope = atomFamily((_branchKey: string) => atom<ReadonlySet<string>>(new Set<string>()));
export const readScope = atomFamily((_branchKey: string) => atom<ReadonlySet<string>>(new Set<string>()));
export const liveOpenScope = atomFamily((_branchKey: string) => atom<ReadonlySet<string>>(new Set<string>()));

type TimelineReadingEntry = { sessionId: string; snapshot: TimelineReadingSnapshot };
export const timelineReadingByBranchAtom = atom<ReadonlyMap<string, TimelineReadingEntry>>(new Map());
const TIMELINE_READING_LIMIT = 32;

export const rememberTimelineReadingAtom = atom(null, (get, set, input: { sessionId: string; branchKey: string; snapshot: TimelineReadingSnapshot | null }) => {
	const current = get(timelineReadingByBranchAtom);
	const previous = current.get(input.branchKey);
	if (!input.snapshot && !previous) return;
	if (previous && previous.sessionId !== input.sessionId) return;
	const before = previous?.snapshot;
	const after = input.snapshot;
	if (before && after && before.entryId === after.entryId && before.entryOffsetPx === after.entryOffsetPx && before.anchors.length === after.anchors.length && before.anchors.every((anchor, index) => anchor.rowId === after.anchors[index].rowId && anchor.offsetPx === after.anchors[index].offsetPx)) return;
	const next = new Map(current);
	next.delete(input.branchKey);
	if (input.snapshot) {
		next.set(input.branchKey, { sessionId: input.sessionId, snapshot: input.snapshot });
		const oldest = next.keys().next().value;
		if (next.size > TIMELINE_READING_LIMIT && oldest !== undefined) next.delete(oldest);
	}
	set(timelineReadingByBranchAtom, next);
});

export const removeSessionTimelineReadingAtom = atom(null, (get, set, sessionId: string) => {
	const prefix = "[" + JSON.stringify(sessionId) + ",";
	for (const family of [closedScope, readScope, liveOpenScope]) {
		for (const branch of family.getParams()) if (branch.startsWith(prefix)) family.remove(branch);
	}
	const current = get(timelineReadingByBranchAtom);
	const next = new Map([...current].filter(([, entry]) => entry.sessionId !== sessionId));
	if (next.size !== current.size) set(timelineReadingByBranchAtom, next);
});
/**
 * 会话级独立流式正文（阶段1：独立存储）。
 * key: sessionId，value: { content, streaming }。
 * 流式期间 content 由 agents:text-stream 通道实时更新；
 * message_end 后由历史消息（sessionMessagesCacheAtom）接管，此处清空。
 */
export const streamingTextByIdAtom = atom<Record<string, { content: string; streaming: boolean; held?: boolean }>>({});
/**
 * Live 思考正文通道（镜像 text-stream）：key = msg-thinking-${assistantMessageId}。
 * ThinkingStep 叶子订阅；timeline 只订 liveThinkingIdBySessionAtom，避免 50ms 戳醒整树。
 */
export const streamingThinkingByIdAtom = atom<Record<string, StreamingThinkingEntry>>({});
/** 会话当前 live 思考段 id；仅 id 变化时通知 timeline 挂载点。 */
export const liveThinkingIdBySessionAtom = atom<Record<string, string>>({});

function sameStreamingThinkingEntry(a: StreamingThinkingEntry | undefined, b: StreamingThinkingEntry | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.sessionId === b.sessionId && a.text === b.text && a.startedAt === b.startedAt && a.endedAt === b.endedAt && a.streaming === b.streaming;
}

/** ThinkingStep 叶子按稳定 id 订阅，避免整表 tick 戳醒所有思考卡。
 *  jotai atomFamily 无自动 GC：释放数据条目时必须同步 .remove(id)，否则长跑泄漏。 */
export const streamingThinkingEntryByIdAtomFamily = atomFamily((thinkingId: string) => selectAtom(streamingThinkingByIdAtom, (map) => map[thinkingId], sameStreamingThinkingEntry));

/** Timeline 只订本会话 live id，不订思考正文。 */
export const liveThinkingIdBySessionIdAtomFamily = atomFamily((sessionId: string) => selectAtom(liveThinkingIdBySessionAtom, (map) => map[sessionId], Object.is));

/**
 * 本会话「是否存在活动正文流」（streamingTextByIdAtom 单槽 streaming 位）。
 * 输出稳定 boolean：流式期间 content 每 50ms 变化但 streaming 不变 → 引用不变 →
 * TurnRow 零额外重渲染；仅在流开始/结束时触发订阅者。
 * 用途：liveInterimId 要求活动流才挂 live——中间回复 message_end 后槽删（streaming=false）
 * 立即落回容器内 settled，消除「双失明消失窗口」（live 读空 + 容器内被跳过）。
 */
export const liveTextStreamingBySessionAtom = atomFamily((sessionId: string) => selectAtom(streamingTextByIdAtom, (map) => map[sessionId]?.streaming === true, Object.is));

/**
 * 本会话是否应继续挂 live 正文：推流中，或 done 已到、History 未到（held）。
 * 状态条只用 streaming 位；挂载用本 atom，避免交接空白。
 */
export const liveTextActiveBySessionAtom = atomFamily((sessionId: string) =>
	selectAtom(streamingTextByIdAtom, (map) => {
		const entry = map[sessionId];
		// 与 LiveAnswerBody 同口径，空白增量和隐藏思考不能提前撤掉等待动画。
		return (entry?.streaming === true || entry?.held === true) && Boolean(cleanAnswerText(entry.content));
	}),
);

/**
 * 本会话 live 思考是否仍在推流（只订 streaming 位，不订思考正文）。
 * 状态条用它区分「回复中」和「残留 liveThinkingId 的空窗」。
 */
export const liveThinkingStreamingBySessionAtom = atomFamily((sessionId: string) =>
	atom((get) => {
		const liveId = get(liveThinkingIdBySessionAtom)[sessionId];
		if (!liveId) return false;
		return get(streamingThinkingByIdAtom)[liveId]?.streaming === true;
	}),
);

/** 正文流条目同值比较：content 与 streaming 位都相等才算同值。 */
function sameStreamingTextEntry(a: { content: string; streaming: boolean; held?: boolean } | undefined, b: { content: string; streaming: boolean; held?: boolean } | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.content === b.content && a.streaming === b.streaming && a.held === b.held;
}

/**
 * 单会话正文流内容（selectAtom 隔离）：其它会话的 token 更新不触发本订阅者。
 * 2026-10 性能修复：此前 LiveAnswerBody 直接订全局 streamingTextByIdAtom，
 * 分屏/多开时任一会话的流式 token 会拖着重渲染所有会话的正文实例。
 */
export const streamingTextBySessionIdAtomFamily = atomFamily((sessionId: string) => selectAtom(streamingTextByIdAtom, (map) => map[sessionId], sameStreamingTextEntry));

/** 与 streamingThinkingByIdAtom 条目成对释放，避免 atomFamily Map 无限增长。 */
export function disposeStreamingThinkingFamily(thinkingId: string) {
	streamingThinkingEntryByIdAtomFamily.remove(thinkingId);
}
/**
 * 「新一轮开始」信号：composer 发送成功后 +1（sessionId 键）。
 * TurnRow 订阅本会话 tick：变化时非最新轮强制收起（含用户手动展开的轮次）；
 * tick 低频（每轮一次），跨会话订阅经 family selectAtom 隔离。
 */
export const newTurnCollapseTickByIdAtom = atom<Record<string, number>>({});

export const bumpNewTurnCollapseTickAtom = atom(null, (_get, set, sessionId: string) => {
	set(newTurnCollapseTickByIdAtom, (prev) => ({
		...prev,
		[sessionId]: (prev[sessionId] ?? 0) + 1,
	}));
});

/** 单会话 tick 订阅（selectAtom 隔离：其它会话 bump 不触发本订阅者）。 */
export const newTurnCollapseTickBySessionIdAtomFamily = atomFamily((sessionId: string) => selectAtom(newTurnCollapseTickByIdAtom, (map) => map[sessionId] ?? 0, Object.is));

/**
 * run 级「执行过程展开状态」的跨挂载记忆条目。
 * atTick 记录写入时的 newTurnCollapseTick：新一轮只压过早于它的旧记忆，
 * 从新一轮之后再次写入的记忆必须在下一次重挂载时恢复（用户明确的最新意愿）。
 */
export type RunStepsVisibleMemoryEntry = {
	/** 展开意愿：true = 展开，false = 明确折叠。 */
	visible: boolean;
	/** 写入时的新一轮 tick（session 级单调递增）。 */
	atTick: number;
	/** 完成前的展开只适用于执行阶段，完成后手动复查则跨挂载保留。 */
	afterAnswer: boolean;
};

/** 每轮只记最近一次手动开合。切换标签或虚拟列表卸载后恢复，重启后按历史状态显示。 */
export const runStepsVisibleMemoryBySessionIdAtomFamily = atomFamily((sessionId: string) => atom<Record<string, RunStepsVisibleMemoryEntry>>({}));

export type ReadingState = { expanded?: boolean; atTail?: boolean; steps?: { anchor: number; batches: number } };
export const readingStateBySessionAtomFamily = atomFamily((sessionId: string) => atom<Record<string, ReadingState>>({}));
