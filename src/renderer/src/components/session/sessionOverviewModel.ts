import type { ChatMessage, SessionRecord } from "../../../../shared/types";
import { getToolName } from "../../../../shared/fileChanges";
import { parseToolArgs } from "../../../../shared/toolArgs";
import { isSubagentToolCall } from "../../../../shared/toolActivityDerivation";
import type { TranslationKey } from "../../i18n";
import type { SessionRuntimeViewState } from "../../atoms/session-atoms-types";

/**
 * 会话概要（右侧抽屉首个 tab）的纯数据汇聚：
 * 「后台任务」= 本会话正在执行的工具调用 + 由本会话工具启动、仍在后台运行的命令
 * （run_in_background / started background job / Claude Code background shell）。
 * 不再混入其它会话的 runtime——那是侧边栏会话列表的职责。
 */

const ACTIVE_STATUSES = new Set(["running", "starting", "pending", "waiting"]);

/** 待办进度角标「已完成/总数」；空列表返回 null。 */
export function todoProgressBadge(items: readonly { status?: string }[]): string | null {
	if (items.length === 0) return null;
	const done = items.filter((item) => item.status === "completed").length;
	return `${done}/${items.length}`;
}

/** 会话文件：优先取运行时会话文件路径，其次取记录里的 filePath；ACP/DSH 无本地文件时返回 undefined。 */
export function resolveOverviewSessionFile(record: SessionRecord | undefined, runtime: SessionRuntimeViewState | undefined): string | undefined {
	return runtime?.sessionPath ?? record?.filePath ?? undefined;
}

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

export type OverviewToolActivityKind = "tool" | "background-command" | "team-task";

/** 概览「后台任务」的一行：本会话正在跑的工具或后台命令。 */
export type OverviewToolActivity = {
	kind: OverviewToolActivityKind;
	id: string;
	toolName: string;
	/** 主要展示文本：命令、文件路径或任务描述。 */
	title: string;
	/** 补充说明：工具描述或后台任务 id。 */
	detail?: string;
	/** 后台命令/任务的 id（DSH job id、Claude Code background id 等）。 */
	jobId?: string;
	startedAt?: number;
};

type InternalActivity = OverviewToolActivity;
type TeamTaskInput = { id: string; subject?: string; status: string; startedAt?: number };

const TOOL_ARG_TEXT_KEYS = ["command", "cmd", "script", "input", "code", "text"] as const;
const FALLBACK_ARG_TEXT_KEYS = ["description", "filePath", "file_path", "path", "url", "query", "pattern", "prompt", "task"] as const;

const COMMAND_TOOL_KEYS = new Set(["bash", "sh", "shell", "terminal", "powershell", "pwsh", "exec", "cmd", "cmdrun", "runcommand"]);
const BACKGROUND_CONTROL_KEYS = new Set(["joboutput", "joblist", "jobkill", "taskoutput", "taskstop", "bashoutput", "killshell"]);
const BACKGROUND_KILL_KEYS = new Set(["jobkill", "taskstop", "killshell"]);
const BACKGROUND_OUTPUT_KEYS = new Set(["joboutput", "taskoutput", "bashoutput"]);
const BACKGROUND_LIST_KEYS = new Set(["joblist"]);
const JOB_ID_ARG_KEYS = ["job_id", "jobId", "task_id", "taskId", "shell_id", "shellId", "bash_id", "bashId", "id"] as const;

const MAX_RESULT_SCAN_CHARS = 8000;

function normalizeToolKey(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[\s_-]/g, "");
}

function singleLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function firstArgText(args: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
	if (!args) return undefined;
	for (const key of keys) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return singleLine(value);
	}
	return undefined;
}

function toolResultText(message: ChatMessage): string {
	const meta = message.meta;
	const parts: string[] = [];
	const push = (value: unknown) => {
		if (typeof value === "string" && value.trim()) {
			parts.push(value);
		} else if (value && typeof value === "object") {
			try {
				parts.push(JSON.stringify(value));
			} catch {
				// 循环/不可序列化值：不阻断其它文本来源。
			}
		}
	};
	if (meta) {
		for (const key of ["fullText", "result"]) push(meta[key]);
	}
	push(message.text);
	return parts.join("\n").slice(0, MAX_RESULT_SCAN_CHARS);
}

function isCommandTool(toolName: string): boolean {
	const key = normalizeToolKey(toolName);
	return COMMAND_TOOL_KEYS.has(key) || key.endsWith("bash") || key.endsWith("shell") || key.endsWith("exec");
}

