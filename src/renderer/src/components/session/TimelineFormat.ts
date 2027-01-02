import { parseToolArgs } from "../../../../shared/toolArgs.ts";
import type { ChatMessage } from "../../../../shared/types";
// 文件修改/工具名解析已迁往 shared/fileChanges（main 的 AgentManager 与渲染层共用同一份聚合口径）；
// 此处 import 供本文件保留函数使用，并 re-export 保持既有 import 路径兼容。
import { collectSessionFileChanges, getToolDiffTarget, getToolFilePath, getToolName, stripAnsi } from "../../../../shared/fileChanges.ts";
export { getToolDiffTarget, getToolName, stripAnsi };
import type { AgentRunItem } from "../app/AppUtils";

/* stripThinkingTags 与 AppUtils 同逻辑的内联副本（此文件被 node 单测直接加载，改动需同步） */
export function stripThinkingTags(text: string): string {
	return text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "").trim();
}

/** ACP settles a pending tool as an error on interruption. A tool that
 * already failed keeps its own result and has no interruption marker. */
export function toolFailure(message: ChatMessage): "aborted" | "error" | undefined {
	if (message.meta?.turnStopReason === "aborted") return "aborted";
	if (getToolStatus(message) === "error" || message.meta?.isError === true) return "error";
	return undefined;
}

export function getToolStatus(message: ChatMessage): "running" | "done" | "error" {
	const status = String(message.meta?.status ?? "");
	if (status === "running") return "running";
	if (status === "error" || message.role === "error") return "error";
	return "done";
}

/**
 * 工具运行中秒表的起点：优先取 meta.startedAt，异常/缺失回退消息 timestamp。
 *
 * 主进程契约（AgentManager.upsertToolMessage）：tool_execution_start 时写入
 * meta.startedAt 后不再变化，它是工具耗时的唯一稳定基准（结束时 durationMs
 * 也由它推导）；而 message.timestamp 会在每次 tool_execution_update / end 时
 * 被刷新（existing.timestamp = Date.now()）。若用消息时间戳做起点，长命令
 * （如 npm test 流式输出）期间秒表会被反复重置——显示老是几毫秒/零点几秒，
 * 工具结束才突然跳到总时长。DSH 投影等无 startedAt 的消息回退 timestamp
 * （其 timestamp 本身随事件固定，不会中途刷新）。
 */
export function getToolLiveStartTimestamp(message: ChatMessage): number {
	const startedAt = message.meta?.startedAt;
	return typeof startedAt === "number" && startedAt > 0 ? startedAt : message.timestamp;
}

/** 从工具参数中提取文件路径（write/edit/create/patch 等文件工具） */
export function getToolArgFilePath(args: Record<string, unknown> | undefined): string | undefined {
	return getToolFilePath(args);
}

/**
 * 一轮 agent-run 内文件修改行的展示结构：
 * 与 beUI FileDiffLine 结构兼容（oldLine/newLine 可选，缺省即可直接传入 FileDiff）。
 */
export type TurnFileDiffLine = {
	id: string;
	type: "added" | "removed" | "context";
	content: string;
};

/**
 * 收集一轮 agent-run 内修改的文件：展开 run.items 的全部消息后复用
 * collectSessionFileChanges。run 完成后其内容不再变化，因此每轮底部展示天然固定，
 * 不会被后续消息清掉。
 *
 * 额外合并 `hiddenFileMessages`：DSH PTC 模式下文件修改是 run_code 内部的子调用、
 * 旧版 ACP 档案中多文件补丁的其余文件，被投影成隐藏消息（meta.ptcNested）不进入 items，
 * 但它们是这类会话「改了哪些文件」的唯一数据源——漏了它们 PTC 会话的轮末清单恒为空。
 */
export function collectRunFileChanges(run: AgentRunItem): Array<{ path: string; count: number; originalContent: string; content: string }> {
	const msgs: ChatMessage[] = [];
	for (const item of run.items) {
		if (item.kind === "message") {
			msgs.push(item.message);
		} else if (item.kind === "tool-group" || item.kind === "thinking-group") {
			msgs.push(...item.messages);
		}
	}
	if (run.hiddenFileMessages) msgs.push(...run.hiddenFileMessages);
	return collectSessionFileChanges(msgs);
}

/**
 * 文件修改条目 → beUI FileDiff 行序列：
 * edit/patch 展示变动区域（removed 旧行 + added 新行）；
 * write/create 无旧内容，整文件视为新增（全 added）。
 */
export function fileChangeToDiffLines(entry: { originalContent: string; content: string }): TurnFileDiffLine[] {
	const hasOld = entry.originalContent.length > 0;
	const lines: TurnFileDiffLine[] = [];
	entry.originalContent.split("\n").forEach((content, index) => {
		if (hasOld) lines.push({ id: `removed-${index}`, type: "removed", content });
	});
	entry.content.split("\n").forEach((content, index) => {
		lines.push({ id: `added-${index}`, type: "added", content });
	});
	return lines;
}

