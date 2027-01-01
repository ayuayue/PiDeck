import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { AutomationStore } = loadTsCommonJs("src/main/automation/AutomationStore.ts");
const { AutomationRunCoordinator } = loadTsCommonJs("src/main/automation/AutomationRunCoordinator.ts");

/**
 * 构造与真实事件桥一致的 agents:runtime-state 事件。
 * 注意：emitStreamingStatePatch / 工具边沿事件的 state 里「没有」isTurnActive 字段——
 * 这正是回归测试要覆盖的形状（缺失字段绝不能被当作 false 解释成「回合已结束」）。
 */
function runtimeStateEvent(sessionId, state, extra = {}) {
	return {
		sourceChannel: "agents:runtime-state",
		sessionId,
		agentId: "agent-123",
		runtimeGeneration: 1,
		payload: { agentId: "agent-123", state, ...extra },
	};
}

/**
 * 构造 agents:state 单 tab 快照事件（桥接层把 emitState 的全量 tab 列表拆成单 tab 转发）。
 * 这是终态判定（idle/error/closed）的唯一入口。
 */
function tabStateEvent(sessionId, status, extra = {}) {
	return {
		sourceChannel: "agents:state",
		sessionId,
		agentId: "agent-123",
		runtimeGeneration: 1,
		payload: { id: "agent-123", status, ...extra },
	};
}

function createMockDeps(store) {
	const createdSessions = [];
	const sentPrompts = [];
	const abortedTargets = [];
	const stoppedTargets = [];

	// getRuntimeState 在终态收尾（completeRun）时被调用来补采最终指标；测试可随时替换
	let runtimeState = { inputTokens: 0, outputTokens: 0, cost: 0 };

	const catalog = {
		get: (id) => createdSessions.find((row) => row.id === id),
		saveAutomationTurn: async () => {},
		createDraft: async (opts) => {
			const prior = createdSessions.find((row) => opts.automationRun?.taskId && row.automationRun?.taskId === opts.automationRun.taskId && row.projectId === opts.projectId);
			if (prior) return prior;
			const session = {
				automationRun: opts.automationRun,
				id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
				projectId: opts.projectId,
				title: opts.title,
				source: opts.source,
			};
			createdSessions.push(session);
			return session;
		},
	};

	const sessionRuntimeCoordinator = {
		getRuntimeMessages: (sessionId) => ({ target: { sessionId, agentId: "agent-123", runtimeGeneration: 1 }, value: [{ role: "assistant", text: "done" }] }),
		send: async (payload) => {
			sentPrompts.push(payload);
			return {
				accepted: true,
				agentId: "agent-123",
				runtimeGeneration: 1,
			};
		},
		abortRuntime: async (target) => {
			abortedTargets.push(target);
			return { ok: true, value: { target, value: undefined } };
		},
		stopRuntime: async (target) => {
			stoppedTargets.push(target);
		},
		getTarget: (sessionId) => ({ sessionId, agentId: "agent-123", runtimeGeneration: 1 }),
		getRuntimeState: async (target) => ({
			ok: true,
			value: { target, value: { ...runtimeState } },
		}),
	};

	const projectStore = {
		get: (id) => ({ id, name: "Test Project", path: "/test", environment: "native" }),
	};

	return {
		store,
		catalog,
		sessionRuntimeCoordinator,
		projectStore,
		createdSessions,
		sentPrompts,
		abortedTargets,
		stoppedTargets,
		setRuntimeState(next) {
			runtimeState = next;
		},
	};
}

/**
 * 建任务 + 启动 coordinator + 排队并等待 dispatch 完成，返回常用句柄。
 *
 * 等待方式：轮询直到绑定进入 running 并等写队列完成，而不是固定 setTimeout(20)。
 * 固定等待在多测试文件并发/CI 负载高时会偶发不达标（dispatch 含 createDraft await、
 * lease 获取等异步步骤），表现为「sentPrompts.length 0 !== 1」的随机失败。
 * 轮询是确定性的：只要 dispatch 最终发生就会通过，且不会白等。
 */
async function waitFor(condition, { timeoutMs = 2_000, stepMs = 5 } = {}) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (condition()) return true;
		await new Promise((r) => setTimeout(r, stepMs));
	}
	return condition();
}

/**
 * 清理夹具目录。
 *
 * Windows 上 `rm -rf` 与「in-flight 落库的原子写（临时文件 + rename）」并发时会偶发
 * ENOTEMPTY/EPERM：目录刚被判空、又被写入一个文件。node:fs 的 maxRetries 正是为这类
 * 瞬时错误设计的线性退避重试（仅 recursive:true 时生效），不是「放宽断言」——
 * 断言仍会真实执行，只是不再被操作系统的瞬时错误拖成假失败。
 */
async function removeFixtureDir(dir) {
	await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

// A send can complete before the accepted binding reaches the write queue.
async function waitForRun(store, id, status) {
	assert.ok(await waitFor(() => store.getRun(id)?.status === status), "Expected " + status + ", got " + store.getRun(id)?.status);
	await store.flush();
}

async function createStartedCoordinator(store, taskOverrides = {}) {
	const task = await store.createTask(
		{
			name: "Nightly Health Check",
			projectId: "p1",
			prompt: "Check repo status",
			schedule: { type: "cron", expression: "0 0 * * *" },
			budget: { timeoutMs: 60_000, maxTokens: 10_000 },
			...taskOverrides,
		},
		1_000,
	);
	const deps = createMockDeps(store);
	const coordinator = new AutomationRunCoordinator(deps);
	const run = await coordinator.enqueueRun(task, undefined, "manual", 1_050);
	await waitForRun(store, run.id, "running");
	return { task, deps, coordinator, run, sessionId: deps.createdSessions[0].id };
}
test("a replaced runtime cannot supply another run's transcript or report a successful save", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-replaced-"));
	t.after(() => removeFixtureDir(dir));
	const store = new AutomationStore(join(dir, "automation.json"));
	await store.load(1000);
	const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store);
	t.after(() => coordinator.dispose());
	let saves = 0;
	deps.catalog.saveAutomationTurn = async () => {
		saves++;
	};
	deps.sessionRuntimeCoordinator.getRuntimeMessages = () => ({ target: { sessionId, agentId: "agent-123", runtimeGeneration: 2 }, value: [{ role: "assistant", text: "other run" }] });
	coordinator.observeRuntimeEvent(runtimeStateEvent(sessionId, { isTurnActive: true, isExecutingTool: false }));
	coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
	assert.ok(await waitFor(() => ["failed", "succeeded"].includes(store.getRun(run.id)?.status)));
	assert.equal(store.getRun(run.id).status, "failed");
	assert.match(store.getRun(run.id).error, /transcript/i);
	assert.equal(saves, 0);
	assert.equal(deps.stoppedTargets.length, 0);
});

test("AutomationRunCoordinator marks success only on agents:state idle, not on streaming patches", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-test-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store);

		assert.equal(deps.sentPrompts.length, 1);
		assert.equal(deps.sentPrompts[0].message, "Check repo status");
		const runningRun = store.getRun(run.id);
		assert.ok(runningRun.status === "starting" || runningRun.status === "running");
		assert.equal(runningRun.sessionId, sessionId);

		// agent_start 边沿：完整快照带 isTurnActive=true，记账回合开始
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				inputTokens: 120,
				outputTokens: 80,
				cost: 0.005,
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);

		// 流式补丁（emitStreamingStatePatch 形状）：没有 isTurnActive 字段——
		// 回归点：旧实现把缺失字段当 false，会在这里误判成功并杀掉 pi 进程
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				isStreaming: true,
				isExecutingTool: false,
			}),
		);

		// 工具结束边沿（emitToolRuntimeTransition 形状）：同样没有 isTurnActive
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				isExecutingTool: false,
			}),
		);

		await store.flush();
		// 关键断言：补丁不得触发终态
		assert.equal(store.getRun(run.id).status, "running");

		// pi agent_settled → emitState idle：唯一合法的成功终态
		deps.setRuntimeState({ inputTokens: 120, outputTokens: 80, cost: 0.005 });
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await waitForRun(store, run.id, "succeeded");

		const finishedRun = store.getRun(run.id);
		assert.equal(finishedRun.status, "succeeded");
		// 终态指标来自 getRuntimeState 补采
		assert.equal(finishedRun.inputTokens, 120);
		assert.equal(finishedRun.outputTokens, 80);
		assert.equal(finishedRun.costUsd, 0.005);
		// 成功后应释放 runtime（停掉 pi 子进程），防止进程泄漏
		assert.equal(deps.stoppedTargets.length, 1);
		assert.equal(deps.stoppedTargets[0].sessionId, sessionId);

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

