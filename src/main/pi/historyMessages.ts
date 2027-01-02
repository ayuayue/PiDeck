import { entryIdOf as persistedEntryId } from "../../shared/historyIdentity";
import type { ChatMessage } from "../../shared/types";
import { stripAnsiCsi as stripAnsi } from "../../shared/ansiText";
import { ambiguousPromptRows, stoppedMessageFingerprint, type RetainedMessageIdentity } from "./stoppedMessageIdentity";

// Object identity ties a late RPC result to its own optimistic row, even if a
// retry reuses the request ID. No payload or queue state is serialized to IPC.
const promptHistory = new WeakMap<ChatMessage, "pending" | "excluded" | "settled">();

// Pi acknowledges a queued prompt just after enqueue. Async input handlers
// can finish in a different order from the optimistic sends.
const dispatch = new WeakMap<ChatMessage, { kind: "started" | "steer" | "followUp"; order: number }>();
let nextDispatch = 0;
const acknowledged = new WeakSet<ChatMessage>();
const receivedAt = new WeakMap<ChatMessage, number>();
export function outlineReceipt(row: ChatMessage) {
	return promptHistory.get(row) !== "excluded" && !ambiguousPromptRows.has(row) ? receivedAt.get(row) : undefined;
}
const startTimes = new WeakMap<ChatMessage, number>();
const expandedDeliveries = new WeakMap<ChatMessage, string>();
export function rememberExpandedDelivery(row: ChatMessage, event: ChatMessage) {
	expandedDeliveries.set(row, stoppedMessageFingerprint(event));
}

export function rememberPromptStart(row: ChatMessage, timestamp: number) {
	startTimes.set(row, timestamp);
}

const dequeueOrder = new WeakMap<ChatMessage, number>();
// Remember which anonymous slot a disk entry already consumed, even if
// the next window drops the entry before a late rejection arrives.
const slotEntries = new WeakMap<ChatMessage, string>();

export function rejectedPromptIndex(rows: ChatMessage[], rejected: ChatMessage) {
	const direct = rows.indexOf(rejected);
	if (direct >= 0 || !slotEntries.has(rejected)) return direct;
	const order = dequeueOrder.get(rejected);
	if (order === undefined) return -1;
	// Only the original event can transfer this slot. Never match a retry by ID or text.
	return rows.findIndex((row) => !persistedEntryId(row) && dequeueOrder.get(row) === order);
}
let nextDequeue = 0;

// A response and a user event can share an RPC read. Promise continuation
// runs after event dispatch, so reserve the event order, not the receipt order.
type EarlyStart = { order: number; start: number; end?: number; expansion?: string; candidates?: Set<ChatMessage> };
const earlyStarts = new WeakMap<ChatMessage, EarlyStart>();

// When no receipt identifies an event, freeze its original candidates. A
// later ACK cannot turn one of them into the owner of the *next* event.
export function reserveAmbiguousStart(rows: ChatMessage[], timestamp: number, expansion?: ChatMessage) {
	const candidates = new Set(rows.filter((row) => promptHistory.get(row) === "pending" && !acknowledged.has(row) && !earlyStarts.has(row) && !dequeueOrder.has(row)));
	if (candidates.size < 2) return;
	const early = { order: ++nextDequeue, start: timestamp, candidates, expansion: expansion && stoppedMessageFingerprint(expansion) };
	for (const row of candidates) {
		ambiguousPromptRows.add(row);
		earlyStarts.set(row, early);
	}
	// One event consumed one slot, even though its request ID is unknown.
	// This representative is only used for counting and never supplies a UI ID.
	reserveSlot(candidates, early);
	return candidates;
}

function reserveSlot(group: Iterable<ChatMessage>, early: EarlyStart, entry?: string) {
	for (const row of group) {
		if (dequeueOrder.has(row)) continue;
		dequeueOrder.set(row, early.order);
		startTimes.set(row, early.start);
		// The expanded text belongs to the observed slot, not every candidate.
		// If this representative is excluded, its successor inherits the same fingerprint.
		if (early.expansion !== undefined) expandedDeliveries.set(row, early.expansion);
		if (entry) slotEntries.set(row, entry);
		break;
	}
}

