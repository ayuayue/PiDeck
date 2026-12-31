import type { ToolBlock } from "./api";
import { AGENT_TOOL, parseArgsObject, pickNonEmptyString, TODO_TOOL } from "./timelineModel";
import type { UiMessage } from "./workbench";

export type ProgressStatus = "pending" | "running" | "completed" | "failed" | "dispatched" | "unknown" | "cancelled";
export interface ProgressItem {
  id: string;
  text: string;
  status: ProgressStatus;
}

function todoStatus(value: unknown): ProgressStatus {
  if (value === "completed" || value === "done") return "completed";
  if (value === "in_progress" || value === "running") return "running";
  return "pending";
}

function updateTodos(previous: ProgressItem[], tool: ToolBlock): ProgressItem[] {
  if (tool.isError || !tool.done) return previous;
  const args = parseArgsObject(tool.args) ?? {};
  const result = tool.result?.trim() ?? "";
  // 历史中没有匹配到结果的 pi 调用也会标记为 done，不能据此清空或改写计划。
  if (tool.name.toLowerCase() === "todo" && args.action && !result) return previous;
  if (args.action === "clear" || result === "No todos") return [];

  // pi 的变更回执附有完整计划，优先使用其中的真实 ID。
  const plan = result.match(/(?:^|\n)Todo plan #\d+:[^\n]*\((\d+) items\)\r?\n([\s\S]*)/);
  if (plan) {
    const rows: ProgressItem[] = [];
    for (const line of plan[2].split("\n")) {
      const match = line.match(/^\[(pending|in_progress|completed)\] #(\d+): (.+)/);
      if (match) rows.push({ id: match[2], text: match[3].trim(), status: todoStatus(match[1]) });
    }
    if (rows.length === Number(plan[1])) return rows;
  }

  let items = args.todos ?? args.newTodos ?? args.items ?? args.plan;
  if (typeof items === "string" && items.trim().startsWith("[")) {
    try { items = JSON.parse(items); } catch { return previous; }
  }
  if (Array.isArray(items)) {
    const rows: ProgressItem[] = [];
    for (const item of items) {
      const data = parseArgsObject(item);
      const text = data && pickNonEmptyString(data, ["text", "content", "step", "title", "subject"]);
      if (!data || !text) return previous;
      rows.push({ id: String(data.id ?? rows.length + 1), text, status: todoStatus(data.status) });
    }
    return rows;
  }
  // 旧 ACP 归档只有调用参数和文本回执。TaskCreate 的调用 ID 与任务 ID 不同。
  const name = tool.name.toLowerCase();
  if (name === "taskcreate" || name === "taskupdate" || name === "taskget") {
    const output = result.startsWith("{") ? parseArgsObject(result)?.output : result;
    const createdId = typeof output === "string" ? output.match(/^Task #(\S+) created successfully:/i)?.[1] : undefined;
    const id = String(args.taskId ?? args.id ?? createdId ?? "");
    if (args.status === "deleted" && id) return previous.filter(item => item.id !== id);
    const prior = previous.find(item => item.id === id);
    const text = pickNonEmptyString(args, ["subject"]) ?? prior?.text;
    if (!text) return previous;
    const status = args.status ? todoStatus(args.status) : prior?.status ?? "pending";
    const row = { id: id || tool.id, text, status };
    return prior ? previous.map(item => item === prior ? row : item) : [...previous, row];
  }
  const id = String(args.id ?? "");
  const text = pickNonEmptyString(args, ["text"]);
  if (args.action === "add" && text) {
    const addedId = result.match(/^Added todo #(\d+)/)?.[1] ?? tool.id;
    return [...previous, { id: addedId, text, status: todoStatus(args.status) }];
  }
  if (args.action === "delete") return previous.filter((item) => item.id !== id);
  if (args.action === "update") {
    return previous.map((item) => item.id !== id ? item : {
      id, text: text ?? item.text, status: args.status ? todoStatus(args.status) : item.status,
    });
  }
  return previous;
}

function agentStatus(tool: ToolBlock, args: Record<string, unknown>): ProgressStatus {
  if (tool.isError) return "failed";
  if (tool.done === false) return "running";
  if (!tool.result?.trim()) return "unknown";
  // 后台派发工具结束不代表子代理执行成功。
  const name = tool.name.toLowerCase();
  if (args.async === true || args.run_in_background === true || name === "spawn_agent" ||
      (name === "agent" && args.run_in_background !== false) ||
      (name === "acp_delegate" && args.async !== false) || /^Async: /m.test(tool.result)) return "dispatched";
  return "completed";
}

const RUN_QUERY = /^(?:acp_delegate_wait|acp_delegate_cancel|get_subagent_result)$/i;
const DELEGATE_NOTICE = /^\[acp_delegate (completed|failed)[^\]]*\][^\n]*\(runId `([^`]+)`/i;

// 正文流式追加不改变工具块引用，先筛选再重放，避免每个 token 都重新解析历史计划。
export function progressEvents(messages: readonly UiMessage[]) {
  const events: (ToolBlock | string)[] = [];
  for (const message of messages) {
    if (message.kind !== "assistant") {
      if (message.text && DELEGATE_NOTICE.test(message.text)) events.push(message.text);
      continue;
    }
    for (const block of message.blocks ?? []) {
      if (block.type === "tool" && (TODO_TOOL.test(block.name) || AGENT_TOOL.test(block.name) || RUN_QUERY.test(block.name))) {
        events.push(block);
      }
    }
  }
  return events;
}

export function deriveSessionProgress(events: readonly (ToolBlock | string)[], snapshot?: ProgressItem[] | null) {
  let todos: ProgressItem[] = snapshot ?? [];
  const agents: ProgressItem[] = [];
  const runs = new Map<string, ProgressItem>();
  for (const tool of events) {
    if (typeof tool === "string") {
      const match = tool.match(DELEGATE_NOTICE);
      if (!match) continue;
      const run = runs.get(match[2]);
      if (run?.status === "dispatched") run.status = match[1].toLowerCase() === "completed" ? "completed" : "failed";
      continue;
    }
    if (TODO_TOOL.test(tool.name)) {
      if (snapshot == null) todos = updateTodos(todos, tool);
      continue;
    }
    const args = parseArgsObject(tool.args) ?? {};
    if (RUN_QUERY.test(tool.name)) {
      const run = runs.get(String(args.runId ?? args.agent_id ?? ""));
      if (run?.status !== "dispatched" || !tool.done || tool.isError || !tool.result) continue;
      const header = tool.result.split("\n", 1)[0];
      const status = header.match(/^(?:\[acp_delegate\s+|status:\s*)?(completed|failed)\b/i)?.[1]?.toLowerCase();
      if (tool.name.toLowerCase() === "acp_delegate_cancel") run.status = "cancelled";
      else if (status === "failed" || status === "completed") run.status = status;
      continue;
    }
    const role = pickNonEmptyString(args, ["name", "subagent_type", "agent", "agent_type"]);
    const task = pickNonEmptyString(args, ["description", "task", "prompt", "message"]);
    const text = role && task ? `${role} · ${task}` : role ?? task ?? tool.summary ?? tool.name;
    const agent = { id: tool.id, text, status: agentStatus(tool, args) };
    agents.push(agent);
    const runId = tool.result?.match(/(?:runId|agent[ _]?id)[:\s]+[`"]?([\w-]+)/i)?.[1];
    if (runId) runs.set(runId, agent);
  }
  return { todos, agents };
}