test("AutomationRunCoordinator marks failed on error even after isTurnActive=false edge", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-error-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store);
		// No persisted snapshot is available, so keep the runtime for diagnosis.
		deps.sessionRuntimeCoordinator.getRuntimeMessages = () => undefined;

		// 回合开始
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				inputTokens: 10,
				outputTokens: 5,
				cost: 0.001,
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);
		// agent_end 带 error 时先发 isTurnActive=false 边沿——
		// 回归点：旧实现在这里就判定成功，随后的 error 快照永远来不及生效
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				isTurnActive: false,
				isExecutingTool: false,
			}),
		);
		await store.flush();
		assert.equal(store.getRun(run.id).status, "running");

		// 紧随其后的 error 状态才是真实终态
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "error", { error: "Model returned 500" }));
		await waitForRun(store, run.id, "failed");

		const failedRun = store.getRun(run.id);
		assert.equal(failedRun.status, "failed");
		assert.equal(failedRun.error, "Model returned 500");
		// 失败时不停 runtime，保留现场供用户打开会话排查
		assert.equal(deps.stoppedTargets.length, 0);

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

test("AutomationRunCoordinator ignores idle snapshot before the turn starts", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-stale-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store);

		// dispatch 后残留的空闲快照（attach/重启竞态）：不能误判为完成
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await store.flush();
		assert.equal(store.getRun(run.id).status, "running");

		// 回合真正开始
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);

		// 此时的 idle 才是回合结束
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await waitForRun(store, run.id, "succeeded");

		assert.equal(store.getRun(run.id).status, "succeeded");

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

test("AutomationRunCoordinator marks failed when runtime closes before finishing", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-closed-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { coordinator, run, sessionId } = await createStartedCoordinator(store);

		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);
		// pi 进程中途退出：立即判失败，避免 run 空挂到 timeoutMs
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "closed"));
		await waitForRun(store, run.id, "failed");

		const closedRun = store.getRun(run.id);
		assert.equal(closedRun.status, "failed");
		assert.match(closedRun.error, /exited/);

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

test("AutomationRunCoordinator preserves token metrics when metric-less patches arrive", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-metrics-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store);

		// 等过 1s 指标节流窗口，让第一个带 token 的快照真正落库
		await new Promise((r) => setTimeout(r, 1_100));
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				inputTokens: 300,
				outputTokens: 200,
				cost: 0.02,
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);

		// 再过一个节流窗口，发出不带 token 字段的流式补丁 + 工具步数变化——
		// 回归点：旧实现对缺失字段按 0 兜底写入，把真实 token/cost 反复清零
		await new Promise((r) => setTimeout(r, 1_100));
		coordinator.observeRuntimeEvent(runtimeStateEvent(sessionId, { isExecutingTool: true }));
		coordinator.observeRuntimeEvent(runtimeStateEvent(sessionId, { isExecutingTool: false }));
		await store.flush();

		const midRun = store.getRun(run.id);
		assert.equal(midRun.stepCount, 1);
		assert.equal(midRun.inputTokens, 300);
		assert.equal(midRun.outputTokens, 200);
		assert.equal(midRun.costUsd, 0.02);

		// 正常收尾：终态指标不应回退
		deps.setRuntimeState({ inputTokens: 300, outputTokens: 200, cost: 0.02 });
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await waitForRun(store, run.id, "succeeded");

		const finishedRun = store.getRun(run.id);
		assert.equal(finishedRun.status, "succeeded");
		assert.equal(finishedRun.stepCount, 1);
		assert.equal(finishedRun.inputTokens, 300);
		assert.equal(finishedRun.outputTokens, 200);
		assert.equal(finishedRun.costUsd, 0.02);

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

test("AutomationRunCoordinator enforces token budget and aborts runtime when budget exhausted", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-budget-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store, {
			budget: { timeoutMs: 60_000, maxTokens: 500 }, // strict 500 token limit
		});

		// Emit metrics exceeding maxTokens (600 > 500)
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				inputTokens: 350,
				outputTokens: 250,
				cost: 0.01,
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);

		await waitForRun(store, run.id, "budget-exhausted");

		assert.equal(deps.abortedTargets.length, 1);
		assert.equal(deps.abortedTargets[0].sessionId, sessionId);

		const budgetRun = store.getRun(run.id);
		assert.equal(budgetRun.status, "budget-exhausted");
		assert.equal(budgetRun.budgetReason, "tokens");
		assert.match(budgetRun.error, /token budget/);

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

for (const stage of ["draft", "send", "send-fallback", "send-replaced", "send-rejected", "send-throws"]) {
	test(`abort while starting preserves the terminal state (${stage})`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-coord-starting-abort-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		const deps = createMockDeps(store);
		const coordinator = new AutomationRunCoordinator(deps);
		const entered = Promise.withResolvers();
		const resume = Promise.withResolvers();
		// enqueue detaches startup. Join that exact promise before checking for late effects.
		const startup = t.mock.method(coordinator, "executeRun");
		try {
			await store.load();
			const task = await store.createTask({ name: "Cancel during startup", projectId: "p1", prompt: "check", schedule: { type: "manual" } });
			const owner = stage === "draft" ? deps.catalog : deps.sessionRuntimeCoordinator;
			const method = stage === "draft" ? "createDraft" : "send";
			const original = owner[method].bind(owner);
			t.mock.method(owner, method, async (input) => {
				entered.resolve();
				await resume.promise;
				if (stage === "send-throws") throw new Error("late dispatch failure");
				if (stage === "send-rejected") return { accepted: false, error: "late rejection" };
				const result = await original(input);
				return stage === "send-fallback" ? { accepted: true } : result;
			});
			deps.sessionRuntimeCoordinator.getTarget = (sessionId) => ({ sessionId, agentId: "agent-123", runtimeGeneration: stage === "send-replaced" ? 2 : 1 });

			const run = await coordinator.enqueueRun(task, undefined, "manual");
			await entered.promise;
			assert.equal(await coordinator.abortRun(run.id), true);
			resume.resolve();
			await startup.mock.calls[0].result;

			const final = store.getRun(run.id);
			assert.equal(final.status, "aborted");
			assert.equal(final.events.at(-1).type, "aborted");
			if (stage === "draft") assert.equal(deps.sentPrompts.length, 0);
			assert.equal(deps.stoppedTargets.length, stage === "send" ? 1 : 0);
			if (stage === "send" || stage === "send-fallback") {
				assert.equal(deps.abortedTargets.length, 1);
				assert.equal(deps.abortedTargets[0].sessionId, deps.createdSessions[0].id);
				assert.equal(deps.abortedTargets[0].runtimeGeneration, 1);
			}
		} finally {
			resume.resolve();
			coordinator.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		}
	});
}

test("AutomationRunCoordinator supports manual abortRun", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-abort-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run } = await createStartedCoordinator(store, {
			name: "Manual Abort Task",
			prompt: "Long running inspection",
			schedule: { type: "manual" },
			budget: { timeoutMs: 120_000 },
		});

		const aborted = await coordinator.abortRun(run.id, "User requested cancellation");
		assert.equal(aborted, true);

		assert.equal(deps.abortedTargets.length, 1);
		const abortedRun = store.getRun(run.id);
		assert.equal(abortedRun.status, "aborted");
		assert.equal(abortedRun.error, "User requested cancellation");

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

