import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

/**
 * 加载生产模块：统一走 createTsSandbox（相对 import 自动按源文件目录解析）。
 * imports 的键是源码里写的 specifier，与 createTsSandbox 的 stubs 同语义。
 */
/**
 * 加载生产模块：统一走 createTsSandbox（相对 import 自动按源文件目录解析）。
 * imports 的键是源码里写的 specifier，与 createTsSandbox 的 stubs 同语义。
 */
function compileModule(filePath, imports = {}) {
	return createTsSandbox({ stubs: imports })(filePath);
}
function loadCoordinator() {
	const identity = compileModule("src/shared/sessionIdentity.ts");
	return compileModule("src/main/sessions/SessionRuntimeCoordinator.ts", {
		"../../shared/sessionIdentity": identity,
		// rewind 校验纯函数在 Coordinator 里运行时 import（isRewindCheckpointId/isRewindRestoreScope）；
		// 本测试不触发 rewind 方法，空桩满足加载契约。
		"../../shared/types": {},
	});
}

function deferred() {
	let resolve;
	const promise = new Promise((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

function makeHarness() {
	const records = new Set(["old-session", "clone-session", "fork-session", "switch-session"]);
	const tabs = [
		{
			id: "agent-1",
			projectId: "project-1",
			title: "Origin",
			status: "idle",
			sessionPath: "C:/sessions/old.jsonl",
			sessionSource: "pi",
			sessionEnvironment: "native",
			createdAt: 1,
		},
	];
	const catalog = {
		get: (sessionId) => (records.has(sessionId) ? { id: sessionId } : undefined),
		getLocator: () => undefined,
		attachRuntime: async () => undefined,
	};
	const agents = {
		list: () => tabs,
		publishRuntimeState: async () => undefined,
	};
	return { catalog, agents, records, tabs };
}

for (const operation of ["clone", "fork", "switch"]) {
	test(`${operation} success detaches old Session, blocks bridge, and binds one target`, async () => {
		const { SessionRuntimeCoordinator } = loadCoordinator();
		const harness = makeHarness();
		const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
		assert.equal(coordinator.bindExistingAgent("old-session", "agent-1"), 1);
		const order = [];
		const targetSessionId = `${operation}-session`;
		const result = await coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => {
				order.push("operation");
				assert.equal(coordinator.getSessionId("agent-1"), undefined);
				assert.equal(coordinator.getRuntimeBinding("agent-1"), undefined);
				return { text: operation };
			},
			resolveTargetSessionId: async () => targetSessionId,
			canRestoreOrigin: () => false,
			onDetached: (binding) => {
				order.push("detach");
				assert.equal(binding.sessionId, "old-session");
			},
			onAttached: (binding) => {
				order.push("attach");
				assert.equal(binding.sessionId, targetSessionId);
			},
			onRestored: () => order.push("restore"),
		});
		assert.equal(result.targetSessionId, targetSessionId);
		assert.deepEqual(order, ["detach", "operation", "attach"]);
		assert.equal(coordinator.getSessionId("agent-1"), targetSessionId);
		assert.equal(coordinator.getAgentId("old-session"), undefined);
		assert.equal(coordinator.getAgentId(targetSessionId), "agent-1");
	});
}

test("fork replacement reapplies the selected provider and thinking before publishing target state", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const model = { provider: "selected-provider", modelId: "selected-model", modelName: "Selected model" };
	harness.catalog.get = (sessionId) => (harness.records.has(sessionId) ? { id: sessionId, model, thinkingLevel: "high" } : undefined);
	let actualProvider = "old-provider";
	const order = [];
	harness.agents.setModel = async (_agentId, provider, modelId) => {
		assert.equal(modelId, model.modelId);
		actualProvider = provider;
		order.push("model");
	};
	harness.agents.setThinking = async (_agentId, level) => {
		assert.equal(level, "high");
		order.push("thinking");
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	await coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () => {
			// pi /fork restores model_change from the source branch, not the recent catalog selection.
			actualProvider = "old-provider";
			return { text: "resend" };
		},
		resolveTargetSessionId: async () => "fork-session",
		canRestoreOrigin: () => false,
		onDetached: () => undefined,
		onAttached: () => {
			order.push("attached");
			assert.equal(actualProvider, model.provider);
		},
		onRestored: () => assert.fail("successful fork must not restore origin"),
	});
	assert.deepEqual(order, ["model", "thinking", "attached"]);
});

