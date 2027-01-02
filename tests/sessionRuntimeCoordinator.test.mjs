import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";
import { readSessionRuntimeCoordinatorSources } from "./helpers/sessionRuntimeCoordinatorSources.mjs";
/**
 * 加载生产模块：统一走 createTsSandbox（相对 import 自动按源文件目录解析）。
 *
 * 注意 imports 的键是**源码里写的 specifier**，与 createTsSandbox 的 stubs 同语义；
 * 每次调用新建一个沙箱实例，因此各用例的桩互不串味（与原先行为一致）。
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

test("runtime and catalog message mutations keep gateway this when calling optional methods", () => {
	const source = readSessionRuntimeCoordinatorSources();
	assert.doesNotMatch(source, /const (?:editMessage|deleteMessage|exportHtml|getCommands|setPermission|mutate) = this\.agents\./);
	assert.match(source, /typeof this\.agents\.editMessage !== "function"/);
	assert.match(source, /typeof this\.agents\.mutatePersistedSessionMessage !== "function"/);
});

test("session performance instrumentation keeps activation and dispatch phase markers", () => {
	const source = readSessionRuntimeCoordinatorSources();
	assert.match(source, /Prompt pipeline started/);
	assert.match(source, /Runtime activation started/);
	assert.match(source, /Runtime activation completed/);
	assert.match(source, /Prompt dispatch started/);
	assert.match(source, /Prompt dispatch completed/);
	assert.match(source, /activationMs/);
	assert.match(source, /dispatchMs/);
});

function deferred() {
	let resolve;
	const promise = new Promise((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

function catalogEntry(overrides = {}) {
	return {
		id: "session-1",
		projectId: "project-1",
		title: "Session 1",
		source: "pi",
		environment: "native",
		status: "draft",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

function createHarness(options = {}) {
	const entry = catalogEntry(options.entry);
	const calls = {
		create: 0,
		/** agents.create 收到的入参列表（断言会话身份/sessionPath 透传用） */
		createInputs: [],
		restart: 0,
		stop: 0,
		stopWait: 0,
		abort: 0,
		compact: 0,
		runtimeState: 0,
		commands: 0,
		messages: 0,
		exportHtml: 0,
		editMessage: 0,
		deleteMessage: 0,
		prepareResend: 0,
		mutatePersisted: [],
		setModel: 0,
		setModelArgs: [],
		setThinking: 0,
		modelThinkingState: 0,
		preferenceOrder: [],
		setPermission: 0,
		publishRuntimeState: 0,
		update: 0,
		attach: 0,
		/** agents/catalog attach 入参（断言「远端路径不进本机 filePath」用） */
		attachInputs: [],
		send: 0,
		uiResponse: 0,
	};
	const tabs = options.tabs ? [...options.tabs] : [];
	// options.extraEntries：额外会话（只读，供「多条绑定」类用例）。
	// 本 harness 原本只认一条 entry，需要多会话时不必再复制一整份桩。
	const extraEntries = new Map((options.extraEntries ?? []).map((item) => [item.id, item]));
	const catalog = {
		get: (sessionId) => (sessionId === entry.id ? { ...entry } : extraEntries.has(sessionId) ? { ...extraEntries.get(sessionId) } : undefined),
		getRecord: (sessionId) =>
			sessionId === entry.id
				? {
						...entry,
						preview: "",
						messageCount: 0,
					}
				: undefined,
		getLocator: (sessionId) => {
			if (sessionId !== entry.id || entry.noSession || entry.backend === "dsh" || entry.backend === "imagegen") return undefined;
			if (entry.locator) return entry.locator;
			if (!entry.filePath) return undefined;
			return {
				kind: "local",
				environment: entry.environment,
				filePath: entry.filePath,
			};
		},
		getLocalFilePath: (sessionId) => {
			if (sessionId !== entry.id) return undefined;
			const locator =
				entry.locator ??
				(entry.filePath
					? {
							kind: "local",
							environment: entry.environment,
							filePath: entry.filePath,
						}
					: undefined);
			if (locator?.kind === "ssh") throw new Error("UNSUPPORTED_PROJECT_LOCATION");
			return locator?.kind === "local" ? locator.filePath : undefined;
		},
		update: async (_sessionId, patch) => {
			calls.update += 1;
			Object.assign(entry, patch);
			return { ...entry };
		},
		attachRuntime: async (input) => {
			calls.attach += 1;
			calls.attachInputs.push(input);
			if (input.remoteLocator) {
				entry.locator = { ...input.remoteLocator };
				entry.status = "active";
				return { ...entry };
			}
			entry.filePath = input.filePath;
			entry.status = input.filePath ? "active" : entry.status;
		},
	};
	const agents = {
		backend: "pi",
		list: () => tabs,
		getMessages: (agentId) => {
			calls.messages += 1;
			if (options.getMessages) return options.getMessages(agentId);
			return [{ id: "message-1", role: "assistant", text: agentId, timestamp: 1 }];
		},
		create: async (input) => {
			calls.create += 1;
			calls.createInputs.push(input);
			if (options.createHold) await options.createHold.promise;
			if (options.createDelay) {
				await new Promise((resolve) => setTimeout(resolve, options.createDelay));
			}
			const tab = options.createdTab ?? {
				id: "agent-1",
				projectId: input.projectId,
				cwd: "C:/project",
				title: input.title ?? "Session 1",
				status: "idle",
				sessionId: "pi-session-1",
				sessionPath: input.sessionPath ?? "C:/sessions/session-1.jsonl",
				sessionEnvironment: input.environment,
				sessionSource: input.source,
				wslDistro: input.wslDistro,
				wslUser: input.wslUser,
				importedSourceId: input.importedSourceId,
				createdAt: 1,
			};
			tabs.push(tab);
			return tab;
		},
		restart: async (agentId) => {
			calls.restart += 1;
			const index = tabs.findIndex((tab) => tab.id === agentId);
			const previous = index >= 0 ? tabs.splice(index, 1)[0] : undefined;
			const tab = options.restartedTab ?? {
				...previous,
				id: "agent-restarted",
				status: "idle",
				createdAt: 2,
			};
			tabs.push(tab);
			return tab;
		},
		stop: async (agentId) => {
			calls.stop += 1;
			if (options.stopDelay) await options.stopDelay;
			const index = tabs.findIndex((tab) => tab.id === agentId);
			if (index >= 0) tabs.splice(index, 1);
		},
		// 只给需要的用例挂「等进程退出」能力：其余用例继续验证老网关回退路径。
		...(options.stopAndWait
			? {
					stopAndWaitForExit: async (agentId, timeoutMs) => {
						calls.stopWait += 1;
						return options.stopAndWait(agentId, timeoutMs);
					},
				}
			: {}),
		abort: async () => {
			calls.abort += 1;
			if (options.abortError) throw new Error(options.abortError);
		},
		compact: async () => {
			calls.compact += 1;
			return options.runtimeState ?? { isStreaming: false };
		},
		getRuntimeState: async () => {
			calls.runtimeState += 1;
			return options.runtimeState ?? { isStreaming: false };
		},
		// 这些方法读 this：Coordinator 若抽成 const fn = this.agents.fn 再调用，
		// 会复现 CompositeAgentGateway 的 resolveBackend 崩溃。
		async getCommands() {
			if (!this?.backend) throw new Error("Cannot read properties of undefined (reading 'resolveBackend')");
			calls.commands += 1;
			return options.commands ?? [{ name: "compact" }];
		},
		async exportHtml() {
			if (!this?.backend) throw new Error("Cannot read properties of undefined (reading 'resolveBackend')");
			calls.exportHtml += 1;
			return { path: "C:/export.html" };
		},
		async editMessage() {
			if (!this?.backend) throw new Error("Cannot read properties of undefined (reading 'resolveBackend')");
			calls.editMessage += 1;
		},
		async deleteMessage() {
			if (!this?.backend) throw new Error("Cannot read properties of undefined (reading 'resolveBackend')");
			calls.deleteMessage += 1;
		},
		prepareResendFromMessage: async () => {
			calls.prepareResend += 1;
			return { text: "hello" };
		},
		async mutatePersistedSessionMessage(sessionPath, messageId, operation, extra) {
			if (!this?.backend) throw new Error("Cannot read properties of undefined (reading 'resolveBackend')");
			calls.mutatePersisted.push({ sessionPath, messageId, operation, extra });
			if (operation === "resend") return { text: "hello" };
			return undefined;
		},
		setModel: async (_agentId, provider, modelId) => {
			calls.setModel += 1;
			calls.setModelArgs.push({ provider, modelId });
			calls.preferenceOrder.push("setModel");
			if (options.modelError) throw new Error(options.modelError);
		},
		getRuntimeModelThinkingState: async () => {
			calls.modelThinkingState += 1;
			calls.preferenceOrder.push("readState");
			// DSH：真实网关（DshAgentManager）现在暴露 host 投影里的会话当前选择；用例可注入。
			// 未注入时保持 undefined（旧网关路径），pi 语义不变（读取本次 setThinking 后的状态）。
			if (options.entry?.backend === "dsh") return options.modelThinkingState;
			return calls.setThinking > 0 ? (options.thinkingState ?? options.modelThinkingState) : options.modelThinkingState;
		},
		setThinking: async () => {
			calls.setThinking += 1;
			calls.preferenceOrder.push("setThinking");
		},
		async setPermission(_agentId, _preset) {
			if (!this?.backend) throw new Error("Cannot read properties of undefined (reading 'resolveBackend')");
			calls.setPermission += 1;
			if (options.permissionError) throw new Error(options.permissionError);
		},
		publishRuntimeState: async () => {
			calls.publishRuntimeState += 1;
		},
		sendUIResponse: async () => {
			calls.uiResponse += 1;
		},
		notifyAskPending: () => {
			calls.askNotify += 1;
		},
	};
	const sender = async (input) => {
		calls.send += 1;
		if (options.sender) return options.sender(input);
		return options.sendResult ?? { accepted: true };
	};
	return { entry, calls, tabs, catalog, agents, sender };
}

function prompt(overrides = {}) {
	return {
		sessionId: "session-1",
		requestId: "request-1",
		message: "hello",
		...overrides,
	};
}

test("only accepted prompts promote the runtime identity to active", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	for (const sendResult of [{ accepted: false, delivery: "rejected", error: "not sent" }, { accepted: false, delivery: "unknown", error: "timeout" }, { accepted: true }]) {
		const harness = createHarness({ sendResult });
		const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
		const result = await coordinator.send(prompt());
		assert.equal(result.accepted, sendResult.accepted);
		const promotions = harness.calls.attachInputs.filter((input) => input.promoteToActive === true);
		assert.equal(promotions.length, sendResult.accepted ? 1 : 0, "prewarm/failed dispatch must not end the draft phase");
	}
});

test("rejects an empty prompt before activating a runtime", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.send(prompt({ message: "   " }));
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "rejected");
	assert.equal(harness.calls.create, 0);
	assert.equal(harness.calls.send, 0);
});

test("prompt-submitted listeners fire once per valid send (any entry point) and never for invalid ones", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const seen = [];
	const dispose = coordinator.onPromptSubmitted((input) => seen.push(`${input.sessionId}:${input.requestId}`));
	coordinator.onPromptSubmitted(() => {
		throw new Error("listener failure must not block the prompt");
	});
	await coordinator.send(prompt({ message: "   " }));
	assert.deepEqual([...seen], [], "invalid input is not a submission");
	const result = await coordinator.send(prompt({ requestId: "web-1" }));
	assert.equal(result.accepted, true);
	assert.deepEqual([...seen], ["session-1:web-1"]);
	dispose();
	await coordinator.send(prompt({ requestId: "web-2" }));
	assert.deepEqual([...seen], ["session-1:web-1"]);
});

// issue #370：pi 的 /fork 按旧分支 model_change 恢复模型，模型被删除/改名时只静默回落到默认模型。
// 重发/编辑带着「在用户看到的模型上重试」的前置，必须核对而不是拿别的模型跑一圈。
const FALLBACK_ENTRY = {
	model: {
		provider: "deepseek",
		modelId: "deepseek-v4.1-flash",
		modelName: "DeepSeek V4.1 Flash",
	},
};
const FALLBACK_RUNTIME = {
	provider: "HaoHao-GLM",
	modelId: "glm-5.3-flash",
	modelName: "GLM 5.3 Flash",
};

test("resend verification rejects the prompt when the runtime fell back to another model", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: FALLBACK_ENTRY,
		modelThinkingState: FALLBACK_RUNTIME,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.send(prompt({ requireAppliedModel: true }));

	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "rejected");
	assert.equal(result.i18nKey, "diagnostic.promptModelMismatch");
	// 沙箱对象跨 realm：逐字段比较，避免原型不同导致 deepStrictEqual 假红。
	assert.equal(result.i18nParams.expected, "deepseek/deepseek-v4.1-flash");
	assert.equal(result.i18nParams.actual, "HaoHao-GLM/glm-5.3-flash");
	// 拒绝发生在派发前：一个 token 都不能发给回落模型。
	assert.equal(harness.calls.send, 0);
});

test("normal sends keep the 2026-09 downgrade policy instead of verifying the model", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: FALLBACK_ENTRY,
		modelThinkingState: FALLBACK_RUNTIME,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.send(prompt());

	assert.equal(result.accepted, true);
	assert.equal(harness.calls.send, 1);
});

test("resend verification passes when the runtime model matches the session selection", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: FALLBACK_ENTRY,
		modelThinkingState: {
			provider: "deepseek",
			modelId: "deepseek-v4.1-flash",
			modelName: "DeepSeek V4.1 Flash",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.send(prompt({ requireAppliedModel: true }));

	assert.equal(result.accepted, true);
	assert.equal(harness.calls.send, 1);
});

test("resend verification stays fail-open when the session has no model or the runtime cannot report it", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const noPreference = createHarness({ modelThinkingState: FALLBACK_RUNTIME });
	const noPreferenceResult = await new SessionRuntimeCoordinator(noPreference.catalog, noPreference.agents, noPreference.sender).send(prompt({ requireAppliedModel: true }));
	assert.equal(noPreferenceResult.accepted, true);
	assert.equal(noPreference.calls.send, 1);

	// 旧网关 / RPC 读不到运行态：核对本身不能变成新的阻塞点。
	const noRuntimeState = createHarness({ entry: FALLBACK_ENTRY });
	const noRuntimeStateResult = await new SessionRuntimeCoordinator(noRuntimeState.catalog, noRuntimeState.agents, noRuntimeState.sender).send(prompt({ requestId: "request-2", requireAppliedModel: true }));
	assert.equal(noRuntimeStateResult.accepted, true);
	assert.equal(noRuntimeState.calls.send, 1);
});

test("session security override key = catalog session id, distinct from sessionPath", async () => {
	// 回归：UI 保存安全等级覆盖用 SessionRecord.id（UUID），主进程必须注入同一个 key
	// 给 PIDECK_SESSION_ID，否则安全门扩展在 sessionLevels 里永远查不到覆盖，回落全局默认。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const sessionId = "e5a4ef67-2c16-4ddc-ac03-d2e105182645";
	const filePath = "C:\\Users\\14012\\.pi\\agent\\sessions\\2026-08-11T13-33-50-880Z_019ff107-89a0-7947-9001-c3fc25237198.jsonl";
	const harness = createHarness({ entry: { id: sessionId, filePath } });
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.activateRuntime(sessionId);

	assert.equal(result.ok, true);
	assert.equal(harness.calls.create, 1);
	const createInput = harness.calls.createInputs[0];
	// deckSessionId 必须等于 catalog 会话身份（UI 保存覆盖用的 key），而非文件路径。
	assert.equal(createInput.deckSessionId, sessionId);
	assert.equal(createInput.sessionPath, filePath);
	assert.deepEqual(createInput.sessionLocator, {
		kind: "local",
		environment: "native",
		filePath,
	});
	assert.notEqual(createInput.deckSessionId, createInput.sessionPath);
});

