import { randomUUID } from "node:crypto";
import type { SessionCatalogEntry } from "../sessions/SessionCatalog";
import type { CreateDraftInput } from "../sessions/catalog/catalogDraftCreate";
import { cloneEntry, cloneModelPreference } from "../sessions/catalog/catalogEntryProjection";

// A manual runtime may own the conversation indefinitely. A concurrent run
// needs a process-local address with its own preferences and no resume paths.
// Never enumerate these records or serialize them with the durable catalog.
export class AutomationExecutions {
	constructor(private readonly lookup: (id: string) => SessionCatalogEntry | undefined) {}
	get(id: string) {
		const execution = this.active.get(id);
		return execution ? cloneEntry(execution.entry) : undefined;
	}
	private readonly active = new Map<string, { owner: string; entry: SessionCatalogEntry }>();
	openAutomationExecution = (sessionId: string, runId: string, settings: Pick<CreateDraftInput, "model" | "thinkingLevel" | "permissionPreset">) => {
		const source = this.lookup(sessionId);
		if (!source || source.id !== sessionId || source.automationRun?.id !== runId || source.automationRun.projectId !== source.projectId || source.noSession || source.supersededBy) throw new Error("Automation session ownership changed");
		for (const exec of this.active.values()) if (exec.owner === sessionId) throw new Error("Automation session is busy");
		const id = randomUUID();
		const entry: SessionCatalogEntry = {
			id,
			projectId: source.projectId,
			source: source.source,
			title: source.title,
			status: "active",
			titleOrigin: "manual",
			titleLocked: true,
			noSession: true,
			environment: source.environment,
			wslDistro: source.wslDistro,
			wslUser: source.wslUser,
			backend: source.backend,
			acpToolId: source.acpToolId,
			agentPreset: source.agentPreset,
			automationRun: source.automationRun,
			model: cloneModelPreference(settings.model),
			thinkingLevel: settings.thinkingLevel,
			permissionPreset: settings.permissionPreset,
			createdAt: source.createdAt,
			updatedAt: source.updatedAt,
		};
		this.active.set(id, { owner: sessionId, entry });
		return id;
	};
	automationParent = (id: string) => {
		return this.active.get(id)?.owner;
	};
	closeAutomationExecution = (id: string) => {
		this.active.delete(id);
	};
	executionAddress = (sessionId: string, runId: string) => {
		for (const [id, exec] of this.active) if (exec.owner === sessionId && exec.entry.automationRun?.id === runId) return id;
		return sessionId;
	};
}