function commitEarlyStart(row: ChatMessage, early: EarlyStart) {
	if (promptHistory.get(row) !== "pending" || persistedEntryId(row)) return;
	dequeueOrder.set(row, early.order);
	rememberPromptStart(row, early.start);
	if (early.end !== undefined) row.meta = { ...row.meta, persistedTimestamp: early.end };
}

function releaseCandidate(row: ChatMessage, early: EarlyStart) {
	const group = early.candidates;
	if (!group) return;
	group.delete(row);
	if (dequeueOrder.get(row) === early.order) {
		// Retain the order on the excluded object for the immediate retraction.
		startTimes.delete(row);
		reserveSlot(group, early, slotEntries.get(row));
	}
	if (group.size !== 1) return;
	const [survivor] = group;
	ambiguousPromptRows.delete(survivor);
	early.candidates = undefined;
	if (acknowledged.has(survivor)) {
		earlyStarts.delete(survivor);
		commitEarlyStart(survivor, early);
	}
}

export function bufferPromptStart(row: ChatMessage, timestamp: number) {
	if (promptHistory.get(row) !== "pending" || acknowledged.has(row) || earlyStarts.has(row)) return false;
	// Reserve the event immediately so an intervening disk reload can consume it.
	// Only the receipt can identify the sender; until then keep the disk ID.
	const early = { order: ++nextDequeue, start: timestamp };
	earlyStarts.set(row, early);
	reserveSlot([row], early);
	return true;
}

export function isExcludedPrompt(row: ChatMessage) {
	return promptHistory.get(row) === "excluded";
}

export function bufferSharedEnd(rows: ChatMessage[], timestamp: number) {
	const early = earlyStarts.get(rows[0]);
	if (!early?.candidates || !rows.every((row) => earlyStarts.get(row) === early)) return false;
	early.end = timestamp;
	return true;
}

export function bufferPromptEnd(row: ChatMessage, timestamp: number) {
	const early = earlyStarts.get(row);
	if (!early) return false;
	early.end = timestamp;
	return true;
}

// The event fixes the order among requests that existed at that instant.
// A later steering request cannot overtake a follow-up that already started.
export function claimPromptStart<T extends { message: ChatMessage }>(candidates: T[], timestamp?: number, expansion?: ChatMessage): T | undefined {
	// Unidentified requests still occupy queue slots. Only compare priorities
	// when every possible survivor has the same confirmed queue kind.
	const waiting = candidates.filter(({ message }) => ambiguousPromptRows.has(message) && promptHistory.get(message) === "pending" && !dequeueOrder.has(message));
	if (waiting.length) {
		const groups = new Set(waiting.map(({ message }) => earlyStarts.get(message)?.candidates));
		const other = candidates.filter(({ message }) => !ambiguousPromptRows.has(message) && promptHistory.get(message) === "pending" && !dequeueOrder.has(message));
		const known = [...groups].every((group) => {
			if (!group) return false;
			let first = Infinity,
				last = -Infinity;
			const kind = dispatch.get(group.values().next().value!)?.kind;
			if (kind !== "steer" && kind !== "followUp") return false;
			for (const row of group) {
				const receipt = dispatch.get(row);
				if (receipt?.kind !== kind) return false;
				first = Math.min(first, receipt.order);
				last = Math.max(last, receipt.order);
			}
			// If a peer's receipt falls inside the group, different survivors
			// would place that peer on opposite sides of the next event.
			return other.every(({ message }) => {
				const receipt = dispatch.get(message);
				return receipt && (receipt.kind !== kind || receipt.order < first || receipt.order > last);
			});
		});
		if (!known) {
			// Without comparable receipts even the later request cannot inherit an ID.
			for (const { message } of other) ambiguousPromptRows.add(message);
			if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
				const row = waiting[0].message;
				dequeueOrder.set(row, ++nextDequeue);
				startTimes.set(row, timestamp);
				if (expansion) rememberExpandedDelivery(row, expansion);
			}
			return;
		}
	}
	const eligible = candidates.filter(({ message }) => {
		const state = promptHistory.get(message);
		return !state || (state === "pending" && acknowledged.has(message) && !dequeueOrder.has(message));
	});
	let winner = eligible.length === 1 ? eligible[0] : undefined;
	if (!winner && eligible.every(({ message }) => promptHistory.has(message))) {
		// RPC preflights can overlap. Only a confirmed queue participates in
		// priority selection; without evidence leave ambiguous events unbound.
		for (const kind of ["started", "steer", "followUp"]) {
			for (const candidate of eligible) {
				const receipt = dispatch.get(candidate.message);
				if (receipt?.kind === kind && (!winner || receipt.order < dispatch.get(winner.message)!.order)) winner = candidate;
			}
			if (winner) break;
		}
	}
	if (winner && promptHistory.has(winner.message)) dequeueOrder.set(winner.message, ++nextDequeue);
	if (winner && ambiguousPromptRows.has(winner.message)) {
		if (expansion) rememberExpandedDelivery(winner.message, expansion);
		if (typeof timestamp === "number" && Number.isFinite(timestamp)) startTimes.set(winner.message, timestamp);
		return;
	}
	return winner;
}

