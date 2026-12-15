import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mobileLoopbackReady } from "./helpers/mobileLoopbackReady.mjs";
import { loadSessionScanner } from "./helpers/loadSessionScanner.mjs";

const { MobilePairing, serveEndpoint } = loadTsCommonJs("src/main/web/MobilePairing.ts");
const { MobileArchives } = loadTsCommonJs("src/main/web/MobileArchives.ts");
const { WebServiceManager } = loadTsCommonJs("src/main/web/WebServiceManager.ts");
const { AgentProfileStore } = loadTsCommonJs("src/main/agents/AgentProfileStore.ts");
const endpoint = "https://desktop.example.ts.net";

async function host(context, assemble = () => ({})) {
	const folder = await mkdtemp(join(tmpdir(), "pideck-mobile-host-"));
	const file = join(folder, "devices.json");
	let now = Date.now();
	const agents = new AgentProfileStore(join(folder, "agents.json"));
	await agents.load();
	const notified = [];
	const archives = new MobileArchives({ notifyCatalogRefreshed: (ids) => notified.push(...ids) });
	let manager;
	let origin;
	async function start() {
		manager = new WebServiceManager({
			getAgentStore: () => agents,
			listAgentProfiles: () => agents.list(),
			listCatalogSessions: async () => [],
			listProjects: () => [],
			listPendingUiRequests: () => [],
			listSessionRuntimes: () => [],
			getSessionIdForAgent: () => undefined,
			...assemble(folder, agents),
			mobilePairing: new MobilePairing(
				file,
				async () => endpoint,
				async () => true,
				() => now,
			),
			mobileArchives: archives,
		});
		await manager.start("127.0.0.1", 0, true, { token: "web-only" });
		await mobileLoopbackReady(context, manager.server);
		manager.liteCompatEnabled = true;
		origin = `http://127.0.0.1:${manager.current.port}`;
	}
	context.after(async () => {
		await manager?.stop();
		await rm(folder, { recursive: true, force: true });
	});
	await start();
	const api = (path, token, body, extra = {}) =>
		fetch(origin + path, {
			method: body === undefined ? "GET" : "POST",
			headers: { "User-Agent": "PiDeckMobile/1", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(6000),
		});
	const invite = async () => (await manager.manageMobile({ action: "invite" })).invite;
	const exchange = (code) => api("/api/pair/exchange", null, { code, deviceName: "Phone" });
	const pair = async () => (await exchange((await invite()).code)).json();
	return {
		api,
		invite,
		exchange,
		pair,
		file,
		folder,
		notified,
		archives,
		manager,
		revoke: (deviceId) => manager.manageMobile({ action: "revoke", deviceId }),
		advance: () => {
			now += 120001;
		},
		restart: async () => {
			await manager.stop();
			await start();
		},
	};
}

test("only the main desktop frame can manage devices", () => {
	const handlers = new Map();
	const { registerMobileHostIpc } = loadTsCommonJs("src/main/ipc/mobileHostIpc.ts", { stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } } });
	const sender = { mainFrame: {} };
	registerMobileHostIpc(() => ({ isDestroyed: () => false, webContents: sender }), { manageMobile: ({ action }) => action });
	const manage = handlers.get("web:mobile-pairing");
	assert.throws(() => manage({ sender: {}, senderFrame: sender.mainFrame }, { action: "invite" }));
	assert.throws(() => manage({ sender, senderFrame: {} }, { action: "invite" }));
	const frame = { sender, senderFrame: sender.mainFrame };
	assert.equal(manage(frame, { action: "invite" }), "invite");
	assert.throws(() => manage(frame, { action: "enable", retryLocalProxy: "http://remote.example" }));
	assert.throws(() => manage(frame, { action: "enable", channel: "tailscale", retryLocalProxy: true }));
});