test("SSH session locators activate on the remote session path and never write a local file path", async () => {
	// 意图演进记录（P4.2 收口）：本用例原先断言「ssh locator 一律在创建本机 runtime 前被拒」——那写于
	// 「远端会话只可能在侧栏出现、不可能有 runtime」的时期。现在 ssh 会话走远端运行时链路，这条不变量
	// 收窄成两件**仍然成立**、而且要长期锁住的事：
	// 1. 会话文件只能来自远端记录的 `remotePath`（ssh locator 不得交给 SessionLocatorRouter，它对 ssh 抛错）；
	// 2. 远端路径**绝不**写进 catalog 的本机 `filePath`（写进去就是同一远端会话的第二条记录）。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const remotePath = "/srv/repo/session.jsonl";
	const harness = createHarness({
		entry: {
			status: "active",
			filePath: "C:/stale/local/session.jsonl",
			locator: {
				kind: "ssh",
				hostId: "host-a",
				remotePath,
				remoteSessionId: "remote-1",
			},
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.activateRuntime("session-1");

	assert.equal(result.ok, true);
	assert.equal(harness.calls.create, 1);
	const createInput = harness.calls.createInputs.at(-1);
	assert.equal(createInput.sessionPath, remotePath, "--session 用的是远端记录里的 remotePath");
	assert.equal(createInput.sessionLocator, undefined, "ssh locator 不得进 SessionLocatorRouter");
	assert.equal(harness.calls.attach, 1);
	const attachInput = harness.calls.attachInputs.at(-1);
	assert.equal(attachInput.filePath, undefined, "远端路径不得进本机 filePath");
	assert.deepEqual({ ...attachInput.remoteLocator }, { kind: "ssh", hostId: "host-a", remotePath });
	assert.equal(harness.catalog.get("session-1").filePath, "C:/stale/local/session.jsonl", "本机 filePath 一个字节都不许被改写");
});

for (const backend of ["imagegen", "videogen"]) {
	test(`${backend} activation cannot spawn or resurrect a pi runtime`, async () => {
		const { SessionRuntimeCoordinator } = loadCoordinator();
		const harness = createHarness({ entry: { backend } });
		const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

		const result = await coordinator.activateRuntime("session-1");

		assert.equal(result.ok, false);
		assert.equal(harness.calls.create, 0);
		assert.equal(harness.calls.attach, 0);
	});
}

test("explicit activation creates a runtime that is bound to the requested Session", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.activateRuntime("session-1");

	assert.equal(result.ok, true);
	assert.equal(result.value.sessionId, "session-1");
	assert.equal(result.value.agentId, "agent-1");
	assert.equal(result.value.runtimeGeneration, 1);
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.send, 0);
});

test("reports a draft activation before its runtime binding completes", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({ createDelay: 20 });
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const activation = coordinator.activateRuntime("session-1");
	assert.equal(coordinator.isActivating("session-1"), true);
	await activation;
	assert.equal(coordinator.isActivating("session-1"), false);
});

test("deduplicates concurrent retries by session ID and request ID", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({ createDelay: 20 });
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const [first, second] = await Promise.all([coordinator.send(prompt()), coordinator.send(prompt())]);
	assert.equal(first.accepted, true);
	assert.equal(second.accepted, true);
	assert.equal(first.agentId, "agent-1");
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.send, 1);
	assert.equal(harness.calls.attach, 2);
});

test("serializes activation but delivers distinct requests once each", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		createDelay: 20,
		entry: {
			model: { provider: "openai", modelId: "gpt-test" },
			thinkingLevel: "high",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const [first, second] = await Promise.all([coordinator.send(prompt({ requestId: "request-1" })), coordinator.send(prompt({ requestId: "request-2" }))]);
	assert.equal(first.accepted, true);
	assert.equal(second.accepted, true);
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.setModel, 1);
	assert.equal(harness.calls.setThinking, 1);
	assert.equal(harness.calls.send, 2);
});

test("dispatch lease blocks restart, direct bind, and catalog scan until send settles", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const started = deferred();
	const release = deferred();
	const harness = createHarness({
		entry: { status: "active", filePath: "C:/sessions/session-1.jsonl" },
		tabs: [
			{
				id: "agent-1",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "idle",
				sessionPath: "C:/sessions/session-1.jsonl",
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
			{
				id: "agent-2",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1 duplicate",
				status: "idle",
				sessionPath: "C:/sessions/session-1.jsonl",
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 2,
			},
		],
		sender: async () => {
			started.resolve();
			await release.promise;
			return { accepted: true };
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-1");

	const sending = coordinator.send(prompt());
	await started.promise;
	assert.throws(() => coordinator.bindExistingAgent("session-1", "agent-2"), /prompt dispatch is in progress/);
	// restart 与在途 dispatch 并发时不再立即硬失败：等待 lease 释放（瞬态窗口宽限）后成功
	const restartedWhileDispatching = coordinator.restartSession("session-1", "agent-1");
	assert.equal(
		coordinator.attachCatalogRuntimes([
			{
				...catalogEntry({
					status: "active",
					filePath: "C:/sessions/session-1.jsonl",
				}),
				preview: "",
				messageCount: 0,
			},
		]).length,
		0,
	);
	release.resolve();
	const result = await sending;
	assert.equal(result.accepted, true);
	const restarted = await restartedWhileDispatching;
	assert.equal(restarted.id, "agent-restarted");
	assert.equal(harness.calls.restart, 1);
});

test("restart still fails when dispatch lease is held beyond grace window", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const started = deferred();
	const harness = createHarness({
		sender: async () => {
			started.resolve();
			await new Promise(() => {});
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-1");
	const sending = coordinator.send(prompt());
	await started.promise;
	// lease 永不释放：等满宽限窗口（2s）后仍走原有硬失败语义
	await assert.rejects(coordinator.restartSession("session-1", "agent-1"), /prompt dispatch is in progress/);
});

test("stopRuntime 不被在途 prompt 回合的 dispatch lease 挡住：关闭是卡死回合的唯一恢复出口", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const started = deferred();
	const harness = createHarness({
		sender: async () => {
			started.resolve();
			// 回合永不返回：模拟 opencode/ACP 卡死（session/prompt 悬挂到 10 分钟超时），
			// 过去 stopRuntime 会在此期间报 SESSION_RUNTIME_BUSY（「会话正在处理其他操作」），用户无法关闭
			await new Promise(() => {});
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-1");
	const sending = coordinator.send(prompt());
	await started.promise;
	const stopped = await coordinator.stopRuntime({
		sessionId: "session-1",
		agentId: "agent-1",
		runtimeGeneration: generation,
	});
	assert.equal(stopped.ok, true);
	assert.equal(harness.calls.stop, 1);
	// lease 本身未被放宽：非 stop 路径（如重新绑定）仍被在途 dispatch 挡住，语义不变
	assert.throws(() => coordinator.bindExistingAgent("session-1", "agent-1"), /prompt dispatch is in progress/);
});

test("stopAgentIfIdle 尊重在途 dispatch lease：自动回收跳过，手动 stopRuntime 仍可强停", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const started = deferred();
	const release = deferred();
	const harness = createHarness({
		sender: async () => {
			started.resolve();
			await release.promise;
			return { accepted: true };
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const sending = coordinator.send(prompt());
	await started.promise;
	const target = coordinator.getTarget("session-1");
	assert.ok(target);
	// 状态仍是 idle（agent 侧还没推 running），但 lease 覆盖整个回合：自动回收必须跳过。
	const skipped = await coordinator.stopAgentIfIdle(target.agentId);
	assert.equal(skipped.ok, false);
	assert.equal(skipped.error.code, "SESSION_RUNTIME_BUSY");
	assert.equal(harness.calls.stop, 0);
	// 手动强停语义不变：卡死回合的唯一恢复出口不被 lease 挡住。
	const forced = await coordinator.stopRuntime(target);
	assert.equal(forced.ok, true);
	assert.equal(harness.calls.stop, 1);
	assert.equal(coordinator.getTarget("session-1"), undefined);
	release.resolve();
	await sending;
});

test("stopAgentIfIdle 只回收空闲 agent：running 即使无 lease 也不动，未绑定的空闲 agent 幂等直停", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const runningTab = {
		id: "agent-1",
		projectId: "project-1",
		cwd: "C:/project",
		title: "Session 1",
		status: "running",
		sessionId: "pi-session-1",
		createdAt: 1,
	};
	const harness = createHarness({ tabs: [runningTab] });
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-1");
	const busy = await coordinator.stopAgentIfIdle("agent-1");
	assert.equal(busy.ok, false);
	assert.equal(busy.error.code, "SESSION_RUNTIME_BUSY");
	assert.equal(harness.calls.stop, 0);
	assert.ok(coordinator.getTarget("session-1"));
	// 未绑定的空闲 agent：没有会话绑定也要能停（轮询可能先于绑定清理看到它）。
	harness.tabs.push({
		id: "orphan-1",
		projectId: "project-1",
		cwd: "C:/project",
		title: "Orphan",
		status: "idle",
		createdAt: 1,
	});
	const orphan = await coordinator.stopAgentIfIdle("orphan-1");
	assert.equal(orphan.ok, true);
	assert.equal(orphan.value, undefined);
	assert.equal(harness.calls.stop, 1);
});

test("dispatch lease is released when sender throws", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const started = deferred();
	const release = deferred();
	const harness = createHarness({
		sender: async () => {
			started.resolve();
			await release.promise;
			throw new Error("transport uncertain");
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const sending = coordinator.send(prompt());
	await started.promise;
	assert.throws(() => coordinator.bindExistingAgent("session-1", "agent-1"), /prompt dispatch is in progress/);
	release.resolve();
	const result = await sending;
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	assert.equal(result.agentId, "agent-1");
	assert.doesNotThrow(() => coordinator.bindExistingAgent("session-1", "agent-1"));
});

test("a stopped agent preserves its explicit timeout reason without returning a dead runtime handle", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		sender: async () => {
			harness.tabs[0].status = "error";
			return {
				accepted: false,
				delivery: "unknown",
				error: "timeout",
				i18nKey: "acp.turnTimeout",
				i18nParams: { tool: "Codex CLI", minutes: "15" },
			};
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.send(prompt());
	assert.equal(result.delivery, "unknown");
	assert.equal(result.i18nKey, "acp.turnTimeout");
	assert.equal(result.i18nParams.minutes, "15");
	assert.equal(result.agentId, undefined);
	assert.equal(result.runtimeGeneration, undefined);
	assert.equal(result.sessionPath, undefined);
});

test("stale send result fails closed without exposing a runtime handle", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const started = deferred();
	const release = deferred();
	const harness = createHarness({
		sender: async () => {
			started.resolve();
			await release.promise;
			return { accepted: true };
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const sending = coordinator.send(prompt());
	await started.promise;

	coordinator.agentIdBySession.set("session-1", "agent-stale");
	coordinator.sessionIdByAgent.delete("agent-1");
	coordinator.generationBySession.set("session-1", 2);
	release.resolve();

	const result = await sending;
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "unknown");
	assert.equal(result.agentId, undefined);
	assert.equal(result.runtimeGeneration, undefined);
	assert.equal(result.sessionPath, undefined);
	coordinator.agentIdBySession.delete("session-1");
	assert.doesNotThrow(() => coordinator.bindExistingAgent("session-1", "agent-1"));
});

test("reuses an already-running historical session by canonical path", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			status: "active",
			filePath: "C:\\Sessions\\History.jsonl",
			model: { provider: "anthropic", modelId: "claude-test" },
		},
		tabs: [
			{
				id: "agent-history",
				projectId: "project-1",
				cwd: "C:/project",
				title: "History",
				status: "idle",
				sessionId: "pi-history",
				sessionPath: "c:/sessions/history.jsonl",
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.send(prompt());
	assert.equal(result.accepted, true);
	assert.equal(result.agentId, "agent-history");
	assert.equal(harness.calls.create, 0);
	assert.equal(harness.calls.setModel, 1);
	assert.equal(harness.calls.send, 1);
});

// ── Issue #218：回复级错误把仍存活的进程标成终态 error 后的复活复用 ──

function errorStateTab(overrides = {}) {
	return {
		id: "agent-err",
		projectId: "project-1",
		cwd: "C:/project",
		title: "Session 1",
		status: "error",
		sessionId: "pi-session-1",
		sessionPath: "C:/sessions/session-1.jsonl",
		createdAt: 1,
		...overrides,
	};
}

test("send revives an error-state agent with a live process instead of respawning", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	// 回复级错误（API 400/模型报错）不杀进程：tab 被标成 error 但进程仍存活。
	const tab = errorStateTab();
	const harness = createHarness({ tabs: [tab] });
	// 模拟 AgentManager.reviveIfProcessAlive：原地翻状态（list() 返回同一引用）。
	harness.agents.reviveIfProcessAlive = (agentId) => {
		if (agentId !== tab.id || !harness.processAlive) return false;
		tab.status = "idle";
		return true;
	};
	harness.processAlive = true;
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", tab.id);

	const result = await coordinator.send(prompt());

	assert.equal(result.accepted, true);
	assert.equal(result.agentId, tab.id);
	// 关键断言：不重建（create=0）、不停旧进程（stop=0），提示词直达原进程。
	assert.equal(harness.calls.create, 0);
	assert.equal(harness.calls.stop, 0);
	assert.equal(harness.calls.send, 1);
});

test("send rebuilds a fresh runtime when the error-state process is really dead", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	// 进程真死：revive 返回 false → 保持原语义，按 sessionPath 停旧建新恢复。
	const tab = errorStateTab();
	const harness = createHarness({
		entry: { status: "active", filePath: "C:/sessions/session-1.jsonl" },
		tabs: [tab],
	});
	harness.agents.reviveIfProcessAlive = () => false;
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", tab.id);

	const result = await coordinator.send(prompt());

	assert.equal(result.accepted, true);
	// 走的是既有恢复链路：停掉死进程引用并新建 runtime，而不是复用死进程。
	assert.equal(harness.calls.stop, 1);
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.send, 1);
});

test("path-matched error-state session revives the live agent without stop+recreate", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	// 无绑定（旧 catalog）：activate 靠 sessionPath 找到 error 态 tab。
	const tab = errorStateTab();
	const harness = createHarness({
		entry: { status: "active", filePath: "C:/sessions/session-1.jsonl" },
		tabs: [tab],
	});
	harness.agents.reviveIfProcessAlive = (agentId) => {
		if (agentId !== tab.id) return false;
		tab.status = "idle";
		return true;
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.send(prompt());

	assert.equal(result.accepted, true);
	assert.equal(result.agentId, tab.id);
	// 复活成功：不走 stop + create 重建链（重建会触发无插件回退，Issue #218）。
	assert.equal(harness.calls.stop, 0);
	assert.equal(harness.calls.create, 0);
	assert.equal(harness.calls.send, 1);
});

test("keeps a draft unbound when Agent startup fails", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		getMessages: () => [
			{
				id: "startup-error",
				agentId: "agent-error",
				role: "error",
				text: "Agent 运行时发生错误。",
				meta: { debugDetails: "pi --mode rpc failed: executable not found" },
				timestamp: 1,
			},
		],
		createdTab: {
			id: "agent-error",
			projectId: "project-1",
			cwd: "C:/project",
			title: "Session 1",
			status: "error",
			createdAt: 1,
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.send(prompt());
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "rejected");
	assert.match(result.error, /pi --mode rpc failed: executable not found/);
	assert.equal(harness.entry.status, "draft");
	assert.equal(harness.calls.attach, 0);
	assert.equal(harness.calls.send, 0);
	assert.equal(harness.calls.stop, 1);
});

test("moves the Session binding when a runtime is restarted", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-new", status: "idle", createdAt: 2 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-old");
	coordinator.bindExistingAgent("session-1", "agent-new");
	assert.equal(coordinator.getSessionId("agent-old"), undefined);
	assert.equal(coordinator.getSessionId("agent-new"), "session-1");
	assert.equal(coordinator.getAgentId("session-1"), "agent-new");
});

test("restart reapplies catalog preferences before binding a new generation", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			status: "active",
			filePath: "C:/sessions/session-1.jsonl",
			model: { provider: "openai", modelId: "gpt-test" },
			thinkingLevel: "high",
		},
		tabs: [
			{
				id: "agent-old",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "idle",
				sessionPath: "C:/sessions/session-1.jsonl",
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const firstGeneration = coordinator.bindExistingAgent("session-1", "agent-old");
	const restarted = await coordinator.restartSession("session-1", "agent-old");

	assert.equal(firstGeneration, 1);
	assert.equal(restarted.id, "agent-restarted");
	assert.equal(restarted.runtimeGeneration, 2);
	assert.equal(harness.calls.restart, 1);
	assert.equal(harness.calls.setModel, 1);
	assert.equal(harness.calls.setThinking, 1);
	assert.equal(harness.calls.attach, 1);
	assert.equal(harness.calls.publishRuntimeState, 1);
	assert.equal(coordinator.getSessionId("agent-old"), undefined);
	assert.deepEqual({ ...coordinator.getRuntimeBinding("agent-restarted") }, { sessionId: "session-1", runtimeGeneration: 2 });
});

test("restart of a terminal (error) agent recovers a fresh runtime instead of rejecting", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	// 服务商不可用 → 发送失败 → Agent 进入 error 态（仍在 agent 列表与绑定表中）；
	// 此时用户点重启不应被「会话运行实例已发生变化」误拒。
	const harness = createHarness({
		entry: { status: "active", filePath: "C:/sessions/session-1.jsonl" },
		tabs: [
			{
				id: "agent-error",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "error",
				sessionPath: "C:/sessions/session-1.jsonl",
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-error");

	const restarted = await coordinator.restartRuntime({
		sessionId: "session-1",
		agentId: "agent-error",
		runtimeGeneration: generation,
	});

	assert.equal(restarted.ok, true);
	assert.equal(restarted.value.runtime.agentId, "agent-restarted");
	assert.equal(harness.calls.restart, 1);
	assert.equal(coordinator.getSessionId("agent-error"), undefined);
	assert.equal(coordinator.getSessionId("agent-restarted"), "session-1");
});

test("lazy activation publishes runtime state after binding", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			model: { provider: "openai", modelId: "gpt-test" },
			thinkingLevel: "high",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.send(prompt());
	assert.equal(result.accepted, true);
	// 懒启动链路：create → waitUntilReady → applyPreferences(setModel/setThinking) →
	// bind → publishRuntimeState。推送必须发生在 bind 之后，否则 emitSessionRuntimeEvent
	// 因无 binding 直接丢弃，渲染层底栏永远看不到应用后的真实模型。
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.setModel, 1);
	assert.equal(harness.calls.setThinking, 1);
	// attach 有两次（activate 内 + dispatch 成功后），这里只断言本测试关注的行为
	assert.equal(harness.calls.publishRuntimeState, 1);
});

// 用户在 Agent 未启动时改模型：输入会预热 activateRuntime，catalog.update 可能发生在
// activate() 已 snapshot 旧 entry 之后。套模型必须再读一次 catalog，否则发送仍走旧模型。
test("applies the latest catalog model when the user changes it during activation", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const createHold = deferred();
	const harness = createHarness({
		entry: { model: { provider: "openai", modelId: "old-model" } },
		createHold,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const activating = coordinator.activateRuntime("session-1");
	await new Promise((resolve) => setTimeout(resolve, 5));
	await harness.catalog.update("session-1", {
		model: { provider: "anthropic", modelId: "new-model" },
	});
	createHold.resolve();
	const result = await activating;

	assert.equal(result.ok, true);
	assert.equal(harness.calls.setModel, 1);
	assert.deepEqual(harness.calls.setModelArgs[0], {
		provider: "anthropic",
		modelId: "new-model",
	});
});

// 预热已把 Agent 绑上后，用户再改 catalog 模型然后发送：activate 对已绑定 runtime 直接
// 返回，必须在发送前再套一次最新偏好，否则本轮仍用预热时的旧模型。
test("send applies a catalog model change made after the runtime is already bound", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { model: { provider: "openai", modelId: "old-model" } },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const activated = await coordinator.activateRuntime("session-1");
	assert.equal(activated.ok, true);
	assert.deepEqual(harness.calls.setModelArgs[0], {
		provider: "openai",
		modelId: "old-model",
	});

	await harness.catalog.update("session-1", {
		model: { provider: "anthropic", modelId: "new-model" },
	});
	const sent = await coordinator.send(prompt());

	assert.equal(sent.accepted, true);
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.setModel, 2);
	assert.deepEqual(harness.calls.setModelArgs[1], {
		provider: "anthropic",
		modelId: "new-model",
	});
});

test("does not send or bind a new runtime when model setup fails", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { model: { provider: "bad", modelId: "missing" } },
		modelError: "model unavailable",
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.send(prompt());
	assert.equal(result.accepted, false);
	assert.equal(result.delivery, "rejected");
	assert.match(result.error, /model unavailable/);
	assert.equal(harness.entry.status, "draft");
	assert.equal(harness.calls.attach, 0);
	assert.equal(harness.calls.send, 0);
	assert.equal(harness.calls.stop, 1);
});

test("attaches catalog runtimes by full origin identity", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [
			{
				id: "agent-existing",
				projectId: "project-1",
				cwd: "/workspace",
				title: "Existing",
				status: "idle",
				sessionPath: "/home/dev/session.jsonl",
				sessionEnvironment: "wsl",
				sessionSource: "pi",
				wslDistro: "Ubuntu",
				wslUser: "dev",
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const bindings = coordinator.attachCatalogRuntimes([
		{
			...catalogEntry({
				environment: "wsl",
				filePath: "/home/dev/session.jsonl",
				wslDistro: "Ubuntu",
				wslUser: "dev",
				status: "active",
			}),
			preview: "",
			messageCount: 0,
		},
	]);

	assert.equal(bindings.length, 1);
	assert.equal(bindings[0].agentId, "agent-existing");
	assert.deepEqual({ ...coordinator.getRuntimeBinding("agent-existing") }, { sessionId: "session-1", runtimeGeneration: 1 });
});

test("a Codex wait response needs a current ACP binding and a live choice, without occupying the Ask queue", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "running", backend: "acp", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const input = {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
		requestId: "codex-wait-current",
		response: { confirmed: true },
	};
	const calls = [];
	harness.agents.sendUIResponse = async (...args) => {
		calls.push(args);
		return { accepted: args[1] === "codex-wait-current" };
	};
	await assert.rejects(
		coordinator.respondToUi({
			...input,
			runtimeGeneration: runtimeGeneration + 1,
		}),
		/binding changed/,
	);
	await assert.rejects(coordinator.respondToUi({ ...input, sessionId: "session-2" }), /binding changed/);
	assert.equal(calls.length, 0);
	await coordinator.respondToUi(input);
	assert.deepEqual(calls, [[input.agentId, input.requestId, input.response]]);
	await assert.rejects(coordinator.respondToUi({ ...input, requestId: "codex-wait-stale" }), /expired/);
	assert.equal(coordinator.listPendingUiRequests().length, 0);
});

test("Session UI response requires the current binding, generation, and pending request", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
		sourceChannel: "agents:ui-request",
		payload: {
			agentId: "agent-a",
			requestId: "request-ui",
			method: "confirm",
			title: "Continue?",
		},
	});
	const pending = coordinator.listPendingUiRequests("session-1");
	assert.equal(pending.length, 1);
	assert.equal(pending[0].title, "Continue?");
	assert.equal(pending[0].method, "confirm");

	await assert.rejects(
		coordinator.respondToUi({
			sessionId: "session-1",
			requestId: "request-ui",
			agentId: "agent-a",
			runtimeGeneration: generation - 1,
			response: { confirmed: true },
		}),
		/runtime binding changed/i,
	);
	await coordinator.respondToUi({
		sessionId: "session-1",
		requestId: "request-ui",
		agentId: "agent-a",
		runtimeGeneration: generation,
		response: { confirmed: true },
	});
	await assert.rejects(
		coordinator.respondToUi({
			sessionId: "session-1",
			requestId: "request-ui",
			agentId: "agent-a",
			runtimeGeneration: generation,
			response: { confirmed: true },
		}),
		/not pending/i,
	);
	assert.equal(harness.calls.uiResponse, 1);
});

test("SSH locators no longer suppress a bound runtime's events and UI responses", async () => {
	// 意图演进记录（P4.2 收口）：本用例原先锁「ssh locator ⇒ 事件与 UI 响应一律压掉」——同样是
	// 「远端会话不可能有 runtime」时期的拦路码。远端 pi 的 Ask/UI 请求与本地走**同一条** stdio 事件桥，
	// 压掉它会让远端会话卡在无人应答的提问上；身份校验仍然只认 binding（sessionId + agentId +
	// runtimeGeneration），所以「旧 runtime 的迟到结果」这条真实风险仍由 generation 判据挡住。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	await harness.catalog.update("session-1", {
		locator: {
			kind: "ssh",
			hostId: "host-a",
			remotePath: "/srv/repo/session.jsonl",
			remoteSessionId: "remote-1",
		},
	});

	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
		sourceChannel: "agents:ui-request",
		payload: {
			requestId: "request-remote",
			method: "confirm",
			title: "Continue?",
		},
	});
	assert.equal(coordinator.listPendingUiRequests().length, 1);
	assert.deepEqual({ ...coordinator.getTarget("session-1") }, { sessionId: "session-1", agentId: "agent-a", runtimeGeneration });
	await coordinator.respondToUi({
		sessionId: "session-1",
		requestId: "request-remote",
		agentId: "agent-a",
		runtimeGeneration,
		response: { confirmed: true },
	});
	assert.equal(harness.calls.uiResponse, 1);
});

