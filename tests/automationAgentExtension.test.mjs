import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { AutomationStore } = loadTsCommonJs("src/main/automation/AutomationStore.ts");
const { AutomationAgentServer, parseAutomationAgentRequest } = loadTsCommonJs("src/main/automation/AutomationAgentServer.ts", {
	stubs: { "../logging/sharedLogger": { getAppLogger: () => undefined } },
});
const { AutomationAgentService } = loadTsCommonJs("src/main/automation/AutomationAgentService.ts");
const { extractJsonObject, normalizeGeneratedDraft } = loadTsCommonJs("src/main/automation/AutomationDraftService.ts");
const { extractAutomationRunOutcome } = loadTsCommonJs("src/main/automation/automationRunSummary.ts");
const { ensureLoopbackNoProxy } = loadTsCommonJs("src/main/sessions/sessionProxyPolicy.ts");

function loadAutomationExtension(env) {
	const sandbox = createTsSandbox({
		stubs: {
			"@earendil-works/pi-ai": {
				StringEnum: (values, options) => ({ type: "string", enum: values, ...options }),
			},
			typebox: {
				Type: {
					Object: (properties) => ({ type: "object", properties }),
					String: (options) => ({ type: "string", ...options }),
					Number: (options) => ({ type: "number", ...options }),
					Boolean: (options) => ({ type: "boolean", ...options }),
					Optional: (schema) => ({ ...schema, optional: true }),
				},
			},
		},
		globals: {
			process: { env },
			AbortController,
			setTimeout,
			clearTimeout,
			fetch,
		},
	});
	return sandbox("resources/extensions/pi-deck-automation.ts").default;
}

function makeTempStore(t) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-auto-agent-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return new AutomationStore(join(dir, "automation.json"));
}

test("pi-deck-automation 扩展在缺少环境变量时不注册任何工具（fail-safe）", () => {
	const ext = loadAutomationExtension({});
	const tools = [];
	ext({ registerTool: (def) => tools.push(def) });
	assert.equal(tools.length, 0);
});

