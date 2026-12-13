import type { SessionRuntimeEvent } from "../../../shared/types/session";

type ActivationRuntimeCoordinator = {
	currentRuntimeGeneration(sessionId: string): number;
	isActivating(sessionId: string): boolean;
};

export function createActivationStartingEvent(sessionId: string, coordinator: ActivationRuntimeCoordinator, sourceChannel: string, now: number): SessionRuntimeEvent {
	return {
		kind: "event",
		sessionId,
		agentId: "",
		runtimeGeneration: coordinator.currentRuntimeGeneration(sessionId),
		sourceChannel,
		payload: {
			status: "starting",
			activity: { phase: "activating", totalStartedAt: now, phaseStartedAt: now },
		},
	};
}

/** Only startup progress may precede bind; ready/failure is published by the activation outcome after its snapshot. */
export function createUnboundActivationRuntimeEvent(coordinator: ActivationRuntimeCoordinator, sessionId: string | undefined, sourceChannel: string, payload: unknown): SessionRuntimeEvent | undefined {
	if (!sessionId || !coordinator.isActivating(sessionId) || !payload || typeof payload !== "object" || !("status" in payload) || payload.status !== "starting") return undefined;
	return {
		kind: "event",
		sessionId,
		agentId: "",
		runtimeGeneration: coordinator.currentRuntimeGeneration(sessionId),
		sourceChannel,
		payload,
	};
}