test("error runtime keeps its binding until the pending Session UI request is answered", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
		sourceChannel: "agents:ui-request",
		payload: {
			agentId: "agent-a",
			requestId: "request-ui",
			method: "confirm",
			title: "Continue?",
		},
	});
	harness.tabs[0].status = "error";

	assert.deepEqual(JSON.parse(JSON.stringify(coordinator.getTarget("session-1"))), {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
	});
	await coordinator.respondToUi({
		sessionId: "session-1",
		requestId: "request-ui",
		agentId: "agent-a",
		runtimeGeneration,
		response: { confirmed: true },
	});

	assert.equal(harness.calls.uiResponse, 1);
	assert.equal(coordinator.getTarget("session-1"), undefined);
});

test("batch Ask Question is accepted by the Session UI response gate", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
		sourceChannel: "agents:ui-request",
		payload: {
			agentId: "agent-a",
			requestId: "batch-ui",
			method: "batch_ask",
			batchQuestions: [{ id: "runtime", type: "select", question: "Runtime?" }],
		},
	});

	await coordinator.respondToUi({
		sessionId: "session-1",
		requestId: "batch-ui",
		agentId: "agent-a",
		runtimeGeneration: generation,
		response: {
			value: JSON.stringify({ answers: [{ id: "runtime", value: "node" }] }),
		},
	});

	assert.equal(harness.calls.uiResponse, 1);
});

test("Session UI response is rejected after the closed runtime is unbound", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
		sourceChannel: "agents:ui-request",
		payload: {
			agentId: "agent-a",
			requestId: "request-ui",
			method: "confirm",
			title: "Continue?",
		},
	});

	coordinator.unbindAgent("agent-a");

	await assert.rejects(
		coordinator.respondToUi({
			sessionId: "session-1",
			requestId: "request-ui",
			agentId: "agent-a",
			runtimeGeneration: generation,
			response: { confirmed: true },
		}),
		/runtime binding changed/i,
	);
	assert.equal(harness.calls.uiResponse, 0);
});

test("session runtime inventory and target expose the stable binding triple", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				status: "idle",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 10,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	assert.deepEqual(JSON.parse(JSON.stringify(coordinator.getTarget("session-1"))), {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
	});
	assert.deepEqual(JSON.parse(JSON.stringify(coordinator.listRuntimes())), [
		{
			sessionId: "session-1",
			agentId: "agent-a",
			runtimeGeneration: generation,
			projectId: "project-1",
			cwd: "C:/project",
			status: "idle",
			sessionPath: "C:/sessions/session-1.jsonl",
			createdAt: 10,
		},
	]);
});

test("catalog 归并后 listRuntimes 不留旧 ID 的重复行（同一会话两个运行时条目）", () => {
	// 现场（用户反馈「关联子会话在嵌套显示一个、父同级也显示一个」）：
	// 开子会话先有草稿 ID，首条 prompt 后 catalog 按会话文件把草稿条目归并吸收进存活条目，
	// 旧 ID 进 mergedSessionIds。但绑定表仍以旧 ID 为键 → listRuntimes 吐两条、指向同一个
	// 会话文件 → 渲染层把它们画成两行。归一化必须落到**读取路径**上（catalog 的别名表是权威）。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			id: "session-alive",
			filePath: "C:/sessions/child.jsonl",
			status: "active",
			mergedSessionIds: ["session-stale"],
		}),
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				status: "idle",
				sessionPath: "C:/sessions/child.jsonl",
				createdAt: 1,
			},
		],
	});
	// catalog 声称 session-stale 已被 session-alive 吸收：主进程所有读取都走这个归一化
	// （生产里 SessionCatalog.get 自己也先 resolveSessionId，桩这里补上同一语义）。
	harness.catalog.resolveSessionId = (id) => (id === "session-stale" ? "session-alive" : id);
	const rawGet = harness.catalog.get;
	harness.catalog.get = (sessionId) => rawGet(harness.catalog.resolveSessionId(sessionId));
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	// 绑定记在旧 ID 上（归并发生在绑之后，真实时序就是这样）。
	coordinator.bindExistingAgent("session-stale", "agent-a");

	const listed = coordinator.listRuntimes();
	assert.deepEqual(
		[...listed].map((runtime) => runtime.sessionId),
		["session-alive"],
		"旧 ID 归一化到存活 ID，不能两条都吐",
	);
});

