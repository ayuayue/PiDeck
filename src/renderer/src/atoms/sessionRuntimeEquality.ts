import type { SessionRuntimeViewState } from "./session-atoms-types";

export function areSessionRuntimeViewsEqual(current: SessionRuntimeViewState, next: SessionRuntimeViewState, bindingChanged: boolean): boolean {
	return (
		!bindingChanged &&
		current.agentId === next.agentId &&
		current.runtimeGeneration === next.runtimeGeneration &&
		current.status === next.status &&
		current.activity?.phase === next.activity?.phase &&
		current.activity?.totalStartedAt === next.activity?.totalStartedAt &&
		current.activity?.phaseStartedAt === next.activity?.phaseStartedAt &&
		current.state === next.state &&
		current.projectId === next.projectId &&
		current.cwd === next.cwd &&
		current.title === next.title &&
		current.piSessionId === next.piSessionId &&
		current.sessionPath === next.sessionPath &&
		current.createdAt === next.createdAt &&
		current.compactionCount === next.compactionCount &&
		current.noSession === next.noSession &&
		current.backend === next.backend &&
		current.deckSessionId === next.deckSessionId &&
		// Remote trust and extension injection can arrive after spawn/reattach and must be observable once.
		current.remoteTrustUnhandled === next.remoteTrustUnhandled &&
		JSON.stringify(current.remoteExtensions ?? null) === JSON.stringify(next.remoteExtensions ?? null)
	);
}
