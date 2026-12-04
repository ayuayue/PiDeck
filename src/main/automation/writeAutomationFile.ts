import type { AutomationRun, AutomationSettings, AutomationTask } from "../../shared/types";
import { writeDurableJsonFile } from "../persistence/durableJsonStore";

export type PersistedAutomationState = {
	schedulerCheckedThrough?: number;
	version: number;
	revision: number;
	settings: AutomationSettings;
	tasks: AutomationTask[];
	runs: AutomationRun[];
};

export async function writeAutomationFile(path: string, state: PersistedAutomationState): Promise<void> {
	await writeDurableJsonFile(path, JSON.stringify(state, null, 2));
}

/** Publish the cursor only after the atomic replacement succeeds, before the next queued snapshot. */
export async function persistScheduleAcknowledgement(path: string, state: PersistedAutomationState, taskId: string, scheduledAt: number): Promise<boolean> {
	const task = state.tasks.find((candidate) => candidate.id === taskId);
	if (!task) return false;
	const lastScheduledAt = Math.max(task.lastScheduledAt ?? 0, scheduledAt);
	const updated = { ...task, lastScheduledAt, updatedAt: Math.max(task.updatedAt, scheduledAt) };
	const tasks = state.tasks.map((candidate) => (candidate === task ? updated : candidate));
	await writeAutomationFile(path, { ...state, tasks, revision: state.revision + 1 });

	// An edit during I/O can replace the task or reset its scheduling window.
	const current = state.tasks.find((candidate) => candidate.id === taskId);
	if (current && current.lastScheduledAt === task.lastScheduledAt) {
		current.lastScheduledAt = lastScheduledAt;
		current.updatedAt = Math.max(current.updatedAt, scheduledAt);
	}
	state.revision += 1;
	return true;
}