test("端到端：pi 会话里的 AI 通过回环端点真实创建、列出、更新、试跑与删除自动任务，并严格隔离跨项目权限", async (t) => {
	const store = makeTempStore(t);
	await store.load();

	const ticks = [];
	const enqueued = [];
	const callerProjects = new Map([
		["agent-a", "proj-a"],
		["agent-b", "proj-b"],
	]);
	const service = new AutomationAgentService({
		store,
		scheduler: { tick: async () => void ticks.push(Date.now()) },
		coordinator: {
			enqueueRun: async (task, scheduledFor, trigger) => {
				enqueued.push({ taskId: task.id, scheduledFor, trigger });
				return store.createRun({ task, trigger: trigger ?? "manual", scheduledFor, status: "queued" });
			},
		},
		resolveCallerProjectId: (agentId) => callerProjects.get(agentId),
		hasAgentProfile: (agentId) => agentId === "code-reviewer",
	});
	const server = new AutomationAgentServer((agentId, req) => service.handle(agentId, req));
	assert.equal(await server.start(), true);
	t.after(() => server.stop());

	const envA = server.registerAgent("agent-a");
	const envB = server.registerAgent("agent-b");
	assert.ok(envA?.PIDECK_AUTOMATION_URL && envA?.PIDECK_AUTOMATION_TOKEN);
	assert.ok(envB?.PIDECK_AUTOMATION_URL && envB?.PIDECK_AUTOMATION_TOKEN);

	// 伪造 token 头应被 403 拒绝
	const forged = await fetch(envA.PIDECK_AUTOMATION_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "x-pideck-automation-token": "wrong-token" },
		body: JSON.stringify({ op: "list" }),
	});
	assert.equal(forged.status, 403);

	// 通过真实扩展注册工具并直接调用 execute（模拟 AI 工具调用真实请求回环端点）
	const ext = loadAutomationExtension({ ...envA });
	const toolsA = new Map();
	ext({ registerTool: (def) => toolsA.set(def.name, def) });
	assert.deepEqual([...toolsA.keys()].sort(), ["create_automation_task", "list_automation_tasks", "manage_automation_task"]);

	// 1. AI 创建自动任务（带智能体绑定、无异常静默、并立即试跑一次）
	const createdRes = await toolsA.get("create_automation_task").execute("call-1", {
		name: "工作日 PR 巡检",
		prompt: "检查昨天合入的提交，无异常首行输出无发现。",
		schedule_type: "cron",
		cron: "0 9 * * 1-5",
		agent_id: "code-reviewer",
		quiet_when_clean: true,
		run_now: true,
	});
	assert.equal(createdRes.isError, undefined);
	const createdPayload = createdRes.details.response;
	assert.equal(createdPayload.created, true);
	assert.equal(createdPayload.task.projectId, "proj-a");
	assert.equal(createdPayload.task.agentId, "code-reviewer");
	assert.equal(createdPayload.task.quietWhenClean, true);
	assert.ok(createdPayload.triggeredRunId);
	assert.equal(ticks.length, 1);
	assert.equal(enqueued.length, 1);

	// 工具创建默认不限制任何预算上限
	assert.deepEqual(store.getTask(createdPayload.task.id).budget, {});

	const taskId = createdPayload.task.id;

	// 2. AI 列出当前项目任务，能看到刚才创建的任务和最近运行
	const listedRes = await toolsA.get("list_automation_tasks").execute("call-2", {});
	assert.equal(listedRes.details.response.tasks.length, 1);
	assert.equal(listedRes.details.response.tasks[0].id, taskId);
	assert.equal(listedRes.details.response.tasks[0].latestRun.id, createdPayload.triggeredRunId);

	// 3. 跨项目隔离：项目 B 的 agent 既列不到也改不了/删不了项目 A 的任务
	const crossList = await fetch(envB.PIDECK_AUTOMATION_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "x-pideck-automation-token": envB.PIDECK_AUTOMATION_TOKEN },
		body: JSON.stringify({ op: "list" }),
	}).then((r) => r.json());
	assert.equal(crossList.ok, true);
	assert.equal(crossList.data.tasks.length, 0);

	const crossDelete = await fetch(envB.PIDECK_AUTOMATION_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "x-pideck-automation-token": envB.PIDECK_AUTOMATION_TOKEN },
		body: JSON.stringify({ op: "manage", action: "delete", task_id: taskId }),
	}).then((r) => r.json());
	assert.equal(crossDelete.ok, false);
	assert.equal(crossDelete.error, "automation-task-not-found");

	// 4. AI 更新任务并删除
	const updatedRes = await toolsA.get("manage_automation_task").execute("call-3", {
		action: "update",
		task_id: taskId,
		cron: "30 10 * * 1-5",
		enabled: false,
	});
	assert.equal(updatedRes.isError, undefined);
	assert.equal(updatedRes.details.response.task.enabled, false);
	assert.equal(updatedRes.details.response.task.schedule.expression, "30 10 * * 1-5");

	const deletedRes = await toolsA.get("manage_automation_task").execute("call-4", {
		action: "delete",
		task_id: taskId,
	});
	assert.equal(deletedRes.details.response.deleted, true);
	assert.equal(store.listTasks().length, 0);

	// 5. 注销 agent 后 token 立即失效
	server.unregisterAgent("agent-a");
	const afterGone = await fetch(envA.PIDECK_AUTOMATION_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "x-pideck-automation-token": envA.PIDECK_AUTOMATION_TOKEN },
		body: JSON.stringify({ op: "list" }),
	});
	assert.equal(afterGone.status, 403);
});