for (const status of ["aborted", "timed-out", "budget-exhausted"]) {
	test(`DSH idle emitted inside abortRuntime preserves ${status} and notifies once`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-coord-dsh-cancel-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		const deps = createMockDeps(store);
		const notifications = [];
		let fireTimeout;
		const { AutomationRunCoordinator: Coordinator } = loadTsCommonJs("src/main/automation/AutomationRunCoordinator.ts", {
			globals: {
				setTimeout(callback) {
					fireTimeout = callback;
					return { unref() {} };
				},
				clearTimeout() {
					fireTimeout = undefined;
				},
			},
		});
		const coordinator = new Coordinator({ ...deps, notifyRunFinished: (run) => notifications.push(run.status) });
		t.after(async () => {
			coordinator.dispose();
			await removeFixtureDir(dir);
		});
		const { abortRuntime } = deps.sessionRuntimeCoordinator;
		deps.sessionRuntimeCoordinator.abortRuntime = async (target) => {
			// DSH 在等待 sessions.cancel 之前同步发出 idle 快照。
			coordinator.observeRuntimeEvent(tabStateEvent(target.sessionId, "idle"));
			return abortRuntime(target);
		};
		await store.load();
		const task = await store.createTask({ name: "DSH", projectId: "p1", prompt: "Check repo", backend: "dsh", schedule: { type: "manual" }, budget: { timeoutMs: 60_000, maxTokens: 500 } });
		const run = await coordinator.runNow(task.id);
		assert.ok(await waitFor(() => store.getRun(run.id).status === "running"));
		const { sessionId } = store.getRun(run.id);
		// No persisted snapshot is available, so keep the runtime for diagnosis.
		deps.sessionRuntimeCoordinator.getRuntimeMessages = () => undefined;
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "running"));
		if (status === "aborted") assert.equal(await coordinator.abortRun(run.id), true);
		else if (status === "timed-out") fireTimeout();
		else coordinator.observeRuntimeEvent(runtimeStateEvent(sessionId, { inputTokens: 350, outputTokens: 250 }));

		assert.ok(await waitFor(() => notifications.length > 0));
		assert.deepEqual(notifications, [status]);
		assert.equal(deps.abortedTargets.length, 1);
		assert.equal(deps.stoppedTargets.length, 0);
		const finished = store.getRun(run.id);
		assert.equal(finished.status, status);
		assert.equal(finished.events.at(-1).type, status);
		if (status === "budget-exhausted") assert.equal(finished.budgetReason, "tokens");
	});
}

async function captureAutomationPrompt(t, task) {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-prompt-"));
	t.after(() => removeFixtureDir(dir));
	const store = new AutomationStore(join(dir, "automation.json"));
	await store.load(1_000);
	const { deps, coordinator } = await createStartedCoordinator(store, task);
	coordinator.dispose();
	assert.equal(deps.sentPrompts.length, 1);
	return deps.sentPrompts[0];
}

// 未设置模式的旧任务与斜线命令都沿用普通自动化载荷。
for (const [mode, prompt] of [
	[undefined, "输出当前时间"],
	["normal", "列出项目文件"],
	["plan", "/plan off"],
	["goal", "/goal pause"],
]) {
	test(`pi automation keeps the unmarked payload for ${mode ?? "legacy"} task: ${prompt}`, async (t) => {
		const sent = await captureAutomationPrompt(t, { name: "时间", prompt, mode });
		assert.equal(sent.message, prompt);
		assert.equal(sent.agentMessage, `[Automation: 时间] Please complete this task autonomously without waiting for follow-up inputs.\n\n${prompt}`);
	});
}

for (const mode of ["plan", "goal"]) {
	test(`pi automation activates the ${mode} input extension`, async (t) => {
		const prompt = "列出项目中的文档\n按目录分组";
		const sent = await captureAutomationPrompt(t, { name: "文档清单", prompt, mode });

		const handlers = new Map();
		let activeTools = ["read", "edit", "write"];
		let modeState;
		const extension = loadTsCommonJs(`resources/extensions/pi-deck-${mode}-mode.ts`).default;
		extension({
			on: (event, handler) => handlers.set(event, handler),
			registerCommand() {},
			getActiveTools: () => activeTools,
			setActiveTools: (tools) => {
				activeTools = tools;
			},
			appendEntry: (_type, state) => {
				modeState = state;
			},
		});

		assert.equal(sent.message, prompt);
		const result = await handlers.get("input")({ text: sent.agentMessage }, { ui: { setWidget() {} } });
		assert.equal(result?.action, "transform");
		assert.ok(result.text.includes(prompt));
		assert.match(result.text, /\[Automation: 文档清单\] Please complete this task autonomously/);
		assert.doesNotMatch(result.text, /__PI_DECK_(PLAN|GOAL)_MODE__/);
		assert.equal(modeState.enabled, true);
		if (mode === "plan") {
			assert.ok(activeTools.includes("read"));
			assert.ok(!activeTools.includes("edit") && !activeTools.includes("write"));
		} else {
			assert.equal(modeState.phase, "active");
			assert.ok(modeState.objective.startsWith(prompt));
		}
	});
}

/**
 * DSH 后端 dispatch：DSH 任务与 pi 任务共享 send 链路，但载荷不同。
 *
 * 契约：DshAgentManager.sendPrompt 显式拒绝 agentMessage
 * （session.sendDshUnsupportedPayload），且宿主指令/模式标记都是 pi 侧扩展——
 * DSH 任务只能发任务提示词原文，不得携带 agentMessage 键。
 */
test("DSH dispatch sends the raw prompt without agentMessage (no pi-only host instruction)", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-dsh-dispatch-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator } = await createStartedCoordinator(store, {
			name: "DSH 日报",
			prompt: "生成今日开发日报",
			backend: "dsh",
		});

		assert.equal(deps.sentPrompts.length, 1);
		const sent = deps.sentPrompts[0];
		// message 保持用户可见原文（会话气泡）
		assert.equal(sent.message, "生成今日开发日报");
		// 关键：DSH 不允许 agentMessage，整体载荷就是提示词原文
		assert.ok(!("agentMessage" in sent), `DSH 任务不得携带 agentMessage，实际为: ${JSON.stringify(sent)}`);

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

/**
 * DSH 回合完成判定回归：DSH 没有 pi 的 isTurnActive/工具边沿，纯对话回合里
 * dispatch 后唯一能证明「回合开始过」的是 agents:state 的 running 快照。
 *
 * 契约：
 * - 收到 running 快照前残留的 idle 快照不得判成功（与 pi 侧同一守卫）；
 * - 收到 running 快照后 idle 即成功，即使全程没有 runtime-state 的 isTurnActive；
 * - DSH runtime-state 只有 idle/running 两值，绝不携带 error/closed 之外的终态。
 */
test("DSH run succeeds via agents:state running then idle without isTurnActive", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-dsh-turn-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store, {
			name: "DSH 巡检",
			prompt: "检查服务健康",
			backend: "dsh",
		});

		// dispatch 后、任何事件前的 idle 快照（模拟触发前残留快照）不得判成功
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await store.flush();
		assert.equal(store.getRun(run.id).status, "running");

		// DSH 回合开始：applyControl turn/start → 状态切 running 并必发 agents:state
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "running"));
		await store.flush();
		assert.equal(store.getRun(run.id).status, "running");

		// 回合结束：DSH runtime-state 无 isTurnActive（状态里根本没有这个字段）
		coordinator.observeRuntimeEvent(runtimeStateEvent(sessionId, { status: "idle" }));
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await store.flush();

		const finished = await waitFor(() => {
			const status = store.getRun(run.id).status;
			return status === "succeeded" || status === "failed";
		});
		assert.ok(finished, "DSH 回合在 running→idle 后必须收尾");
		assert.equal(store.getRun(run.id).status, "succeeded");

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

test("AutomationRunCoordinator 默认不限制预算：未显式给上限的任务不挂超时、不因 token/步数误杀", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-unlimited-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);

		// 不传 budget（创建默认 / 工具创建默认）→ 全部不限
		const { deps, coordinator, run, sessionId } = await createStartedCoordinator(store, { budget: undefined });
		assert.deepEqual(store.listTasks()[0].budget, {});

		// 回归守卫：若 timeout watch 被错误地以 setTimeout(fn, undefined) 挂上（0ms 立即触发），
		// run 会在 dispatch 后瞬间被判 timed-out；默认不限必须不挂 watch。
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				inputTokens: 10_000_000,
				outputTokens: 10_000_000,
				cost: 999,
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);
		await new Promise((r) => setTimeout(r, 30));
		assert.notEqual(store.getRun(run.id).status, "timed-out");
		assert.notEqual(store.getRun(run.id).status, "budget-exhausted");

		deps.setRuntimeState({ inputTokens: 10_000_000, outputTokens: 10_000_000, cost: 999 });
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await waitForRun(store, run.id, "succeeded");
		assert.equal(store.getRun(run.id).status, "succeeded");

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});

