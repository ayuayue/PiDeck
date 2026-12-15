import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { ChatMessage } from "../../shared/types/session";
import { createPathMasker, redactSecrets } from "../health/redact";
import type { AcpAgentRuntime } from "./acpAgentRuntime";
import { describeEmptyTurn } from "./acpTurnSettlement";
import { formatTurnTimeoutMinutes } from "./acpFailureDescriptors";

export class AcpInterruptedError extends Error {
	constructor() {
		super("The agent interrupted this turn without a host cancellation request");
	}
}

type AcpFailureDescriptor = { i18nKey: string; i18nParams?: Record<string, string | number>; debugDetails?: string };
const maskDiagnosticPath = createPathMasker(homedir());

function sanitizeDiagnosticDetails(value: string): string {
	return redactSecrets(maskDiagnosticPath(value)).slice(0, 1200);
}

export function recordAcpTurnFailure(runtime: AcpAgentRuntime, error: unknown, descriptor?: AcpFailureDescriptor): AcpFailureDescriptor {
	const wait = runtime.codexWaitFailure;
	if (wait) {
		const i18nKey = wait.reason === "disconnect" ? "acp.turnDisconnected" : wait.reason === "stall" ? "acp.stallForceStopped" : "acp.turnTimeout";
		const i18nParams = { tool: runtime.tool.name, minutes: formatTurnTimeoutMinutes(wait.rollingMs), seconds: Math.floor(wait.silentMs / 1000), waitPhase: wait.phase };
		const debugDetails = JSON.stringify({ ...wait, escalated: runtime.escalatedStop === "stall" });
		runtime.projection = { ...runtime.projection, messages: appendAcpTurnDiagnostic(runtime.projection.messages, { agentId: runtime.tab.id, tool: runtime.tool.name, i18nKey, i18nParams, details: debugDetails }) };
		return { i18nKey, i18nParams, debugDetails };
	}
	const message = error instanceof Error ? error.message : String(error);
	const nativeDetails = error && typeof error === "object" && "debugDetails" in error && typeof error.debugDetails === "string" ? error.debugDetails : undefined;
	const i18nKey = descriptor?.i18nKey ?? (error instanceof AcpInterruptedError ? "acp.turnInterrupted" : runtime.escalatedStop === "stall" ? "acp.stallForceStopped" : runtime.escalatedStop ? "acp.abortForceStopped" : "acp.turnFailed");
	const debugDetails = sanitizeDiagnosticDetails(
		[describeEmptyTurn({ stopReason: error instanceof AcpInterruptedError ? "cancelled" : "error", updateKinds: runtime.turnUpdateKinds, stderrTail: runtime.stderrTail, foreignNotification: runtime.turnForeignNotification }), nativeDetails, message].filter(Boolean).join("; "),
	);
	runtime.projection = {
		...runtime.projection,
		messages: appendAcpTurnDiagnostic(runtime.projection.messages, {
			agentId: runtime.tab.id,
			tool: runtime.tool.name,
			i18nKey,
			i18nParams: descriptor?.i18nParams,
			details: debugDetails,
		}),
	};
	return descriptor ?? { i18nKey, i18nParams: { tool: runtime.tool.name }, debugDetails };
}

export function appendAcpTurnDiagnostic(messages: ChatMessage[], input: { agentId: string; tool: string; i18nKey: string; i18nParams?: Record<string, string | number>; details?: string }): ChatMessage[] {
	const details = input.details ? sanitizeDiagnosticDetails(input.details) : undefined;
	return [
		...messages,
		{
			id: `acp-diagnostic-${randomUUID()}`,
			agentId: input.agentId,
			role: "system",
			text: "",
			timestamp: Date.now(),
			meta: {
				status: "error",
				i18nKey: input.i18nKey,
				i18nParams: { tool: input.tool, ...input.i18nParams },
				...(details ? { debugDetails: details } : {}),
			},
		},
	];
}

export function describeAcpConnectionFailure(tool: string, error: Error | null, stderrTail: readonly string[], turnWasActive: boolean): string {
	const parts = [turnWasActive ? "connection closed during an active turn" : "connection closed while idle"];
	if (error?.message) parts.push(`transport=${error.message}`);
	const stderr = stderrTail.slice(-3).join(" | ");
	if (stderr) parts.push(`stderr=${stderr}`);
	return `${tool}: ${parts.join("; ")}`;
}