test("listRuntimes 跳过终态 agent，不因为惰性解绑把自己弄挂", () => {
	// 现场：渲染层启动时拉 sessions:runtime-list（唯一的运行时快照入口），主进程直接回
	// 「Session runtime binding changed while building runtime state」，整份快照失败。
	// 根因：listRuntimes 遍历 agentIdBySession 时调 runtimeInfo()，后者经 getTarget → getAgentId
	// 对终态 agent 做惰性解绑（副作用），随后 runtimeInfo 发现自己刚查的绑定没了就抛错。
	// 遍历必须用无副作用的绑定读取，终态/已解绑的条目直接跳过。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/sessions/session-1.jsonl",
			status: "active",
		}),
		extraEntries: [
			catalogEntry({
				id: "session-2",
				filePath: "C:/sessions/session-2.jsonl",
				status: "active",
			}),
		],
		tabs: [
			{
				id: "agent-live",
				projectId: "project-1",
				cwd: "C:/project",
				status: "idle",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 10,
			},
			{
				id: "agent-dead",
				projectId: "project-1",
				cwd: "C:/project",
				status: "error",
				sessionPath: "C:/sessions/session-2.jsonl",
				createdAt: 20,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-live");
	// 终态 agent 也登记进绑定表（现场：进程已 error/closed，但绑定还没收）。
	// listRuntimes 必须当成「已经没了」跳过，而不是在遍历中途触发惰性解绑然后自己抛错。
	coordinator.bindExistingAgent("session-2", "agent-dead");
	const listed = coordinator.listRuntimes();
	// 沙箱 realm 的数组与本进程不是同一构造器：展开成本 realm 的普通数组再比较。
	assert.deepEqual(
		[...listed].map((runtime) => runtime.sessionId),
		["session-1"],
		"终态 agent 不出现，且整份快照不报错",
	);
});

test("anonymous runtime binds an existing --no-session process without attaching a file", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { noSession: true, status: "active" },
		tabs: [
			{
				id: "anonymous-agent",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Anonymous Chat",
				status: "idle",
				noSession: true,
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtime = coordinator.bindAnonymousRuntime("session-1", "anonymous-agent");
	assert.equal(runtime.noSession, true);
	assert.equal(runtime.sessionPath, undefined);

	const sent = await coordinator.send(prompt());
	assert.equal(sent.accepted, true);
	assert.equal(harness.calls.create, 0);
	assert.equal(harness.calls.attach, 0);

	const restarted = await coordinator.restartRuntime(runtime);
	assert.equal(restarted.ok, true);
	assert.equal(restarted.value.runtime.noSession, true);
	assert.equal(harness.calls.attach, 0);
});

test("concurrent activation waits for an anonymous runtime already being created", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { noSession: true, status: "active" },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const pending = deferred();
	const tab = {
		id: "anonymous-agent",
		projectId: "project-1",
		cwd: "C:/project",
		title: "Anonymous Chat",
		status: "idle",
		noSession: true,
		createdAt: 1,
	};
	const pendingActivation = pending.promise.then(() => {
		harness.tabs.push(tab);
		coordinator.bindAnonymousRuntime("session-1", tab.id);
		return tab;
	});

	coordinator.registerPendingRuntime("session-1", pendingActivation);
	const activation = coordinator.activateRuntime("session-1");
	assert.equal(harness.calls.create, 0);
	pending.resolve();

	const result = await activation;
	assert.equal(result.ok, true);
	assert.equal(result.value.agentId, tab.id);
	assert.equal(harness.calls.create, 0);
	assert.equal(coordinator.isActivating("session-1"), false);
});

test("stale generation is rejected before a runtime command reaches AgentManager", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	const result = await coordinator.abortRuntime({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation - 1,
	});
	assert.equal(result.ok, false);
	assert.equal(result.error.code, "SESSION_RUNTIME_CHANGED");
	assert.equal(harness.calls.abort, 0);
});

test("targeted runtime commands return the validated target and command value", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		runtimeState: { isStreaming: false, modelId: "model-a" },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const target = {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
	};
	const [state, commands, compact, edited, deleted, resend, exported, aborted] = await Promise.all([
		coordinator.getRuntimeState(target),
		coordinator.listRuntimeCommands(target),
		coordinator.compactRuntime(target, "compact now"),
		coordinator.editRuntimeMessage(target, "message-1", "updated"),
		coordinator.deleteRuntimeMessage(target, "message-2"),
		coordinator.prepareRuntimeResend(target, "message-3"),
		coordinator.exportRuntimeHtml(target),
		coordinator.abortRuntime(target),
	]);
	for (const result of [state, commands, compact, edited, deleted, resend, exported, aborted]) {
		assert.equal(result.ok, true);
		assert.deepEqual(JSON.parse(JSON.stringify(result.value.target)), target);
	}
	assert.equal(harness.calls.runtimeState, 1);
	assert.equal(harness.calls.commands, 1);
	assert.equal(harness.calls.compact, 1);
	assert.equal(harness.calls.editMessage, 1);
	assert.equal(harness.calls.deleteMessage, 1);
	assert.equal(harness.calls.prepareResend, 1);
	assert.equal(harness.calls.exportHtml, 1);
	assert.equal(harness.calls.abort, 1);
});

test("runtime message snapshots retain the validated Session target", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				status: "idle",
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	assert.deepEqual(JSON.parse(JSON.stringify(coordinator.getRuntimeMessages("session-1"))), {
		target: { sessionId: "session-1", agentId: "agent-a", runtimeGeneration },
		value: [{ id: "message-1", role: "assistant", text: "agent-a", timestamp: 1 }],
	});
	assert.equal(harness.calls.messages, 1);
});

test("runtime message snapshots fail closed when the runtime is replaced during the read", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	let coordinator;
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				status: "idle",
				createdAt: 1,
			},
			{
				id: "agent-b",
				projectId: "project-1",
				cwd: "C:/project",
				status: "idle",
				createdAt: 2,
			},
		],
		getMessages: (agentId) => {
			assert.equal(agentId, "agent-a");
			coordinator.bindExistingAgent("session-1", "agent-b");
			return [{ id: "message-a", role: "assistant", text: "stale", timestamp: 1 }];
		},
	});
	coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-a");

	assert.equal(coordinator.getRuntimeMessages("session-1"), undefined);
	assert.equal(coordinator.getTarget("session-1").agentId, "agent-b");
});

test("runtime model preference is not persisted when AgentManager fails", async () => {
	// 先写 catalog 再调 pi：用户取消「重启生效」后，下次启动仍会套上未确认模型。
	// 失败路径不得改会话记录；needsRestart 由渲染层在用户确认后再 updateRecord。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		modelError: "model apply failed",
	});
	const previousModel = harness.entry.model ? { ...harness.entry.model } : undefined;
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "openai", "gpt-test");
	assert.equal(result.ok, false);
	assert.equal(result.error.code, "SESSION_COMMAND_FAILED");
	assert.deepEqual(harness.entry.model, previousModel);
	assert.equal(harness.calls.update, 0);
	assert.equal(harness.calls.setModel, 1);
	assert.equal(harness.calls.publishRuntimeState, 0, "a rejected model selection must not publish new context usage");
});

test("a runtime-state refresh failure does not turn an applied model selection into a command failure", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	harness.agents.publishRuntimeState = async () => {
		harness.calls.publishRuntimeState += 1;
		throw new Error("Runtime refresh unavailable");
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "openai", "gpt-test");

	assert.equal(result.ok, true);
	assert.equal(harness.entry.model?.modelId, "gpt-test");
	assert.equal(harness.calls.publishRuntimeState, 1);
});

test("runtime thinking falls back to the requested level when no Pi snapshot is available", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { thinkingLevel: "off" },
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		runtimeState: { thinkingLevel: "max" },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeThinking({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "high");

	assert.equal(result.ok, true);
	assert.equal(result.value.value.thinkingLevel, "high");
	assert.equal(harness.entry.thinkingLevel, "high");
	assert.equal(harness.calls.runtimeState, 0);
	assert.equal(harness.calls.modelThinkingState, 1);
});

test("runtime model uses the selected value when no Pi snapshot is available", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		runtimeState: { provider: "runtime", modelId: "fallback-model" },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "router9", "qd/qfmodel", "qwen-3.8-flash");

	assert.equal(result.ok, true);
	assert.equal(result.value.value.provider, "router9");
	assert.equal(result.value.value.modelId, "qd/qfmodel");
	assert.equal(result.value.value.modelName, "qwen-3.8-flash");
	assert.equal(harness.entry.model?.provider, "router9");
	assert.equal(harness.entry.model?.modelId, "qd/qfmodel");
	assert.equal(harness.entry.model?.modelName, "qwen-3.8-flash");
	assert.equal(harness.calls.modelThinkingState, 1);
	assert.equal(harness.calls.setModel, 1);
});
test("Pi model change persists the runtime model name and effective thinking level", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { thinkingLevel: "max" },
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		modelThinkingState: {
			provider: "router9",
			modelId: "qd/qfmodel",
			modelName: "Pi runtime name",
			thinkingLevel: "high",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "router9", "qd/qfmodel", "local alias");

	assert.equal(result.ok, true);
	assert.deepEqual(JSON.parse(JSON.stringify(result.value.value)), {
		provider: "router9",
		modelId: "qd/qfmodel",
		modelName: "Pi runtime name",
		thinkingLevel: "high",
	});
	assert.equal(harness.entry.model?.modelName, "Pi runtime name");
	assert.equal(harness.entry.thinkingLevel, "high");
	assert.equal(harness.calls.setThinking, 0, "set_model owns target-model effort selection");
});

test("manual Pi thinking selection persists the effective runtime level", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { thinkingLevel: "off" },
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		thinkingState: {
			provider: "openai",
			modelId: "gpt-test",
			modelName: "GPT",
			thinkingLevel: "high",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeThinking({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "max");
	const repeated = await coordinator.setRuntimeThinking({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "max");

	assert.equal(result.ok, true);
	assert.equal(result.value.value.thinkingLevel, "high");
	assert.equal(repeated.value.value.thinkingLevel, "high");
	assert.equal(harness.entry.thinkingLevel, "high");
	assert.equal(harness.calls.setThinking, 1);
	assert.equal(harness.calls.modelThinkingState, 1);
});

test("model and thinking changes are serialized so their readbacks cannot race", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		modelThinkingState: {
			provider: "router9",
			modelId: "qd/qfmodel",
			modelName: "runtime",
			thinkingLevel: "high",
		},
		thinkingState: {
			provider: "router9",
			modelId: "qd/qfmodel",
			modelName: "runtime",
			thinkingLevel: "max",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const target = {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
	};

	await Promise.all([coordinator.setRuntimeModel(target, "router9", "qd/qfmodel"), coordinator.setRuntimeThinking(target, "max")]);

	assert.deepEqual(harness.calls.preferenceOrder, ["setModel", "readState", "setThinking", "readState"]);
	assert.equal(harness.entry.thinkingLevel, "max");
});

test("runtime model selection normalizes a blank name to the model id", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "router9", "qd/qfmodel", "   ");

	assert.equal(result.ok, true);
	assert.equal(result.value.value.modelName, "qd/qfmodel", "空白名称不是可显示值，必须回退 modelId");
	assert.equal(harness.entry.model?.modelName, "qd/qfmodel");
	assert.equal(harness.calls.setModel, 1);
});
test("reselecting an already-applied model or thinking level skips duplicate runtime commands", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const target = {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
	};

	await coordinator.setRuntimeModel(target, "router9", "qd/qfmodel");
	await coordinator.setRuntimeModel(target, "router9", "qd/qfmodel");
	await coordinator.setRuntimeThinking(target, "max");
	await coordinator.setRuntimeThinking(target, "max");

	assert.equal(harness.calls.setModel, 1);
	assert.equal(harness.calls.setThinking, 1);
	assert.equal(harness.calls.runtimeState, 0);
	assert.equal(harness.calls.publishRuntimeState, 1, "reselecting the applied model must not repeat the context refresh");
});

test("DSH model change preserves the recorded thinking preference", async () => {
	// 模型和思考档位是独立选择。即使 host 此次返回了规范化后的 high，PiDeck 也不能
	// 擅自把用户保存的 max 改掉；用户切回别的模型时仍应保留原选择。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { backend: "dsh", thinkingLevel: "max" },
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		runtimeState: {
			provider: "jiyuan",
			modelId: "deepseek-v4-flash-0731",
			thinkingLevel: "high",
		},
	});
	harness.agents.backend = "dsh";
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "jiyuan", "deepseek-v4-flash-0731");

	assert.equal(result.ok, true);
	assert.equal(harness.entry.model?.provider, "jiyuan");
	assert.equal(harness.entry.model?.modelId, "deepseek-v4-flash-0731");
	assert.equal(harness.entry.thinkingLevel, "max", "换模型不得改写用户保存的思考档位");
});

test("DSH model change keeps the thinking preference when the new model reports none", async () => {
	// 模型目录没有 reasoningEfforts 不是 PiDeck 清空选择的理由；后端后续决定如何处理。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { backend: "dsh", thinkingLevel: "max" },
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		runtimeState: { provider: "jiyuan", modelId: "deepseek-v4-flash-0731" },
	});
	harness.agents.backend = "dsh";
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "jiyuan", "deepseek-v4-flash-0731");

	assert.equal(result.ok, true);
	assert.equal(harness.entry.thinkingLevel, "max", "新模型未返回档位时也不得清除用户选择");
});

test("DSH activation preserves a thinking preference the host explicitly rejects", async () => {
	// 能力判断属于 host / pi-ai。当前模型拒绝档位时仍保留用户偏好，以便 provider、
	// 模型或其配置随后变化后再次应用；PiDeck 不可根据一次错误静默清空选择。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			status: "active",
			backend: "dsh",
			model: { provider: "jiyuan", modelId: "deepseek-v4-flash-0731" },
			thinkingLevel: "max",
		},
		tabs: [
			{
				id: "agent-old",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "idle",
				createdAt: 1,
			},
		],
	});
	harness.agents.backend = "dsh";
	harness.agents.setThinking = async () => {
		harness.calls.setThinking += 1;
		throw new Error('provider "jiyuan" model "deepseek-v4-flash-0731" does not support reasoning effort "max"');
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const firstGeneration = coordinator.bindExistingAgent("session-1", "agent-old");

	const restarted = await coordinator.restartSession("session-1", "agent-old");

	assert.ok(restarted, "DSH 档位被拒不应让重启失败（警告 + 保留偏好）");
	assert.equal(firstGeneration, 1);
	assert.equal(harness.entry.thinkingLevel, "max", "host 拒绝也不得清空用户选择");
});

test("DSH activation keeps the thinking preference on non-effort host errors", async () => {
	// busy/未就绪等 host 错误不代表档位不受支持：不得误清用户偏好。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			status: "active",
			backend: "dsh",
			model: { provider: "jiyuan", modelId: "deepseek-v4-flash-0731" },
			thinkingLevel: "max",
		},
		tabs: [
			{
				id: "agent-old",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "idle",
				createdAt: 1,
			},
		],
	});
	harness.agents.backend = "dsh";
	harness.agents.setThinking = async () => {
		harness.calls.setThinking += 1;
		throw new Error("dsh selectModel busy: {}");
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-old");

	await coordinator.restartSession("session-1", "agent-old");

	assert.equal(harness.entry.thinkingLevel, "max", "非档位类 host 错误不得清掉用户偏好");
});

