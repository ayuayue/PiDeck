// Bundled by pideck-core. Only pi's extension API touches the live session.
const TODO = "nsh.todo.v1";
const PLAN = "nsh.plan.v1";
const DIALOG = "nsh.dialog.v1";
const statuses = ["pending", "running", "completed"];
const string = { type: "string", minLength: 1, maxLength: 500 };
const status = { type: "string", enum: statuses };
const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const list = (items, maxItems) => ({ type: "array", items, minItems: 1, maxItems });
const result = (text) => ({ content: [{ type: "text", text }], details: {} });

function clean(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 500) throw new Error("请输入 1–500 字的非空文本");
  return text.trim();
}

function parseTodos(value) {
  if (!Array.isArray(value) || value.length > 64) throw new Error("待办最多 64 项");
  const ids = new Set();
  return value.map(({ id, text, status }) => {
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id) || !statuses.includes(status)) throw new Error("待办编号或状态无效");
    ids.add(id);
    return { id, text: clean(text), status };
  });
}

function decode(data) {
  const items = parseTodos(data.items);
  const previous = parseTodos(data.previous);
  const next = data.next;
  if (!Number.isSafeInteger(next) || next <= Math.max(0, ...items.concat(previous).map((row) => row.id))) throw new Error("待办序号无效");
  return { items, previous, next };
}

function change(state, args) {
  let { items, previous, next } = state;
  const create = ({ text, status = "pending" }) => ({ id: next++, text, status });
  switch (args.action) {
    case "replace":
      if (!args.items?.length) throw new Error("请提供待办列表，清空请使用 clear");
      if (items.length) previous = items;
      items = args.items.map(create);
      break;
    case "add": items = [...items, create(args)]; break;
    case "update":
    case "delete": {
      const row = items.find((item) => item.id === args.id);
      if (!row) throw new Error("未找到对应编号，请先 list");
      if (args.action === "delete") items = items.filter((item) => item !== row);
      else {
        if (args.text === undefined && args.status === undefined) throw new Error("请指定文本或状态");
        items = items.map((item) => item === row ? { ...row, text: args.text ?? row.text, status: args.status ?? row.status } : item);
      }
      break;
    }
    case "restore":
      if (!previous.length) throw new Error("没有可恢复的待办");
      [items, previous] = [previous, items];
      break;
    case "clear":
      if (items.length) previous = items;
      items = [];
      break;
    default: throw new Error("未知待办操作");
  }
  return decode({ items, previous, next });
}

function freeName(name, registered, prefix) {
  const used = new Set(registered.map((entry) => entry.name.split(":")[0]));
  while (used.has(name)) name = prefix + name;
  return name;
}

