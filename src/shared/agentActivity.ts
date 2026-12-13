import type { AgentActivity, AgentActivityPhase } from "./types/agent";

const ACTIVITY_PHASES: ReadonlySet<string> = new Set<AgentActivityPhase>(["activating", "starting_process", "initializing", "processing_request", "waiting_response", "waiting_output", "thinking", "responding", "executing_tool", "retrying", "compacting"]);

function isAgentActivityPhase(value: string): value is AgentActivityPhase {
	return ACTIVITY_PHASES.has(value);
}

const NO_OUTPUT_PHASES = new Set<AgentActivityPhase>(["activating", "starting_process", "initializing", "processing_request", "waiting_response", "waiting_output", "compacting"]);

export const AGENT_ACTIVITY_STALL_WARNING_MS = 20_000;

/** Validate activity copied across IPC/runtime snapshots; malformed optional data is ignored. */
export function readAgentActivity(value: unknown): AgentActivity | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const candidate = value as Record<string, unknown>;
	if (
		typeof candidate.phase !== "string" ||
		!isAgentActivityPhase(candidate.phase) ||
		typeof candidate.totalStartedAt !== "number" ||
		!Number.isFinite(candidate.totalStartedAt) ||
		typeof candidate.phaseStartedAt !== "number" ||
		!Number.isFinite(candidate.phaseStartedAt) ||
		candidate.phaseStartedAt < candidate.totalStartedAt
	) {
		return undefined;
	}
	return {
		phase: candidate.phase,
		totalStartedAt: candidate.totalStartedAt,
		phaseStartedAt: candidate.phaseStartedAt,
	};
}

/** Advance a factual stage while preserving the start of the whole activation/turn. */
export function advanceAgentActivity(current: AgentActivity | undefined, phase: AgentActivityPhase, now: number, startNewCycle = false): AgentActivity {
	if (current?.phase === phase && !startNewCycle) return current;
	return {
		phase,
		totalStartedAt: startNewCycle ? now : (current?.totalStartedAt ?? now),
		phaseStartedAt: now,
	};
}

/** Warn only when a phase is explicitly waiting for a response or other progress signal. */
export function isAgentActivityStalled(activity: AgentActivity | undefined, now: number, thresholdMs = AGENT_ACTIVITY_STALL_WARNING_MS): boolean {
	return Boolean(activity && NO_OUTPUT_PHASES.has(activity.phase) && now - activity.phaseStartedAt >= thresholdMs);
}