test("DSH activation skips replaying a preference the host session already has", async () => {
	// 回归：DSH host 的 session/selectModel 除改会话选择外，还会把选择保存成部署默认模型
	// （agentDefaultModel.saveSelection）。Coordinator 每次激活/重启都无条件重放 catalog
	// 偏好时，「打开/切换 DSH 会话」会悄悄改写全局默认——新建 DSH 会话（以及 dsh CLI/web）
	// 会继承最后一次打开会话的模型/档位。host 当前选择已一致时不得再发 RPC。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			status: "active",
			backend: "dsh",
			model: { provider: "magpie", modelId: "group/free" },
			thinkingLevel: "max",
		},
		tabs: [
			{
				id: "agent-old",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "idle",
				createdAt: 1,
			},
		],
		modelThinkingState: {
			provider: "magpie",
			modelId: "group/free",
			thinkingLevel: "max",
		},
	});
	harness.agents.backend = "dsh";
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-old");

	const restarted = await coordinator.restartSession("session-1", "agent-old");

	assert.ok(restarted, "重启仍须成功");
	assert.equal(harness.calls.setModel, 0, "host 已是目标模型时不得重放 setModel（避免改写部署默认）");
	assert.equal(harness.calls.setThinking, 0, "host 已是目标档位时不得重放 setThinking");
});

test("DSH activation still applies catalog preferences that differ from the host session", async () => {
	// 另一半边界：草稿期改了模型/档位（或 host 里被外部改过）时必须照常下发，不能为了
	// 保护部署默认而吞掉真实偏好变更。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: {
			status: "active",
			backend: "dsh",
			model: { provider: "magpie", modelId: "group/auto" },
			thinkingLevel: "max",
		},
		tabs: [
			{
				id: "agent-old",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session 1",
				status: "idle",
				createdAt: 1,
			},
		],
		modelThinkingState: {
			provider: "magpie",
			modelId: "group/free",
			thinkingLevel: "low",
		},
	});
	harness.agents.backend = "dsh";
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-old");

	const restarted = await coordinator.restartSession("session-1", "agent-old");

	assert.ok(restarted);
	assert.equal(harness.calls.setModel, 1, "模型不同必须应用");
	assert.equal(harness.calls.setThinking, 1, "档位不同必须应用");
	assert.deepEqual(harness.calls.setModelArgs[0], {
		provider: "magpie",
		modelId: "group/auto",
	});
});

test("pi model change keeps the recorded thinking level untouched", async () => {
	// pi 的思考档位是独立偏好，换模型不改变它；catalog.thinkingLevel 只由
	// setRuntimeThinking / applyPreferences 管理，换模型不得顺带清掉。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { thinkingLevel: "max" },
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		runtimeState: {
			provider: "openai",
			modelId: "gpt-test",
			thinkingLevel: "low",
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");

	const result = await coordinator.setRuntimeModel({ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }, "openai", "gpt-test");

	assert.equal(result.ok, true);
	assert.equal(harness.entry.thinkingLevel, "max", "pi 换模型不得改 catalog 思考档位");
});
test("runtime permission preference persists only after the live agent applies it", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
		permissionError: "permission apply failed",
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const target = {
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
	};

	const failed = await coordinator.setRuntimePermission(target, "workspace-write");
	assert.equal(failed.ok, false);
	assert.equal(failed.error.code, "SESSION_COMMAND_FAILED");
	assert.equal(harness.calls.setPermission, 1);
	assert.equal(harness.calls.update, 0);
	assert.notEqual(harness.entry.permissionPreset, "workspace-write");

	harness.agents.setPermission = async (_agentId, preset) => {
		harness.calls.setPermission += 1;
		harness.runtimeState = { permissionPreset: preset };
	};
	const applied = await coordinator.setRuntimePermission(target, "workspace-write");
	assert.equal(applied.ok, true);
	assert.equal(harness.entry.permissionPreset, "workspace-write");
	assert.equal(harness.calls.update, 1);
});

test("stop invalidates the target and restart replaces it with a higher generation", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const baseTab = {
		id: "agent-a",
		projectId: "project-1",
		cwd: "C:/project",
		title: "Session",
		status: "idle",
		sessionPath: "C:/sessions/session-1.jsonl",
		createdAt: 1,
	};

	const stopHarness = createHarness({ tabs: [{ ...baseTab }] });
	const stopCoordinator = new SessionRuntimeCoordinator(stopHarness.catalog, stopHarness.agents, stopHarness.sender);
	const stopGeneration = stopCoordinator.bindExistingAgent("session-1", "agent-a");
	const stopped = await stopCoordinator.stopRuntime({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: stopGeneration,
	});
	assert.equal(stopped.ok, true);
	assert.equal(stopCoordinator.getTarget("session-1"), undefined);

	const restartHarness = createHarness({ tabs: [{ ...baseTab }] });
	const restartCoordinator = new SessionRuntimeCoordinator(restartHarness.catalog, restartHarness.agents, restartHarness.sender);
	const restartGeneration = restartCoordinator.bindExistingAgent("session-1", "agent-a");
	const restarted = await restartCoordinator.restartRuntime({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: restartGeneration,
	});
	assert.equal(restarted.ok, true);
	assert.equal(restarted.value.previousTarget.runtimeGeneration, restartGeneration);
	assert.equal(restarted.value.runtime.agentId, "agent-restarted");
	assert.equal(restarted.value.runtime.runtimeGeneration > restartGeneration, true);
	assert.equal(restarted.value.session.id, "session-1");
});

test("releaseRuntimeForDelete unbinds immediately and waits for the process exit before returning", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const exitGate = deferred();
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "running",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
		stopAndWait: () => exitGate.promise,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-a");
	let released = false;
	const pending = coordinator.releaseRuntimeForDelete("session-1").then(() => {
		released = true;
	});
	// 解绑是同步完成的：侧栏立刻可以移除该行，不必等进程退出；但删除必须等退出真正完成（issue #364）。
	assert.equal(coordinator.getTarget("session-1"), undefined);
	assert.equal(harness.calls.stopWait, 1);
	assert.equal(released, false);
	exitGate.resolve(true);
	await pending;
	assert.equal(released, true);
});

test("releaseRuntimeForDelete 推 detach：非侧栏入口删除后渲染层不能留下幽灵行", async () => {
	// 现场（用户反馈）：删掉父会话后，它开出的关联子会话「自己并列在左侧」，右键删除毫无反应、
	// 「关闭 Agent」只回「会话已不存在，请刷新会话列表」，而刷新也消不掉。
	// 根因：删除只解绑主进程自己的绑定，从不推 detach。渲染层快照于是停在「有运行时」，
	// 而 catalog 里已经没有这条记录：删除项解析不到记录→静默无反应；关闭走
	// resolveStopTarget→catalog.get 为空→SESSION_NOT_FOUND；目录刷新只重拉记录、不碰运行时表。
	// 侧栏删除路径自己清了渲染层状态，所以缺口只在 Web API / 自动化 / 扫描清理等入口暴露。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "idle",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
		stopAndWait: async () => true,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const detached = collectDetachedBindings(coordinator);

	await coordinator.releaseRuntimeForDelete("session-1");

	assert.deepEqual(detached, [{ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }]);
});

test("releaseRuntimeForDelete 无绑定时不推 detach（幂等，不惊动别的会话）", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({ tabs: [] });
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const detached = collectDetachedBindings(coordinator);

	await coordinator.releaseRuntimeForDelete("session-1");

	assert.deepEqual(detached, []);
});

test("releaseRuntimeForDelete resolves after a bounded wait when the process exit times out", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const warnings = [];
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "running",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
		stopAndWait: async () => false,
	});
	const logger = {
		info: () => undefined,
		warn: (_scope, message) => warnings.push(message),
		error: () => undefined,
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender, logger);
	coordinator.bindExistingAgent("session-1", "agent-a");
	await coordinator.releaseRuntimeForDelete("session-1");
	// 超时不能挡住删除（否则又变成「删不掉」），只留一条可诊断的 warn。
	assert.equal(harness.calls.stopWait, 1);
	assert.deepEqual(warnings, ["Agent exit timed out before session delete"]);
});

test("releaseRuntimeForDelete falls back to a plain stop for gateways without exit waiting", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "running",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-1", "agent-a");
	await coordinator.releaseRuntimeForDelete("session-1");
	assert.equal(harness.calls.stop, 1);
	assert.equal(harness.calls.stopWait, 0);
});

test("commandFailure classifies message-not-found separately from session-not-found", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	// 编辑/删除/重发缓存与文件都未命中的错误 → MESSAGE_NOT_FOUND（不再误报「会话已不存在」）
	const messageMiss = coordinator.commandFailure(new Error("Message not found"));
	assert.equal(messageMiss.ok, false);
	assert.equal(messageMiss.error.code, "MESSAGE_NOT_FOUND");
	const fileMiss = coordinator.commandFailure(new Error("Message was not found on the active session branch"));
	assert.equal(fileMiss.error.code, "MESSAGE_NOT_FOUND");
	// SessionFileEditor 在 RPC leaf 不在 JSONL 时抛这条：文案不含 "message not found"，
	// 旧实现落到 SESSION_COMMAND_FAILED（「会话操作失败，请重试」）。
	const staleLeaf = new Error("The active session branch is no longer present in the file");
	staleLeaf.code = "SESSION_ENTRY_NOT_FOUND";
	assert.equal(coordinator.commandFailure(staleLeaf).error.code, "MESSAGE_NOT_FOUND");
	const offBranch = new Error("The requested entry is not part of the active session branch");
	offBranch.code = "SESSION_ENTRY_NOT_FOUND";
	assert.equal(coordinator.commandFailure(offBranch).error.code, "MESSAGE_NOT_FOUND");
	// 回归：真正的会话不存在仍归 SESSION_NOT_FOUND
	const sessionMiss = coordinator.commandFailure(new Error("Session not found: session-1"));
	assert.equal(sessionMiss.ok, false);
	assert.equal(sessionMiss.error.code, "SESSION_NOT_FOUND");
	// Agent 运行实例已不存在（stop/restart 后立即操作）：是「没有可用的运行实例」
	// 而非「会话已不存在」——旧实现归 SESSION_NOT_FOUND，用户删消息收到
	// 「删除失败:会话已不存在，请刷新会话列表后重试」但刷新后依然复现（2026-08 反馈）
	const agentMiss = coordinator.commandFailure(new Error("Agent not found: agent-1"));
	assert.equal(agentMiss.error.code, "SESSION_RUNTIME_UNAVAILABLE");
});

test("commandFailure classifies model-not-found as SESSION_MODEL_NOT_FOUND (not session gone)", () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	// set_model 报 "Model not found: provider/model"（本地 models.json 也没有该模型，
	// 如手误/解析错位产生的假模型）→ 模型不存在，绝不误报「会话已不存在」。
	const modelMiss = coordinator.commandFailure(new Error("Model not found: grok.weishiair.de/copy"));
	assert.equal(modelMiss.ok, false);
	assert.equal(modelMiss.error.code, "SESSION_MODEL_NOT_FOUND");
	// {model} 参数提取：i18n 文案「模型未找到：{model}」有值
	assert.equal(modelMiss.error.params?.model, "grok.weishiair.de/copy");
	// 注意：vm 沙箱里主 realm 的 Error 不满足 instanceof，needsRestart 分支无法行为级验证，
	// 用源码断言确认该分支同样提取 model 参数（本地有模型时引导重启而非误报会话不存在）
	const coordinatorSource = readSessionRuntimeCoordinatorSources();
	assert.match(coordinatorSource, /needsRestart: true,[\s\S]*?params: \{ model: this\.extractModelFromNotFound\(error\.message\) \?\? error\.message \}/);
});

test("catalog message mutation writes the file only after the runtime is stopped", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/sessions/session-1.jsonl",
			status: "active",
		}),
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	const liveEdit = await coordinator.editCatalogMessage("session-1", "message-1", "updated");
	assert.equal(liveEdit.ok, false);
	assert.equal(liveEdit.error.code, "SESSION_RUNTIME_BUSY");
	assert.equal(harness.calls.mutatePersisted.length, 0);

	const stopped = await coordinator.stopRuntime({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
	});
	assert.equal(stopped.ok, true);
	const edited = await coordinator.editCatalogMessage("session-1", "message-1", "updated");
	const deleted = await coordinator.deleteCatalogMessage("session-1", "message-2");
	const resend = await coordinator.prepareCatalogResend("session-1", "message-3");
	assert.equal(edited.ok, true);
	assert.equal(deleted.ok, true);
	assert.equal(resend.ok, true);
	assert.equal(resend.value.text, "hello");
	assert.deepEqual(
		harness.calls.mutatePersisted.map((item) => item.operation),
		["edit", "delete", "resend"],
	);
});

test("catalog image removal refuses live runtime and forwards a stopped session target", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/sessions/session-1.jsonl",
			status: "active",
		}),
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	const imageTarget = {
		index: 1,
		expectedImageCount: 2,
		expectedHash: "a".repeat(64),
	};
	const live = await coordinator.removeCatalogMessageImage("session-1", "message-1", imageTarget, "entry-1");
	assert.equal(live.ok, false);
	assert.equal(live.error.code, "SESSION_RUNTIME_BUSY");
	assert.equal(harness.calls.mutatePersisted.length, 0);
	assert.equal(
		(
			await coordinator.stopRuntime({
				sessionId: "session-1",
				agentId: "agent-a",
				runtimeGeneration,
			})
		).ok,
		true,
	);
	assert.equal((await coordinator.removeCatalogMessageImage("session-1", "message-1", imageTarget, "entry-1")).ok, true);
	assert.equal(harness.calls.mutatePersisted.length, 1);
	assert.equal(harness.calls.mutatePersisted[0].operation, "remove-image");
	assert.equal(harness.calls.mutatePersisted[0].extra.entryId, "entry-1");
	assert.deepEqual(harness.calls.mutatePersisted[0].extra.imageTarget, imageTarget);
});

test("catalog image removal rejects non-pi and anonymous sessions without writing", async () => {
	for (const entry of [catalogEntry({ backend: "dsh" }), catalogEntry({ backend: "imagegen" }), catalogEntry({ backend: "acp" }), catalogEntry({ filePath: undefined })]) {
		const { SessionRuntimeCoordinator } = loadCoordinator();
		const harness = createHarness({ entry });
		const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
		const result = await coordinator.removeCatalogMessageImage("session-1", "message-1", { index: 0, expectedImageCount: 1, expectedHash: "a".repeat(64) });
		assert.equal(result.ok, false);
		assert.equal(harness.calls.mutatePersisted.length, 0);
	}
});

test("catalog message mutation refuses DSH sessions", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			backend: "dsh",
			dshSessionId: "dsh-1",
			status: "active",
		}),
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const result = await coordinator.deleteCatalogMessage("session-1", "message-1");
	assert.equal(result.ok, false);
	assert.equal(result.error.code, "SESSION_COMMAND_FAILED");
	assert.match(result.error.debugDetails, /dsh/);
	assert.equal(harness.calls.mutatePersisted.length, 0);
});