test("returning to a previously applied target invalidates its same-agent preference cache", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const model = { provider: "selected-provider", modelId: "selected-model" };
	harness.catalog.get = (sessionId) => (harness.records.has(sessionId) ? { id: sessionId, model } : undefined);
	let actualProvider = "old-provider";
	let applications = 0;
	harness.agents.setModel = async (_agentId, provider) => {
		actualProvider = provider;
		applications += 1;
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("fork-session", "agent-1");
	assert.equal((await coordinator.activateRuntime("fork-session")).ok, true);
	coordinator.bindExistingAgent("old-session", "agent-1");
	await coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () => {
			actualProvider = "old-provider";
			return {};
		},
		resolveTargetSessionId: async () => "fork-session",
		canRestoreOrigin: () => false,
		onDetached: () => undefined,
		onAttached: () => assert.equal(actualProvider, model.provider),
		onRestored: () => assert.fail("successful replacement must not restore origin"),
	});
	assert.equal(applications, 2);
});

test("replacement preference failure stays detached and never publishes a misleading model", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	harness.catalog.get = (sessionId) => (harness.records.has(sessionId) ? { id: sessionId, model: { provider: "selected", modelId: "model" } } : undefined);
	harness.agents.setModel = async () => {
		throw new Error("provider unavailable");
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => ({}),
			resolveTargetSessionId: async () => "fork-session",
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => assert.fail("failed preferences must not publish target state"),
			onRestored: () => assert.fail("fork changed identity; cannot restore origin"),
		}),
		/provider unavailable/,
	);
	assert.equal(coordinator.getSessionId("agent-1"), undefined);
});

test("replacement failure restores the old binding when identity is unchanged", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	assert.equal(coordinator.bindExistingAgent("old-session", "agent-1"), 1);
	const order = [];
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => {
				order.push("operation");
				throw new Error("replacement failed");
			},
			resolveTargetSessionId: async () => "switch-session",
			canRestoreOrigin: () => true,
			onDetached: () => order.push("detach"),
			onAttached: () => order.push("attach"),
			onRestored: (binding) => {
				order.push("restore");
				assert.equal(binding.sessionId, "old-session");
				assert.equal(binding.runtimeGeneration, 3);
			},
		}),
		/replacement failed/,
	);
	assert.deepEqual(order, ["detach", "operation", "restore"]);
	assert.equal(coordinator.getSessionId("agent-1"), "old-session");
	assert.equal(coordinator.getRuntimeBinding("agent-1").runtimeGeneration, 3);
});

test("replacement failure after identity changes fails closed without restoring origin", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	let restored = 0;
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => {
				harness.tabs[0].sessionPath = "C:/sessions/changed.jsonl";
				throw new Error("replacement failed after switch");
			},
			resolveTargetSessionId: async () => "switch-session",
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => assert.fail("failed replacement must not attach"),
			onRestored: () => {
				restored += 1;
			},
		}),
		/replacement failed after switch/,
	);
	assert.equal(restored, 0);
	assert.equal(coordinator.getSessionId("agent-1"), undefined);
	assert.equal(coordinator.getAgentId("old-session"), undefined);
});

test("target resolver failure after tab path changes fails closed without restoring origin", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	let restored = 0;
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => {
				harness.tabs[0].sessionPath = "C:/sessions/switched.jsonl";
				return { text: "switched" };
			},
			resolveTargetSessionId: async () => {
				throw new Error("target catalog failed");
			},
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => assert.fail("failed target resolver must not attach"),
			onRestored: () => {
				restored += 1;
			},
		}),
		/target catalog failed/,
	);
	assert.equal(restored, 0);
	assert.equal(coordinator.getSessionId("agent-1"), undefined);
	assert.equal(coordinator.getAgentId("old-session"), undefined);
});

test("attached snapshot failure keeps the committed target binding and never restores origin", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	let restored = 0;
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => ({ text: "clone" }),
			resolveTargetSessionId: async () => "clone-session",
			canRestoreOrigin: () => true,
			onDetached: () => undefined,
			onAttached: () => {
				throw new Error("snapshot emit failed");
			},
			onRestored: () => {
				restored += 1;
			},
		}),
		/snapshot emit failed/,
	);
	assert.equal(restored, 0);
	assert.equal(coordinator.getSessionId("agent-1"), "clone-session");
	assert.equal(coordinator.getAgentId("clone-session"), "agent-1");
	assert.equal(coordinator.getAgentId("old-session"), undefined);
});