test("Serve requires private HTTPS and the active loopback port", () => {
	const address = "desktop.example.ts.net:443";
	const config = { TCP: { 443: { HTTPS: true } }, Web: { [address]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8123" } } } } };
	assert.equal(serveEndpoint(config, 8123), endpoint);
	assert.equal(serveEndpoint(config, 8124), undefined);
	assert.equal(serveEndpoint({ ...config, AllowFunnel: { [address]: true } }, 8123), undefined);
	assert.equal(serveEndpoint({ ...config, TCP: {} }, 8123), undefined);
});

test("single use, expiration, cancellation, bounded attempts and concurrent exchange", async (context) => {
	const { invite, exchange, advance, manager } = await host(context);
	const first = await invite();
	assert.match(first.uri, /^pideck:\/\/pair\?url=https%3A%2F%2Fdesktop.example.ts.net&code=[A-Za-z0-9_-]{43}$/);
	advance();
	assert.equal((await exchange(first.code)).status, 401);
	const second = await invite();
	for (let attempt = 0; attempt < 5; attempt++) assert.equal((await exchange("invalid")).status, 401);
	assert.equal((await exchange(second.code)).status, 401);
	const third = await invite();
	await manager.manageMobile({ action: "cancel" });
	assert.equal((await exchange(third.code)).status, 401);
	const current = await invite();
	const results = await Promise.all([exchange(current.code), exchange(current.code)]);
	assert.deepEqual(results.map((result) => result.status).sort(), [200, 401]);
});

test("device digest persists, desktop revoke terminates both streams, Web and Lite stay independent", async (context) => {
	const { pair, api, file, restart, revoke } = await host(context);
	const first = await pair();
	const second = await pair();
	const disk = await readFile(file, "utf8");
	assert.equal(disk.includes(first.token), false);
	assert.match(JSON.parse(disk)[0].digest, /^[a-f0-9]{64}$/);
	await restart();
	assert.equal((await api("/api/state", first.token)).status, 200);
	assert.equal((await api("/api/state", second.token)).status, 200);
	assert.equal((await api("/api/state", "web-only")).status, 200);
	const lite = await api("/api/state", "web-only", undefined, { "User-Agent": "Go-http-client/1.1" });
	assert.equal((await lite.json()).sessions, undefined);
	const readers = await Promise.all(["/api/events", "/api/sessions/s/stream"].map(async (path) => (await api(path, first.token)).body.getReader()));
	await readers[0].read();
	const ended = readers.map(async (reader) => {
		try {
			while (!(await reader.read()).done) {}
		} catch (error) {
			assert.notEqual(error.name, "TimeoutError");
		}
	});
	await revoke(first.deviceId);
	await Promise.all(ended);
	assert.equal((await api("/api/state", first.token)).status, 401);
	assert.equal((await api("/api/state", second.token)).status, 200);
	assert.equal((await api("/api/state", "web-only")).status, 200);
});

test("paired phone edits real agent store and archives by opaque ID", async (context) => {
	const { pair, api, notified, manager, folder, archives } = await host(context);
	const root = join(folder, ".pi", "agent", "sessions");
	await mkdir(root, { recursive: true });
	const file = join(root, "private.jsonl");
	const sample = `${JSON.stringify({ type: "session", id: "bbbb0001", cwd: folder, timestamp: new Date().toISOString() })}\n${JSON.stringify({ type: "message", id: "bbbb0002", message: { role: "user", content: "hello" } })}\n`;
	await writeFile(file, sample);
	const { SessionScanner } = loadSessionScanner(folder);
	const scanner = new SessionScanner();
	await scanner.list();
	const handlers = new Map();
	const { registerSessionCatalogArchiveIpc } = loadTsCommonJs("src/main/ipc/sessionCatalogArchiveIpc.ts", { stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } } });
	const catalog = { get: () => ({ projectId: "p", environment: "windows" }), getLocalFilePath: (id) => (id === "s" ? file : join(root, "missing.jsonl")), listSubtreeEntries: () => [{ id: "missing" }], removeWithDescendants: async () => {}, listArchivedRemoteSessions: () => [], mergeScanned: async () => {} };
	const projectStore = { findByPath: () => ({ id: "p", path: folder }) };
	const actions = registerSessionCatalogArchiveIpc({ sessionCatalog: catalog, projectStore, sessionScanner: scanner, sessionRuntimeCoordinator: { getTarget: () => undefined, isActivating: () => false }, appLogger: { info: () => {}, warn: () => {} } });
	Object.assign(archives.ctx, { getSessionCatalog: () => catalog, projectStore, sessionScannerForProject: async () => scanner });
	archives.bind({ ...actions, dshArchiveRevision: () => 0 });
	const { token, deviceId } = await pair();
	const original = await api("/api/state", token);
	const create = { name: "Mobile", systemPrompt: "Test", backend: "dsh" };
	assert.equal((await api("/api/agents", "web-only", create)).status, 404);
	const { agent } = await (await api("/api/agents", token, create)).json();
	assert.equal(agent.name, "Mobile");
	const refreshed = await api("/api/state", token, undefined, { "If-None-Match": original.headers.get("etag") });
	assert.equal(refreshed.status, 200);
	assert.ok((await refreshed.json()).agentRevision > (await original.json()).agentRevision);
	const update = await api(`/api/agents/${agent.id}/update`, token, { name: "Edited" });
	assert.equal((await update.json()).agent.name, "Edited");
	assert.equal((await api(`/api/agents/${agent.id}/delete`, token, {})).status, 200);
	const archived = await api("/api/sessions/s/archive", token, {});
	assert.equal(archived.status, 200);
	assert.deepEqual(await archived.json(), { ok: true, leftoverCount: 1 });
	await assert.rejects(readFile(file), { code: "ENOENT" });
	const { sessions } = await (await api("/api/sessions/archived", token)).json();
	assert.equal(JSON.stringify(sessions).includes("jsonl"), false);
	assert.equal((await api("/api/sessions/invalid/restore", token, {})).status, 409);
	const restored = await api(`/api/sessions/${sessions[0].archiveId}/restore`, token, {});
	assert.equal(restored.status, 200);
	assert.deepEqual(await restored.json(), { ok: true, leftoverCount: 0 });
	assert.equal(await readFile(file, "utf8"), sample);
	const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
	await handlers.get(ipcChannels.sessionsCatalogArchive)({ sender: { isDestroyed: () => true } }, "s");
	assert.equal((await (await api("/api/state", token)).json()).archiveRevision, 3);
	assert.deepEqual(notified, ["p", "p"]);
	await manager.manageMobile({ action: "revoke", deviceId });
	assert.equal((await api("/api/state", token)).status, 401);
});