for (const trigger of ["manual", "schedule"]) {
	test(`queued ${trigger} run cannot follow a task to a different project`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-coord-project-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		const deps = createMockDeps(store);
		const coordinator = new AutomationRunCoordinator({ ...deps, getLocale: () => "zh-CN" });
		t.after(async () => {
			coordinator.dispose();
			await removeFixtureDir(dir);
		});
		await store.load();
		const task = await store.createTask({ name: "Weekly", projectId: "p1", prompt: "Check repo", schedule: { type: "cron", expression: "0 9 * * 1" } });
		const queued = await store.createRun({ task, trigger });
		await store.updateTask(task.id, { projectId: "p2" });
		await coordinator.drainQueue();

		const run = () => store.getRun(queued.id);
		assert.ok(await waitFor(() => run().status === "failed" || run().status === "running"));
		assert.equal(run().projectId, "p1");
		assert.deepEqual(deps.createdSessions, []);
		assert.deepEqual(deps.sentPrompts, []);
		assert.equal(run().status, "failed");
		assert.equal(run().sessionId, undefined);
		assert.match(run().error, /排队.*项目/);

		const next = await coordinator.runNow(task.id);
		assert.ok(await waitFor(() => store.getRun(next.id).status === "running"));
		assert.equal(next.projectId, "p2");
		assert.equal(deps.createdSessions[0].projectId, "p2");
		assert.equal(deps.sentPrompts.length, 1);
		await coordinator.abortRun(next.id);
	});
}

for (const trigger of ["manual", "schedule"]) {
	test(`project switch while starting fails before creating a session (${trigger})`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-coord-starting-project-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		const deps = createMockDeps(store);
		const notifications = [];
		const gitCalls = [];
		const gitService = {
			getStatus: async (projectPath) => {
				gitCalls.push(projectPath);
				return { workingTree: [], untracked: [], merge: [], index: [] };
			},
		};
		const coordinator = new AutomationRunCoordinator({
			...deps,
			gitService,
			getLocale: () => "zh-CN",
			notifyRunFinished: (run) => notifications.push(run),
		});
		const startingEntered = Promise.withResolvers();
		const resumeStarting = Promise.withResolvers();
		t.after(async () => {
			resumeStarting.resolve();
			coordinator.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		});
		await store.load();
		const task = await store.createTask({ name: "Weekly", projectId: "p1", prompt: "Check repo", schedule: { type: "cron", expression: "0 9 * * 1" } });
		const queued = await store.createRun({ task, trigger });
		const startup = t.mock.method(coordinator, "executeRun");
		const originalUpdateRun = store.updateRun.bind(store);
		let pausedOnce = false;
		t.mock.method(store, "updateRun", async (runId, patch, event) => {
			const updated = await originalUpdateRun(runId, patch, event);
			if (!pausedOnce && runId === queued.id && patch.status === "starting") {
				pausedOnce = true;
				startingEntered.resolve();
				await resumeStarting.promise;
			}
			return updated;
		});

		await coordinator.drainQueue();
		await startingEntered.promise;
		await store.updateTask(task.id, { projectId: "p2" });
		resumeStarting.resolve();
		await startup.mock.calls[0].result;

		const failed = store.getRun(queued.id);
		assert.equal(failed.status, "failed");
		assert.equal(failed.projectId, "p1");
		assert.equal(failed.sessionId, undefined);
		assert.match(failed.error, /排队.*项目/);
		assert.deepEqual(deps.createdSessions, []);
		assert.deepEqual(deps.sentPrompts, []);
		assert.deepEqual(gitCalls, []);
		assert.equal(notifications.length, 1);
		assert.equal(notifications[0].id, queued.id);
		assert.equal(notifications[0].status, "failed");

		const next = await coordinator.runNow(task.id);
		assert.ok(await waitFor(() => store.getRun(next.id).status === "running"));
		assert.equal(next.projectId, "p2");
		assert.equal(deps.createdSessions.length, 1);
		assert.equal(deps.createdSessions[0].projectId, "p2");
		assert.equal(deps.sentPrompts.length, 1);
		await coordinator.abortRun(next.id);
	});
}

test("disabling a scheduled task while starting skips before creating a session", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-starting-disabled-"));
	const store = new AutomationStore(join(dir, "automation.json"));
	const deps = createMockDeps(store);
	const coordinator = new AutomationRunCoordinator({ ...deps, getLocale: () => "zh-CN" });
	const startingEntered = Promise.withResolvers();
	const resumeStarting = Promise.withResolvers();
	t.after(async () => {
		resumeStarting.resolve();
		coordinator.dispose();
		await store.flush();
		await removeFixtureDir(dir);
	});
	await store.load();
	const task = await store.createTask({ name: "Weekly", projectId: "p1", prompt: "Check repo", schedule: { type: "cron", expression: "0 9 * * 1" } });
	const queued = await store.createRun({ task, trigger: "schedule" });
	const startup = t.mock.method(coordinator, "executeRun");
	const originalUpdateRun = store.updateRun.bind(store);
	let pausedOnce = false;
	t.mock.method(store, "updateRun", async (runId, patch, event) => {
		const updated = await originalUpdateRun(runId, patch, event);
		if (!pausedOnce && runId === queued.id && patch.status === "starting") {
			pausedOnce = true;
			startingEntered.resolve();
			await resumeStarting.promise;
		}
		return updated;
	});

	await coordinator.drainQueue();
	await startingEntered.promise;
	await store.updateTask(task.id, { enabled: false, projectId: "p2" });
	resumeStarting.resolve();
	await startup.mock.calls[0].result;

	const skipped = store.getRun(queued.id);
	assert.equal(skipped.status, "skipped");
	assert.equal(skipped.skippedReason, "task-disabled");
	assert.equal(skipped.projectId, "p1");
	assert.equal(skipped.sessionId, undefined);
	assert.deepEqual(deps.createdSessions, []);
	assert.deepEqual(deps.sentPrompts, []);
});

