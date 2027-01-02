export const assistantTopologyKey = Symbol.for("pideck.internal.assistant-topology");

export interface AssistantTopology {
	readonly text: boolean;
	readonly thinking: boolean;
	readonly stopReason: "stop" | "toolUse";
	readonly calls: readonly { readonly id: string; readonly name: string }[];
}

function object(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

const MAX_TOPOLOGY_CALLS = 128;

/** Go's session-store uses the same allowlist. Persist routing facts only:
 * no reasoning, answer, arguments, or other payload in this index field. */
export function indexAssistantTopology(message: Record<string, unknown> | undefined): AssistantTopology | undefined {
	if (message?.role !== "assistant" || message.imageGen != null || message.videoGen != null || message.api === "openai-images") return undefined;
	const { stopReason, content } = message;
	if (stopReason !== "stop" && stopReason !== "toolUse") return undefined;
	const calls: Array<{ id: string; name: string }> = [];
	if (typeof content === "string") return nonempty(content) ? { text: true, thinking: false, stopReason, calls } : undefined;
	if (!Array.isArray(content)) return undefined;
	let text = false;
	let thinking = false;
	for (const block of content) {
		if (!object(block)) return undefined;
		switch (block.type) {
			case "text":
				if (typeof block.text !== "string") return undefined;
				text ||= nonempty(block.text);
				break;
			case "thinking": {
				const value = block.thinking ?? block.text;
				if (typeof value !== "string") return undefined;
				thinking ||= nonempty(value);
				break;
			}
			case "toolCall":
				if (calls.length >= MAX_TOPOLOGY_CALLS || !nonempty(block.id) || !nonempty(block.name)) return undefined;
				calls.push({ id: block.id, name: block.name });
				break;
			default:
				return undefined;
		}
	}
	return text || thinking ? { text, thinking, stopReason, calls } : undefined;
}

export function decodeAssistantTopology(value: unknown): AssistantTopology | undefined {
	if (!object(value) || (value.stopReason !== "stop" && value.stopReason !== "toolUse")) return undefined;
	if (typeof value.text !== "boolean" || typeof value.thinking !== "boolean" || (!value.text && !value.thinking)) return undefined;
	if (!Array.isArray(value.calls) || value.calls.length > MAX_TOPOLOGY_CALLS) return undefined;
	const calls: Array<{ id: string; name: string }> = [];
	for (const call of value.calls) {
		if (!object(call) || !nonempty(call.id) || !nonempty(call.name)) return undefined;
		calls.push({ id: call.id, name: call.name });
	}
	return { text: value.text, thinking: value.thinking, stopReason: value.stopReason, calls };
}