export function trackPromptHistory(row: ChatMessage) {
	promptHistory.set(row, "pending");
	return (accepted: boolean, data?: unknown) => {
		const early = earlyStarts.get(row);
		if (accepted) acknowledged.add(row);
		const disposition = (data as { disposition?: unknown } | undefined)?.disposition;
		if (!accepted || disposition === "handled") {
			promptHistory.set(row, "excluded");
			earlyStarts.delete(row);
			if (early) releaseCandidate(row, early);
			return;
		}
		if (disposition === "started" || disposition === "queued") receivedAt.set(row, Date.now());
		if (early && !early.candidates) {
			earlyStarts.delete(row);
			commitEarlyStart(row, early);
		}
		if (disposition === "started") dispatch.set(row, { kind: "started", order: ++nextDispatch });
		else if (disposition === "queued") dispatch.set(row, { kind: row.meta?.streamingBehavior === "followUp" ? "followUp" : "steer", order: ++nextDispatch });
	};
}

export function isTrackedPrompt(row: ChatMessage) {
	return promptHistory.has(row);
}

export function finishPromptHistory(rows: ChatMessage[]) {
	for (const row of rows) if (promptHistory.get(row) === "pending") promptHistory.set(row, "settled");
}

/**
 * 消息内容指纹：跨「运行期事件身份（randomUUID）」与「文件投影身份
 * （agentId-history-entryId）」匹配同一 pi 消息的唯一可靠手段——
 * 两条通道的 ChatMessage.id 永不相同（事件消息无 pi id 可用），
 * 但同一条 pi 消息的正文内容一致。
 *
 * 指纹组成（按角色区分）：
 * - tool：meta.toolCallId（两通道同源，pi 的 toolCallId；text 不可靠——
 *   运行期带 ▶/✓ 前缀、投影带 ✓/✗ 前缀，且随执行状态变化）；
 * - user/assistant/system/error：role + text + thinking + 图片签名
 *   （图片签名 = mimeType + data 长度 + 首尾采样，避免大 base64 全量参与比较）。
 */
function imageSignature(message: ChatMessage): string {
	const images = message.images ?? [];
	if (images.length === 0) return "";
	return images
		.map((image) => {
			const data = image.data ?? "";
			const head = data.slice(0, 64);
			const tail = data.length > 128 ? data.slice(-64) : "";
			return `${image.mimeType}:${data.length}:${head}${tail}`;
		})
		.join(",");
}

export function messageFingerprint(message: ChatMessage): string {
	const role = message.role;
	const toolCallId = message.role === "tool" ? (message.meta as Record<string, unknown> | undefined)?.toolCallId : undefined;
	if (typeof toolCallId === "string" && toolCallId) {
		return `tool\u0000${toolCallId}`;
	}
	return [role, stripAnsi(message.text), stripAnsi(message.thinking ?? ""), imageSignature(message)].join("\u0000");
}

