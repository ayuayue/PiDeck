import type { SessionRecord } from "../../../../shared/types";

/** 待办进度角标「已完成/总数」；空列表返回 null。 */
export function todoProgressBadge(items: readonly { status?: string }[]): string | null {
	if (items.length === 0) return null;
	const done = items.filter((item) => item.status === "completed").length;
	return `${done}/${items.length}`;
}

/** 会话目录：优先取会话文件所在目录，其次取运行时 cwd；ACP/DSH 无本地文件时返回 undefined。 */
export function resolveOverviewSessionDirectory(record: SessionRecord | undefined, runtime: SessionRuntimeViewState | undefined): string | undefined {
	const sessionFile = runtime?.sessionPath ?? record?.filePath;
	if (sessionFile) return sessionFile.replace(/[\\/][^\\/]*$/, "") || undefined;
	return runtime?.cwd || undefined;
}
import type { TranslationKey } from "../../i18n";
import type { SessionRuntimeViewState } from "../../atoms/session-atoms-types";

/**
 * 会话概要（右侧抽屉首个 tab）的纯数据汇聚：
 * 「后台任务」= 当前不可见但仍在运行的其他会话 + 侧边任务 + 当前会话 DSH 团队进行中任务。
 * 不读全局 locale、不依赖 React，单测直接喂快照断言。
 */

const ACTIVE_STATUSES = new Set(["running", "starting", "pending", "waiting"]);

export type OverviewBackgroundRow = { kind: "session"; id: string; title: string; status: string; sideTask: boolean; projectId: string; updatedAt: number } | { kind: "team-task"; id: string; title: string; status: "in_progress" };

export function isOverviewActiveStatus(status?: string): boolean {
	return Boolean(status && ACTIVE_STATUSES.has(status));
}

export function overviewContextTone(percent: number): "normal" | "warning" | "danger" {
	if (percent >= 90) return "danger";
	if (percent >= 70) return "warning";
	return "normal";
}

/** runtime 状态 → 既有 i18n key（不新增重复文案）。 */
export function overviewStatusLabelKey(status: string): TranslationKey {
	switch (status) {
		case "running":
			return "sessionSubagents.status.running";
		case "starting":
			return "agent.loading.activating";
		case "pending":
			return "sessionSubagents.status.queued";
		case "waiting":
			return "ask.waitingForAnswer";
		case "in_progress":
			return "sessionTeam.task.in_progress";
		case "completed":
			return "sessionSubagents.status.completed";
		case "error":
			return "sessionSubagents.status.error";
		case "stopped":
			return "sessionSubagents.status.stopped";
		case "aborted":
			return "sessionSubagents.status.aborted";
		case "steered":
			return "sessionSubagents.status.steered";
		default:
			return "sessionSubagents.status.unknown";
	}
}

/** 状态灯语义色：运行中黄（脉动）、完成绿、失败红、其余中性；与侧栏/子代理条同源。 */
export function overviewStatusDotClass(status: string): string {
	if (isOverviewActiveStatus(status)) return "bg-warning animate-pulse";
	if (status === "completed" || status === "inactive") return "bg-success";
	if (status === "error" || status === "stopped" || status === "aborted") return "bg-danger";
	return "bg-text-tertiary";
}

export function collectOverviewBackgroundRows(input: {
	currentSessionId: string | undefined;
	records: Readonly<Record<string, SessionRecord>>;
	runtimes: Readonly<Record<string, SessionRuntimeViewState>>;
	teamTasks?: readonly { id: string; subject?: string; status: string }[];
	limit?: number;
}): OverviewBackgroundRow[] {
	const limit = input.limit ?? 5;
	const sessions: Extract<OverviewBackgroundRow, { kind: "session" }>[] = [];
	for (const [sessionId, runtime] of Object.entries(input.runtimes)) {
		if (sessionId === input.currentSessionId) continue;
		const record = input.records[sessionId];
		const active = isOverviewActiveStatus(runtime.status);
		// 侧边任务即使暂时空闲也列出：它是用户主动开辟的后台工作入口。
		if (!active && !record?.sideTask) continue;
		sessions.push({
			kind: "session",
			id: sessionId,
			title: record?.title || runtime.title || sessionId,
			status: runtime.status,
			sideTask: Boolean(record?.sideTask),
			projectId: record?.projectId ?? runtime.projectId ?? "",
			updatedAt: record?.updatedAt ?? runtime.updatedAt ?? 0,
		});
	}
	sessions.sort((a, b) => Number(isOverviewActiveStatus(b.status)) - Number(isOverviewActiveStatus(a.status)) || b.updatedAt - a.updatedAt);
	const teamRows: OverviewBackgroundRow[] = (input.teamTasks ?? []).filter((task) => task.status === "in_progress").map((task) => ({ kind: "team-task", id: task.id, title: task.subject || task.id, status: "in_progress" as const }));
	return [...sessions, ...teamRows].slice(0, limit);
}