test("target active binding conflict fails closed without orphaning the existing target agent", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	harness.tabs.push({
		id: "agent-2",
		projectId: "project-1",
		title: "Clone",
		status: "idle",
		sessionPath: "C:/sessions/clone.jsonl",
		sessionSource: "pi",
		sessionEnvironment: "native",
		createdAt: 2,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	coordinator.bindExistingAgent("clone-session", "agent-2");
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => ({ text: "clone" }),
			resolveTargetSessionId: async () => "clone-session",
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => assert.fail("target conflict must not attach"),
			onRestored: () => assert.fail("changed identity must fail closed"),
		}),
		/target already bound/,
	);
	assert.equal(coordinator.getSessionId("agent-1"), undefined);
	assert.equal(coordinator.getSessionId("agent-2"), "clone-session");
	assert.equal(coordinator.getAgentId("clone-session"), "agent-2");
	assert.equal(coordinator.getAgentId("old-session"), undefined);
});

test("target origin reservation conflict fails closed and preserves the existing replacement", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	harness.tabs.push({
		id: "agent-2",
		projectId: "project-1",
		title: "Clone",
		status: "idle",
		sessionPath: "C:/sessions/clone.jsonl",
		sessionSource: "pi",
		sessionEnvironment: "native",
		createdAt: 2,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	coordinator.bindExistingAgent("clone-session", "agent-2");
	let releaseSecond;
	const secondReplacement = coordinator.replaceBoundRuntime({
		agentId: "agent-2",
		replace: async () =>
			new Promise((resolve) => {
				releaseSecond = () => resolve({ cancelled: true });
			}),
		resolveTargetSessionId: async () => "fork-session",
		canRestoreOrigin: () => assert.fail("cancelled replacement restores without identity callback"),
		onDetached: () => undefined,
		onAttached: () => assert.fail("held replacement must be cancelled"),
		onRestored: () => undefined,
	});
	await Promise.resolve();

	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => ({ text: "clone" }),
			resolveTargetSessionId: async () => "clone-session",
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => assert.fail("reserved target must not attach"),
			onRestored: () => assert.fail("changed identity must fail closed"),
		}),
		/reservation conflict/,
	);
	assert.equal(coordinator.getSessionId("agent-1"), undefined);
	assert.equal(coordinator.getSessionId("agent-2"), undefined);
	assert.equal(coordinator.getAgentId("clone-session"), undefined);
	releaseSecond();
	await secondReplacement;
	assert.equal(coordinator.getSessionId("agent-2"), "clone-session");
});

test("concurrent replacements competing for the same target allow only one binding", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	harness.tabs.push({ id: "agent-2", status: "idle", createdAt: 2 });
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	coordinator.bindExistingAgent("fork-session", "agent-2");

	const results = await Promise.allSettled([
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => ({ text: "first" }),
			resolveTargetSessionId: async () => "switch-session",
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => undefined,
			onRestored: () => assert.fail("changed identity must fail closed"),
		}),
		coordinator.replaceBoundRuntime({
			agentId: "agent-2",
			replace: async () => ({ text: "second" }),
			resolveTargetSessionId: async () => "switch-session",
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => undefined,
			onRestored: () => assert.fail("changed identity must fail closed"),
		}),
	]);
	assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
	assert.equal(results.filter((result) => result.status === "rejected").length, 1);
	const winner = coordinator.getAgentId("switch-session");
	assert.ok(winner === "agent-1" || winner === "agent-2");
	const loser = winner === "agent-1" ? "agent-2" : "agent-1";
	assert.equal(coordinator.getSessionId(winner), "switch-session");
	assert.equal(coordinator.getSessionId(loser), undefined);
	assert.equal(coordinator.getAgentId("old-session"), undefined);
	assert.equal(coordinator.getAgentId("fork-session"), undefined);
});

test("scan and bindExisting cannot cross an active replacement reservation", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	harness.tabs.push({
		id: "agent-2",
		projectId: "project-1",
		title: "Origin Duplicate",
		status: "idle",
		sessionPath: "c:/sessions/old.jsonl",
		sessionSource: "pi",
		sessionEnvironment: "native",
		createdAt: 2,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	let release;
	const replacement = coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () =>
			new Promise((resolve) => {
				release = () => resolve({ cancelled: true });
			}),
		resolveTargetSessionId: async () => "switch-session",
		canRestoreOrigin: () => assert.fail("cancelled replacement restores without identity callback"),
		onDetached: () => undefined,
		onAttached: () => assert.fail("held replacement must be cancelled"),
		onRestored: () => undefined,
	});
	await Promise.resolve();

	assert.throws(() => coordinator.bindExistingAgent("old-session", "agent-2"), /reservation conflict/);
	assert.throws(() => coordinator.bindExistingAgent("clone-session", "agent-1"), /already in progress/);
	const bindings = coordinator.attachCatalogRuntimes([
		{
			id: "old-session",
			projectId: "project-1",
			title: "Origin",
			source: "pi",
			environment: "native",
			filePath: "C:/sessions/old.jsonl",
			status: "active",
			createdAt: 1,
			updatedAt: 1,
			preview: "",
			messageCount: 0,
		},
	]);
	assert.equal(bindings.length, 0);
	assert.equal(coordinator.getSessionId("agent-2"), undefined);

	release();
	await replacement;
	assert.equal(coordinator.getSessionId("agent-1"), "old-session");
});