test("automation runs retain one session and distinct execution identities", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-fresh-session-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const { task, deps, coordinator, run, sessionId } = await createStartedCoordinator(store);

		coordinator.observeRuntimeEvent(
			runtimeStateEvent(sessionId, {
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		assert.equal(await waitFor(() => store.getRun(run.id)?.status === "succeeded"), true, "the first run should settle before starting the next occurrence");

		const secondRun = await coordinator.runNow(task.id, 2_000);
		assert.equal(
			await waitFor(() => {
				const persisted = store.getRun(secondRun.id);
				return deps.createdSessions.length === 1 && Boolean(persisted?.sessionId);
			}),
			true,
			"a second occurrence should bind the original session",
		);

		const secondSessionId = store.getRun(secondRun.id).sessionId;
		const persistedSecondRun = store.getRun(secondRun.id);
		assert.equal(secondSessionId, sessionId);
		assert.notEqual(secondRun.id, run.id);
		assert.equal(persistedSecondRun.taskId, task.id);
		assert.equal(persistedSecondRun.projectId, task.projectId);
		assert.equal(persistedSecondRun.sessionId, secondSessionId);

		// 第二个 run 此时还在飞行中。必须等它真的进入 running（= send 已返回、
		// tracker.target 已绑定）再收尾，两个理由：
		//   1. observeRuntimeEvent 按 tracker.target.sessionId 匹配；target 未绑定时
		//      发终态事件会直接落空，run 永远不 settle；
		//   2. executeRun 在终态之后还会继续 updateRun 写 automation.json，若此时 finally
		//      已删掉临时目录，就会产生 ENOENT 的 unhandledRejection（文件级偶发失败）。
		assert.equal(await waitFor(() => store.getRun(secondRun.id)?.status === "running"), true, "the second occurrence should reach running before terminal events are sent");
		coordinator.observeRuntimeEvent(
			runtimeStateEvent(secondSessionId, {
				isTurnActive: true,
				isExecutingTool: false,
			}),
		);
		coordinator.observeRuntimeEvent(tabStateEvent(secondSessionId, "idle"));
		assert.equal(await waitFor(() => store.getRun(secondRun.id)?.status === "succeeded"), true, "the second run should settle before the fixture directory is removed");

		coordinator.dispose();
	} finally {
		await removeFixtureDir(dir);
	}
});
// ── dispose 回归：退出路径上在飞 run 不得继续落库 ──

test("dispose() stops an in-flight run from writing to the store", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-dispose-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const task = await store.createTask(
			{
				name: "Dispose Mid-Flight",
				projectId: "p1",
				prompt: "Check repo status",
				schedule: { type: "cron", expression: "0 0 * * *" },
				budget: { timeoutMs: 60_000, maxTokens: 10_000 },
			},
			1_000,
		);

		const deps = createMockDeps(store);
		// dispatch 挂起在 await 里：run 停在 send()，精确覆盖「dispose 落在 await 中间」
		// 这个退出路径上最常见的窗口（也是临时目录被拆除后仍被写入的成因）。
		let releaseSend;
		const sendGate = new Promise((resolve) => {
			releaseSend = resolve;
		});
		const realSend = deps.sessionRuntimeCoordinator.send;
		deps.sessionRuntimeCoordinator.send = async (payload) => {
			await sendGate;
			return realSend(payload);
		};

		const coordinator = new AutomationRunCoordinator(deps);
		const run = await coordinator.enqueueRun(task, undefined, "manual", 1_050);
		assert.equal(await waitFor(() => store.getRun(run.id)?.status === "starting"), true, "the run should reach starting before dispose");

		// dispose 之后统计落库：退出时 store 目录可能已被拆除，任何写入都会变成
		// ENOENT 的 unhandledRejection（旧实现的偶发失败形态）。
		const writesAfterDispose = [];
		const realUpdateRun = store.updateRun.bind(store);
		store.updateRun = async (...args) => {
			writesAfterDispose.push(args[0]);
			return realUpdateRun(...args);
		};

		coordinator.dispose();
		releaseSend();
		await new Promise((r) => setTimeout(r, 50));

		assert.deepEqual(writesAfterDispose, [], "dispose 之后不得再落库");
		assert.equal(store.getRun(run.id).status, "starting", "in-flight run 不得被推进到 running");
	} finally {
		await removeFixtureDir(dir);
	}
});

test("dispose() blocks new work from being enqueued or dispatched", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-coord-dispose-idle-"));
	const storePath = join(dir, "automation.json");
	try {
		const store = new AutomationStore(storePath);
		await store.load(1_000);
		const task = await store.createTask(
			{
				name: "After Dispose",
				projectId: "p1",
				prompt: "Check repo status",
				schedule: { type: "cron", expression: "0 0 * * *" },
				budget: { timeoutMs: 60_000, maxTokens: 10_000 },
			},
			1_000,
		);

		const deps = createMockDeps(store);
		const coordinator = new AutomationRunCoordinator(deps);
		coordinator.dispose();

		await coordinator.enqueueRun(task, undefined, "manual", 1_050);
		await new Promise((r) => setTimeout(r, 50));

		// 队列不再 drain：既不能建会话，也不能派发提示词
		assert.equal(deps.createdSessions.length, 0, "dispose 之后不得再建会话");
		assert.equal(deps.sentPrompts.length, 0, "dispose 之后不得再派发提示词");
	} finally {
		await removeFixtureDir(dir);
	}
});

for (const [stage, failFinal] of [
	["starting", false],
	["session-created", false],
	["starting", true],
]) {
	test(`startup write failure releases the only slot (${stage}, failed terminal write: ${failFinal})`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-startup-write-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		const deps = createMockDeps(store);
		const coordinator = new AutomationRunCoordinator(deps);
		try {
			await store.load();
			const queued = async (name, now) => {
				const task = await store.createTask({ name, projectId: "p1", prompt: name, schedule: { type: "manual" } });
				return store.createRun({ task, trigger: "manual" }, now);
			};
			const first = await queued("first", 1000);
			const second = await queued("second", 2000);
			const persist = store.persist.bind(store);
			t.mock.method(store, "persist", async () => {
				const event = store.getRun(first.id).events.at(-1);
				if (event.type === stage || (failFinal && event.type === "failed")) {
					if (store.getRun(second.id).status === "queued") throw new Error("simulated write failure");
				}
				return persist();
			});
			await coordinator.drainQueue();
			assert.ok(await waitFor(() => store.getRun(second.id).status === "running"));
			assert.equal(store.getRun(first.id).status, "failed");
			assert.match(store.getRun(first.id).error, /simulated write failure/);
			assert.deepEqual(
				deps.sentPrompts.map((payload) => payload.message),
				["second"],
			);
		} finally {
			coordinator.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		}
	});
}

test("automation entry survives consecutive triggers, restart, same-name peers and concurrent dispatch", async (t) => {
	const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
	const { isDisplayableSessionRecord } = loadTsCommonJs("src/renderer/src/utils/sessionRecordDisplay.ts");
	const dir = await mkdtemp(join(tmpdir(), "pideck-entry-"));
	t.after(() => removeFixtureDir(dir));
	async function boot() {
		const store = new AutomationStore(join(dir, "automation.json"));
		await store.load();
		const catalog = new SessionCatalog(join(dir, "sessions.json"));
		await catalog.load();
		const deps = createMockDeps(store);
		deps.catalog = catalog;
		const contexts = [];
		const sessions = new Map();
		const send = deps.sessionRuntimeCoordinator.send;
		deps.sessionRuntimeCoordinator.send = async (payload) => {
			const messages = sessions.get(payload.sessionId) ?? [];
			messages.push({ id: "q", role: "user", text: payload.message, timestamp: Date.now() });
			contexts.push(messages.map((m) => m.text));
			messages.push({ id: "a", role: "assistant", text: "reply " + payload.message, timestamp: Date.now(), stopReason: "stop" });
			sessions.set(payload.sessionId, messages);
			return send(payload);
		};
		deps.sessionRuntimeCoordinator.getRuntimeMessages = (sessionId) => ({ target: { sessionId, agentId: "agent-123", runtimeGeneration: 1 }, value: sessions.get(sessionId) });
		const stop = deps.sessionRuntimeCoordinator.stopRuntime;
		deps.sessionRuntimeCoordinator.stopRuntime = async (target) => {
			sessions.delete(target.sessionId);
			return stop(target);
		};
		const runner = new AutomationRunCoordinator(deps);
		const records = () => Array.from(catalog.listEntries()).map((entry) => catalog.getRecord(entry.id));
		const view = () =>
			records()
				.filter(isDisplayableSessionRecord)
				.map((r) => r.id);
		const finish = async (run) => {
			assert.ok(await waitFor(() => store.getRun(run.id)?.status === "running"));
			const id = store.getRun(run.id).sessionId;
			runner.observeRuntimeEvent(runtimeStateEvent(id, { isTurnActive: true, isExecutingTool: false }));
			runner.observeRuntimeEvent(tabStateEvent(id, "idle"));
			assert.ok(await waitFor(() => store.getRun(run.id)?.status === "succeeded"));
			return id;
		};
		return { runner, store, catalog, view, records, finish, deps, contexts };
	}
	const input = { projectId: "p1", name: "Same", prompt: "one", schedule: { type: "cron", expression: "0 0 * * *" } };
	const a = await boot();
	t.after(() => a.runner.dispose());
	const task = await a.store.createTask(input);
	const firstRun = await a.runner.runNow(task.id);
	const first = await a.finish(firstRun);
	const key = a.view()[0];
	await assert.rejects(a.catalog.saveAutomationTurn(first, firstRun.id, [{ id: "replacement", role: "assistant", text: "overwrite" }]), { code: "EEXIST" });
	assert.equal((await a.catalog.readAutomationTurns(first, firstRun.id))[1].text, "reply one");
	assert.ok(key);
	const changed = await a.store.updateTask(task.id, { prompt: "two" });
	const secondRun = await a.runner.enqueueRun(changed, Date.now(), "schedule");
	const second = await a.finish(secondRun);
	assert.deepEqual({ persistentSessions: a.records().length, visibleEntries: a.view().length, runs: a.store.listRuns().length, sameId: first === second }, { persistentSessions: 1, visibleEntries: 1, runs: 2, sameId: true });
	assert.deepEqual(a.view(), [first]);
	assert.deepEqual(
		a.deps.sentPrompts.map((p) => [p.sessionId, p.message]),
		[
			[first, "one"],
			[second, "two"],
		],
	);
	a.runner.dispose();
	const b = await boot();
	t.after(() => b.runner.dispose());
	assert.deepEqual(b.view(), [first]);
	const read = async (runId) => Array.from(await b.catalog.readAutomationTurns(first, runId), (m) => m.text);
	const firstResult = await read(firstRun.id);
	const secondResult = await read(secondRun.id);
	function checkTurns(a, b, contexts) {
		assert.deepEqual(a, ["one", "reply one"]);
		assert.deepEqual(b, ["two", "reply two"]);
		assert.deepEqual(contexts, [["one"], ["two"]]);
	}
	checkTurns(firstResult, secondResult, a.contexts);
	assert.throws(() => checkTurns(secondResult, secondResult, a.contexts), assert.AssertionError);
	assert.throws(() => checkTurns(firstResult, secondResult, [["one"], ["one", "two"]]), assert.AssertionError);
	assert.equal(b.records().length, 1);
	const third = await b.finish(await b.runner.runNow(task.id));
	assert.equal(third, first);
	assert.deepEqual(b.view(), [first]);
	const other = await b.store.createTask(input);
	await b.finish(await b.runner.runNow(other.id));
	assert.equal(new Set(b.view()).size, 2);
	const both = await Promise.all([b.runner.runNow(task.id), b.runner.enqueueRun(changed, Date.now(), "schedule")]);
	assert.equal(both.filter((r) => r.skippedReason === "task-already-running").length, 1);
	await b.finish(both.find((r) => r.status === "queued"));
	assert.equal(b.view().length, 2);
	assert.equal(b.store.listRuns().length, 6);
	assert.equal(b.records().length, 2);
	assert.equal(
		new Set(
			b.store
				.listRuns()
				.map((r) => r.sessionId)
				.filter(Boolean),
		).size,
		2,
	);
	const failure = await b.runner.runNow(task.id);
	assert.ok(await waitFor(() => b.store.getRun(failure.id)?.status === "running"));
	b.runner.observeRuntimeEvent(tabStateEvent(first, "error"));
	assert.ok(await waitFor(() => b.store.getRun(failure.id)?.status === "failed"));
	const retry = await b.runner.runNow(task.id);
	assert.equal(await b.finish(retry), first);
	assert.deepEqual(await read(failure.id), ["two", "reply two"]);
	assert.deepEqual(await read(retry.id), ["two", "reply two"]);
	assert.deepEqual(await read(firstRun.id), ["one", "reply one"]);
	assert.deepEqual(b.contexts.at(-1), ["two"]);
	assert.equal(b.records().length, 2);
	const differentProject = await b.catalog.createDraft({ projectId: "p2", source: "pi", environment: "native", title: input.name, backend: "pi", automationRun: { id: "isolated", projectId: "p2", taskId: task.id, queuedAt: Date.now() } });
	assert.notEqual(differentProject.id, first);
	assert.equal(b.records().length, 3);
});

