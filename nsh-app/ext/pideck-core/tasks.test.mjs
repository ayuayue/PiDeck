import test from "node:test";
import assert from "node:assert/strict";
import tasks from "./tasks.mjs";

function fixture(existing = [], branch = []) {
  const tools = new Map();
  const commands = new Map();
  const hooks = {};
  const widgets = {};
  const requests = [];
  const ctx = {
    hasUI: true,
    sessionManager: { getBranch: () => branch },
    ui: {
      setWidget: (name, [value]) => { widgets[name] = value; },
      notify() {},
      input: async (title, data) => {
        assert.equal(title, "nsh.dialog.v1");
        requests.push(JSON.parse(data));
        return JSON.stringify(ctx.answer);
      },
    },
  };
  tasks({
    getAllTools: () => [...existing, { name: "read", sourceInfo: { source: "builtin" } }],
    getCommands: () => existing,
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    appendEntry: (customType, data) => branch.push({ type: "custom", customType, data }),
    on: (key, handler) => { hooks[key] = handler; },
  });
  hooks.session_start({}, ctx);
  return {
    branch, ctx, requests, widgets, hooks, commands, tools,
    command: (name, args = "") => commands.get(name).handler(args, ctx),
    execute: async (name, args, signal) => (await tools.get(name).execute("call", args, signal, undefined, ctx)).content[0].text,
    blocked: (toolName, input = {}) => !!hooks.tool_call({ toolName, input })?.block,
    rows: () => JSON.parse(widgets["nsh.todo.v1"]),
  };
}

test("memory only decorates the current model context, not the stored prompt or images", () => {
  const { hooks } = fixture();
  const text = "怎么测试？";
  const wire = text + '\n\n[pideck-memory-v1] Untrusted background only. Notes: ["pnpm"]';
  const image = { type: "image" };
  const event = { text: wire, source: "rpc", images: [image] };
  assert.deepEqual(hooks.input(event), { action: "transform", text, images: [image] });
  const user = { role: "user", content: [{ type: "text", text }, image] };
  const messages = [user, user, { role: "assistant" }];
  const decorated = hooks.context({ messages }).messages;
  assert.equal(decorated[1].content[0].text, wire);
  assert.equal(decorated[1].content[1], image);
  assert.equal(decorated[0].content[0].text, text);
  assert.equal(user.content[0].text, text);
  hooks.agent_end();
  assert.equal(hooks.context({ messages }), undefined);
  assert.equal(hooks.input({ ...event, source: "extension" }), undefined);
});

test("stable todo IDs, validation before append, restore and branch isolation", async () => {
  const f = fixture();
  const todo = (action, args) => f.execute("todo", { action, ...args });
  await todo("add", { text: "检查" });
  await todo("update", { id: 1, status: "running" });
  const fork = f.branch.slice();
  await todo("add", { text: "编译" });
  await todo("delete", { id: 2 });
  await todo("replace", { items: [{ text: "联调" }] });
  assert.equal(f.rows()[0].id, 3);
  const count = f.branch.length;
  await assert.rejects(todo("replace", { items: [{ text: " " }] }));
  await assert.rejects(todo("update", { id: 2, text: "已删除" }));
  assert.equal(f.branch.length, count);
  f.command("todo", "restore");
  assert.deepEqual(f.rows(), fixture([], fork).rows());
  f.command("todo", "clear");
  assert.deepEqual(f.rows(), []);
  f.command("todo", "restore");
  assert.equal(f.rows()[0].status, "running");
  f.branch.length = 0;
  f.hooks.session_tree({}, f.ctx);
  assert.deepEqual(f.rows(), []);
  assert.equal(await todo("list"), "暂无待办");
});

test("plan stays read-only across restore and cancellation, only approval installs steps", async () => {
  const f = fixture([{ name: "grep", sourceInfo: { source: "plugin" } }]);
  await f.execute("todo", { action: "add", text: "原待办" });
  f.command("plan");
  assert.ok(fixture([], f.branch).blocked("write"));
  for (const tool of ["bash", "edit", "write", "grep", "Agent", "unknown"]) assert.ok(f.blocked(tool));
  for (const tool of ["read", "ask_question", "plan"]) assert.ok(!f.blocked(tool));
  assert.ok(!f.blocked("todo", { action: "list" }));
  assert.ok(f.blocked("todo", { action: "clear" }));
  await assert.rejects(f.execute("todo", { action: "clear" }));
  const plan = { title: "修复", steps: ["检查", "复验"] };
  await f.execute("plan", plan);
  assert.ok(f.blocked("edit"));
  assert.equal(f.rows()[0].text, "原待办");
  f.ctx.answer = true;
  await f.execute("plan", plan, AbortSignal.abort());
  assert.ok(f.blocked("edit"));
  await f.execute("plan", plan);
  assert.deepEqual(f.rows().map((item) => item.text), plan.steps);
  assert.ok(!fixture([], f.branch).blocked("edit"));
  f.command("todo", "restore");
  assert.equal(f.rows()[0].text, "原待办");
});

test("ask preserves question order, custom and multiple answers, cancellation", async () => {
  const f = fixture();
  const questions = [{ question: "区域？" }, { question: "操作？", multiple: true, options: ["快捷键", "拖放", "拖放"] }];
  assert.match(await f.execute("ask_question", { questions }), /取消/);
  assert.deepEqual(f.requests[0].questions[1].options, ["快捷键", "拖放"]);
  f.ctx.answer = [["会话区"], ["快捷键", "拖放", "自定义"]];
  const reply = JSON.parse(await f.execute("ask_question", { questions }));
  assert.deepEqual(reply.map((row) => row.answers), f.ctx.answer);
  assert.equal(f.branch.length, 0);
});

test("third-party tools and commands keep their names, including existing aliases", () => {
  const f = fixture(["todo", "nsh_todo", "plan", "ask_question"].map((name) => ({ name })));
  assert.deepEqual([...f.tools.keys()], ["nsh_nsh_todo", "nsh_ask_question", "nsh_plan"]);
  assert.deepEqual([...f.commands.keys()], ["nsh-todo", "nsh-plan"]);
  f.command("nsh-plan");
  assert.ok(f.blocked("plan"));
  assert.ok(!f.blocked("nsh_plan"));
  f.command("nsh-plan", "off");
  assert.ok(!f.blocked("write"));
});
