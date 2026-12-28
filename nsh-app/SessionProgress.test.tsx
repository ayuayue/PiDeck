import { expect, open, test } from "nsh/test";
import type { ToolBlock } from "./ui/api";
import { deriveSessionProgress, progressEvents } from "./ui/sessionProgress";
import { classifyTool, isFileChangeToolName } from "./ui/timelineModel";

function progress(...tools: Partial<ToolBlock>[]) {
  const blocks = tools.map((tool, index): ToolBlock => ({
    type: "tool", name: "todo", id: String(index), done: true, ...tool,
  }));
  return deriveSessionProgress(progressEvents([{ id: "a", kind: "assistant", blocks }]));
}

test("待办使用最新有效快照，失败、未完成和无效参数不抹掉清单", () => {
  expect(classifyTool("TodoWrite").category).toBe("todo");
  expect(isFileChangeToolName("TodoWrite")).toBe(false);
  const first = { name: "TodoWrite", args: JSON.stringify({ todos: [{ content: "排查", status: "in_progress" }] }) };
  expect(progress(first).todos[0].text).toBe("排查");
  const revised = { name: "update_plan", args: { plan: [{ step: "复验", status: "completed" }] } };
  const { todos } = progress(first, revised,
    { args: { action: "clear" }, isError: true },
    { args: { action: "clear" }, done: false },
    { args: { action: "clear" }, done: true },
    { name: "TodoWrite", args: "{" },
    { name: "write", args: { items: [] } },
  );
  expect(todos.length).toBe(1);
  expect(todos[0].text).toBe("复验");
  expect(todos[0].status).toBe("completed");
  expect(progress(first, { args: { action: "clear" }, result: "Cleared" }).todos.length).toBe(0);
});

test("pi 回执恢复真实待办 ID，再应用增量；截断的计划不替换完整清单", () => {
  const initial = { result: "Todo plan #2: 0 completed, 1 in progress, 1 pending (2 items)\n[in_progress] #7: 实现\n[pending] #8: 测试" };
  const { todos } = progress(initial,
    { args: { action: "update", id: 7, status: "completed" }, result: initial.result.slice(0, -16) },
    { args: { action: "delete", id: 8 }, result: "Deleted" },
    { args: { action: "add", text: "验收" }, result: "Added todo #9: 验收" },
  );
  expect(todos.length).toBe(2);
  expect(todos[0].status).toBe("completed");
  expect(todos[1].id).toBe("9");
  expect(todos[1].text).toBe("验收");
  expect(progress(initial, { result: "No todos" }).todos.length).toBe(0);
});

test("子代理区分运行、失败、无回执和后台派发，查询不新增委派", () => {
  const { agents } = progress(
    { name: "Agent", args: { subagent_type: "Explore", description: "核查" }, done: false },
    { name: "Task", isError: true },
    { name: "subagent" },
    { name: "subagent", result: "Async: worker [123]" },
    { name: "Agent", result: "agentId: a1" },
    { name: "get_subagent_result", args: { agent_id: "a1" }, result: "Status: completed" },
    { name: "acp_delegate", result: "Delegated to **worker** (runId `del_a`)." },
    { name: "acp_delegate_wait", args: { runId: "del_a" }, result: "Run has not completed" },
    { name: "agent_memory" },
  );
  expect(agents[0].text).toBe("Explore · 核查");
  expect(agents.map((agent) => agent.status).join(",")).toBe("running,failed,unknown,dispatched,completed,dispatched");
});

test("后台通知只更新对应的委派，终态不被重复通知改写", () => {
  const { agents } = deriveSessionProgress(progressEvents([
    { id: "a", kind: "assistant", blocks: [
      { type: "tool", id: "d", name: "acp_delegate", done: true, result: "Delegated to **worker** (runId `del_1`)." },
    ] },
    { id: "b", kind: "user", text: "[acp_delegate completed] **worker** (runId `del_2`, exit 0)" },
    { id: "c", kind: "user", text: "[acp_delegate FAILED ⚠️] **worker** (runId `del_1`, exit 1)" },
    { id: "d", kind: "notice", text: "[acp_delegate completed] **worker** (runId `del_1`, exit 0)" },
  ]));
  expect(agents.length).toBe(1);
  expect(agents[0].status).toBe("failed");
});

test("会话进度默认折叠，展开查看明细，切换会话不串状态", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1040, height: 640, platform: "windows", colorScheme: "light",
  });
  await app.waitUntil(() => app.shows("label:打开会话 重构 PiDeck"));
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:展开会话进度"));
  expect(app.texts()).toContain("待办 1/3");
  expect(app.texts()).toContain("子代理 1/1");
  expect(app.texts()).toContain("进行中 · 接入文件抽屉");
  await app.press("label:展开会话进度");
  await app.waitUntil(() => app.texts().includes("Explore · 核对文件树交互"));
  expect(app.texts()).toContain("验证命令面板快捷键");
  await app.press("label:会话 修复登录");
  await app.waitUntil(() => !app.shows("label:收起会话进度"));
  expect(app.shows("label:展开会话进度")).toBe(false);
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:展开会话进度"));
  expect(app.texts()).not.toContain("Explore · 核对文件树交互");
});