test("catalog message mutation routes SSH records to the remote write port, never to the local path branch", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/stale/session.jsonl",
			locator: { kind: "ssh", hostId: "host-a", remoteSessionId: "remote-1" },
		}),
	});
	const mutations = [];
	const port = {
		mutate: async (input) => {
			mutations.push(input);
			return { text: "remote snapshot" };
		},
	};
	const localPathLookups = [];
	const originalGetLocalFilePath = harness.catalog.getLocalFilePath;
	harness.catalog.getLocalFilePath = (sessionId) => {
		localPathLookups.push(sessionId);
		return originalGetLocalFilePath(sessionId);
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender, undefined, undefined, () => port);

	const edited = await coordinator.editCatalogMessage("session-1", "message-1", "updated", "entry-1");
	const deleted = await coordinator.deleteCatalogMessage("session-1", "message-2", "entry-2");
	const resend = await coordinator.prepareCatalogResend("session-1", "message-3", "entry-3");

	assert.equal(edited.ok, true);
	assert.equal(deleted.ok, true);
	assert.equal(resend.ok, true);
	assert.equal(resend.value.text, "remote snapshot");
	// 三条链路共用一个写面，参数逐字段透传（locator 身份也带上，写面自己再校验一次）。
	assert.deepEqual(
		mutations.map((input) => [input.operation, input.messageId, input.entryId, input.hostId]),
		[
			["edit", "message-1", "entry-1", "host-a"],
			["delete", "message-2", "entry-2", "host-a"],
			["resend", "message-3", "entry-3", "host-a"],
		],
	);
	assert.equal(mutations[0].newText, "updated");
	assert.equal(mutations[1].newText, undefined);
	assert.equal(mutations[0].locator.kind, "ssh");
	// 「不再被 ssh 分支影响」：本机路径入口一次都没被调、本机文件改写一次都没有。
	assert.deepEqual(localPathLookups, []);
	assert.equal(harness.calls.mutatePersisted.length, 0);
});

test("catalog message mutation on an SSH record fails closed when no remote write port is assembled", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/stale/session.jsonl",
			locator: { kind: "ssh", hostId: "host-a", remoteSessionId: "remote-1" },
		}),
	});
	const localPathLookups = [];
	const originalGetLocalFilePath = harness.catalog.getLocalFilePath;
	harness.catalog.getLocalFilePath = (sessionId) => {
		localPathLookups.push(sessionId);
		return originalGetLocalFilePath(sessionId);
	};
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const result = await coordinator.deleteCatalogMessage("session-1", "message-1");

	// 稳定码，不落回本机路径分支（旧行为是 UNSUPPORTED_PROJECT_LOCATION，那是「本地路径不存在」的误报）。
	assert.equal(result.ok, false);
	assert.equal(result.error.code, "SESSION_COMMAND_FAILED");
	assert.equal(result.error.debugDetails, "REMOTE_SESSION_HISTORY_WRITER_UNAVAILABLE");
	assert.deepEqual(localPathLookups, []);
	assert.equal(harness.calls.mutatePersisted.length, 0);
});

test("a running SSH session refuses the mutation with zero remote commands (fail-closed)", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			backend: "pi",
			locator: { kind: "ssh", hostId: "host-a", remoteSessionId: "remote-1" },
		}),
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	let mutations = 0;
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender, undefined, undefined, () => ({
		mutate: async () => {
			mutations += 1;
			return undefined;
		},
	}));
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");

	// 先判后发：绑定存在时一个远端命令都不发（可执行文案由渲染层按 SESSION_RUNTIME_BUSY 给出）。
	for (const run of [() => coordinator.editCatalogMessage("session-1", "message-1", "updated"), () => coordinator.deleteCatalogMessage("session-1", "message-1"), () => coordinator.prepareCatalogResend("session-1", "message-1")]) {
		const result = await run();
		assert.equal(result.ok, false);
		assert.equal(result.error.code, "SESSION_RUNTIME_BUSY");
		assert.match(result.error.debugDetails, /Stop the running agent/);
	}
	assert.equal(mutations, 0);
	assert.equal(harness.calls.mutatePersisted.length, 0);

	// 停掉之后同一条 ssh 记录就能写（拒绝只是运行期冲突规则，不是永久禁用）。
	const stopped = await coordinator.stopRuntime({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
	});
	assert.equal(stopped.ok, true);
	assert.equal(mutations, 0);
	const afterStop = await coordinator.deleteCatalogMessage("session-1", "message-1");
	assert.equal(afterStop.ok, true);
	assert.equal(mutations, 1);
});

test("remote write failures map onto the session command error codes without leaking paths", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			backend: "pi",
			locator: { kind: "ssh", hostId: "host-a", remoteSessionId: "remote-1" },
		}),
	});
	const failing = (error) => new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender, undefined, undefined, () => ({ mutate: async () => Promise.reject(error) }));

	// 远端上界（默认 256 KiB）与本机 32MB 不同：体积参数必须跟着错误走。
	const tooLarge = Object.assign(new Error("REMOTE_SESSION_HISTORY_WRITER_FILE_TOO_LARGE"), { details: { size: 300_000, limit: 262_144 } });
	const tooLargeResult = await failing(tooLarge).editCatalogMessage("session-1", "message-1", "updated");
	assert.equal(tooLargeResult.ok, false);
	assert.equal(tooLargeResult.error.code, "SESSION_FILE_TOO_LARGE");
	assert.equal(tooLargeResult.error.params.limitMb, 1, "文案里的上界必须是远端真实上界");

	// 目标条目不在远端文件里 = 未找到（与在本机链路的分类一致）。
	const missing = await failing(new Error("REMOTE_SESSION_HISTORY_WRITER_MESSAGE_NOT_FOUND")).editCatalogMessage("session-1", "message-1", "updated");
	assert.equal(missing.error.code, "MESSAGE_NOT_FOUND");

	const conflict = await failing(new Error("REMOTE_SESSION_HISTORY_WRITER_FILE_CHANGED")).deleteCatalogMessage("session-1", "message-1");
	assert.equal(conflict.ok, false);
	assert.equal(conflict.error.code, "SESSION_COMMAND_FAILED");
	assert.equal(conflict.error.debugDetails, "REMOTE_SESSION_HISTORY_WRITER_FILE_CHANGED");
	// 其余稳定码落 SESSION_COMMAND_FAILED，且 debugDetails 只有码（不含路径/命令/正文）。
	const failed = await failing(new Error("REMOTE_SESSION_HISTORY_WRITER_COMMAND_FAILED")).deleteCatalogMessage("session-1", "message-1");
	assert.equal(failed.error.code, "SESSION_COMMAND_FAILED");
	assert.equal(failed.error.debugDetails, "REMOTE_SESSION_HISTORY_WRITER_COMMAND_FAILED");
	// F5：提交 rename 已发生但回执丢失 = 结果未确认（可能已生效）。必须保留独立 debugDetails，
	// 渲染层据此显示「重新加载核对、不自动重试」，而不是通用「会话操作失败，请重试」。
	const unconfirmed = await failing(new Error("REMOTE_SESSION_HISTORY_WRITER_RESULT_UNCONFIRMED")).deleteCatalogMessage("session-1", "message-1");
	assert.equal(unconfirmed.ok, false);
	assert.equal(unconfirmed.error.code, "SESSION_COMMAND_FAILED");
	assert.equal(unconfirmed.error.debugDetails, "REMOTE_SESSION_HISTORY_WRITER_RESULT_UNCONFIRMED");
	assert.notEqual(unconfirmed.error.debugDetails, "REMOTE_SESSION_HISTORY_WRITER_COMMAND_FAILED");
	// 裸异常（写面之外的装配错误）折叠成传输失败码，不外传自由文本。
	const folded = await failing(new Error("boom /home/dev/.pi/agent/sessions/x.jsonl")).editCatalogMessage("session-1", "message-1", "updated");
	assert.equal(folded.error.debugDetails, "REMOTE_SESSION_HISTORY_WRITER_TRANSPORT_FAILED");
});

test("local records keep the local file branch even when a remote write port is assembled", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/sessions/session-1.jsonl",
			status: "active",
		}),
	});
	let mutations = 0;
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender, undefined, undefined, () => ({
		mutate: async () => {
			mutations += 1;
			return undefined;
		},
	}));

	const edited = await coordinator.editCatalogMessage("session-1", "message-1", "updated");
	const resend = await coordinator.prepareCatalogResend("session-1", "message-3");

	assert.equal(edited.ok, true);
	assert.equal(resend.ok, true);
	assert.equal(resend.value.text, "hello");
	// 本机链路逐字不变：还是 mutatePersistedSessionMessage，远端写面一次都不参与。
	assert.deepEqual(
		harness.calls.mutatePersisted.map((item) => item.operation),
		["edit", "resend"],
	);
	assert.equal(mutations, 0);
});

test("SessionCommandIpcError maps MESSAGE_NOT_FOUND to the dedicated copy key", () => {
	const { SessionCommandIpcError } = compileModule("src/main/sessions/SessionCommandIpcError.ts");
	const translate = (key) => key;
	const error = new SessionCommandIpcError({ code: "MESSAGE_NOT_FOUND", debugDetails: "Message not found" }, translate);
	assert.equal(error.code, "MESSAGE_NOT_FOUND");
	assert.equal(error.message, "sessionCommand.messageNotFound");
	// 回归：SESSION_NOT_FOUND 仍映射到会话文案 key
	const sessionError = new SessionCommandIpcError({ code: "SESSION_NOT_FOUND", debugDetails: "Session not found" }, translate);
	assert.equal(sessionError.message, "sessionCommand.sessionNotFound");
});

test("stopRuntime canonicalizes a remapped draft target via the live agent binding", async () => {
	// 定时任务草稿被扫描合并后 sessionId 会换新：渲染层仍持有旧 sessionId/generation，
	// 停止必须按 agentId 的 live 绑定规范化，而不是报「会话不存在」。
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({ id: "session-draft", status: "draft" }),
		tabs: [
			{
				id: "agent-a",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "running",
				sessionPath: "C:/sessions/scanned.jsonl",
				createdAt: 1,
			},
		],
	});
	// 模拟扫描合并后的 catalog：草稿行已 splice 掉，只剩 remap 后的行。
	const scannedEntry = catalogEntry({
		id: "session-scanned",
		status: "active",
		filePath: "C:/sessions/scanned.jsonl",
	});
	harness.catalog.get = (sessionId) => (sessionId === "session-scanned" ? { ...scannedEntry } : undefined);
	harness.catalog.getRecord = (sessionId) => (sessionId === "session-scanned" ? { ...scannedEntry, preview: "", messageCount: 0 } : undefined);

	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	coordinator.bindExistingAgent("session-scanned", "agent-a");
	const binding = coordinator.getTarget("session-scanned");
	assert.ok(binding);

	// 渲染层传来的目标：旧草稿 sessionId + 过期 generation，但 agentId 是活的。
	const staleTarget = {
		sessionId: "session-draft",
		agentId: "agent-a",
		runtimeGeneration: binding.runtimeGeneration + 5,
	};
	const stopped = await coordinator.stopRuntime(staleTarget);
	assert.equal(stopped.ok, true);
	// 返回的是规范化后的 live 目标，不再是渲染层的陈旧身份。
	assert.equal(stopped.value.sessionId, "session-scanned");
	assert.equal(harness.calls.stop, 1);
	// 停止后解绑，无残留绑定。
	assert.equal(coordinator.getTarget("session-scanned"), undefined);
});

test("stopRuntime reports SESSION_NOT_FOUND only when neither binding nor catalog row exists", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness();
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	// agentId 从未绑定 + catalog 无行：真正的会话不存在。
	const missing = await coordinator.stopRuntime({
		sessionId: "session-ghost",
		agentId: "agent-ghost",
		runtimeGeneration: 0,
	});
	assert.equal(missing.ok, false);
	assert.equal(missing.error.code, "SESSION_NOT_FOUND");

	// 有 catalog 行但 agent 未绑定：是「运行实例不可用」，不是会话不存在。
	const unbound = await coordinator.stopRuntime({
		sessionId: "session-1",
		agentId: "agent-ghost",
		runtimeGeneration: 0,
	});
	assert.equal(unbound.ok, false);
	assert.equal(unbound.error.code, "SESSION_RUNTIME_UNAVAILABLE");
});

/**
 * 会话文件过大（SESSION_FILE_TOO_LARGE）的稳定映射与展示参数。
 *
 * 背景（2026-09 第三次同类闪退）：SessionFileEditor 的编辑类操作需要完整文档，
 * 无法流式化，因此对超过 32MB 的会话文件直接拒绝。若不把它单独映射成稳定错误码，
 * 用户只看到泛化的「会话操作失败，请重试」——既不知道原因，也不知道「这个会话大到
 * 改不了」，重试永远不会成功（正确动作是换会话 / 导出归档）。
 */
test("SESSION_FILE_TOO_LARGE 被映射为稳定错误码，且带上体积参数", () => {
	const source = readSessionRuntimeCoordinatorSources();
	// 必须按 editorCode 识别（而不是靠 message 文本），否则改文案就会静默退回泛化错误
	assert.match(source, /editorCode === "SESSION_FILE_TOO_LARGE"/);
	assert.match(source, /SESSION_FILE_TOO_LARGE"\s*\?\s*"SESSION_FILE_TOO_LARGE"/);
	// 文案两个占位符都要有值，缺一就会把 {limitMb} 原样显示给用户
	assert.match(source, /sessionFileSizeParams\(error\)/);
	assert.match(source, /code === "SESSION_FILE_TOO_LARGE"/);
});

test("sessionFileSizeMb：字节换算成 MB，缺参时给保守默认不漏占位符", () => {
	const { sessionFileSizeMb, bytesToMb } = compileModule("src/main/sessions/sessionFileSizeCopy.ts");
	// 200MB 文件、32MB 上限
	assert.deepEqual(
		{
			...sessionFileSizeMb({
				size: 200 * 1024 * 1024,
				limit: 32 * 1024 * 1024,
			}),
		},
		{ sizeMb: 200, limitMb: 32 },
	);
	// 向上取整：略超 1MB 显示 2MB（宁可略大也不显示 0MB 误导）
	assert.equal(sessionFileSizeMb({ size: 1024 * 1024 + 1 }).sizeMb, 2);
	assert.equal(bytesToMb(0), 0);
	assert.equal(bytesToMb(Number.NaN), 0);
	// 两个占位符都必须有值：limit 缺省兜底 32MB
	const fallback = sessionFileSizeMb({});
	assert.equal(typeof fallback.sizeMb, "number");
	assert.equal(fallback.limitMb, 32);
});

test("渲染层与主进程的错误码→文案映射都覆盖 SESSION_FILE_TOO_LARGE", () => {
	for (const file of ["src/renderer/src/utils/sessionCommands.ts", "src/main/sessions/SessionCommandIpcError.ts"]) {
		const source = readFileSync(file, "utf8");
		assert.match(source, /SESSION_FILE_TOO_LARGE: "sessionCommand\.fileTooLarge"/, `${file} 缺少 SESSION_FILE_TOO_LARGE 的文案映射`);
	}
});

test("中英文案都提供 fileTooLarge 且带 sizeMb / limitMb 占位", () => {
	const source = readFileSync("src/shared/i18n/mainProcessCopy.ts", "utf8");
	// 中英各一处，且都必须含两个占位符（漏占位会让模板串直接展示）
	const matches = source.match(/"sessionCommand\.fileTooLarge": "[^"]*"/g) ?? [];
	assert.equal(matches.length, 2, "中英文案各一条");
	for (const line of matches) {
		assert.match(line, /\{sizeMb\}/, `${line} 缺少 {sizeMb}`);
		assert.match(line, /\{limitMb\}/, `${line} 缺少 {limitMb}`);
	}
});

/**
 * 端到端：SessionFileEditor 的过大错误 → 协调器错误码 → 渲染层文案。
 * 这条链路任一段断开，用户都会退回泛化的「会话操作失败，请重试」。
 */
test("过大错误经协调器映射后能渲染出带体积的中文文案", () => {
	const { sessionFileSizeMb } = compileModule("src/main/sessions/sessionFileSizeCopy.ts");
	const i18n = compileModule("src/shared/i18n/mainProcessCopy.ts");
	const params = sessionFileSizeMb({
		size: 200 * 1024 * 1024,
		limit: 32 * 1024 * 1024,
	});
	const render = (dict) => dict["sessionCommand.fileTooLarge"].replace(/\{(\w+)\}/g, (m, key) => String(params[key] ?? m));

	const zh = render(i18n.mainProcessZhCN);
	const en = render(i18n.mainProcessEnUS);
	assert.match(zh, /200MB/);
	assert.match(zh, /32MB/);
	assert.match(en, /200MB/);
	// 两个占位符都必须被替换掉（漏掉会把模板串展示给用户）
	assert.doesNotMatch(zh, /\{\w+\}/);
	assert.doesNotMatch(en, /\{\w+\}/);
});

test("catalog mutation returns success when runtime re-activates mid-write (file already persisted)", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/sessions/session-1.jsonl",
			status: "active",
		}),
		tabs: [{ id: "agent-a", status: "idle", createdAt: 1 }],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const generation = coordinator.bindExistingAgent("session-1", "agent-a");
	const stopped = await coordinator.stopRuntime({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration: generation,
	});
	assert.equal(stopped.ok, true);

	// 模拟「写盘期间用户点发送重新激活」：桩执行时重新绑定运行实例，
	// 写后复检 requireStoppedForFileMutation 会发现 busy。
	// 2026-10 修复前：此时报 SESSION_RUNTIME_BUSY，但文件已改（用户被误导重试 → 二次编辑）。
	const original = harness.agents.mutatePersistedSessionMessage;
	harness.agents.mutatePersistedSessionMessage = async (...args) => {
		coordinator.bindExistingAgent("session-1", "agent-a");
		return original.apply(harness.agents, args);
	};
	const result = await coordinator.editCatalogMessage("session-1", "message-1", "updated");
	assert.equal(result.ok, true, "文件已持久化的变更应按成功返回，而不是误导性的 BUSY");
	assert.equal(harness.calls.mutatePersisted.length, 1);
});

