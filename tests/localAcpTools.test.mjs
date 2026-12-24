import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { harness } from "./helpers/acpAgentHarness.mjs";
import { createStore } from "jotai";
import { setImmediate as drain } from "node:timers/promises";

function fixture(commands, configured = []) {
	let enabled = true;
	let scans = 0;
	const { LocalAcpTools } = loadTsCommonJs("src/main/acp/LocalAcpTools.ts", {
		stubs: {
			"../process/windowsPathRefresh": { ensureWindowsPathFresh: async () => [] },
			"./findLocalAcpCommands": {
				findLocalAcpCommands: async (dirs, names) => {
					scans++;
					assert.deepEqual(dirs, ["/bin"]);
					assert.ok(!names.includes("npx"));
					return new Map(commands.filter((command) => names.includes(command)).map((command) => [command, `/bin/${command}`]));
				},
			},
		},
	});
	const registry = new LocalAcpTools({ isEnabled: () => enabled, getTools: () => configured, piLocator: { warmLoginShellPath: async () => "", getSearchDirs: () => ["/bin"] } });
	return { registry, scans: () => scans, setEnabled: (value) => (enabled = value) };
}

test("本机 codex 直接走原生协议，npx 和 claude 本身不冒充已安装的 ACP 适配器", async () => {
	const { registry, scans } = fixture(["npx", "codex", "claude"]);
	const [tools] = await Promise.all([registry.refresh(), registry.refresh()]);
	assert.equal(scans(), 1);
	assert.equal(tools.length, 1);
	const [codex] = tools;
	assert.equal(codex.command, "/bin/codex");
	assert.equal(codex.protocol, "codex-app-server");
	assert.deepEqual([...codex.args], ["app-server"]);
	const restored = await fixture(["codex"]).registry.resolve(codex.id);
	assert.equal(restored.id, codex.id);
	assert.equal(restored.command, codex.command);
});

test("本机 omp 被自动发现为 ACP 工具，使用 --mode acp 启动", async () => {
	const { registry } = fixture(["omp"]);
	const [tool] = await registry.refresh();
	assert.equal(tool.id, "local-acp-omp");
	assert.equal(tool.name, "oh-my-pi");
	assert.equal(tool.command, "/bin/omp");
	assert.deepEqual([...tool.args], ["--mode", "acp"]);
	assert.equal(tool.enabled, true);
});

test("自动工具不附加权限参数，已安装的适配器走本地二进制", async () => {
	const { registry } = fixture(["codex-acp", "claude-agent-acp", "qodercli", "qoderclicn", "gemini"]);
	const tools = await registry.refresh();
	assert.equal(tools.length, 5);
	for (const tool of tools) {
		assert.deepEqual([...tool.args], tool.command.endsWith("-acp") ? [] : ["--acp"]);
		assert.equal(tool.permissionLevel, undefined);
		assert.equal(tool.bypassPermissions, undefined);
	}
});