test("replacement still fails when the dispatch lease is held beyond the grace window", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const started = deferred();
	const release = deferred();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => {
		started.resolve();
		await release.promise;
		return { accepted: true };
	});
	coordinator.bindExistingAgent("old-session", "agent-1");

	const sending = coordinator.send({
		sessionId: "old-session",
		requestId: "request-1",
		message: "hold dispatch",
	});
	await started.promise;
	await assert.rejects(
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => ({ text: "must not run" }),
			resolveTargetSessionId: async () => "clone-session",
			canRestoreOrigin: () => false,
			onDetached: () => assert.fail("must remain attached while dispatch is active"),
			onAttached: () => assert.fail("must not attach while dispatch is active"),
			onRestored: () => assert.fail("must not restore while dispatch is active"),
		}),
		// 真·在途 prompt 回合仍然不许被 fork 跨越：宽限期（5s）满后按原语义硬失败。
		/prompt dispatch is in progress/,
	);
	assert.equal(coordinator.getSessionId("agent-1"), "old-session");

	release.resolve();
	assert.equal((await sending).accepted, true);
	const result = await coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () => ({ text: "after dispatch" }),
		resolveTargetSessionId: async () => "clone-session",
		canRestoreOrigin: () => false,
		onDetached: () => undefined,
		onAttached: () => undefined,
		onRestored: () => assert.fail("successful replacement must not restore"),
	});
	assert.equal(result.targetSessionId, "clone-session");
});

test("replacement waits out a transient dispatch lease instead of failing spuriously", async () => {
	// 2026-10 真机事故回归：远端会话 fork 前刚做完 8–16s runtime 激活，激活一结束渲染层立刻并发
	// 发出只读 target 命令（运行时状态/模型目录/斜杠命令预览），每条都经 runTargetCommand 各持一次
	// dispatch lease；用户此时点 Fork 必然撞上 beginRuntimeReplacement 的硬断言，
	// 表现为 elapsedMs=1 的静默失败 + 240s「偶发挂起」。
	// 瞬态 lease（毫秒级）必须被等掉，不能变成用户可见的失败。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const started = deferred();
	const release = deferred();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => {
		started.resolve();
		await release.promise;
		return { accepted: true };
	});
	coordinator.bindExistingAgent("old-session", "agent-1");

	const sending = coordinator.send({ sessionId: "old-session", requestId: "request-1", message: "brief dispatch" });
	await started.promise;

	const replacement = coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () => ({ text: "forked" }),
		resolveTargetSessionId: async () => "clone-session",
		canRestoreOrigin: () => false,
		onDetached: () => undefined,
		onAttached: () => undefined,
		onRestored: () => assert.fail("transient lease must not roll the replacement back"),
	});

	// lease 在宽限期内释放 → fork 继续，而不是抛「prompt dispatch is in progress」。
	await new Promise((resolve) => setTimeout(resolve, 50));
	release.resolve();
	assert.equal((await sending).accepted, true);
	const result = await replacement;
	assert.equal(result.targetSessionId, "clone-session");
	assert.equal(coordinator.getSessionId("agent-1"), "clone-session", "换绑必须真的完成");
});

test("cancelled replacement restores the old binding and preserves cancellation fields", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	let restored = 0;
	const result = await coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () => ({ cancelled: true, text: "kept" }),
		resolveTargetSessionId: async () => "clone-session",
		canRestoreOrigin: () => assert.fail("cancelled replacement restores without identity callback"),
		onDetached: () => undefined,
		onAttached: () => assert.fail("cancelled replacement must not attach target"),
		onRestored: () => {
			restored += 1;
		},
	});
	assert.deepEqual(result, { cancelled: true, text: "kept" });
	assert.equal(restored, 1);
	assert.equal(coordinator.getSessionId("agent-1"), "old-session");
});

