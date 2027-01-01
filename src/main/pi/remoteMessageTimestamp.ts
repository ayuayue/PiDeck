import type { ChatMessage } from "../../shared/types";
import { claimPromptStart } from "./historyMessages";
import { stoppedMessageFingerprint } from "./stoppedMessageIdentity";
function unclaimedCandidates(messages: ChatMessage[], persisted: ChatMessage) {
	const fingerprint = stoppedMessageFingerprint(persisted);
	return messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === "user" && message.meta?.entryId === undefined && message.meta?.persistedTimestamp === undefined && stoppedMessageFingerprint(message) === fingerprint);
}
const pendingUserEvents = new WeakMap<object, ChatMessage>();
/** Only the start of a user event can claim an optimistic message. The final
 * event may correct that same object's source timestamp, never a replacement. */
export function bindUserEvent(runtime: object, messages: ChatMessage[], phase: "message_start" | "message_end", event: ChatMessage | undefined, timestamp: unknown): number | undefined {
	const previous = pendingUserEvents.get(runtime);
	pendingUserEvents.delete(runtime);
	if (event?.role !== "user") return;
	if (phase === "message_start") {
		const candidate = claimPromptStart(unclaimedCandidates(messages, event));
		if (!candidate) return;
		pendingUserEvents.set(runtime, candidate.message);
		if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return;
		candidate.message.meta = { ...candidate.message.meta, persistedTimestamp: timestamp };
		return candidate.index;
	}
	if (!previous || previous.meta?.entryId !== undefined || typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp === previous.meta?.persistedTimestamp) return;
	const index = messages.indexOf(previous);
	if (index < 0 || stoppedMessageFingerprint(previous) !== stoppedMessageFingerprint(event)) return;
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