/**
 * 只认工具输出里独立成行的后台启动回执，不扫正文里的任意子串：
 * 读取/检索源码时，测试夹具或文档里的 `"bash: started background job job-abc"` 字面量
 * 曾被当成真实后台命令，导致概览里常驻几十分钟的假「运行中」任务。
 */
function extractBackgroundJobId(resultText: string): string | undefined {
	const patterns = [/^\s*(?:bash:\s*)?(?:started|moved to)\s+background\s+job\s+([A-Za-z0-9._:-]+)/i, /^\s*Command running in background with ID:\s*([A-Za-z0-9._:-]+)/i, /^\s*running in the background[^.\n]{0,80}?\b(?:job|task|shell)?\s*(?:id|Id|ID)[:\s]+([A-Za-z0-9._:-]+)/i];
	for (const line of resultText.split(/\r?\n/)) {
		for (const pattern of patterns) {
			const match = pattern.exec(line);
			if (match?.[1]) return match[1].replace(/[),.;]+$/, "");
		}
	}
	return undefined;
}

function isBackgroundLaunch(toolName: string, args: Record<string, unknown> | undefined, resultText: string): boolean {
	if (!isCommandTool(toolName)) return false;
	if (args && (args.run_in_background === true || args.runInBackground === true || args.background === true)) return true;
	return Boolean(extractBackgroundJobId(resultText));
}

function jobIdFromArgs(args: Record<string, unknown> | undefined): string | undefined {
	if (!args) return undefined;
	for (const key of JOB_ID_ARG_KEYS) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function activityTitle(toolName: string, args: Record<string, unknown> | undefined): string {
	return firstArgText(args, TOOL_ARG_TEXT_KEYS) ?? firstArgText(args, FALLBACK_ARG_TEXT_KEYS) ?? toolName;
}

function activityDetail(args: Record<string, unknown> | undefined, title: string): string | undefined {
	const description = firstArgText(args, ["description", "title"]);
	if (!description || description === title) return undefined;
	return description;
}

/** 从后台控制工具的结果/通知识别终态；返回 undefined 表示仍是进行中。 */
function parseTerminalStatus(text: string): "terminal" | "running" | undefined {
	const bracket = /\[status:\s*([a-z_-]+)/i.exec(text);
	const xml = /<status>\s*([^<]+?)\s*<\/status>/i.exec(text);
	const raw = (bracket?.[1] ?? xml?.[1])?.trim().toLowerCase();
	if (!raw) return undefined;
	if (["completed", "complete", "failed", "killed", "stopped", "error", "cancelled", "canceled", "aborted"].includes(raw)) return "terminal";
	if (["running", "stopping", "queued", "pending", "in_progress", "in-progress"].includes(raw)) return "running";
	return undefined;
}

function dropFinishedNotifications(activities: Map<string, InternalActivity>, text: string): void {
	if (!text) return;
	// DSH：`background job <id> (bash: label) finished [status: ...]`（注入的 user 通知）。
	const noticeRe = /background job\s+([A-Za-z0-9._:-]+)[^\n]*\bfinished\b/gi;
	for (const match of text.matchAll(noticeRe)) {
		const jobId = match[1]?.replace(/[),.;]+$/, "");
		if (jobId) removeByJobId(activities, jobId);
	}
	// Claude Code 等任务通知：`<task-id>...</task-id>` + 终态 `<status>completed</status>`。
	const taskId = /<task[-_]id>\s*([^<\s]+)\s*<\/task[-_]id>/i.exec(text)?.[1];
	if (taskId && parseTerminalStatus(text) === "terminal") removeByJobId(activities, taskId);
}

function removeByJobId(activities: Map<string, InternalActivity>, jobId: string): void {
	for (const [id, activity] of activities) {
		if (activity.jobId === jobId || activity.id === jobId) activities.delete(id);
	}
}

function reconcileJobList(activities: Map<string, InternalActivity>, text: string): void {
	// DSH job_list 输出：`<id> [<kind>] <status> — <label>`
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*([A-Za-z0-9._:-]+)\s+\[[^\]]+\]\s+([a-z_-]+)\b/i.exec(line);
		if (!match) continue;
		const status = match[2].toLowerCase();
		if (["running", "stopping", "queued", "pending"].includes(status)) continue;
		removeByJobId(activities, match[1]);
	}
}

