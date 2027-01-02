import type { AutomationRun, AutomationSettings, AutomationTask } from "../../shared/types";
import { writeDurableJsonFile } from "../persistence/durableJsonStore";

export type PersistedAutomationState = {
	schedulerCheckedThrough?: number;
	version: number;
	revision: number;
	settings: AutomationSettings;
	tasks: AutomationTask[];
	runs: AutomationRun[];
	retiredTurns?: (import("../../shared/automationSessionEntries").AutomationSessionOwner & { sessionId: string })[];
};

export async function writeAutomationFile(path: string, state: PersistedAutomationState): Promise<void> {
	await writeDurableJsonFile(path, JSON.stringify(state, null, 2));
}

export type TaskEdit = (task: AutomationTask | undefined) => AutomationTask | undefined;

/** 只发布已落盘的任务列表，保留并发的运行记录及版本增量。删除返回原任务，无匹配则无写入。 */
export async function persistTask(path: string, state: PersistedAutomationState, taskId: string, edit: TaskEdit): Promise<AutomationTask | undefined> {
	const index = state.tasks.findIndex((task) => task.id === taskId);
	const current = state.tasks[index];
	const updated = edit(current);
	if (!current && !updated) return undefined;
	const tasks = [...state.tasks];
	if (!updated) tasks.splice(index, 1);
	else if (current) tasks[index] = updated;
	else tasks.push(updated);
	await writeAutomationFile(path, { ...state, tasks, revision: state.revision + 1 });
	state.tasks = tasks;
	state.revision += 1;
	return updated ?? current;
}
