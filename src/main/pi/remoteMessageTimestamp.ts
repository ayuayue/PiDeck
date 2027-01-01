import type { ChatMessage } from "../../shared/types";
import { bufferSharedEnd, isExcludedPrompt, bufferPromptEnd, bufferPromptStart, claimPromptStart, rememberPromptStart, reserveAmbiguousStart } from "./historyMessages";
import { stoppedMessageFingerprint } from "./stoppedMessageIdentity";
function unclaimedCandidates(messages: ChatMessage[], persisted: ChatMessage) {
	const fingerprint = stoppedMessageFingerprint(persisted);
	return messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === "user" && message.meta?.entryId === undefined && message.meta?.persistedTimestamp === undefined && stoppedMessageFingerprint(message) === fingerprint);
}
const pendingUserEvents = new WeakMap<object, Set<ChatMessage>>();
/** Only the start of a user event can claim an optimistic message. The final
 * event may correct that same object's source timestamp, never a replacement. */
export function bindUserEvent(runtime: object, messages: ChatMessage[], phase: "message_start" | "message_end", event: ChatMessage | undefined, timestamp: unknown): number | undefined {
	if (event?.role !== "user") return;
	const pending = pendingUserEvents.get(runtime) ?? new Set<ChatMessage>();
	for (const row of pending) if (!messages.includes(row) || isExcludedPrompt(row)) pending.delete(row);
	if (phase === "message_start") {
		const available = unclaimedCandidates(messages, event);
		const candidate = claimPromptStart(available, typeof timestamp === "number" ? timestamp : undefined);
		if (!candidate) {
			if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return;
			const reserved =
				available.length > 1 &&
				reserveAmbiguousStart(
					available.map((item) => item.message),
					timestamp,
				);
			if (reserved) {
				for (const row of reserved) pending.add(row);
				pendingUserEvents.set(runtime, pending);
			} else if (available.length === 1 && bufferPromptStart(available[0].message, timestamp)) {
				pending.add(available[0].message);
				pendingUserEvents.set(runtime, pending);
			}
			return;
		}
		pending.add(candidate.message);
		pendingUserEvents.set(runtime, pending);
		if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return;
		rememberPromptStart(candidate.message, timestamp);
		candidate.message.meta = { ...candidate.message.meta, persistedTimestamp: timestamp };
		return candidate.index;
	}
	const fingerprint = stoppedMessageFingerprint(event);
	const candidates = [...pending].filter((row) => stoppedMessageFingerprint(row) === fingerprint);
	const previous = candidates.length === 1 ? candidates[0] : candidates.find((row) => row.meta?.persistedTimestamp === timestamp);
	if (!previous && candidates.length > 1 && typeof timestamp === "number" && Number.isFinite(timestamp) && bufferSharedEnd(candidates, timestamp)) {
		for (const row of candidates) pending.delete(row);
	}
	if (previous) pending.delete(previous);
	if (!previous || previous.meta?.entryId !== undefined || typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp === previous.meta?.persistedTimestamp) return;
	if (bufferPromptEnd(previous, timestamp)) return;
	const index = messages.indexOf(previous);
	if (index < 0) return;
	previous.meta = { ...previous.meta, persistedTimestamp: timestamp };
	return index;
}

/**
 * 将 pi 原始事件时间绑定到唯一尚未认领的乐观用户消息。
 * SSH 两台机器时钟可能不同，不能拿 UI 的本机 Date.now() 去核对远端 JSONL 时间窗。
 * 只写身份 meta，不改 UI 时间/id；重复未认领消息不猜测，已认领/已投影消息不再次参与匹配。
 */
export function bindRemoteUserMessageTimestamp(messages: ChatMessage[], persisted: ChatMessage | undefined): number | undefined {
	if (!persisted || persisted.role !== "user" || !Number.isFinite(persisted.timestamp)) return undefined;
	const candidates = unclaimedCandidates(messages, persisted);
	const candidate = candidates.length === 1 ? candidates[0] : undefined;
	if (!candidate) return;
	const { message, index } = candidate;
	message.meta = { ...message.meta, persistedTimestamp: persisted.timestamp };
	return index;
}