/**
 * 汇聚本会话的「后台任务」：运行中的工具调用 + 后台命令（含被超时提升到后台的前台命令）。
 *
 * 只读取本会话消息缓存；`live` 为 false（没有活性 runtime）时返回空，
 * 避免历史投影里的残留 running 卡片或早已结束的后台命令在概览里常亮。
 * 输出按「后台命令 → 运行中工具 → 团队任务」分组、组内按开始时间倒序，硬上限由 limit 控制。
 */
export function collectOverviewToolActivities(input: { messages: readonly ChatMessage[]; live: boolean; teamTasks?: readonly TeamTaskInput[]; limit?: number }): { rows: OverviewToolActivity[]; total: number } {
	const limit = input.limit ?? 6;
	const teamRows = (input.teamTasks ?? [])
		.filter((task) => task.status === "in_progress")
		.map<OverviewToolActivity>((task) => ({
			kind: "team-task",
			id: task.id,
			toolName: task.subject || task.id,
			title: task.subject || task.id,
			detail: "in_progress",
			...(typeof task.startedAt === "number" ? { startedAt: task.startedAt } : {}),
		}));
	if (!input.live) return { rows: [], total: 0 };

	const activities = new Map<string, InternalActivity>();

	for (const message of input.messages) {
		if (message.role !== "tool") {
			if (message.role === "user" || message.role === "system") dropFinishedNotifications(activities, message.text);
			continue;
		}
		const meta = message.meta;
		if (!meta) continue;
		const toolName = getToolName(message);
		const toolKey = normalizeToolKey(toolName);
		const args = parseToolArgs(meta.args);
		const resultText = toolResultText(message);
		const metaStatus = typeof meta.status === "string" ? meta.status : "";
		const toolCallId = typeof meta.toolCallId === "string" && meta.toolCallId ? meta.toolCallId : message.id;

		if (BACKGROUND_CONTROL_KEYS.has(toolKey)) {
			const targetId = jobIdFromArgs(args);
			if (targetId) {
				if (BACKGROUND_KILL_KEYS.has(toolKey)) {
					removeByJobId(activities, targetId);
				} else if (BACKGROUND_OUTPUT_KEYS.has(toolKey) && parseTerminalStatus(resultText) === "terminal") {
					removeByJobId(activities, targetId);
				}
			}
			if (BACKGROUND_LIST_KEYS.has(toolKey)) reconcileJobList(activities, resultText);
			continue;
		}

		if (isSubagentToolCall(toolName, args)) {
			// 子代理已有独立分组，不在这里重复列工具调用；但保留它的异步派发正在跑的事实也无必要。
			continue;
		}

		const existing = activities.get(toolCallId);
		const background = isBackgroundLaunch(toolName, args, resultText);
		if (background) {
			if (metaStatus === "error") {
				activities.delete(toolCallId);
				continue;
			}
			const jobId = extractBackgroundJobId(resultText) ?? existing?.jobId;
			const title = activityTitle(toolName, args);
			activities.set(toolCallId, {
				kind: "background-command",
				id: toolCallId,
				toolName,
				title,
				detail: activityDetail(args, title),
				...(jobId ? { jobId } : {}),
				...(typeof meta.startedAt === "number" ? { startedAt: meta.startedAt } : existing?.startedAt ? { startedAt: existing.startedAt } : typeof message.timestamp === "number" ? { startedAt: message.timestamp } : {}),
			});
			continue;
		}

		if (metaStatus === "running") {
			const title = activityTitle(toolName, args);
			activities.set(toolCallId, {
				kind: "tool",
				id: toolCallId,
				toolName,
				title,
				detail: activityDetail(args, title),
				...(typeof meta.startedAt === "number" ? { startedAt: meta.startedAt } : typeof message.timestamp === "number" ? { startedAt: message.timestamp } : {}),
			});
			continue;
		}

		// 普通工具结束：只在它先前是「运行中工具」时移除；后台命令的终态由控制工具/通知处理。
		if (existing?.kind === "tool") activities.delete(toolCallId);
	}

	for (const task of teamRows) activities.set(`team:${task.id}`, task);

	const ordered = Array.from(activities.values()).sort((left, right) => {
		const rank = (kind: OverviewToolActivityKind) => (kind === "background-command" ? 0 : kind === "tool" ? 1 : 2);
		return rank(left.kind) - rank(right.kind) || (right.startedAt ?? 0) - (left.startedAt ?? 0);
	});
	return { rows: ordered.slice(0, limit), total: ordered.length };
}
