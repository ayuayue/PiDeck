import type { AutomationRun } from "./types/automation";

export type AutomationSessionOwner = Pick<AutomationRun, "taskId" | "projectId" | "queuedAt" | "id">;

export function automationMessageId(runId: string, index: number): string {
	return JSON.stringify(["automation", runId, index]);
}

export function isAutomationMessageId(value: string): boolean {
	if (!value.startsWith('["automation",')) return false;
	try {
		const tuple = JSON.parse(value);
		return Array.isArray(tuple) && tuple.length === 3 && typeof tuple[1] === "string" && Number.isSafeInteger(tuple[2]) && tuple[2] >= 0;
	} catch {
		return false;
	}
}