test("AutomationDraftService 纯函数稳健解析 AI JSON、白名单校验项目/智能体并对非法 Cron 兜底", () => {
	const raw = [
		"好的，这是为您生成的配置：",
		"```json",
		JSON.stringify({
			name: "每日代码巡检",
			projectId: "unknown-proj",
			scheduleType: "cron",
			cron: "invalid cron expr",
			prompt: "扫描最近提交并排查回归风险，若无异常首行回复「无发现」。",
			mode: "plan",
			agentId: "agent-1",
			quietWhenClean: true,
		}),
		"```",
	].join("\n");

	assert.ok(extractJsonObject(raw));
	const draft = normalizeGeneratedDraft(raw, {
		instruction: "每天巡检",
		defaultProjectId: "proj-default",
		projects: [{ id: "proj-default", name: "PiDeck" }],
		agents: [{ id: "agent-1", name: "代码审查员" }],
		timezone: "Asia/Shanghai",
	});
	assert.ok(draft);
	assert.equal(draft.projectId, "proj-default");
	assert.equal(draft.schedule.type, "cron");
	assert.equal(draft.schedule.expression, "0 9 * * 1-5");
	assert.equal(draft.agentId, "agent-1");
	assert.equal(draft.mode, "plan");
	assert.equal(draft.quietWhenClean, true);
	assert.equal(draft.nextRuns.length, 3);
	assert.equal(parseAutomationAgentRequest({ op: "unknown" }), null);
	assert.deepEqual(JSON.parse(JSON.stringify(parseAutomationAgentRequest({ op: "create", name: "n", prompt: "p", schedule_type: "manual", timeout_minutes: 15, max_tokens: 0 }))), {
		op: "create",
		name: "n",
		prompt: "p",
		schedule_type: "manual",
		timeout_minutes: 15,
		max_tokens: null,
	});
	assert.equal(parseAutomationAgentRequest({ op: "create", name: "n", prompt: "p", schedule_type: "manual", max_tokens: -1 }), null);
});

test("automationRunSummary 区分无发现（clean）与有发现（finding），并支持收件箱已读/未读持久化", async (t) => {
	const clean = extractAutomationRunOutcome([
		{ id: "1", agentId: "a", role: "user", text: "巡检", timestamp: 1 },
		{ id: "2", agentId: "a", role: "assistant", text: "<thinking>检查完毕</thinking>", textWithoutThinking: "无发现", timestamp: 2 },
	]);
	assert.equal(clean.outcome, "clean");
	assert.equal(clean.summary, "无发现");

	const finding = extractAutomationRunOutcome([{ id: "3", agentId: "a", role: "assistant", text: "发现 2 处未处理空值风险：\n1. AsyncState.tsx\n2. AutomationTaskList.tsx", timestamp: 3 }]);
	assert.equal(finding.outcome, "finding");
	assert.match(finding.summary, /发现 2 处/);

	const store = makeTempStore(t);
	await store.load();
	const task = await store.createTask({
		name: "测试静默与已读",
		projectId: "proj-1",
		prompt: "检查",
		schedule: { type: "manual" },
		quietWhenClean: true,
		agentId: "reviewer",
	});
	assert.equal(task.agentId, "reviewer");
	assert.equal(task.quietWhenClean, true);

	const run = await store.createRun({ task, trigger: "manual", status: "succeeded" });
	await store.updateRun(run.id, { summary: finding.summary, outcome: finding.outcome });
	assert.equal(store.getRun(run.id)?.readAt, undefined);

	const marked = await store.markRunsRead([run.id], true, undefined, 12345);
	assert.equal(marked, 1);
	assert.equal(store.getRun(run.id)?.readAt, 12345);

	const unmarked = await store.markRunsRead([run.id], false);
	assert.equal(unmarked, 1);
	assert.equal(store.getRun(run.id)?.readAt, undefined);

	const markedAll = await store.markRunsRead("all", true, "proj-1", 67890);
	assert.equal(markedAll, 1);
	assert.equal(store.getRun(run.id)?.readAt, 67890);
});