test("手动参数优先，禁用项不可通过自动 ID 绕过，原生与适配器独立", async () => {
	const saved = [{ id: "old", command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"], name: "Codex CLI", enabled: true }];
	const { registry } = fixture(["codex", "codex-acp"], saved);
	const local = await registry.refresh();
	const native = local.find((tool) => tool.protocol === "codex-app-server");
	assert.deepEqual(
		Array.from(registry.available(), (tool) => tool.name),
		["Codex ACP", "Codex App Server"],
	);
	assert.equal(saved[0].name, "Codex CLI");
	saved.push({ id: "mine", name: "Local", command: "D:\\bin\\codex.cmd", args: ["app-server", "--custom"], protocol: "codex-app-server", enabled: true });
	assert.deepEqual(
		Array.from(registry.available(), (tool) => tool.id),
		["old", "mine"],
	);
	assert.equal((await registry.resolve(native.id)).args[1], "--custom");
	saved[1].enabled = false;
	assert.equal(await registry.resolve(native.id), undefined);
	assert.deepEqual(
		Array.from(registry.available(), (tool) => tool.id),
		["old"],
	);
});

test("关闭不扫描，关闭期间与卸载后自动项不再可用", async () => {
	const commands = ["gemini"];
	const { registry, setEnabled, scans } = fixture(commands);
	setEnabled(false);
	assert.equal((await registry.refresh()).length, 0);
	assert.equal(scans(), 0);
	setEnabled(true);
	const [tool] = await registry.refresh();
	setEnabled(false);
	assert.equal(await registry.resolve(tool.id), undefined);
	setEnabled(true);
	commands.pop();
	await registry.refresh();
	assert.equal(await registry.resolve(tool.id), undefined);
	assert.equal(await registry.resolve("auto:arbitrary"), undefined);
});

test("发现、设置和选择器共享同一份手动优先规则，保存不写入扫描结果或重新启用禁用项", async () => {
	const configured = [{ id: "mine", name: "Personal", command: "gemini", args: ["--acp"], enabled: false }];
	const { registry } = fixture(["gemini", "codex"], configured);
	const handlers = new Map();
	const { registerAcpIpc } = loadTsCommonJs("src/main/ipc/acpIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } }, "../logging/sharedLogger": {} },
	});
	const settings = { acpTools: configured, acpToolConfigDefaults: { "local-acp-codex-app-server": { reasoning: "medium" }, deleted: { mode: "test" } } };
	registerAcpIpc({ settingsStore: { get: () => settings, update: async (apply) => Object.assign(settings, apply(settings)) }, localTools: registry });
	const { acpToolsAtom, savedAcpToolsAtom, localAcpToolsAtom } = loadTsCommonJs("src/renderer/src/atoms/acp-atoms.ts");
	const store = createStore();
	store.set(savedAcpToolsAtom, handlers.get("acp:tools-list")());
	store.set(localAcpToolsAtom, await handlers.get("acp:tools-discover")());
	assert.equal(store.get(acpToolsAtom).length, 1);
	assert.equal(store.get(acpToolsAtom)[0].protocol, "codex-app-server");
	const rows = store.get(savedAcpToolsAtom).map(({ id, name, command, args }) => ({ id, name, command, args: [...args, "--custom"] }));
	const saved = await handlers.get("acp:tools-save")(null, rows);
	assert.equal(saved.length, 1);
	assert.equal(saved[0].enabled, false);
	assert.equal(saved[0].args.at(-1), "--custom");
	assert.deepEqual(Object.keys(settings.acpToolConfigDefaults), ["local-acp-codex-app-server"]);
});

test("自动发现不启动历史扫描进程，选择后仅启动指定的 Codex 协议", async (context) => {
	const { registry } = fixture(["codex", "codex-acp"]);
	await registry.refresh();
	const { manager, createAgent, spawnCalls, lastProc } = harness(
		context,
		{
			handler(frame) {
				if (frame.method === "initialize") return frame.jsonrpc ? { protocolVersion: 1, agentCapabilities: {} } : { userAgent: "codex-test" };
				if (frame.method === "model/list") return { data: [], nextCursor: null };
				if (frame.method === "thread/start") return { thread: { id: "thread-native", turns: [] } };
				if (frame.method === "session/new") return { sessionId: "session-acp" };
			},
		},
		{ getTools: () => [], handshakeTimeoutMs: 1500 },
	);
	manager.localTools = registry;
	await manager.discoverSessions("D:/proj-p1", async () => assert.fail("unexpected discovery"));
	assert.equal(spawnCalls.length, 0);
	for (const tool of registry.available()) {
		const native = tool.protocol === "codex-app-server";
		const tab = await createAgent(tool.id);
		assert.equal(tab.sessionId, native ? "thread-native" : "session-acp");
		assert.equal(spawnCalls.at(-1).command, native ? "/bin/codex" : "/bin/codex-acp");
		assert.equal(lastProc().methodFrames(native ? "thread/start" : "session/new").length, 1);
	}
	assert.equal(spawnCalls.length, 2);
});

test("渲染层只在开启后发现，安装完成和回到窗口会刷新，关闭后丢弃迟到结果", async () => {
	const atoms = loadTsCommonJs("src/renderer/src/atoms/acp-atoms.ts");
	const store = createStore();
	const effects = [];
	const listeners = new Map();
	const pending = [];
	let now = 1000;
	const { useAcpToolDiscovery } = loadTsCommonJs("src/renderer/src/hooks/useAcpToolDiscovery.ts", {
		globals: {
			Date: { now: () => now },
			window: { addEventListener: (key, handler) => listeners.set(key, handler), removeEventListener: (key) => listeners.delete(key) },
		},
		stubs: {
			react: { useEffect: (effect) => effects.push(effect) },
			jotai: { useStore: () => store, useAtomValue: (target) => store.get(target) },
			"../atoms/acp-atoms": atoms,
			"../desktopApi": {
				desktopApi: {
					settings: { get: async () => ({ acpEnabled: false, acpTools: [] }) },
					acp: {
						discoverTools: () => new Promise((resolve) => pending.push(resolve)),
						onLifecycleEvent: (handler) => {
							listeners.set("lifecycle", handler);
							return () => listeners.delete("lifecycle");
						},
					},
				},
			},
		},
	});
	useAcpToolDiscovery();
	const unmount = effects[0]();
	effects[1]();
	await drain();
	assert.equal(pending.length, 0);
	store.set(atoms.acpEnabledAtom, true);
	useAcpToolDiscovery();
	const disable = effects.at(-1)();
	assert.equal(pending.length, 1);
	const tools = await fixture(["codex"]).registry.refresh();
	pending.shift()(tools);
	await drain();
	assert.equal(store.get(atoms.acpToolsAtom)[0].name, "Codex App Server");
	listeners.get("focus")();
	assert.equal(pending.length, 0);
	now += 16_000;
	listeners.get("focus")();
	assert.equal(pending.length, 1);
	pending.shift()([]);
	await drain();
	assert.equal(store.get(atoms.acpToolsAtom).length, 0);
	listeners.get("lifecycle")({ phase: "done", ok: true });
	assert.equal(pending.length, 1);
	disable();
	store.set(atoms.acpEnabledAtom, false);
	useAcpToolDiscovery();
	effects.at(-1)();
	pending.shift()(tools);
	await drain();
	assert.equal(store.get(atoms.acpToolsAtom).length, 0);
	assert.equal(listeners.size, 0);
	unmount();
});