for (const result of ["early", "wrong-generation", "wrong-agent", "reject", "unknown", "budget", "cancel", "switch-on-save", "detach-on-save", "error"]) {
	test("automation waits for dispatch ownership: " + result, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-early-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		await store.load();
		const deps = createMockDeps(store);
		const runner = new AutomationRunCoordinator(deps);
		const entered = Promise.withResolvers(),
			ack = Promise.withResolvers();
		const startup = t.mock.method(runner, "executeRun");
		const saved = [];
		let current;
		deps.catalog.saveAutomationTurn = async (sid, id, messages) => {
			saved.push([sid, id, messages[0].text]);
			if (result === "detach-on-save") current = undefined;
			if (result === "switch-on-save") current = { ...current, runtimeGeneration: 2 };
		};
		deps.sessionRuntimeCoordinator.getTarget = () => current;
		deps.sessionRuntimeCoordinator.send = async ({ sessionId }) => {
			current = { sessionId, agentId: "agent-123", runtimeGeneration: 1 };
			entered.resolve(sessionId);
			return ack.promise;
		};
		try {
			const task = await store.createTask({ projectId: "p1", name: "early", prompt: "run", schedule: { type: "manual" }, budget: { maxTokens: 10 } });
			const run = await runner.runNow(task.id);
			const sid = await entered.promise;
			const emit = (event) => runner.observeRuntimeEvent(event);
			const other = result === "wrong-agent" ? { agentId: "other" } : { runtimeGeneration: 2 };
			for (const status of ["running", "idle"]) emit({ ...tabStateEvent(sid, status), ...other });
			emit({ ...runtimeStateEvent(sid, { inputTokens: 99, outputTokens: 1 }), ...other });
			if (!result.startsWith("wrong")) {
				emit(tabStateEvent(sid, "running"));
				if (result === "budget") emit(runtimeStateEvent(sid, { inputTokens: 9, outputTokens: 1 }));
				if (result === "error") emit(tabStateEvent(sid, "error", { error: "early failure" }));
				emit(tabStateEvent(sid, "idle"));
			}
			await store.flush();
			assert.equal(store.getRun(run.id).status, "starting");
			assert.equal(deps.abortedTargets.length, 0);
			if (result === "cancel") await runner.abortRun(run.id);
			const refused = result === "reject" || result === "unknown";
			ack.resolve(refused ? { accepted: false, delivery: result === "reject" ? "rejected" : "unknown", error: "no ack" } : { accepted: true, ...current });
			await startup.mock.calls[0].result;
			if (result.startsWith("wrong")) {
				assert.equal(store.getRun(run.id).status, "running");
				emit(tabStateEvent(sid, "idle"));
				assert.equal(store.getRun(run.id).status, "running");
				emit(tabStateEvent(sid, "running"));
				emit(tabStateEvent(sid, "idle"));
			}
			const expected = refused || result === "error" ? "failed" : result === "budget" ? "budget-exhausted" : result === "cancel" ? "aborted" : "succeeded";
			assert.ok(await waitFor(() => store.getRun(run.id).status === expected), store.getRun(run.id).status);
			await store.flush();
			assert.equal(deps.abortedTargets.length, Number(["budget", "cancel"].includes(result)));
			assert.equal(deps.stoppedTargets.length, Number(!refused && result !== "switch-on-save" && result !== "detach-on-save"));
			if (refused || result === "cancel") assert.deepEqual(saved, []);
			else assert.deepEqual(saved, [[sid, run.id, "done"]]);
		} finally {
			ack.resolve({ accepted: false });
			runner.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		}
	});
}

for (const first of ["idle", "error", "budget", "cancel", "stale"]) {
	test("first owned decision during prompt-accepted persistence: " + first, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-accepting-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		await store.load();
		const deps = createMockDeps(store);
		const runner = new AutomationRunCoordinator(deps);
		const entered = Promise.withResolvers(),
			release = Promise.withResolvers();
		const update = store.updateRun.bind(store);
		const save = t.mock.method(deps.catalog, "saveAutomationTurn");
		t.mock.method(store, "updateRun", async (id, patch, event) => {
			if (event?.type === "prompt-accepted") {
				entered.resolve();
				await release.promise;
			}
			return update(id, patch, event);
		});
		try {
			const task = await store.createTask({ projectId: "p1", name: "settle", prompt: "run", schedule: { type: "manual" }, budget: { maxTokens: 10 } });
			const run = await runner.runNow(task.id);
			await entered.promise;
			const sid = store.getRun(run.id).sessionId;
			const emit = (event) => runner.observeRuntimeEvent(event);
			emit(tabStateEvent(sid, "running"));
			if (first === "stale") emit({ ...tabStateEvent(sid, "idle"), runtimeGeneration: 0 });
			if (first === "budget") emit(runtimeStateEvent(sid, { inputTokens: 10, outputTokens: 1 }));
			if (first === "error" || first === "idle") emit(tabStateEvent(sid, first));
			const cancelled = runner.abortRun(run.id);
			emit(tabStateEvent(sid, "idle"));
			release.resolve();
			const expected = { idle: "succeeded", error: "failed", budget: "budget-exhausted", cancel: "aborted", stale: "aborted" }[first];
			assert.equal(await cancelled, expected === "aborted");
			assert.ok(await waitFor(() => store.getRun(run.id).status === expected), store.getRun(run.id).status);
			await store.flush();
			assert.equal(save.mock.calls.length, 1);
			assert.equal(deps.stoppedTargets.length, 1);
			assert.equal(deps.abortedTargets.length, Number(["aborted", "budget-exhausted"].includes(expected)));
		} finally {
			release.resolve();
			runner.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		}
	});
}