/**
 * 缺少出队事件或准确来源时间时，只在尾部按指纹回退，避免旧「继续」吞掉新发送。
 * 工具调用可以把已出队提问挤出尾部，确证匹配因此单独处理。
 */
const FINGERPRINT_MATCH_TAIL = 32;

/**
 * 时间容差：同一条 pi 消息的投影副本（落盘记录）与运行期事件副本携带的
 * timestamp 同源（都是 pi 消息时间戳），应几乎相等；超过该值视为不同消息。
 */
const FINGERPRINT_MATCH_TIME_TOLERANCE_MS = 5_000;

// Match the original entry before context edits. A deleted entry consumes
// its delivery without restoring it; replacement text keeps the same ID.
function deliveredEntries(observed: ChatMessage[], source: ChatMessage[], bound: Set<string | undefined>) {
	const groups = new Map<string, { requests: ChatMessage[]; entries: string[] }>();
	const matches = new Map<ChatMessage, string>();
	const alternatives = new Map<string, ChatMessage[]>();
	const used = new Set<string>();
	for (const row of observed) {
		const time = row.meta?.persistedTimestamp ?? earlyStarts.get(row)?.end ?? startTimes.get(row);
		if (typeof time !== "number" || !Number.isFinite(time) || persistedEntryId(row) || promptHistory.get(row) === "excluded") continue;
		const fingerprint = expandedDeliveries.get(row) ?? stoppedMessageFingerprint(row);
		const start = startTimes.get(row);
		if (start !== undefined && start !== time) {
			const key = start + ":" + fingerprint;
			const requests: ChatMessage[] = alternatives.get(key) ?? [];
			requests.push(row);
			alternatives.set(key, requests);
		}
		const key = time + ":" + fingerprint;
		const group = groups.get(key) ?? { requests: [], entries: [] };
		group.requests.push(row);
		groups.set(key, group);
	}
	if (!groups.size) return matches;
	const otherEntries = new Map<string, string[]>();
	for (const row of source) {
		const entry = persistedEntryId(row);
		if (row.role !== "user" || !entry || bound.has(entry)) continue;
		const key = row.timestamp + ":" + stoppedMessageFingerprint(row);
		groups.get(key)?.entries.push(entry);
		if (alternatives.has(key)) {
			const ids: string[] = otherEntries.get(key) ?? [];
			ids.push(entry);
			otherEntries.set(key, ids);
		}
	}
	function assign(requests: ChatMessage[], entries: string[]) {
		// Ignore older identical copies, then consume equal-time deliveries
		// in dequeue order, including a partially written prefix.
		const start = Math.max(0, entries.length - requests.length);
		for (let i = start; i < entries.length; i++) {
			matches.set(requests[i - start], entries[i]);
			used.add(entries[i]);
		}
	}
	// The final event may correct the start, or itself be wrong. Match a
	// conflicting start only against disk entries no other request claimed.
	for (const { requests, entries } of groups.values()) assign(requests, entries);
	for (const [key, requests] of alternatives)
		assign(
			requests.filter((r) => !matches.has(r)),
			(otherEntries.get(key) ?? []).filter((id) => !used.has(id)),
		);
	return matches;
}

/**
 * 后台加载历史消息完成后，把加载期间新增的实时消息接回历史尾部。
 * 大会话 get_messages 可能很慢；用户在等待期间发送的消息不能被历史结果覆盖。
 *
 * 去重语义（修复双份回归）：投影结果（get_messages 快照）与运行期缓存
 * （事件流/乐观写入）可能包含「同一条 pi 消息的两个副本」——快照晚于消息
 * 落盘时投影含完整版（带 entryId），运行期缓存里还有事件版（randomUUID）。
 * 旧实现只按 ChatMessage.id 去重（两通道 id 永不相同）→ 双份进入渲染层，
 * 被用户消息切分到上下两个 run（「中间回复在上一轮/下一轮都显现」）。
 *
 * 现在按「内容指纹」一一消耗匹配：preserved（加载期间新增）消息与投影消息
 * 指纹相同 → 视为同一条，丢弃运行期副本（以投影为准：位置正确、带 entryId）；
 * 指纹不匹配 → 真正未落盘的进行中消息，保留在尾部等待事件流继续 upsert。
 */