/** 记录 coordinator 自己发起的 detach 推送（拷贝一份，避免断言时读到被后续改写的对象）。 */
function collectDetachedBindings(coordinator) {
	const detached = [];
	coordinator.setDetachedNotifier((binding) => detached.push({ ...binding }));
	return detached;
}

/** 绑定 session-1 → agent-a 的测试前置：catalog 有文件路径，agent 行按用例给状态。 */
function bindTerminalHarness(tabs, logger) {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: catalogEntry({
			filePath: "C:/sessions/session-1.jsonl",
			status: "active",
		}),
		tabs,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender, logger);
	const runtimeGeneration = coordinator.bindExistingAgent("session-1", "agent-a");
	return { harness, coordinator, runtimeGeneration };
}

for (const [label, tabs] of [
	[
		"error 且进程已死",
		[
			{
				id: "agent-a",
				status: "error",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
	],
	[
		"closed",
		[
			{
				id: "agent-a",
				status: "closed",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
	],
	["agent 已从列表消失", []],
]) {
	test(`终态惰性解绑推 detach：${label}`, () => {
		// 回归（2026-10）：getAgentId 在查询路径里静默解绑终态 agent，渲染层快照因而永远停在
		// error——红点常亮、「关闭 Agent」对着不存在的运行实例反复失败。解绑必须推 detach。
		const { coordinator, runtimeGeneration } = bindTerminalHarness(tabs);
		const detached = collectDetachedBindings(coordinator);

		assert.equal(coordinator.getTarget("session-1"), undefined);
		assert.deepEqual(detached, [{ sessionId: "session-1", agentId: "agent-a", runtimeGeneration }]);

		// 幂等：绑定已丢，重复查询不得反复推（渲染层不需要重复收敛）
		assert.equal(coordinator.getAgentId("session-1"), undefined);
		assert.equal(detached.length, 1);
	});
}

test("live runtime 与「复活成功」的 error runtime 都不推 detach", () => {
	const live = bindTerminalHarness([
		{
			id: "agent-a",
			status: "idle",
			sessionPath: "C:/sessions/session-1.jsonl",
			createdAt: 1,
		},
	]);
	const liveDetached = collectDetachedBindings(live.coordinator);
	assert.equal(live.coordinator.getTarget("session-1").agentId, "agent-a");
	assert.deepEqual(liveDetached, []);

	// 回复级错误（Issue #218）进程仍存活：先复活复用原进程，同样不得推 detach 把绑定打掉
	const revived = bindTerminalHarness([
		{
			id: "agent-a",
			status: "error",
			sessionPath: "C:/sessions/session-1.jsonl",
			createdAt: 1,
		},
	]);
	revived.harness.agents.reviveIfProcessAlive = (agentId) => {
		const tab = revived.harness.tabs.find((candidate) => candidate.id === agentId);
		if (!tab) return false;
		tab.status = "idle";
		return true;
	};
	const revivedDetached = collectDetachedBindings(revived.coordinator);
	assert.equal(revived.coordinator.getTarget("session-1").agentId, "agent-a");
	assert.deepEqual(revivedDetached, []);
});

test("闲置复原只接受「已绑定 + 无待答请求 + 进程存活」的 error agent", () => {
	// 回复级错误（Issue #218）的进程仍活着，但 error 终态永不进入 idle，闲置释放器永远回收
	// 不到它的进程。复原是不丢状态又能回到闲置生命周期的唯一入口，所以放行条件必须严格。
	const unbound = bindTerminalHarness([
		{
			id: "agent-a",
			status: "error",
			sessionPath: "C:/sessions/session-1.jsonl",
			createdAt: 1,
		},
	]);
	unbound.harness.agents.reviveIfProcessAlive = () => true;
	// 未绑定的 agentId（启动阶段就失败）：不复活
	assert.equal(unbound.coordinator.reviveIdleErrorAgent("agent-other"), false);

	const { harness, coordinator, runtimeGeneration } = bindTerminalHarness([
		{
			id: "agent-a",
			status: "error",
			sessionPath: "C:/sessions/session-1.jsonl",
			createdAt: 1,
		},
	]);
	let revived = 0;
	harness.agents.reviveIfProcessAlive = (agentId) => {
		const tab = harness.tabs.find((candidate) => candidate.id === agentId);
		if (!tab || tab.status !== "error") return false;
		tab.status = "idle";
		revived += 1;
		return true;
	};

	// error + 待答请求：任务仍在等用户回答（在用任务）→ 拒绝复原
	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
		sourceChannel: "agents:ui-request",
		payload: {
			agentId: "agent-a",
			requestId: "request-ui",
			method: "confirm",
			title: "Continue?",
		},
	});
	assert.equal(coordinator.hasLiveRuntime("session-1"), true);
	assert.equal(coordinator.reviveIdleErrorAgent("agent-a"), false);
	assert.equal(revived, 0);
	assert.equal(harness.tabs[0].status, "error");

	// 请求结束（已答/取消）后才允许复原：状态回 idle，绑定与消息保持不变
	coordinator.observeRuntimeEvent({
		sessionId: "session-1",
		agentId: "agent-a",
		runtimeGeneration,
		sourceChannel: "agents:ui-request",
		payload: { agentId: "agent-a", requestId: "request-ui", completed: true },
	});
	assert.equal(coordinator.reviveIdleErrorAgent("agent-a"), true);
	assert.equal(revived, 1);
	assert.equal(harness.tabs[0].status, "idle");
	assert.equal(coordinator.getAgentId("session-1"), "agent-a");
});

test("detach 推送抛错不连带让查询失败（解绑发生在读写盘 IPC 路径里）", () => {
	const warns = [];
	const logger = {
		info: () => {},
		warn: (scope, message, detail) => warns.push({ scope, message, detail }),
		error: () => {},
	};
	const { coordinator, runtimeGeneration } = bindTerminalHarness(
		[
			{
				id: "agent-a",
				status: "closed",
				sessionPath: "C:/sessions/session-1.jsonl",
				createdAt: 1,
			},
		],
		logger,
	);
	coordinator.setDetachedNotifier(() => {
		throw new Error("webContents destroyed");
	});

	assert.doesNotThrow(() => coordinator.getTarget("session-1"));
	assert.equal(coordinator.getRuntimeBinding("agent-a"), undefined);
	assert.equal(warns.length, 1);
	assert.equal(warns[0].scope, "session-runtime");
	assert.equal(warns[0].message, "Runtime detach notification failed");
	assert.deepEqual(
		{ ...warns[0].detail, error: undefined },
		{
			sessionId: "session-1",
			agentId: "agent-a",
			runtimeGeneration,
			error: undefined,
		},
	);
	// 沙箱内 Error 与本进程不是同一构造器，错误文本按 String(error) 形态断言
	assert.match(String(warns[0].detail.error), /webContents destroyed/);
});

test("main 装配把惰性解绑接成 sessions:runtime-detach 推送", () => {
	const mainSource = mainIpcSource;
	const coordinatorSource = readSessionRuntimeCoordinatorSources();

	// 装配层必须注入通知器，且走既有的 detach 信封（渲染层只认这一条协议）
	assert.match(mainSource, /sessionRuntimeCoordinator\.setDetachedNotifier\(\(binding\)\s*=>\s*emitSessionRuntimeDetach\(binding\)\)/);
	// 只在终态惰性解绑这一处推：stop/restart 的解绑由调用方推送，重复推会打乱代际判定
	assert.match(coordinatorSource, /this\.unbindTerminalAgent\(agentId\);\s*\/\/[^\n]*\n\s*if \(binding\) this\.notifyRuntimeDetached\(\{ \.\.\.binding, agentId \}\);/);
	// 删除路径是第二个例外：它自己解绑，而且**没有任何调用方**会补发 detach（Web API /
	// 自动化 / 扫描清理都直接调它），漏推就留下删不掉的幽灵行（见 releaseRuntimeForDelete 用例）。
	assert.match(coordinatorSource, /this\.unbindAgentUnchecked\(target\.agentId\);\s*\n\s*this\.notifyRuntimeDetached\(target\);/);
	assert.equal(coordinatorSource.match(/notifyRuntimeDetached\(/g).length, 3, "notifyRuntimeDetached 应只有定义 + 终态解绑 + 删除释放两处调用");
});

/**
 * 草稿期换后端/换 ACP 工具必须能「立刻」作废进行中的激活。
 *
 * 现场（用户反馈）：ACP 预热是一次完整握手（npx 拉包 + session/new，秒级），旧实现里
 * catalog 改了后端之后旧激活照样 bind，于是会话要等它握手结束/失败才切得动，而且绑定
 * 与 acpSessionId 回写都还挂在旧后端进程上。
 */
test("cancelActivation 让进行中的激活在 bind 前作废：停进程、不 bind、不回写 acpSessionId", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const handshake = deferred();
	const harness = createHarness({
		entry: { backend: "acp", acpToolId: "tool-claude", status: "draft" },
		// 握手窗口：create 一直挂着，等价于 ACP 的 performAcpHandshake 还没回包。
		createHold: handshake,
		createdTab: {
			id: "agent-acp",
			projectId: "project-1",
			cwd: "C:/project",
			title: "Session 1",
			status: "idle",
			sessionId: "acp-session-1",
			deckSessionId: "session-1",
			backend: "acp",
			createdAt: 1,
		},
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	const activation = coordinator.activateRuntime("session-1");
	// 用户在握手期间改了后端（sessionIpc 先 cancelActivation 再写 record，这里直接改 entry 模拟写入）。
	harness.entry.backend = "pi";
	const cancelling = coordinator.cancelActivation("session-1");
	handshake.resolve();
	await cancelling;

	const result = await activation;
	assert.equal(result.ok, false, "被作废的激活不能报成功");
	assert.equal(coordinator.getTarget("session-1"), undefined, "不得留下迟到绑定");
	assert.deepEqual(
		harness.calls.attachInputs.filter((input) => input.acpSessionId),
		[],
		"acpSessionId 不得回写到已经切走的会话",
	);
	assert.equal(harness.calls.stop, 1, "已 spawn 的旧后端进程要被停掉");
	assert.equal(harness.tabs.length, 0);
	// IPC 失败分支据此把「被切换取消」和真失败区分开（前者不弹启动失败）。
	assert.equal(coordinator.isActivationCancelled("session-1"), true);
});

test("cancelActivation 直接停掉启动中的进程（不必等握手超时），新激活开始后取消报告失效", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const starting = {
		id: "agent-acp",
		projectId: "project-1",
		cwd: "C:/project",
		title: "Session 1",
		status: "starting",
		deckSessionId: "session-1",
		backend: "acp",
		createdAt: 1,
	};
	const harness = createHarness({
		entry: { backend: "acp", acpToolId: "tool-claude", status: "draft" },
		tabs: [starting],
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);

	await coordinator.cancelActivation("session-1");
	assert.equal(harness.calls.stop, 1, "启动中的进程要立刻停，用户不该等握手自己超时");
	assert.equal(harness.tabs.length, 0);
	assert.equal(coordinator.isActivationCancelled("session-1"), true);

	// 换完后端后新的激活就是「最新意图」：取消报告清空，此时失败要照常报错。
	harness.entry.backend = "pi";
	const activated = await coordinator.activateRuntime("session-1");
	assert.equal(activated.ok, true);
	assert.equal(coordinator.isActivationCancelled("session-1"), false);
});

test("context update blocks remount prewarm until the new tool is persisted", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { backend: "acp", acpToolId: "tool-a" },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const writing = deferred();
	const commit = deferred();
	const update = coordinator.withRuntimeContextUpdate("session-1", async () => {
		await coordinator.cancelActivation("session-1");
		writing.resolve();
		await commit.promise;
		harness.entry.acpToolId = "tool-b";
	});
	await writing.promise;
	const remountPrewarm = coordinator.activateRuntime("session-1");
	await Promise.resolve();
	assert.equal(harness.calls.create, 0, "no old-tool spawn while catalog is being written");
	commit.resolve();
	await update;
	const targetPrewarm = coordinator.activateRuntime("session-1");
	assert.equal((await remountPrewarm).ok, true);
	assert.equal((await targetPrewarm).ok, true);
	assert.equal(harness.calls.create, 1, "both requests must share the target-tool activation");
	assert.equal(harness.calls.createInputs[0].agentPreset, "tool-b");
});

test("queued context updates finish before a waiting prewarm and recover after failure", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const harness = createHarness({
		entry: { backend: "acp", acpToolId: "tool-a" },
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const release = deferred();
	const first = coordinator.withRuntimeContextUpdate("session-1", async () => {
		await release.promise;
		throw new Error("catalog write failed");
	});
	const failed = assert.rejects(first, /catalog write failed/);
	const second = coordinator.withRuntimeContextUpdate("session-1", async () => {
		await coordinator.cancelActivation("session-1");
		harness.entry.acpToolId = "tool-c";
	});
	const prewarm = coordinator.activateRuntime("session-1");
	release.resolve();
	await failed;
	await second;
	assert.equal((await prewarm).ok, true);
	assert.equal(harness.calls.create, 1);
	assert.equal(harness.calls.createInputs[0].agentPreset, "tool-c");
});

test("context update cancels an in-flight old handshake before launching the target tool", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const handshake = deferred();
	const harness = createHarness({
		entry: { backend: "acp", acpToolId: "tool-a" },
		createHold: handshake,
	});
	const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
	const oldPrewarm = coordinator.activateRuntime("session-1");
	const update = coordinator.withRuntimeContextUpdate("session-1", async () => {
		await coordinator.cancelActivation("session-1");
		harness.entry.acpToolId = "tool-b";
	});
	const targetPrewarm = coordinator.activateRuntime("session-1");
	handshake.resolve();
	await update;
	assert.equal((await oldPrewarm).ok, false);
	assert.equal((await targetPrewarm).ok, true);
	assert.equal(harness.calls.create, 2);
	assert.equal(harness.calls.stop, 1);
	assert.equal(harness.calls.createInputs[1].agentPreset, "tool-b");
});

test("automation activation uses a fresh execution context for an existing session, including after a retry", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	for (const backend of ["pi", "dsh"]) {
		const harness = createHarness({ entry: { backend, status: "active", automationRun: { id: "request-1", taskId: "task", projectId: "project-1" }, filePath: "old.jsonl", dshSessionId: "host-old" } });
		const coordinator = new SessionRuntimeCoordinator(harness.catalog, harness.agents, harness.sender);
		const result = await coordinator.send(prompt());
		assert.equal(result.accepted, true);
		assert.equal(harness.calls.createInputs[0].deckSessionId, "session-1");
		assert.equal(harness.calls.createInputs[0].noSession, true);
		assert.equal(harness.calls.createInputs[0].sessionPath, undefined);
		assert.equal(harness.calls.createInputs[0].sessionLocator, undefined);
		assert.equal(harness.calls.createInputs[0].dshSessionId, undefined);
		harness.entry.automationRun.id = "request-2";
		const busy = await coordinator.send(prompt({ requestId: "request-2" }));
		assert.equal(busy.accepted, false);
		assert.equal(harness.calls.send, 1);
		const target = coordinator.getTarget("session-1");
		assert.equal((await coordinator.stopRuntime(target)).ok, true);
		harness.entry.automationRun.id = "request-3";
		assert.equal((await coordinator.send(prompt({ requestId: "request-3" }))).accepted, true);
		assert.equal(harness.calls.createInputs.length, 2);
		assert.equal(harness.calls.createInputs[1].sessionPath, undefined);
		assert.equal(harness.calls.createInputs[1].dshSessionId, undefined);
	}
});

for (const mode of ["read", "rebind", "published", "ready", "stopping", "after send", "hot", "snapshot", "swapped", "cancel replacement", "preferences"]) {
	test("activation ownership: " + mode, async () => {
		const { SessionRuntimeCoordinator } = loadCoordinator();
		const hold = deferred(),
			entered = deferred(),
			release = deferred();
		const harness = createHarness({ entry: { status: "active", filePath: "C:/sessions/session-1.jsonl" } });
		const { agents, entry, tabs, calls, catalog } = harness;
		const block = async () => {
			entered.resolve();
			await release.promise;
		};
		if (mode === "snapshot") {
			const instance = {};
			agents.runtimeIdentity = () => instance;
			agents.list = () => tabs.map((tab) => ({ ...tab }));
		}
		const coordinator = new SessionRuntimeCoordinator(catalog, agents, async (input) => {
			if (mode === "after send") await block();
			return harness.sender(input);
		});
		const sid = entry.id;
		const create = agents.create;
		agents.create = async (input) => {
			const tab = await create(input);
			if (!["published", "hot", "preferences", "after send", "stopping"].includes(mode)) await block();
			return tab;
		};
		if (mode === "published") agents.publishRuntimeState = block;
		if (mode === "hot") {
			assert.ok((await coordinator.activateRuntime(sid)).ok);
			entry.thinkingLevel = "high";
			agents.setThinking = block;
		}
		if (mode === "preferences") {
			entry.model = { provider: "test", modelId: "model" };
			entry.thinkingLevel = "high";
			agents.setModel = block;
		}
		agents.getRuntimeState = () => hold.promise;
		let stop;
		if (mode === "stopping") {
			agents.stop = block;
			coordinator.runtimeModelMismatch = async () => {
				stop = coordinator.stopRuntime(coordinator.getTarget(sid));
				await entered.promise;
				return undefined;
			};
		}
		const swap = () => {
			const old = tabs.pop();
			assert.equal(coordinator.getAgentId(sid), undefined);
			tabs.push({ ...old });
			const [next] = coordinator.attachCatalogRuntimes([entry]);
			assert.ok(next.runtimeGeneration > 1);
		};
		const activation = coordinator.activateRuntime(sid);
		if (mode === "ready") coordinator.activationBySession.get(sid).then(swap);
		const input = prompt({ requireAppliedModel: mode === "stopping" });
		const sending = coordinator.send(input);
		await entered.promise;
		const target = coordinator.getTarget(sid) ?? coordinator.attachCatalogRuntimes([entry])[0];
		assert.ok(target);
		let query, cancel;
		if (mode === "read") {
			query = coordinator.getRuntimeState(target);
			assert.throws(() => coordinator.bindExistingAgent(sid, target.agentId), /dispatch is in progress/);
		}
		if (mode === "cancel replacement") cancel = coordinator.cancelActivation(sid);
		if (["rebind", "hot", "published", "cancel replacement", "preferences"].includes(mode)) swap();
		if (mode === "swapped") tabs[0] = { ...tabs[0] };
		if (mode === "after send") assert.ok((await coordinator.stopRuntime(target)).ok);
		release.resolve();
		const result = await sending;
		hold.resolve({ isStreaming: false });
		await Promise.all([activation, query, stop, cancel]);
		assert.deepEqual(await coordinator.send(input), result);
		const accepted = mode === "read" || mode === "snapshot";
		assert.equal(result.accepted, accepted);
		assert.equal(calls.send, Number(accepted || mode === "after send"));
		if (mode === "after send") assert.equal(result.delivery, "unknown");
		if (mode === "preferences") assert.equal(calls.setThinking, 0);
		if (mode === "cancel replacement") {
			assert.equal(calls.stop, 0);
			assert.equal(coordinator.getTarget(sid).runtimeGeneration, 2);
		}
	});
}

test("standby claim rejects a replacement after the pool returns and never stops the new owner", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const h = createHarness();
	const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
	const tab = { id: "pooled", projectId: h.entry.projectId, status: "idle", createdAt: 1 };
	h.agents.claimStandbyAgent = async () => {
		h.tabs.push(tab);
		c.bindExistingAgent(h.entry.id, tab.id);
		h.tabs.splice(0);
		assert.equal(c.getAgentId(h.entry.id), undefined);
		h.tabs.push({ ...tab });
		c.bindExistingAgent(h.entry.id, tab.id);
		return tab;
	};
	const result = await c.send(prompt());
	assert.equal(result.accepted, false);
	assert.equal(h.calls.send, 0);
	assert.equal(h.calls.create, 0);
	assert.equal(h.calls.stop, 0);
	assert.equal(c.getTarget(h.entry.id).runtimeGeneration, 2);
});

for (const isolated of [true, false]) {
	test("ACP activation separates isolated executions from ordinary resume: " + isolated, async (t) => {
		const { harness: acpHarness } = await import("./helpers/acpAgentHarness.mjs");
		const { SessionRuntimeCoordinator } = loadCoordinator();
		let created = 0;
		const acp = acpHarness(t, {
			handler(frame) {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
				if (frame.method === "session/new") return { sessionId: "new-" + ++created };
				if (frame.method === "session/load") return {};
			},
		});
		const h = createHarness({ entry: { backend: "acp", status: "active", acpToolId: "gemini", acpMode: "accept-edits", additionalDirectories: ["D:/extra"], acpSessionId: "prior", acpOrigin: { cwd: "D:/proj-project-1/imported" } } });
		const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
		const requests = [];
		h.agents.create = async (input) => {
			requests.push(input);
			const tab = await acp.manager.create(input);
			h.tabs.push(tab);
			return tab;
		};
		const stop = h.agents.stop;
		h.agents.stop = async (id) => {
			await acp.manager.stop(id);
			await stop(id);
		};
		for (const id of ["first", "again", "failure", "retry"]) {
			if (id === "failure") {
				const create = h.agents.create;
				h.agents.create = async (input) => {
					assert.equal(input.acpSessionId, isolated ? undefined : h.entry.acpSessionId);
					throw new Error("fixture activation failure");
				};
				if (isolated) h.entry.automationRun = { id, taskId: "task", projectId: h.entry.projectId };
				const failed = await c.send(prompt({ requestId: id }));
				assert.equal(failed.accepted, false);
				assert.match(failed.error, /fixture activation failure/);
				h.agents.create = create;
				continue;
			}
			if (isolated) h.entry.automationRun = { id, taskId: "task", projectId: h.entry.projectId };
			const result = await c.send(prompt({ requestId: id }));
			assert.equal(result.accepted, true, result.error);
			const input = requests.at(-1);
			const frames = acp.lastProc().frames.filter((f) => ["session/load", "session/new"].includes(f.method));
			assert.deepEqual(
				frames.map((f) => f.method),
				[isolated ? "session/new" : "session/load"],
			);
			assert.equal(frames[0].params.sessionId, isolated ? undefined : h.entry.acpSessionId);
			assert.equal(input.acpSessionId, isolated ? undefined : h.entry.acpSessionId);
			assert.equal(input.acpResumeCwd, isolated ? undefined : h.entry.acpOrigin.cwd);
			assert.equal(Boolean(input.acpResumeRequired), !isolated);
			assert.equal(input.agentPreset, "gemini");
			assert.equal(input.acpMode, "accept-edits");
			assert.deepEqual(Array.from(input.additionalDirectories), ["D:/extra"]);
			assert.equal((await c.stopRuntime(c.getTarget(h.entry.id))).ok, true);
			h.entry.acpSessionId = "previous-" + id;
		}
	});
}

for (const backend of ["pi", "dsh"]) {
	for (const outcome of ["rejected", "unknown", "accepted", "replaced"]) {
		test("automation owns its dispatch and releases only its rejected generation: " + backend + "/" + outcome, async () => {
			const { SessionRuntimeCoordinator } = loadCoordinator();
			const started = deferred(),
				done = deferred();
			const h = createHarness({
				entry: { backend, status: "active", filePath: "C:/sessions/session-1.jsonl", automationRun: { id: "request-1", taskId: "task", projectId: "project-1" } },
				sender: async () => {
					if (h.calls.send !== 1) return { accepted: true };
					started.resolve();
					return done.promise;
				},
			});
			const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
			const sending = c.send(prompt());
			await started.promise;
			assert.equal((await c.send(prompt({ requestId: "manual" }))).accepted, false);
			if (outcome === "replaced") {
				assert.equal((await c.stopRuntime(c.getTarget("session-1"))).ok, true);
				h.entry.automationRun.id = "next";
				// The original dispatch lease still blocks replacement until the late receipt settles.
				assert.equal((await c.send(prompt({ requestId: "next" }))).accepted, false);
			}
			done.resolve(outcome === "accepted" ? { accepted: true } : { accepted: false, delivery: outcome === "unknown" ? "unknown" : "rejected", error: "synthetic" });
			const result = await sending;
			assert.equal(result.accepted, outcome === "accepted");
			if (outcome === "rejected") {
				assert.equal(c.hasBoundRuntime("session-1"), false);
				h.entry.automationRun.id = "next";
				assert.equal((await c.send(prompt({ requestId: "next" }))).accepted, true);
				assert.equal(h.calls.create, 2);
			} else {
				if (outcome === "replaced") {
					assert.equal(result.delivery, "unknown");
					h.entry.automationRun.id = "retry";
					assert.equal((await c.send(prompt({ requestId: "retry" }))).accepted, true);
					assert.ok(c.getTarget("session-1").runtimeGeneration > 1);
				} else assert.equal((await c.send(prompt({ requestId: "manual-after" }))).accepted, false);
				assert.equal(c.hasBoundRuntime("session-1"), true);
			}
			assert.equal(h.calls.stop, outcome === "rejected" || outcome === "replaced" ? 1 : 0);
		});
	}
}

test("a background activation cannot attach to an automation execution", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const h = createHarness({ entry: { backend: "pi", status: "active", automationRun: { id: "request-1", taskId: "task", projectId: "project-1" } } });
	const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
	assert.equal((await c.send(prompt())).accepted, true);
	assert.equal((await c.activateRuntime("session-1")).ok, false);
	assert.equal(h.calls.create, 1);
	assert.equal(c.hasBoundRuntime("session-1"), true);
});

