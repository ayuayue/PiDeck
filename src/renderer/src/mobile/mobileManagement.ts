import type { CreateAgentProfileInput } from "../../../shared/types/agentProfile";
import type { WebAgentProfile, WebState } from "../web/webTypes";
import type { MobileService } from "./mobileService";

export type ArchivedSession = { archiveId: string; title?: string; projectId?: string; backend: string; updatedAt?: number };
export type AgentFields = Pick<CreateAgentProfileInput, "name" | "description" | "systemPrompt">;

export function mobileManagement(service: Pick<MobileService, "fetch"> & Partial<Pick<MobileService, "delivery">>) {
	async function request(path: string, body?: object) {
		const response = await service.fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
		if (!response.ok) throw new Error(`Mobile management ${response.status}`);
		return response.json();
	}
	return {
		delivery: service.delivery,
		async saveAgent(fields: AgentFields, id?: string): Promise<WebAgentProfile> {
			const { agent } = await request(id ? `/api/agents/${encodeURIComponent(id)}/update` : "/api/agents", fields);
			if (!agent?.id || (id && agent.id !== id) || !agent.name) throw new Error("Invalid agent response");
			return agent;
		},
		async deleteAgent(agent: WebAgentProfile) {
			if (agent.builtin || !agent.id) throw new Error("Cannot delete this agent");
			const result = await request(`/api/agents/${encodeURIComponent(agent.id)}/delete`, {});
			if (result.deleted !== true) throw new Error("Agent deletion not confirmed");
		},
		async archives(): Promise<ArchivedSession[]> {
			const { sessions } = await request("/api/sessions/archived");
			if (!Array.isArray(sessions) || sessions.some((row) => typeof row?.archiveId !== "string" || !row.archiveId)) throw new Error("Invalid archive list");
			return sessions;
		},
		async changeSession(action: "archive" | "restore", id: string): Promise<number> {
			const result = await request(`/api/sessions/${encodeURIComponent(id)}/${action}`, {});
			if (result.ok !== true) throw new Error("Archive change not confirmed");
			return result.leftoverCount ?? 0;
		},
	};
}

export type MobileManagement = ReturnType<typeof mobileManagement>;

export function archiveBlocked(state: WebState, id: string, queued: Record<string, unknown[]>, streaming: boolean) {
	const blocked = new Set([...state.runtimes, ...(state.pendingUiRequests ?? [])].map((entry) => entry.sessionId));
	const parents = new Map(state.sessions.map((row) => [row.id, row.parentSessionId]));
	for (const row of state.sessions) {
		if (queued[row.id]?.length || row.status === "running" || row.status === "starting") blocked.add(row.id);
	}
	for (const sessionId of blocked) {
		const parent = parents.get(sessionId);
		if (parent) blocked.add(parent);
	}
	return streaming || blocked.has(id);
}
