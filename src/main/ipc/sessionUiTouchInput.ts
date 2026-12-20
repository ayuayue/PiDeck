import type { SessionUiResponseInput } from "../../shared/types";

/** Renderer input is untrusted: only a bounded locator is accepted for a UI-request touch. */
export function parseSessionUiTouchInput(value: unknown): Omit<SessionUiResponseInput, "response"> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const input = value as Record<string, unknown>;
	if (
		typeof input.sessionId !== "string" ||
		input.sessionId.length === 0 ||
		input.sessionId.length > 256 ||
		typeof input.requestId !== "string" ||
		input.requestId.length === 0 ||
		input.requestId.length > 256 ||
		typeof input.agentId !== "string" ||
		input.agentId.length === 0 ||
		input.agentId.length > 256 ||
		typeof input.runtimeGeneration !== "number" ||
		!Number.isSafeInteger(input.runtimeGeneration) ||
		input.runtimeGeneration < 0
	) {
		return undefined;
	}
	return {
		sessionId: input.sessionId,
		requestId: input.requestId,
		agentId: input.agentId,
		runtimeGeneration: input.runtimeGeneration,
	};
}