test("automation process retains the persistent policy address without attaching its session file", async () => {
	const { SessionRuntimeCoordinator } = loadCoordinator();
	const h = createHarness({ entry: { backend: "pi", status: "active", noSession: true, automationRun: { id: "request-1", taskId: "task", projectId: "project-1" } } });
	h.catalog.automationParent = (id) => (id === "session-1" ? "durable" : undefined);
	const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
	assert.equal((await c.activateRuntime("session-1")).ok, false);
	assert.equal((await c.send(prompt())).accepted, true);
	assert.equal(h.calls.createInputs[0].deckSessionId, "durable");
	assert.equal(h.calls.createInputs[0].noSession, true);
	assert.equal(h.calls.createInputs[0].sessionPath, undefined);
	assert.equal(c.hasManualBinding("session-1"), false);
});

for (const automated of [false, true]) {
	test("distinguish pending manual activation from scheduled dispatch before binding: " + automated, async () => {
		const { SessionRuntimeCoordinator } = loadCoordinator();
		const createHold = deferred();
		const h = createHarness({ createHold, entry: { backend: "pi", status: "active", automationRun: { id: "request-1", taskId: "task", projectId: "project-1" } } });
		const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
		const result = c.send(prompt({ requestId: automated ? "request-1" : "manual" }));
		try {
			await new Promise((resolve) => setImmediate(resolve));
			assert.equal(h.calls.create, 1);
			assert.equal(c.hasBoundRuntime("session-1"), false);
			assert.equal(c.hasManualBinding("session-1"), !automated);
		} finally {
			createHold.resolve();
			await result;
		}
		assert.equal((await result).accepted, true);
		assert.equal(c.hasManualBinding("session-1"), !automated);
		assert.equal(h.calls.stop, 0);
	});
}
for (const delivery of ["rejected", "unknown"]) {
	test("temporary automation address survives only ambiguous delivery until terminal detach: " + delivery, async () => {
		const { SessionRuntimeCoordinator } = loadCoordinator();
		const h = createHarness({ entry: { backend: "pi", status: "active", noSession: true, automationRun: { id: "request-1", taskId: "task", projectId: "project-1" } }, sender: async () => ({ accepted: false, delivery, error: "no receipt" }) });
		let open = true;
		h.catalog.automationParent = (id) => (open && id === "session-1" ? "durable" : undefined);
		h.catalog.closeAutomationExecution = (id) => {
			assert.equal(id, "session-1");
			open = false;
		};
		const c = new SessionRuntimeCoordinator(h.catalog, h.agents, h.sender);
		const result = await c.send(prompt());
		assert.equal(result.delivery, delivery);
		assert.equal(open, delivery === "unknown");
		assert.equal(h.calls.stop, delivery === "unknown" ? 0 : 1);
		if (open) {
			assert.equal((await c.send(prompt())).accepted, false);
			assert.equal(h.calls.send, 1);
			c.unbindTerminalAgent("agent-1");
			assert.equal(open, false);
			assert.equal(c.hasBoundRuntime("session-1"), false);
			assert.equal(h.calls.stop, 0);
		}
	});
}
