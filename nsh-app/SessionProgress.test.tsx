import { expect, open, test } from "nsh/test";
import type { ToolBlock } from "./ui/api";
import { deriveSessionProgress, progressEvents } from "./ui/sessionProgress";
import { classifyTool, extractToolFileChanges, isFileChangeToolName } from "./ui/timelineModel";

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

test("CodeBuddy 任务按任务 ID 更新，查询和失败调用不会产生子代理或文件", () => {
  for (const name of ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]) {
    expect(classifyTool(name).category).toBe("todo");
    expect(isFileChangeToolName(name)).toBe(false);
  }
  const created = { name: "TaskCreate", args: { subject: "核对" }, result: JSON.stringify({ output: "Task #17 created successfully: 核对" }) };
  const update = { name: "TaskUpdate", args: { taskId: "17", status: "in_progress" } };
  const list = progress(created, update, { name: "TaskGet", args: { taskId: "17" } },
    { name: "TaskList", args: { todos: [] }, isError: true });
  expect(list.agents).toEqual([]);
  expect(list.todos).toEqual([{ id: "17", text: "核对", status: "running" }]);
  expect(progress(created, { name: "TaskUpdate", args: { taskId: "17", status: "deleted" } }).todos).toEqual([]);
  const snapshot = { name: "TaskList", args: { todos: [{ id: "8", content: "复验", status: "completed" }] } };
  expect(progress(created, snapshot).todos).toEqual([{ id: "8", text: "复验", status: "completed" }]);
  const legacy = { name: "TodoWrite", args: { newTodos: JSON.stringify(snapshot.args.todos) } };
  expect(progress(legacy).todos).toEqual(progress(snapshot).todos);
});

test("ACP 组合 diff 分别投影到对应文件", () => {
  const edits = [
    { type: "diff", path: "src/a.ts", oldText: "old", newText: "new" },
    { type: "diff", path: "src/b.ts", oldText: null, newText: "added" },
  ];
  const files = extractToolFileChanges({ type: "tool", id: "edit", name: "edit", done: true, args: { edits } });
  expect(files.map(file => [file.path, file.kind, file.hunks[0].content])).toEqual([
    ["src/a.ts", "edit", "new"], ["src/b.ts", "write", "added"],
  ]);
});

test("ACP 工具更新在会话内显示任务、子代理和成功修改的文件", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:新建会话");
  await app.press("label:新建会话");
  await app.type("id:composer-input", "预览 ACP 工具");
  await app.keyboard.press("enter");
  await app.waitFor("label:展开会话进度");
  expect(app.texts()).toContain("待办 1/2");
  expect(app.texts()).toContain("子代理 1/1");
  expect(app.texts()).toContain("本轮修改 · 1 个文件");
  await app.press("label:展开会话进度");
  await app.waitFor("Explore · 定位应用入口");
  expect(app.texts()).toContain("复验构建");
  await app.press("label:收起会话进度");
  await app.press("label:查看修改的文件 main.ts");
  await app.waitFor("id:turn-file-diff");
  expect(app.texts()).toContain("start(config)");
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

test("/todo clear 就地更新计划，保留子代理，下一条消息可正常发送", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const input = "text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）";
  await app.waitUntil(() => app.shows("label:打开会话 重构 PiDeck"));
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.texts().includes("待办 1/3"));
  await app.type(input, "/todo clear");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("已清空当前待办计划。"));
  expect(app.texts()).not.toContain("/todo clear");
  expect(app.texts().some((s) => s.startsWith("待办 "))).toBe(false);
  expect(app.texts()).toContain("子代理 1/1");
  await app.type(input, "继续验证");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((s) => s.includes("已收到：继续验证")));
});

test("Ask 横排编号切题，保留单选、多选和自定义答案，全部答完才能提交", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitUntil(() => app.shows("label:打开会话 重构 PiDeck"));
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:展开会话进度"));
  await app.type("text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）", "预览提问");
  await app.keyboard.press("enter");
  const first = "label:问题 1：优先调整哪个区域？";
  const second = "label:问题 2：需要保留哪些操作？";
  await app.waitUntil(() => app.shows(second));
  expect(app.layout(second)!.y).toBe(app.layout(first)!.y);
  expect(app.layout(second)!.x).toBeGreaterThan(app.layout(first)!.x);
  expect(app.shows("label:回答问题 1")).toBe(true);
  expect(app.shows("label:回答问题 2")).toBe(false);
  expect(app.texts()).toContain("已答 0/2");
  await app.press("label:侧边栏");
  await app.press("label:会话区");
  expect(app.texts()).toContain("已答 1/2");
  await app.press("label:提交回答");
  expect(app.shows("label:提交回答")).toBe(true);
  await app.press(second);
  expect(app.shows("label:回答问题 1")).toBe(false);
  await app.press("label:快捷键");
  await app.press("label:右键菜单");
  await app.type("label:回答问题 2", "拖放");
  await app.press(first);
  expect(app.texts()).toContain("已答 2/2");
  await app.press("label:会话区");
  expect(app.texts()).toContain("已答 1/2");
  await app.press("label:会话区");
  await app.press(second);
  await app.press("label:切换主题");
  await app.waitUntil(() => app.shows("label:回答问题 2"));
  expect(app.texts()).toContain("已答 2/2");
  await app.press("label:提交回答");
  await app.waitUntil(() => app.texts().includes("会话区、快捷键、右键菜单、拖放"));
  expect(app.shows("label:提交回答")).toBe(false);
}, 75000);

test("Plan 暂不执行保留原待办，批准后切回执行并展示新待办", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  const input = "text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）";
  await app.waitUntil(() => app.shows("label:打开会话 重构 PiDeck"));
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:展开会话进度"));
  await app.type(input, "/plan on");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((s) => s.includes("只读规划中")));
  await app.type(input, "预览计划");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("label:暂不执行"));
  await app.press("label:暂不执行");
  await app.waitUntil(() => app.texts().includes("已取消确认"));
  expect(app.texts()).toContain("待办 1/3");
  await app.type(input, "预览计划");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("label:批准并执行"));
  await app.press("label:批准并执行");
  await app.waitUntil(() => app.texts().includes("待办 0/3"));
  expect(app.texts().some((s) => s.includes("只读规划中"))).toBe(false);
  await app.press("label:展开会话进度");
  expect(app.texts()).toContain("核对现有导航入口");
}, 60000);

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