export function mergeHistoryWithPreservedMessages(historyMessages: ChatMessage[], currentMessages: ChatMessage[], preserveMessagesAfter?: number, sourceMessages = historyMessages): ChatMessage[] {
	if (!preserveMessagesAfter) return historyMessages;
	// 投影侧指纹预索引（fingerprint → 未消耗下标队列）：大会话投影几千条时避免
	// 对每条 preserved 做全表扫描（O(p×n) → O(p + n)），后台加载完成不卡主线程。
	// Entry-bound rows are already projections. They have no authority to
	// reinsert a deleted/edited row or acknowledge a distinct new request.
	const persisted = new Set(currentMessages.map(persistedEntryId).filter(Boolean));
	const fingerprintToHistoryIndices = new Map<string, number[]>();
	historyMessages.forEach((historyMessage, index) => {
		const entry = persistedEntryId(historyMessage);
		if (entry && persisted.has(entry)) return;
		const fingerprint = messageFingerprint(historyMessage);
		const indices = fingerprintToHistoryIndices.get(fingerprint);
		if (indices) indices.push(index);
		else fingerprintToHistoryIndices.set(fingerprint, [index]);
	});
	const consumedHistory = new Set<number>();
	const claimed = new Map<number, string>();
	// Reserve observed deliveries first, even on a clock tie. Queue priority
	// is a fallback for the unobserved suffix only. Never sort the UI tail.
	const observed: ChatMessage[] = [];
	const ordinary: ChatMessage[] = [];
	const deferred: ChatMessage[] = [];
	for (const row of currentMessages) {
		if (dequeueOrder.has(row) && !persisted.has(slotEntries.get(row))) observed.push(row);
		else if (dispatch.get(row)?.kind === "followUp") deferred.push(row);
		else ordinary.push(row);
	}
	observed.sort((a, b) => dequeueOrder.get(a)! - dequeueOrder.get(b)!);
	const delivered = deliveredEntries(observed, sourceMessages, persisted);
	if (delivered.size) {
		const byEntry = new Map<string, string | undefined>();
		for (const [row, entry] of delivered) {
			const anonymous = ambiguousPromptRows.has(row) || (earlyStarts.has(row) && !acknowledged.has(row));
			if (anonymous) slotEntries.set(row, entry);
			byEntry.set(entry, anonymous ? undefined : row.id);
		}
		historyMessages.forEach((row, index) => {
			const entry = persistedEntryId(row);
			if (!entry || !byEntry.has(entry)) return;
			const id = byEntry.get(entry);
			if (id) claimed.set(index, id);
			consumedHistory.add(index);
		});
	}
	const claimOrder = observed.length || deferred.length ? [...observed, ...ordinary, ...deferred] : currentMessages;
	const unmatched = claimOrder.filter((message) => {
		if (delivered.has(message) || persisted.has(slotEntries.get(message))) return false;
		const state = promptHistory.get(message);
		if (persistedEntryId(message) || (state ? state === "excluded" : message.timestamp < preserveMessagesAfter) || message.meta?.historyLoading === true) {
			return false;
		}
		const fingerprint = messageFingerprint(message);
		const candidates = fingerprintToHistoryIndices.get(fingerprint);
		if (!candidates) return state !== "settled";
		// 只允许匹配投影尾部窗口内的副本（见 FINGERPRINT_MATCH_TAIL 注释）；
		// 且时间须在容差内（同一条消息两通道 timestamp 同源）。两者都满足
		// 才消耗：既避免双份，又不误删加载期间真实新增的同文本消息。
		const tailStart = Math.max(0, historyMessages.length - FINGERPRINT_MATCH_TAIL);
		const sourceTime = message.meta?.persistedTimestamp;
		const timeTolerantCandidates = candidates.filter((index) => {
			if (index < tailStart) return false;
			// Never undo the full-content check with a sampled fingerprint.
			if (dequeueOrder.has(message) && typeof sourceTime === "number" && Number.isFinite(sourceTime) && persistedEntryId(historyMessages[index])) return false;
			const timestamp = historyMessages[index].timestamp;
			return state && typeof sourceTime === "number" && Number.isFinite(sourceTime) ? timestamp === sourceTime : Math.abs(timestamp - message.timestamp) <= FINGERPRINT_MATCH_TIME_TOLERANCE_MS;
		});
		// 两边都按出现顺序分配。匹配和恢复请求 ID 必须使用同一份分配结果。
		for (const historyIndex of timeTolerantCandidates) {
			if (!consumedHistory.has(historyIndex)) {
				consumedHistory.add(historyIndex);
				if (state && !ambiguousPromptRows.has(message)) claimed.set(historyIndex, message.id);
				return false;
			}
		}
		// A settled row may reserve its disk counterpart, but never restore a deletion.
		return state !== "settled";
	});
	const remaining = claimOrder !== currentMessages ? new Set(unmatched) : undefined;
	const preservedMessages = remaining ? currentMessages.filter((row) => remaining.has(row)) : unmatched;
	const projected = claimed.size ? historyMessages.map((row, i) => (claimed.has(i) ? { ...row, id: claimed.get(i)! } : row)) : historyMessages;
	return preservedMessages.length > 0 ? [...projected, ...preservedMessages] : projected;
}