for (const failure of ["missing", "save", "rebound", "swap-during-retry"])
	test("next execution recovers only its previous diagnostic runtime: " + failure, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "recover-run-"));
		const store = new AutomationStore(join(dir, "automation.json"));
		await store.load();
		const { deps, coordinator, task, run, sessionId } = await createStartedCoordinator(store);
		t.after(async () => {
			coordinator.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		});
		const current = deps.sessionRuntimeCoordinator.getTarget(sessionId);
		let saves = 0;
		const stop = deps.sessionRuntimeCoordinator.stopRuntime;
		let binding = current;
		deps.sessionRuntimeCoordinator.getTarget = () => binding;
		deps.sessionRuntimeCoordinator.stopRuntime = async (target) => {
			await stop(target);
			binding = undefined;
			return { ok: true };
		};
		deps.catalog.saveAutomationTurn = async (sid, id) => {
			assert.equal(id, run.id);
			if (++saves === 1) throw Error("disk full");
			if (failure === "swap-during-retry") binding = { ...current, runtimeGeneration: 2 };
		};
		if (failure === "missing") deps.sessionRuntimeCoordinator.getRuntimeMessages = () => undefined;
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "running"));
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await waitForRun(store, run.id, "failed");
		assert.equal(deps.stoppedTargets.length, 0);
		if (failure === "rebound") binding = { ...current, runtimeGeneration: 2 };
		const send = deps.sessionRuntimeCoordinator.send;
		deps.sessionRuntimeCoordinator.send = async (payload) => (binding ? { accepted: false, delivery: "rejected", error: "busy" } : send(payload));
		const next = await coordinator.runNow(task.id);
		assert.ok(await waitFor(() => ["failed", "running"].includes(store.getRun(next.id)?.status)));
		assert.equal(store.getRun(next.id).status, failure === "rebound" || failure === "swap-during-retry" ? "failed" : "running");
		assert.equal(saves, failure === "save" || failure === "swap-during-retry" ? 2 : failure === "missing" ? 0 : 1);
		assert.equal(deps.stoppedTargets.length, failure === "rebound" || failure === "swap-during-retry" ? 0 : 1);
	});

for (const mode of ["empty", "missing", "busy", "write-error"]) {
	test("retry never discards a failed capture: " + mode, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), "pideck-retry47-"));

		const store = new AutomationStore(join(dir, "automation.json"));
		await store.load(1000);
		const { task, deps, coordinator, run, sessionId } = await createStartedCoordinator(store);
		t.after(async () => {
			coordinator.dispose();
			await store.flush();
			await removeFixtureDir(dir);
		});
		let saved = [];
		deps.catalog.saveAutomationTurn = async () => {
			throw Error("write failed");
		};
		coordinator.observeRuntimeEvent(runtimeStateEvent(sessionId, { isTurnActive: true, isExecutingTool: false }));
		coordinator.observeRuntimeEvent(tabStateEvent(sessionId, "idle"));
		await waitForRun(store, run.id, "failed");
		assert.equal(deps.stoppedTargets.length, 0);
		const rt = deps.sessionRuntimeCoordinator,
			original = rt.getRuntimeMessages;
		if (mode !== "write-error") deps.catalog.saveAutomationTurn = async (_, id, rows) => saved.push([id, rows]);
		if (mode === "empty") rt.getRuntimeMessages = (id) => ({ ...original(id), value: [] });
		if (mode === "missing") rt.getRuntimeMessages = () => undefined;
		if (mode === "busy") deps.setRuntimeState({ isTurnActive: true });
		const second = await coordinator.enqueueRun(task, undefined, "manual", Date.now());
		await waitFor(() => ["running", "failed", "skipped"].includes(store.getRun(second.id)?.status));
		assert.equal(store.getRun(second.id)?.status, "failed");
		assert.equal(deps.stoppedTargets.length, 0);
		assert.equal(deps.sentPrompts.length, 1);
		assert.equal(saved.length, 0);
		rt.getRuntimeMessages = original;
		deps.setRuntimeState({ isTurnActive: false });
		deps.catalog.saveAutomationTurn = async (_, id, rows) => saved.push([id, rows]);
		const third = await coordinator.enqueueRun(task, undefined, "manual", Date.now() + 1);
		await waitForRun(store, third.id, "running");
		assert.deepEqual(
			saved.map(([id]) => id),
			[run.id],
		);
		assert.equal(deps.stoppedTargets.length, 1);
		assert.equal(deps.sentPrompts.length, 2);
	});
}

for (const mode of ["complete", "abort", "retry", "reject"])
	test("manual binding and scheduled execution stay separate: " + mode, async (t) => {
		const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
		const root = await mkdtemp(join(tmpdir(), "automation-parallel-"));
		const catalog = new SessionCatalog(join(root, "catalog.json"));
		const store = new AutomationStore(join(root, "automation.json"));
		await catalog.load();
		await store.load();
		const task = await store.createTask({ projectId: "p1", name: "manual", prompt: "scheduled", schedule: { type: "manual" } });
		const owner = await catalog.createDraft({ projectId: "p1", title: "manual", environment: "native", permissionPreset: "manual-only", automationRun: { id: "old", taskId: task.id, projectId: "p1", queuedAt: 1 } });
		const deps = createMockDeps(store);
		deps.catalog = catalog;
		const runtime = deps.sessionRuntimeCoordinator;
		runtime.hasManualBinding = (id) => id === owner.id;
		runtime.hasBoundRuntime = (id) => id === owner.id;
		const dispatch = runtime.send;
		let address;
		runtime.send = async (input) => {
			address = input.sessionId;
			assert.notEqual(address, owner.id);
			assert.equal(catalog.automationParent(address), owner.id);
			return mode === "reject" ? { accepted: false, delivery: "rejected", error: "denied" } : dispatch(input);
		};
		const get = runtime.getRuntimeMessages;
		runtime.getRuntimeMessages = (id) => {
			assert.notEqual(id, owner.id);
			return get(id);
		};
		const writes = [];
		const save = catalog.saveAutomationTurn.bind(catalog);
		catalog.saveAutomationTurn = async (id, run, rows) => {
			writes.push([id, run]);
			if (mode === "retry" && writes.length === 1) throw Error("temporary save failure");
			return save(id, run, rows);
		};
		const runner = new AutomationRunCoordinator(deps);
		t.after(async () => {
			runner.dispose();
			await store.flush();
			await removeFixtureDir(root);
		});
		const run = await runner.runNow(task.id);
		await waitForRun(store, run.id, mode === "reject" ? "failed" : "running");
		assert.equal(store.getRun(run.id).sessionId, owner.id);
		assert.equal(catalog.get(owner.id).permissionPreset, "manual-only");
		assert.equal(catalog.listEntries().length, 1);
		if (mode === "reject") {
			assert.equal(catalog.get(address), undefined);
			return;
		}
		assert.equal(runner.isAutomationSession(address), true);
		assert.equal(runner.isAutomationSession(owner.id), false);
		runner.observeRuntimeEvent(tabStateEvent(owner.id, "running"));
		runner.observeRuntimeEvent(tabStateEvent(owner.id, "idle"));
		assert.equal(store.getRun(run.id).status, "running");
		const first = address;
		if (mode === "abort") await runner.abortRun(run.id);
		else {
			runner.observeRuntimeEvent(tabStateEvent(first, "running"));
			runner.observeRuntimeEvent(tabStateEvent(first, "idle"));
		}
		await waitForRun(store, run.id, mode === "abort" ? "aborted" : mode === "retry" ? "failed" : "succeeded");
		if (mode === "retry") {
			assert.equal(deps.stoppedTargets.length, 0);
			const next = await runner.runNow(task.id);
			await waitForRun(store, next.id, "running");
			assert.notEqual(first, address);
			await runner.abortRun(next.id);
		}
		assert.deepEqual(writes[0], [owner.id, run.id]);
		assert.equal(catalog.get(first), undefined);
		assert.equal(deps.stoppedTargets[0].sessionId, first);
		assert.ok(deps.abortedTargets.every((x) => x.sessionId !== owner.id));
		assert.ok(deps.stoppedTargets.every((x) => x.sessionId !== owner.id));
	});

