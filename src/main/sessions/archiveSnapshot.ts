import type { ChatMessage } from "../../shared/types/session";

const sealed = new WeakSet<readonly ChatMessage[]>();

/** Only call with fresh JSON from disk. Nested metadata belongs to this snapshot. */
export function sealArchiveSnapshot(messages: ChatMessage[]) {
	const pending: object[] = [messages];
	for (const item of pending) {
		for (const value of Object.values(item)) if (value && typeof value === "object") pending.push(value);
		Object.freeze(item);
	}
	sealed.add(messages);
	return messages;
}

export function isArchiveSnapshot(messages: readonly ChatMessage[]) {
	return sealed.has(messages);
}