test("unbound external runtime keeps the legacy result and does not create a Session", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	const result = await coordinator.replaceBoundRuntime({
		agentId: "external-agent",
		replace: async () => ({ cancelled: false, text: "legacy" }),
		resolveTargetSessionId: async () => assert.fail("external runtime must not resolve a Session"),
		canRestoreOrigin: () => assert.fail("external runtime must not check origin identity"),
		onDetached: () => assert.fail("external runtime must not detach"),
		onAttached: () => assert.fail("external runtime must not attach"),
		onRestored: () => assert.fail("external runtime must not restore"),
	});
	assert.deepEqual(result, { cancelled: false, text: "legacy" });
});

/** 同一 sandbox 内同时取 coordinator 与 backlog 单例（共享模块缓存）。 */
function loadCoordinatorWithBacklog() {
	const loader = createTsSandbox({
		stubs: {
			"../../shared/sessionIdentity": compileModule("src/shared/sessionIdentity.ts"),
			"../../shared/types": {},
		},
	});
	const { SessionRuntimeCoordinator } = loader("src/main/sessions/SessionRuntimeCoordinator.ts");
	const { runtimeEventBacklog } = loader("src/main/sessions/runtimeEventBacklog.ts");
	return { SessionRuntimeCoordinator, runtimeEventBacklog };
}

test("events without a binding are buffered and replayed once bind() runs (#775)", async () => {
	const { SessionRuntimeCoordinator, runtimeEventBacklog } = loadCoordinatorWithBacklog();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	const replayed = [];
	runtimeEventBacklog.setReplayer((agentId) => {
		for (const event of runtimeEventBacklog.take(agentId)) replayed.push({ agentId, ...event });
	});

	await coordinator.replaceBoundRuntime({
		agentId: "agent-1",
		replace: async () => {
			// 换绑窗口期：绑定已被删掉，此时到达的运行期事件必须被缓冲而不是丢弃。
			assert.equal(coordinator.getRuntimeBinding("agent-1"), undefined);
			assert.equal(runtimeEventBacklog.buffer("agent-1", "agents:message", { messages: [{ id: "m1" }] }), true);
			assert.equal(runtimeEventBacklog.buffer("agent-1", "agents:ui-request", { requestId: "r1" }), true);
			return { text: "fork" };
		},
		resolveTargetSessionId: async () => "fork-session",
		canRestoreOrigin: () => false,
		onDetached: () => undefined,
		onAttached: () => undefined,
		onRestored: () => assert.fail("successful fork must not restore origin"),
	});

	assert.equal(replayed.length, 2, "窗口期的两个事件都要被重投");
	assert.equal(replayed[0].sourceChannel, "agents:message");
	assert.equal(replayed[1].sourceChannel, "agents:ui-request");
	assert.equal(runtimeEventBacklog.take("agent-1").length, 0, "重投后缓冲应清空");
	// fork 出来的新 agent 在 create completed 之前也会吐事件（那时没有绑定、也不在 agents.list()），
	// 所以 buffer 不做「是否已知 agent」过滤，靠 TTL/容量上限兜内存。
	assert.equal(runtimeEventBacklog.buffer("ghost-agent", "agents:ui-request", { requestId: "r2" }), true);
	runtimeEventBacklog.discard("ghost-agent");
	// 超大载荷（整块消息快照）不缓存：换绑流程自己会补发权威快照。
	assert.equal(runtimeEventBacklog.buffer("agent-1", "agents:message", { blob: "x".repeat(600 * 1024) }), false);
	runtimeEventBacklog.setReplayer(undefined);
});

test("failed replacement discards buffered events instead of leaking them (#775)", async () => {
	const { SessionRuntimeCoordinator, runtimeEventBacklog } = loadCoordinatorWithBacklog();
	const harness = makeHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, async () => ({ accepted: true }));
	coordinator.bindExistingAgent("old-session", "agent-1");
	await assert.rejects(() =>
		coordinator.replaceBoundRuntime({
			agentId: "agent-1",
			replace: async () => {
				runtimeEventBacklog.buffer("agent-1", "agents:message", { messages: [] });
				throw new Error("fork rpc failed");
			},
			resolveTargetSessionId: async () => "fork-session",
			// 不可回滚 → 走 failClosedRuntimeReplacement（真正丢弃缓冲的那条路）
			canRestoreOrigin: () => false,
			onDetached: () => undefined,
			onAttached: () => undefined,
			onRestored: () => undefined,
		}),
	);
	assert.equal(runtimeEventBacklog.take("agent-1").length, 0, "失败路径不能留下永远不投的缓冲");
});