test("对抗性安全回归：扩展读取后立即擦除 process.env 令牌防子进程继承，且兼容 /reload 缓存恢复", async (t) => {
	const store = makeTempStore(t);
	await store.load();
	const service = new AutomationAgentService({
		store,
		scheduler: { tick: async () => undefined },
		coordinator: {
			enqueueRun: async () => {
				throw new Error("unused");
			},
		},
		resolveCallerProjectId: () => "proj-sec",
	});
	const server = new AutomationAgentServer((agentId, req) => service.handle(agentId, req));
	assert.equal(await server.start(), true);
	t.after(() => server.stop());

	const env = { ...server.registerAgent("agent-sec") };
	const sandbox = createTsSandbox({
		stubs: {
			"@earendil-works/pi-ai": { StringEnum: (values, options) => ({ type: "string", enum: values, ...options }) },
			typebox: { Type: { Object: (p) => p, String: (o) => o, Number: (o) => o, Boolean: (o) => o, Optional: (s) => s } },
		},
		globals: { process: { env }, AbortController, setTimeout, clearTimeout, fetch },
	});
	const ext = sandbox("resources/extensions/pi-deck-automation.ts").default;
	const tools1 = new Map();
	ext({ registerTool: (def) => tools1.set(def.name, def) });
	assert.equal(tools1.size, 3);
	// 启动初始化后 process.env 中的 URL 与 TOKEN 已被清除，bash/powershell 子进程读不到
	assert.equal(env.PIDECK_AUTOMATION_URL, undefined);
	assert.equal(env.PIDECK_AUTOMATION_TOKEN, undefined);

	// 模拟 /reload 再次初始化同一扩展：仍可从私有 symbol 缓存恢复并调用成功
	const tools2 = new Map();
	ext({ registerTool: (def) => tools2.set(def.name, def) });
	assert.equal(tools2.size, 3);
	const listRes = await tools2.get("list_automation_tasks").execute("call-reload", {});
	assert.equal(listRes.isError, undefined);
	assert.equal(listRes.details.response.projectId, "proj-sec");
});

test("对抗性安全回归：后台自动任务会话禁止调用自动任务工具，回环服务拒绝 Origin 与超限 Body，部分失败不丢创建结果", async (t) => {
	const store = makeTempStore(t);
	await store.load();
	const service = new AutomationAgentService({
		store,
		scheduler: { tick: async () => undefined },
		coordinator: {
			enqueueRun: async () => {
				throw new Error("runtime busy");
			},
		},
		isCallerAutomationSession: (agentId) => agentId === "bg-auto-agent",
		resolveCallerProjectId: (agentId) => (agentId === "normal-agent" ? "proj-1" : "proj-1"),
	});
	const server = new AutomationAgentServer((agentId, req) => service.handle(agentId, req));
	assert.equal(await server.start(), true);
	t.after(() => server.stop());

	// 1. 后台自动任务会话调用被拒绝（防提示词注入自增殖）
	const bgRes = await service.handle("bg-auto-agent", { op: "list" });
	assert.equal(bgRes.ok, false);
	assert.equal(bgRes.error, "automation-session-forbidden");

	// 2. Origin 头被 403 拒绝
	const normalEnv = server.registerAgent("normal-agent");
	const originRes = await fetch(normalEnv.PIDECK_AUTOMATION_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "x-pideck-automation-token": normalEnv.PIDECK_AUTOMATION_TOKEN, origin: "https://evil.example" },
		body: JSON.stringify({ op: "list" }),
	});
	assert.equal(originRes.status, 403);

	// 3. 超大 body 返回 413 body-too-large（不是 400 invalid-json）
	const hugeRes = await fetch(normalEnv.PIDECK_AUTOMATION_URL, {
		method: "POST",
		headers: { "content-type": "application/json", "x-pideck-automation-token": normalEnv.PIDECK_AUTOMATION_TOKEN },
		body: JSON.stringify({ op: "create", name: "big", prompt: "x".repeat(140 * 1024), schedule_type: "manual" }),
	});
	assert.equal(hugeRes.status, 413);
	assert.equal((await hugeRes.json()).error, "body-too-large");
	assert.equal(store.listTasks().length, 0, "超限请求不得创建任务");

	// 4. create(run_now: true) 时 enqueueRun 失败仍返回 created: true + runNowError，避免 AI 重复建任务
	const partialRes = await service.handle("normal-agent", {
		op: "create",
		name: "部分失败任务",
		prompt: "执行巡检",
		schedule_type: "manual",
		run_now: true,
	});
	assert.equal(partialRes.ok, true);
	assert.equal(partialRes.data.created, true);
	assert.equal(partialRes.data.runNowError, "runtime busy");
	assert.equal(store.listTasks().length, 1);

	// 5. manage(update) 传空白 name 返回明确校验错误码
	const badUpdate = await service.handle("normal-agent", {
		op: "manage",
		action: "update",
		task_id: partialRes.data.task.id,
		name: "   ",
	});
	assert.equal(badUpdate.ok, false);
	assert.equal(badUpdate.error, "automation-invalid-name");
});