/**
 * 身份摘要表 → 投影消息 id 还原（runtime 换绑场景）。
 *
 * 与 stabilizeReloadedMessageIds 的分工：那个函数用「同一 agent 上一次的本地消息列表」
 * 做指纹对齐；本函数用会话级身份摘要（stop/restart 时留存，见 StoppedMessageIdentityCache）
 * 对齐，覆盖「新 agent 首次投影、旧 id 只存在于身份摘要里」的场景（重启/崩溃后重连）。
 * 重启后若把带全新 id 的窗口下发，渲染层 React key 全变 → 已渲染消息全部 remount →
 * 入场/settle 动画重放（与压缩重载同一问题，2026-09 重启后窗口重下发的配套修复）。
 *
 * 匹配优先级：
 * 1. entryId（文件条目身份，最可靠：正文随流式/压缩变化时也必须沿用同一 key）；
 * 2. 内容指纹 + 时间容差（live 消息没有 entryId，只能按正文核对，与摘要同口径）。
 * 同一身份只消耗一次，时间超容差视为不同消息——宁可换 key（个别消息重挂载）也不能张冠李戴。
 */
export function stabilizeProjectedIdsFromIdentities(identities: readonly RetainedMessageIdentity[], projectedMessages: ChatMessage[]): ChatMessage[] {
	if (identities.length === 0 || projectedMessages.length === 0) return projectedMessages;
	// entryId → 身份：后捕获的覆盖先捕获的（同一文件条目多次重启后可能留下多条身份，
	// 最新一次捕获才是 UI 当前展示的 id）。
	const byEntryId = new Map<string, RetainedMessageIdentity>();
	// 指纹 → 身份队列：保持捕获先后顺序，同文本高频消息（连发「继续」）一一消耗不串位。
	const byFingerprint = new Map<string, RetainedMessageIdentity[]>();
	for (const identity of identities) {
		if (identity.entryId) byEntryId.set(identity.entryId, identity);
		const list = byFingerprint.get(identity.fingerprint);
		if (list) list.push(identity);
		else byFingerprint.set(identity.fingerprint, [identity]);
	}
	const consumed = new Set<string>();
	return projectedMessages.map((message) => {
		const entryId = message.meta?.entryId;
		if (typeof entryId === "string" && entryId) {
			const preferred = byEntryId.get(entryId);
			// entryId 匹配不再做指纹二次校验：entryId 就是文件条目的稳定身份，
			// 正文改写/流式补全后指纹变了但同一逻辑消息仍应沿用同一 key。
			if (preferred && !consumed.has(preferred.id)) {
				consumed.add(preferred.id);
				return { ...message, id: preferred.id };
			}
		}
		const candidates = byFingerprint.get(stoppedMessageFingerprint(message));
		if (!candidates) return message;
		for (const candidate of candidates) {
			if (consumed.has(candidate.id)) continue;
			if (Math.abs(candidate.timestamp - (message.timestamp ?? 0)) > FINGERPRINT_MATCH_TIME_TOLERANCE_MS) continue;
			consumed.add(candidate.id);
			return { ...message, id: candidate.id };
		}
		return message;
	});
}