/**
 * 单文件修改的增/删行数（轮末 chip 上的 +N / −N）。
 *
 * 口径（与 getToolDiffTarget 的 changedLines 解耦，因为后者是「最大行数」估算，
 * 适合抽屉里的「约 N 行」，不能拆成加/减）：
 * - write/create（originalContent 为空）：整文件视为新增，增 = 内容行数，减 = 0；
 * - edit/patch：originalContent 是变动区域的旧文本、content 是新文本，
 *   两者行数分别就是 −N / +N。
 * 末尾换行会多算一个空行：需要跨行数比较，多算 1 比少算 1 更符合读感。
 */
export function fileChangeDelta(entry: { originalContent: string; content: string }): { added: number; removed: number } {
	const countLines = (value: string) => (value.length === 0 ? 0 : value.split(/\r\n|\r|\n/).length);
	return {
		added: countLines(entry.content),
		removed: countLines(entry.originalContent),
	};
}

/** 从工具消息 meta 中提取副标题（文件路径或命令），不做去重（见 getToolSubtitle）。 */
function pickToolSubtitle(message: ChatMessage): string {
	const meta = message.meta;
	if (!meta) return "";
	// 优先从 args 取参数（pi 工具事件的标准结构）
	const args = parseToolArgs(meta.args);
	if (args) {
		for (const key of [
			// 文件操作类
			"filePath",
			"file_path",
			"path",
			"file",
			// bash/shell 命令
			"command",
			// 搜索/查询类（grep、web_search 等）
			"pattern",
			"query",
			"queries",
			// 网络获取类（fetch_content 等）
			"url",
			"urls",
			// 待办事项类（todo 等）
			"action",
			"text",
		]) {
			const v = args[key];
			if (typeof v === "string" && v) return v;
			// queries 和 urls 是数组，取第一条
			if (Array.isArray(v) && v.length > 0 && typeof v[0] === "string") return v[0];
		}
	}
	// 兼容历史平铺写法
	const path = meta.path;
	if (typeof path === "string" && path) return path;
	const command = meta.command;
	if (typeof command === "string" && command) return command;
	const file = meta.file;
	if (typeof file === "string" && file) return file;
	// 兜底：取 args 中第一个非空字符串值
	if (args && typeof args === "object") {
		for (const val of Object.values(args as Record<string, unknown>)) {
			if (typeof val === "string" && val) return val;
		}
	}
	return "";
}

/** trigger 行的副标题：工具作用对象（文件路径或命令）。
 *  pi 的工具参数可能是对象，也可能已被主进程截断/序列化为 JSON 字符串；两种格式都要兼容，否则 bash 命令摘要会丢失。
 *  副标题不得与主标签重复：ACP 的 meta.toolName 是 agent 给的人类标题（`` `ls -la` ``、`Read <路径>`），
 *  标题里已经带着同一个参数，再当副标题回填就会把命令在同一行印两遍（2026-10 用户反馈）。 */
export function getToolSubtitle(message: ChatMessage): string {
	const value = pickToolSubtitle(message);
	if (!value) return value;
	const title = getToolName(message);
	return title.includes(value) ? "" : value;
}

export function getToolDetailText(message: ChatMessage): string {
	if (typeof message.meta?.detailText === "string") {
		return stripAnsi(message.meta.detailText);
	}
	return stripAnsi(JSON.stringify(message.meta ?? {}, null, 2));
}

export function getToolExitCode(message: ChatMessage): number | undefined {
	const result = message.meta?.result;
	if (!result || typeof result !== "object") return undefined;
	const value = (result as { exitCode?: unknown }).exitCode;
	if (typeof value === "number") return value;
	if (typeof value === "string" && value.trim()) {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

/**
 * 时长格式化（时间线实时秒表 / 工具卡片 / 思考卡片 / 统计口径共用）。
 *
 * 档位：<1s 毫秒、<1m 秒（带十分位）、≥1m 分秒、≥1h 小时档。
 * 各档位值为 0 时省略，既有写法保持不变（「2m」「1m4s」）。
 * 必须有小时档：挂机跑长任务时只到分钟档会显示成「3120m」这种读不出来的数字。
 */
export function formatDuration(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}.${Math.floor((ms % 1000) / 100)}s`;
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	// 实时秒表保留秒档：长任务里秒在跳才说明「还在跑」，否则看着像卡死。
	let text = "";
	if (hours > 0) text += `${hours}h`;
	if (minutes > 0) text += `${minutes}m`;
	if (seconds > 0) text += `${seconds}s`;
	return text;
}

const messageTime = new Intl.DateTimeFormat(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
export function formatTime(timestamp: number) {
	const date = new Date(timestamp);
	return Number.isNaN(date.getTime()) ? date.toString() : messageTime.format(date);
}

/**
 * 上下文占用百分比展示（adaptive precision）：≥10 取整、≥1 一位小数、<1 保留两位小数。
 * 1M 上下文窗口下几百 token 的占用（≈0.04%）若按整数四舍五入会显示成「0%」，
 * 与「~408 / 1M」并列时看起来像算错了——低占用必须保留有效数字。
 */
export function formatPercent(value: number): string {
	if (value >= 10) return String(Math.round(value));
	if (value >= 1) return String(Math.round(value * 10) / 10);
	return String(Math.round(value * 100) / 100);
}