for (const mode of ["retry", "stop-failed", "replaced", "still-failing"]) {
	test("task project changes preserve the previous execution owner: " + mode, async (t) => {
		const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
		const root = await mkdtemp(join(tmpdir(), "pideck-move-"));
		const catalog = new SessionCatalog(join(root, "catalog.json"));
		const store = new AutomationStore(join(root, "runs.json"));
		await catalog.load();
		await store.load();
		const deps = createMockDeps(store);
		deps.catalog = catalog;
		const runner = new AutomationRunCoordinator(deps);
		t.after(async () => {
			runner.dispose();
			await store.flush();
			await removeFixtureDir(root);
		});
		const task = await store.createTask({ projectId: "p1", name: "move", prompt: "synthetic", schedule: { type: "manual" } });
		const first = await runner.runNow(task.id);
		await waitForRun(store, first.id, "running");
		const owner = store.getRun(first.id).sessionId;
		const saves = [],
			stops = [];
		const save = catalog.saveAutomationTurn.bind(catalog);
		catalog.saveAutomationTurn = async (sid, id, rows) => {
			saves.push([sid, id]);
			if (mode === "still-failing" || (mode !== "stop-failed" && saves.length === 1)) throw Error("disk busy");
			await save(sid, id, rows);
		};
		const rt = deps.sessionRuntimeCoordinator;
		rt.stopRuntime = async (target) => {
			stops.push(target);
			return { ok: mode !== "stop-failed" || stops.length > 1 };
		};
		runner.observeRuntimeEvent(tabStateEvent(owner, "running"));
		runner.observeRuntimeEvent(tabStateEvent(owner, "idle"));
		await waitForRun(store, first.id, mode === "stop-failed" ? "succeeded" : "failed");
		if (mode === "replaced") rt.getTarget = (sessionId) => ({ sessionId, agentId: "different", runtimeGeneration: 2 });
		await store.updateTask(task.id, { projectId: "p2" });
		const next = await runner.runNow(task.id);
		await waitForRun(store, next.id, mode === "still-failing" ? "failed" : "running");
		assert.equal(stops.length, mode === "stop-failed" ? 2 : mode === "retry" ? 1 : 0);
		assert.ok(stops.every((t) => t.sessionId === owner && t.runtimeGeneration === 1));
		assert.equal(saves.length, mode === "stop-failed" || mode === "replaced" ? 1 : 2);
		assert.ok(saves.every(([sid, id]) => sid === owner && id === first.id));
		assert.equal(runner.retained.has(task.id), mode === "still-failing");
		if (mode === "still-failing") {
			assert.equal(deps.sentPrompts.length, 1);
			assert.doesNotMatch(store.getRun(next.id).error, /disk busy/);
			return;
		}
		assert.notEqual(store.getRun(next.id).sessionId, owner);
		assert.equal(catalog.get(store.getRun(next.id).sessionId).projectId, "p2");
	});
}

test("deleting an automation owner prevents retries from reading or recreating its transcript", async (t) => {
	const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
	const root = await mkdtemp(join(tmpdir(), "pideck-deleted-owner-"));
	const catalog = new SessionCatalog(join(root, "catalog.json"));
	const store = new AutomationStore(join(root, "runs.json"));
	await catalog.load();
	await store.load();
	const deps = createMockDeps(store);
	const runner = new AutomationRunCoordinator({ ...deps, catalog });
	t.after(async () => {
		runner.dispose();
		await store.flush();
		await removeFixtureDir(root);
	});
	const task = await store.createTask({ projectId: "p1", name: "old", prompt: "synthetic", schedule: { type: "manual" } });
	const first = await runner.runNow(task.id);
	await waitForRun(store, first.id, "running");
	const owner = store.getRun(first.id).sessionId;
	const save = t.mock.method(catalog, "saveAutomationTurn", async () => {
		throw Error("temporary write failure");
	});
	const read = t.mock.method(deps.sessionRuntimeCoordinator, "getRuntimeMessages");
	runner.observeRuntimeEvent(tabStateEvent(owner, "running"));
	runner.observeRuntimeEvent(tabStateEvent(owner, "idle"));
	await waitForRun(store, first.id, "failed");
	await catalog.remove(owner);
	assert.equal(catalog.get(owner), undefined);
	const next = await runner.runNow(task.id);
	await waitForRun(store, next.id, "failed");
	assert.equal(read.mock.callCount(), 1);
	assert.equal(save.mock.callCount(), 1);
	assert.equal(catalog.get(owner), undefined);
	assert.equal(deps.sentPrompts.length, 1);
	assert.equal(deps.stoppedTargets.length, 0);
	assert.equal(runner.retained.has(task.id), true);
});
test("finished notification receives only the original run after task rename and project change", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pideck-notify-"));
	const store = new AutomationStore(join(root, "runs.json"));
	await store.load();
	const deps = createMockDeps(store),
		notices = [];
	const runner = new AutomationRunCoordinator({ ...deps, notifyRunFinished: (...args) => notices.push(args) });
	t.after(async () => {
		runner.dispose();
		await store.flush();
		await removeFixtureDir(root);
	});
	const task = await store.createTask({ projectId: "p1", name: "old", prompt: "synthetic", schedule: { type: "manual" } });
	const run = await runner.runNow(task.id);
	await waitForRun(store, run.id, "running");
	const sid = store.getRun(run.id).sessionId;
	await store.updateTask(task.id, { projectId: "p2", name: "new" });
	runner.observeRuntimeEvent(tabStateEvent(sid, "running"));
	runner.observeRuntimeEvent(tabStateEvent(sid, "error", { error: "synthetic failure" }));
	await waitForRun(store, run.id, "failed");
	assert.equal(notices.length, 1);
	assert.equal(notices[0].length, 1);
	const [notice] = notices[0];
	assert.deepEqual([notice.taskName, notice.projectId, notice.sessionId], ["old", "p1", sid]);
});

for (const change of ["move", "delete", "edit", "inherit"]) {
	test("clean runs keep their dispatch policy after " + change, async (t) => {
		const root = await mkdtemp(join(tmpdir(), "pideck-quiet-"));
		const store = new AutomationStore(join(root, "runs.json"));
		await store.load();
		const quiet = change === "edit" || change === "inherit";
		const notices = [];
		const runner = new AutomationRunCoordinator({ ...createMockDeps(store), notifyRunFinished: (run) => notices.push(run.id), readRunOutcome: () => ({ outcome: "clean" }) });
		t.after(async () => {
			runner.dispose();
			await store.flush();
			await removeFixtureDir(root);
		});
		const task = await store.createTask({ projectId: "p1", name: "original", prompt: "test", schedule: { type: "manual" }, quietWhenClean: change === "inherit" ? undefined : quiet });
		const run = await runner.runNow(task.id);
		await waitForRun(store, run.id, "running");
		const sid = store.getRun(run.id).sessionId;
		if (change === "delete") await store.deleteTask(task.id);
		else if (change === "inherit") await store.updateSettings({ quietWhenClean: false });
		else await store.updateTask(task.id, { quietWhenClean: !quiet, ...(change === "move" ? { projectId: "p2" } : {}) });
		runner.observeRuntimeEvent(tabStateEvent(sid, "running"));
		runner.observeRuntimeEvent(tabStateEvent(sid, "idle"));
		await waitForRun(store, run.id, "succeeded");
		assert.deepEqual(notices, quiet ? [] : [run.id]);
		assert.equal(store.getRun(run.id).readAt != null, quiet);
	});
}
