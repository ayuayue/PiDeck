/**
 * ACP 安全策略两层记忆（方案 B）单测：
 * 1) 会话级记忆（SessionCatalogEntry.acpMode）与工具级记忆（acpToolConfigDefaults）双写入；
 * 2) 恢复历史会话优先还原本会话策略，不同会话之间互不覆盖，也不会被另一会话的 bypass 静默升级；
 * 3) 新建会话继承工具级上次选择的策略，并落到本会话以便后续重开继续保留；
 * 4) session/set_mode 单通道 agent（Gemini CLI）同样支持写入、新建继承与历史恢复；
 * 5) 工具级显式 permissionLevel（设置页配置）优先于学来的记忆且不污染会话记忆；
 * 6) SessionCatalog 持久化、草稿换工具清理与损坏 JSON 读盘消毒。
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function fakeAgentProcess(t, { handler = () => undefined } = {}) {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const frames = [];
	stdin.on("data", (chunk) => {
		for (const line of chunk.toString("utf8").split("\n")) {
			if (!line.trim()) continue;
			const frame = JSON.parse(line);
			frames.push(frame);
			if (frame.method && frame.id !== undefined) {
				const outcome = handler(frame);
				if (outcome?.__error) {
					const error = { code: outcome.code ?? -32000, message: outcome.message ?? "fail", ...(outcome.data !== undefined ? { data: outcome.data } : {}) };
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: frame.id, error })}\n`);
				} else if (outcome !== undefined) {
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: outcome })}\n`);
				}
			}
		}
	});
	const proc = Object.assign(new EventEmitter(), {
		stdin,
		stdout,
		stderr,
		pid: 6543,
		exitCode: null,
		signalCode: null,
		kill() {
			proc.exitCode = 0;
			stdin.destroy();
			stdout.destroy();
			stderr.destroy();
		},
	});
	t.after(() => {
		for (const stream of [stdin, stdout, stderr]) {
			try {
				stream.destroy();
			} catch {}
		}
	});
	return { proc, frames, methodFrames: (method) => frames.filter((frame) => frame.method === method) };
}

function harness(t, cliOptions, depsExtra = {}) {
	const procs = [];
	const { AcpAgentManager } = loadTsCommonJs("src/main/acp/AcpAgentManager.ts", {
		stubs: {
			"node:child_process": {
				spawn: (command, args) => {
					if (command === "taskkill") {
						const pid = Number(args?.[1]);
						const target = procs.find((record) => record.proc.pid === pid && record.proc.exitCode === null);
						target?.proc.kill();
						return Object.assign(new EventEmitter(), { pid: 9998, exitCode: 0, kill() {} });
					}
					const record = fakeAgentProcess(t, cliOptions);
					procs.push(record);
					return record.proc;
				},
			},
		},
	});
	const manager = new AcpAgentManager({
		piLocator: { createInvocation: (command, args) => ({ command, args, shell: false }), createProcessEnv: () => ({}) },
		getProject: (id) => ({ path: `D:/proj-${id}` }),
		getTools: () => [{ id: "agy", name: "Google Antigravity", command: "agy", args: ["acp"], enabled: true }],
		isEnabled: () => true,
		gracefulExitMs: 20,
		...depsExtra,
	});
	t.after(() => void manager.stopAll());
	return { manager, procs, lastProc: () => procs[procs.length - 1] };
}

const agyModeOptions = (currentValue = "auto") => [
	{
		id: "mode",
		name: "Mode",
		category: "mode",
		type: "select",
		currentValue,
		options: [
			{ value: "default", name: "Default" },
			{ value: "accept-edits", name: "Accept edits" },
			{ value: "auto", name: "Auto" },
			{ value: "plan", name: "Plan" },
			{ value: "bypassPermissions", name: "Bypass permissions" },
		],
	},
];

test("两层记忆(config_option):手动切策略同时写工具级与会话级，恢复历史会话按各自策略隔离还原", async (t) => {
	const toolDefaults = {};
	const sessionModes = new Map();
	const { manager, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
				if (frame.method === "session/new") return { sessionId: `sess-${Math.random().toString(36).slice(2, 6)}`, configOptions: agyModeOptions("auto") };
				if (frame.method === "session/load") return { sessionId: frame.params.sessionId, configOptions: agyModeOptions("auto") };
				if (frame.method === "session/set_config_option") return { configOptions: agyModeOptions(frame.params.value) };
				return {};
			},
		},
		{
			getToolConfigDefaults: (toolId) => toolDefaults[toolId],
			rememberConfigOption: (toolId, optionId, value) => {
				toolDefaults[toolId] = { ...(toolDefaults[toolId] ?? {}), [optionId]: value };
			},
			rememberSessionMode: (deckSessionId, mode) => {
				sessionModes.set(deckSessionId, mode);
			},
		},
	);

	// 会话 A 选 accept-edits；会话 B 选 plan
	const tabA = await manager.create({ projectId: "p1", title: "A", deckSessionId: "deck-a", backend: "acp", agentPreset: "agy" });
	await manager.applyConfigOption(tabA.id, "mode", "accept-edits");
	assert.equal(toolDefaults.agy?.mode, "accept-edits");
	assert.equal(sessionModes.get("deck-a"), "accept-edits");

	const tabB = await manager.create({ projectId: "p1", title: "B", deckSessionId: "deck-b", backend: "acp", agentPreset: "agy" });
	// 新建 B 继承工具级默认值 accept-edits，并同步落入会话 B
	assert.equal(manager.getSessionConfigOptions(tabB.id)?.[0]?.currentValue, "accept-edits");
	assert.equal(sessionModes.get("deck-b"), "accept-edits");
	// 用户把 B 改成 plan → 工具级最新默认变为 plan，B 记录为 plan
	await manager.applyConfigOption(tabB.id, "mode", "plan");
	assert.equal(toolDefaults.agy?.mode, "plan");
	assert.equal(sessionModes.get("deck-b"), "plan");

	await manager.stop(tabA.id);
	await manager.stop(tabB.id);

	// 重开历史会话 A（CLI 默认回 auto）：必须还原 A 自己的 accept-edits，而非工具级 plan
	const reloadedA = await manager.create({ projectId: "p1", title: "A", deckSessionId: "deck-a", backend: "acp", agentPreset: "agy", acpSessionId: tabA.sessionId, acpMode: sessionModes.get("deck-a") });
	assert.equal(manager.getSessionConfigOptions(reloadedA.id)?.[0]?.currentValue, "accept-edits");
	assert.equal(lastProc().methodFrames("session/set_config_option")[0]?.params?.value, "accept-edits");

	// 重开历史会话 B：必须还原 B 自己的 plan
	const reloadedB = await manager.create({ projectId: "p1", title: "B", deckSessionId: "deck-b", backend: "acp", agentPreset: "agy", acpSessionId: tabB.sessionId, acpMode: sessionModes.get("deck-b") });
	assert.equal(manager.getSessionConfigOptions(reloadedB.id)?.[0]?.currentValue, "plan");

	// 全新会话 C（无会话级 acpMode）：继承工具级最新的 plan，并写入会话 C
	const tabC = await manager.create({ projectId: "p1", title: "C", deckSessionId: "deck-c", backend: "acp", agentPreset: "agy" });
	assert.equal(manager.getSessionConfigOptions(tabC.id)?.[0]?.currentValue, "plan");
	assert.equal(sessionModes.get("deck-c"), "plan");
});

test("两层记忆:会话显式选了 default 时，不会被另一会话的 bypass 记忆静默升级", async (t) => {
	const { manager, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
				if (frame.method === "session/load") return { sessionId: "sess-safe", configOptions: agyModeOptions("default") };
				if (frame.method === "session/set_config_option") return { configOptions: agyModeOptions(frame.params.value) };
				return {};
			},
		},
		{ getToolConfigDefaults: () => ({ mode: "bypassPermissions" }) },
	);

	const tab = await manager.create({ projectId: "p1", title: "safe", deckSessionId: "deck-safe", backend: "acp", agentPreset: "agy", acpSessionId: "sess-safe", acpMode: "default" });
	assert.equal(lastProc().methodFrames("session/set_config_option").length, 0, "本会话已记住 default 且当前已是 default，不得被工具级 bypass 覆盖");
	assert.equal(manager.getSessionConfigOptions(tab.id)?.[0]?.currentValue, "default");
});

test("两层记忆(set_mode):Gemini CLI 风格的 session/set_mode 同样记忆、继承与历史恢复", async (t) => {
	const toolDefaults = {};
	const sessionModes = new Map();
	const geminiModes = (currentModeId = "default") => ({
		currentModeId,
		availableModes: [
			{ id: "default", name: "Default" },
			{ id: "auto_edit", name: "Auto edit" },
			{ id: "plan", name: "Plan" },
			{ id: "yolo", name: "YOLO" },
		],
	});
	const { manager, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
				if (frame.method === "session/new") return { sessionId: "sess-gem-1", modes: geminiModes("default") };
				if (frame.method === "session/load") return { sessionId: frame.params.sessionId, modes: geminiModes("default") };
				if (frame.method === "session/set_mode") return { currentModeId: frame.params.modeId };
				return {};
			},
		},
		{
			getTools: () => [{ id: "gemini-acp", name: "Gemini CLI", command: "gemini", args: ["--acp"], enabled: true }],
			getToolConfigDefaults: (toolId) => toolDefaults[toolId],
			rememberConfigOption: (toolId, optionId, value) => {
				toolDefaults[toolId] = { ...(toolDefaults[toolId] ?? {}), [optionId]: value };
			},
			rememberSessionMode: (deckSessionId, mode) => {
				sessionModes.set(deckSessionId, mode);
			},
		},
	);

	// 1. 手动通过 set_mode 切到 auto_edit → 写入工具级与会话级
	const tab1 = await manager.create({ projectId: "p1", title: "g1", deckSessionId: "deck-g1", backend: "acp", agentPreset: "gemini-acp" });
	await manager.applyConfigOption(tab1.id, "mode", "auto_edit");
	assert.equal(toolDefaults["gemini-acp"]?.mode, "auto_edit");
	assert.equal(sessionModes.get("deck-g1"), "auto_edit");
	assert.equal(lastProc().methodFrames("session/set_mode")[0]?.params?.modeId, "auto_edit");

	// 2. 新建会话继承工具级 auto_edit（走 session/set_mode）
	const tab2 = await manager.create({ projectId: "p1", title: "g2", deckSessionId: "deck-g2", backend: "acp", agentPreset: "gemini-acp" });
	assert.equal(lastProc().methodFrames("session/set_mode")[0]?.params?.modeId, "auto_edit");
	assert.equal(sessionModes.get("deck-g2"), "auto_edit");

	// 把会话 2 改到 plan，工具默认变为 plan
	await manager.applyConfigOption(tab2.id, "mode", "plan");
	assert.equal(toolDefaults["gemini-acp"]?.mode, "plan");

	// 3. 恢复历史会话 1 → 必须用 session/set_mode 还原它自己的 auto_edit
	await manager.stop(tab1.id);
	await manager.create({ projectId: "p1", title: "g1", deckSessionId: "deck-g1", backend: "acp", agentPreset: "gemini-acp", acpSessionId: "sess-gem-1", acpMode: sessionModes.get("deck-g1") });
	assert.equal(lastProc().methodFrames("session/set_mode")[0]?.params?.modeId, "auto_edit");
});

test("两层记忆:设置页显式配置 permissionLevel 优先于记忆，且只发一次 RPC 不污染会话记忆", async (t) => {
	const sessionModes = [];
	const { manager, lastProc } = harness(
		t,
		{
			handler: (frame) => {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: false } };
				if (frame.method === "session/new") return { sessionId: "sess-fixed", configOptions: agyModeOptions("default") };
				if (frame.method === "session/set_config_option") return { configOptions: agyModeOptions(frame.params.value) };
				return {};
			},
		},
		{
			getTools: () => [{ id: "agy", name: "Google Antigravity", command: "agy", args: ["acp"], enabled: true, permissionLevel: "accept-edits" }],
			getToolConfigDefaults: () => ({ mode: "plan" }),
			rememberSessionMode: (deckSessionId, mode) => sessionModes.push({ deckSessionId, mode }),
		},
	);

	const tab = await manager.create({ projectId: "p1", title: "fixed", deckSessionId: "deck-fixed", backend: "acp", agentPreset: "agy" });
	const frames = lastProc().methodFrames("session/set_config_option");
	assert.equal(frames.length, 1, "只应发一次 permissionLevel，不应先发旧记忆 plan 再覆写");
	assert.equal(frames[0]?.params?.value, "accept-edits");
	assert.equal(manager.getSessionConfigOptions(tab.id)?.[0]?.currentValue, "accept-edits");
	assert.deepEqual(sessionModes, []);
});

test("两层记忆:失效的会话 acpMode 不再发无谓 RPC，会话仍正常就绪", async (t) => {
	const { manager, lastProc } = harness(t, {
		handler: (frame) => {
			if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
			if (frame.method === "session/load") return { sessionId: "sess-stale", configOptions: agyModeOptions("auto") };
			return {};
		},
	});

	const tab = await manager.create({ projectId: "p1", title: "stale", deckSessionId: "deck-stale", backend: "acp", agentPreset: "agy", acpSessionId: "sess-stale", acpMode: "removed-legacy-mode" });
	assert.equal(tab.status, "idle");
	assert.equal(lastProc().methodFrames("session/set_config_option").length, 0);
});

test("两层记忆:buildAcpRestartInput 保留本会话最新安全策略", () => {
	const { buildAcpAgentRuntime, buildAcpRestartInput } = loadTsCommonJs("src/main/acp/acpAgentRuntime.ts");
	const runtime = buildAcpAgentRuntime({
		agentId: "acp:1",
		input: { projectId: "p1", title: "t", deckSessionId: "deck-1", backend: "acp", agentPreset: "agy", acpMode: "plan" },
		tool: { id: "agy", name: "Google Antigravity", command: "agy", args: ["acp"], enabled: true },
		cwd: "D:/proj-p1",
		proc: null,
		conn: {},
		permissions: {},
	});
	assert.equal(runtime.sessionMode, "plan");
	assert.equal(buildAcpRestartInput(runtime).acpMode, "plan");
});

test("SessionCatalog:acpMode 持久化、不扰动 updatedAt、草稿切工具清空且读盘消毒非法值", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-acp-mode-"));
	const filePath = join(dir, "sessions.json");
	t.after(() => rm(dir, { recursive: true, force: true }));
	const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts", {
		stubs: { "../logging/sharedLogger": { getAppLogger: () => null } },
	});
	const { acpAgentCreateFields } = loadTsCommonJs("src/main/sessions/catalog/catalogAcpDiscovery.ts");

	const catalog = new SessionCatalog(filePath);
	await catalog.load();
	const draft = await catalog.createDraft({ projectId: "p1", title: "ACP", environment: "native", backend: "acp", acpToolId: "agy" });
	const initialUpdatedAt = draft.updatedAt;

	// 写入 acpMode 并保留原 updatedAt
	const updated = await catalog.update(draft.id, { acpMode: "accept-edits", updatedAt: initialUpdatedAt });
	assert.equal(updated.acpMode, "accept-edits");
	assert.equal(updated.updatedAt, initialUpdatedAt);

	// 投影到 CreateAgentInput
	const entry = catalog.get(draft.id);
	assert.equal(acpAgentCreateFields(entry).acpMode, "accept-edits");

	// 重载磁盘后 acpMode 仍在
	const reloaded = new SessionCatalog(filePath);
	await reloaded.load();
	assert.equal(reloaded.getRecord(draft.id)?.acpMode, "accept-edits");

	// 草稿切换 ACP 工具必须清空旧工具的 acpMode
	const switched = await reloaded.update(draft.id, { acpToolId: "codex" });
	assert.equal(switched.acpMode, undefined);

	// 手动向磁盘写入含控制字符的脏 acpMode：读盘自动清理，不阻断加载
	const raw = JSON.parse(await readFile(filePath, "utf8"));
	raw.sessions[0].acpMode = "bad\x07mode";
	await writeFile(filePath, JSON.stringify(raw), "utf8");
	const sanitized = new SessionCatalog(filePath);
	await sanitized.load();
	assert.equal(sanitized.getRecord(draft.id)?.acpMode, undefined);
});
