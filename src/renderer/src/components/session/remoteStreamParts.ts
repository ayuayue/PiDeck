export type RemoteLivePart =
	| { type: "text"; text: string }
	| { type: "reasoning"; text: string; state: "streaming" | "done" }
	| { type: "tool"; toolCallId: string; toolName: string; state: string; detail?: string };

type Frame = Record<string, unknown>;

export function applyRemoteStreamFrame(parts: RemoteLivePart[], frame: unknown): RemoteLivePart[] {
	if (!frame || typeof frame !== "object") return parts;
	const event = frame as Frame;
	const type = String(event.type ?? "");
	const next = parts.slice();
	if (type === "text-delta") return appendText(next, "text", String(event.delta ?? ""));
	if (type === "reasoning-delta") return appendText(next, "reasoning", String(event.delta ?? ""));
	if (type === "reasoning-end") {
		for (let index = next.length - 1; index >= 0; index -= 1) {
			const part = next[index];
			if (part?.type === "reasoning") {
				next[index] = { ...part, state: "done" };
				break;
			}
		}
		return next;
	}
	if (type === "tool-input-start" || type === "tool-input-available" || type === "tool-output-available" || type === "tool-output-error") {
		const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
		if (!toolCallId) return next;
		const toolName = typeof event.toolName === "string" ? event.toolName : "tool";
		const state = type === "tool-output-error" ? "error" : type === "tool-output-available" ? "done" : "running";
		const detail = type === "tool-output-error" && typeof event.errorText === "string" ? event.errorText : undefined;
		const index = next.findIndex((part) => part.type === "tool" && part.toolCallId === toolCallId);
		const tool: RemoteLivePart = { type: "tool", toolCallId, toolName: index >= 0 && next[index]?.type === "tool" ? next[index].toolName : toolName, state, detail };
		if (index >= 0) next[index] = tool;
		else next.push(tool);
	}
	return next;
}

function appendText(parts: RemoteLivePart[], type: "text" | "reasoning", delta: string): RemoteLivePart[] {
	if (!delta) return parts;
	const last = parts.at(-1);
	if (last?.type === type) {
		const updated = type === "reasoning" ? { ...last, text: last.text + delta } : { type, text: last.text + delta };
		return [...parts.slice(0, -1), updated];
	}
	return [...parts, type === "reasoning" ? { type, text: delta, state: "streaming" } : { type, text: delta }];
}