/**
 * 重载后投影消息身份稳定化。事件通道（randomUUID id）与文件投影通道
 * （agentId-history-entryId id）对同一条 pi 消息的 id 永不相同；压缩/attach
 * 重连等场景 loadMessages 会用投影整体替换运行期缓存，若直接替换，渲染层
 * React key 全部变化 → 已渲染消息全部 remount → 回答入场/settle 动画重放
 * （视觉上「回复又被加载了一遍」）。
 *
 * 本函数按内容指纹把投影消息的 id 重写为旧缓存中同一条消息的 id（时间容差内、
 * 一一消耗，规则与 mergeHistoryWithPreservedMessages 一致），保留投影的
 * entryId 等 meta；无旧匹配的新消息（如压缩摘要卡）保持投影 id。
 *
 * 幂等：旧缓存已是投影版时，指纹匹配到的是同 id，重写无副作用。
 */
export function stabilizeReloadedMessageIds(previousMessages: ChatMessage[], projectedMessages: ChatMessage[]): ChatMessage[] {
	if (previousMessages.length === 0 || projectedMessages.length === 0) {
		return projectedMessages;
	}
	// 指纹 → 旧缓存下标队列（同文本高频消息如连发「继续」会共享一个指纹）
	// Entries survive edits under the same identity. Only unbound runtime
	// messages need the text/time fallback, and retained rows keep their own IDs.
	const bound = new Map<string, string>();
	const previousIds = new Set(previousMessages.map((row) => row.id));
	const retained = new Set(projectedMessages.map((m) => m.id));
	const fingerprintToPrevIndices = new Map<string, number[]>();
	previousMessages.forEach((message, index) => {
		const entry = persistedEntryId(message);
		if (entry) {
			bound.set(entry, message.id);
			return;
		}
		if (ambiguousPromptRows.has(message) || retained.has(message.id) || promptHistory.get(message) === "excluded") return;
		const fingerprint = messageFingerprint(message);
		const indices = fingerprintToPrevIndices.get(fingerprint);
		if (indices) indices.push(index);
		else fingerprintToPrevIndices.set(fingerprint, [index]);
	});
	const consumed = new Set<number>();
	return projectedMessages.map((message) => {
		const entry = persistedEntryId(message);
		if (previousIds.has(message.id)) return message;
		const previousId = entry && bound.get(entry);
		if (previousId) return retained.has(previousId) ? message : { ...message, id: previousId };
		const fingerprint = messageFingerprint(message);
		const candidates = fingerprintToPrevIndices.get(fingerprint);
		if (!candidates) return message;
		// 从最旧往最新一一消耗，保持投影与旧缓存的顺序对应（同文本消息
		// 如连发「继续」按出现顺序各匹配各的，避免交错串位）
		for (let i = 0; i < candidates.length; i++) {
			const prevIndex = candidates[i];
			if (consumed.has(prevIndex)) continue;
			const prev = previousMessages[prevIndex];
			if (Math.abs((prev.timestamp ?? 0) - (message.timestamp ?? 0)) > FINGERPRINT_MATCH_TIME_TOLERANCE_MS) {
				continue;
			}
			consumed.add(prevIndex);
			return { ...message, id: prev.id };
		}
		return message;
	});
}