test("paired HTTP uses desktop bindings, coordinator approvals, model selection, prompt dispatch and mid-turn SSE", async (context) => {
	const { SessionRuntimeCoordinator } = loadTsCommonJs("src/main/sessions/SessionRuntimeCoordinator.ts");
	const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts");
	const { createWebRuntimeDeps } = loadTsCommonJs("src/main/startup/webServiceDepsRuntime.ts");
	const answers = [];
	const models = [];
	const published = [];
	const messages = [];
	const events = [];
	const refreshed = [];
	const tab = { id: "runtime", projectId: "p", status: "idle", createdAt: 1, deckSessionId: "s", title: "Test", cwd: "C:/test", sessionEnvironment: "native", sessionSource: "pi" };
	const desktop = new AgentManager(
		() => ({ id: "p", name: "Test", path: tab.cwd }),
		() => null,
		{ get: () => ({ rpcTimeout: 30000 }) },
		{},
	);
	const desktopMessages = [];
	const rpc = async (input) => {
		if (input.type === "prompt") messages.push(input);
		return { success: true, data: { disposition: "started" } };
	};
	desktop.agents.set(tab.id, { tab, process: { isRunning: () => true, getDiagnostics: () => null, client: { request: rpc } } });
	context.after(
		desktop.onOutput((channel, payload) => {
			if (channel === "agents:message" && payload.agentId === tab.id) desktopMessages.push(...payload.messages);
		}),
	);
	const session = { id: "s", projectId: "p", status: "draft", createdAt: 1, updatedAt: 1 };
	const catalog = {
		get: () => session,
		getRecord: () => session,
		getLocator: () => ({ kind: "local", path: "C:/test/session.jsonl" }),
		listEntries: () => [session],
		createDraft: async (input) => Object.assign(session, input),
		update: async (id, patch) => Object.assign(session, patch),
		attachRuntime: async () => {},
	};
	let output;
	const gateway = {
		list: () => [tab],
		ensureStandbyAgent() {},
		notifyAskPending() {},
		addLocalEventListener(handler) {
			output = handler;
			return () => {};
		},
		sendUIResponse: async (id, requestId, response) => answers.push([id, requestId, response.confirmed]),
		setModel: async (...args) => models.push(args),
		publishRuntimeState: async (id) => published.push(id),
	};
	const coordinator = new SessionRuntimeCoordinator(catalog, gateway, (input) => desktop.sendPrompt(input));
	const model = { provider: "test-provider", modelId: "test-model" };
	const { pair, api } = await host(context, (folder, store) => {
		const { createWebSurfaceDeps } = loadTsCommonJs("src/main/startup/webServiceDepsWeb.ts", { stubs: { electron: { app: { getPath: () => folder, getVersion: () => "test" } } } });
		const project = { id: "p", name: "Test", path: folder };
		const deps = {
			agentManager: gateway,
			dshAgentManager: { onOutput: () => () => {} },
			settingsStore: { get: () => ({}), update: async () => {} },
			securityStore: { getConfig: () => ({ levels: [] }) },
			projectStore: { get: () => project, list: () => [project] },
			appLogger: { debug() {} },
			getAgentProfileStore: () => store,
			getSessionCatalog: () => catalog,
			getSessionRuntimeCoordinator: () => coordinator,
			getPiModelCapabilityCache: () => ({ refresh: async () => ({ models: [model] }) }),
			getAcpAgentManager: () => undefined,
			shouldUseDevRendererUrl: () => false,
			notifyCatalogRefreshed: (ids) => refreshed.push(...ids),
			emitSessionRuntimeEvent: (...args) => events.push(args),
		};
		return { ...createWebSurfaceDeps(deps), ...createWebRuntimeDeps(deps) };
	});
	const { token } = await pair();
	const request = async (path, body) => {
		const response = await api(path, token, body);
		assert.equal(response.status, 200, path);
		return response.json();
	};
	const { agent } = await request("/api/agents", { name: "Assistant", systemPrompt: "Mobile persona", backend: "pi" });
	const draft = await request(`/api/agents/${agent.id}/use`, { projectId: "p" });
	assert.equal(draft.session.id, "s");
	assert.deepEqual(refreshed, ["p"]);
	assert.equal((await request("/api/state")).sessionAgentBindings.s, agent.id);
	const target = { sessionId: "s", agentId: tab.id, runtimeGeneration: coordinator.bindExistingAgent("s", tab.id) };
	for (const confirmed of [true, false]) {
		const requestId = confirmed ? "allow" : "deny";
		coordinator.observeRuntimeEvent({ ...target, sourceChannel: "agents:ui-request", payload: { requestId, method: "confirm", title: "Continue?" } });
		assert.equal((await request("/api/state")).pendingUiRequests[0].requestId, requestId);
		const answer = { ...target, requestId, response: { confirmed } };
		assert.equal((await api("/api/ui-response", token, { ...answer, runtimeGeneration: 0 })).status, 409);
		assert.deepEqual(await request("/api/ui-response", answer), { ok: true });
		assert.equal((await api("/api/ui-response", token, answer)).status, 409);
		assert.deepEqual((await request("/api/state")).pendingUiRequests, []);
	}
	assert.deepEqual(answers, [
		[tab.id, "allow", true],
		[tab.id, "deny", false],
	]);
	assert.deepEqual((await request("/api/models?force=1")).models, [model]);
	assert.equal((await request("/api/sessions/s/runtime/model", { target, ...model })).result.ok, true);
	assert.deepEqual(models, [[tab.id, model.provider, model.modelId]]);
	assert.deepEqual(published, [tab.id]);
	assert.equal(session.model.modelId, model.modelId);
	const turn = { id: "s", messageId: "phone-turn", messages: [{ role: "user", content: "Hello" }] };
	const chat = await api("/api/chat", token, turn);
	assert.equal(chat.status, 200);
	const retry = await api("/api/chat", token, turn);
	assert.equal(retry.status, 200);
	const delta = (text) => output(tab.id, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
	output(tab.id, { type: "message_start", message: { role: "assistant", id: "answer" } });
	delta("first");
	const reader = (await api("/api/sessions/s/stream", token)).body.getReader();
	delta("second");
	output(tab.id, { type: "agent_settled" });
	const chatWire = await chat.text();
	const retryWire = await retry.text();
	let replay = "";
	while (!replay.includes("[DONE]")) {
		const chunk = await reader.read();
		assert.equal(chunk.done, false);
		replay += Buffer.from(chunk.value).toString();
	}
	await reader.cancel();
	assert.equal(messages.length, 1, chatWire);
	assert.match(messages[0].message, /Mobile persona/);
	assert.match(messages[0].message, /Hello/);
	assert.deepEqual(
		desktopMessages.map(({ id, role, text }) => ({ id, role, text })),
		[{ id: "phone-turn", role: "user", text: "Hello" }],
	);
	assert.ok(events.some(([id, channel, payload]) => id === tab.id && channel === "agents:state" && payload === tab));
	for (const wire of [chatWire, retryWire, replay]) {
		assert.deepEqual(
			wire
				.split("\n")
				.filter((line) => line.includes('"type":"text-delta"'))
				.map((line) => JSON.parse(line.slice(5)).delta),
			["first", "second"],
		);
		assert.match(wire, /\[DONE\]/);
	}
});

test("Go pairing, state and self-revocation through a local TLS proxy", async (context) => {
	const { folder, invite, manager } = await host(context);
	const overlay = join(folder, "overlay.json");
	await writeFile(overlay, JSON.stringify({ Replace: { [resolve("mobile/internal/client/desktop_exchange_test.go")]: resolve("tests/mobileHostExchange_test.go") } }));
	const { stdout } = await promisify(execFile)("go", ["test", "-count=1", "-v", "-overlay", overlay, "-run", "^TestDesktopExchange$", "./mobile/internal/client"], {
		windowsHide: true,
		env: { ...process.env, GO111MODULE: "off", PIDECK_TEST_INVITE: (await invite()).uri, PIDECK_TEST_PORT: String(manager.current.port) },
	}).catch((error) => {
		throw new Error(error.stdout + error.stderr);
	});
	for (const [line] of stdout.matchAll(/TLS fixture 127\.0\.0\.1:\d+ ready; connect ETIMEDOUT count=\d+/g)) context.diagnostic(line);
	assert.match(stdout, /PASS: TestDesktopExchange/);
});
