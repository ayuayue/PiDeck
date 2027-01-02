import type { AutomationRun } from "./types/automation";

export type AutomationSessionOwner = Pick<AutomationRun, "taskId" | "projectId" | "queuedAt" | "id">;

// Only mixed histories need a separate cursor range. A JS array has at most
// 2^32 - 1 entries. Its zero cursor leads to the newest page of the older source.
export const firstAutomationCursor = Number.MAX_SAFE_INTEGER - 0xffffffff;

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