test("对抗性边界回归：回环 NO_PROXY 兜底、多行告警防误判 clean、外围花括号 JSON 提取、markRunsRead 跳过运行中记录", async (t) => {
	// 1. ensureLoopbackNoProxy 强制保留 127.0.0.1/localhost/::1
	const env = { HTTP_PROXY: "http://127.0.0.1:7890", NO_PROXY: "corp.local" };
	ensureLoopbackNoProxy(env);
	assert.equal(env.NO_PROXY, "corp.local,127.0.0.1,localhost,::1");
	assert.equal(env.no_proxy, "corp.local,127.0.0.1,localhost,::1");

	// 2. 首行写「## 无变更」但后文含高危漏洞 → 必须判 finding，绝不吞告警
	const trickyFinding = extractAutomationRunOutcome([{ id: "1", agentId: "a", role: "assistant", text: "## 无变更\n但发现 2 个高危漏洞需要立即修复", timestamp: 1 }]);
	assert.equal(trickyFinding.outcome, "finding");

	// 3. 常见简短无发现变体 → 判 clean
	const variantClean = extractAutomationRunOutcome([{ id: "2", agentId: "a", role: "assistant", text: "- 结论：无发现：今日一切正常", timestamp: 2 }]);
	assert.equal(variantClean.outcome, "clean");

	// 4. 外围文字含 {placeholder} 且 Cron 非法时，稳健提取 JSON 并返回 cronFallbackWarning
	const noisyRaw = '说明：请按 {projectId} 核对\n{"name":"巡检","projectId":"p1","scheduleType":"cron","cron":"0 9 * * 1-5 2026","prompt":"检查 {date} 变更"}\n完成 {ok}';
	const draft = normalizeGeneratedDraft(noisyRaw, {
		instruction: "巡检",
		defaultProjectId: "p1",
		projects: [{ id: "p1", name: "PiDeck" }],
		agents: [],
		timezone: "Asia/Shanghai",
	});
	assert.ok(draft);
	assert.equal(draft.name, "巡检");
	assert.equal(draft.cronFallbackWarning, "0 9 * * 1-5 2026");
	assert.equal(draft.schedule.expression, "0 9 * * 1-5");

	// 5. markRunsRead("all", true) 不得把 running/queued 的活跃运行提前标为已读
	const store = makeTempStore(t);
	await store.load();
	const task = await store.createTask({ name: "活跃运行测试", projectId: "p1", prompt: "check", schedule: { type: "manual" } });
	const activeRun = await store.createRun({ task, trigger: "manual", status: "running" });
	const doneRun = await store.createRun({ task, trigger: "manual", status: "succeeded" });
	const count = await store.markRunsRead("all", true, "p1", 99999);
	assert.equal(count, 1);
	assert.equal(store.getRun(activeRun.id)?.readAt, undefined);
	assert.equal(store.getRun(doneRun.id)?.readAt, 99999);

	// 6. updateTask 传 quietWhenClean: null 可恢复为继承全局（undefined）
	const updated = await store.updateTask(task.id, { quietWhenClean: true });
	assert.equal(updated.quietWhenClean, true);
	const reset = await store.updateTask(task.id, { quietWhenClean: null });
	assert.equal(reset.quietWhenClean, undefined);
});