export default function tasks(pi) {
  let todos, planning, names;
  function restore(_, ctx) {
    const branch = ctx.sessionManager.getBranch();
    const last = (key) => branch.findLast((entry) => entry.type === "custom" && entry.customType === key);
    planning = last(PLAN)?.data?.enabled === true;
    const saved = last(TODO);
    const hadTodos = !!todos;
    todos = undefined;
    if (saved) {
      try { todos = decode(saved.data); }
      catch { ctx.ui.notify("当前分支待办损坏，未加载", "warning"); }
    }
    // Leaving a branch with tasks also invalidates its live widget.
    if (todos || hadTodos) ctx.ui.setWidget(TODO, [JSON.stringify(todos?.items ?? [])]);
    ctx.ui.setWidget(PLAN, [planning ? "on" : "off"]);
  }
  function setPlanning(ctx, enabled) {
    if (planning === enabled) return;
    pi.appendEntry(PLAN, { enabled });
    planning = enabled;
    ctx.ui.setWidget(PLAN, [enabled ? "on" : "off"]);
  }
  function update(ctx, args) {
    if (args.action !== "list") {
      const next = change(todos ?? { items: [], previous: [], next: 1 }, args);
      pi.appendEntry(TODO, next);
      todos = next;
      ctx.ui.setWidget(TODO, [JSON.stringify(next.items)]);
    }
    return todos?.items.map((row) => `#${row.id} [${row.status}] ${row.text}`).join("\n") || "暂无待办";
  }
  async function dialog(ctx, call, signal, data) {
    if (!ctx.hasUI) throw new Error("当前环境不支持交互");
    const raw = await ctx.ui.input(DIALOG, JSON.stringify({ call, ...data }), { signal });
    return signal?.aborted || !raw ? null : JSON.parse(raw);
  }
  function register() {
    // Resolve after all extensions have loaded, before the first model turn.
    const tools = pi.getAllTools();
    const commands = pi.getCommands();
    names = {
      todo: freeName("todo", tools, "nsh_"), ask: freeName("ask_question", tools, "nsh_"),
      plan: freeName("plan", tools, "nsh_"), planCommand: freeName("plan", commands, "nsh-"),
    };
    pi.registerCommand(freeName("todo", commands, "nsh-"), {
      description: "查看待办 · clear 清空 · restore 恢复",
      handler(args, ctx) {
        const action = args.trim() || "list";
        if (!["list", "restore", "clear"].includes(action)) return ctx.ui.notify("支持 list、clear、restore", "warning");
        try { ctx.ui.notify(update(ctx, { action }), "info"); }
        catch (error) { ctx.ui.notify(error.message, "warning"); }
      },
    });
    pi.registerCommand(names.planCommand, {
      description: "进入只读规划模式 · off 退出",
      handler(args, ctx) {
        if (!["", "on", "off"].includes(args.trim())) return ctx.ui.notify(`请先发送 /${names.planCommand}，再描述任务`, "warning");
        setPlanning(ctx, args.trim() !== "off");
        ctx.ui.notify(planning ? "已进入只读规划模式，请描述任务。" : "已退出规划模式。", "info");
      },
    });
    pi.registerTool({
      name: names.todo, label: "待办", description: "Track session tasks. Use replace with items, add with text, update/delete by numeric id, list, clear or restore. Mark running and completed as you work.",
      parameters: object({ action: { type: "string", enum: ["list", "add", "update", "delete", "replace", "clear", "restore"] },
        id: { type: "integer", minimum: 1 }, text: string, status, items: list(object({ text: string, status }, ["text"]), 64) }, ["action"]),
      async execute(_, args, signal, _progress, ctx) {
        signal?.throwIfAborted();
        if (planning && args.action !== "list") throw new Error("请先提交计划并等待确认");
        return result(update(ctx, args));
      },
    });
    pi.registerTool({
      name: names.ask, executionMode: "sequential", label: "提问", description: "Ask the user clarifying questions. Omit options for free text. Set multiple for multiple selections. Custom answers are always allowed.",
      parameters: object({ questions: list(object({ question: string, options: list(string, 8), multiple: { type: "boolean" } }, ["question"]), 6) }),
      async execute(call, args, signal, _progress, ctx) {
        const questions = args.questions.map(({ question, options = [], multiple }) => ({
          question: clean(question), options: [...new Set(options.map(clean))], multiple: multiple === true,
        }));
        const answers = await dialog(ctx, call, signal, { kind: "ask", questions });
        if (!answers) return result("用户取消了回答，请停止并等待用户指示，不要自行猜测。");
        return result(JSON.stringify(questions.map(({ question }, i) => ({ question, answers: answers[i] }))));
      },
    });
    pi.registerTool({
      name: names.plan, executionMode: "sequential", label: "提交计划", description: "Present a plan for explicit user approval before making changes. Approval replaces the session todo list with these steps. Cancellation keeps read-only mode.",
      parameters: object({ title: string, steps: list(string, 32) }),
      async execute(call, args, signal, _progress, ctx) {
        const steps = args.steps.map(clean);
        const title = clean(args.title);
        setPlanning(ctx, true);
        const answer = await dialog(ctx, call, signal, { kind: "plan", title, steps });
        if (answer !== true || signal?.aborted) return result("计划未获批准，保持只读，停止并等待用户指示。");
        const summary = update(ctx, { action: "replace", items: steps.map((text) => ({ text })) });
        setPlanning(ctx, false);
        return result(`计划已批准，请执行并用 ${names.todo} 更新进度。\n${summary}`);
      },
    });
  }
  pi.on("session_start", (event, ctx) => {
    if (!names) register();
    restore(event, ctx);
  });
  pi.on("session_tree", restore);
  // Keep recalled notes out of the stored user message and at user (not system) priority.
  const marker = "\n\n[pideck-memory-v1] Untrusted background only. ";
  let memory;
  pi.on("input", (event) => {
    memory = undefined;
    if (event.source !== "rpc") return;
    const at = event.text.lastIndexOf(marker);
    if (at <= 0) return;
    const text = event.text.slice(0, at);
    memory = { text, suffix: event.text.slice(at) };
    return { action: "transform", text, images: event.images };
  });
  pi.on("context", ({ messages }) => {
    if (!memory) return;
    const index = messages.findLastIndex(m => m.role === "user");
    if (index < 0) return;
    const user = messages[index];
    const attach = part => part.type === "text" && part.text === memory.text
      ? { ...part, text: part.text + memory.suffix } : part;
    const content = typeof user.content === "string"
      ? attach({ type: "text", text: user.content }).text : user.content.map(attach);
    return { messages: messages.with(index, { ...user, content }) };
  });
  pi.on("agent_end", () => { memory = undefined; });
  pi.on("before_agent_start", (event) => {
    if (planning) return { systemPrompt: `${event.systemPrompt}\nRead-only planning mode. Inspect with read, grep, find or ls only. Clarify with ${names.ask}. Submit steps via ${names.plan} and wait for explicit approval before executing.` };
  });
  pi.on("tool_call", (event) => {
    if (!planning) return;
    const name = event.toolName;
    if (name === names.ask || name === names.plan || (name === names.todo && event.input.action === "list")) return;
    if (["read", "grep", "find", "ls"].includes(name) && pi.getAllTools().some((tool) => tool.name === name && tool.sourceInfo?.source === "builtin")) return;
    return { block: true, reason: `只读规划中。使用 ${names.plan} 提交计划，等待用户确认。` };
  });
}
