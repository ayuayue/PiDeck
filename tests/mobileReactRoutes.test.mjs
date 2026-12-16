import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { WebApiRoutes } = loadTsCommonJs("src/main/web/WebApiRoutes.ts");
const { normalizeSecureOrigin, pairMobileDevice, validateMobileCredential } = loadTsCommonJs("src/renderer/src/mobile/mobileConnection.ts");

function response() {
	return {
		statusCode: 0,
		headers: {},
		body: null,
		writeHead(status, headers) {
			this.statusCode = status;
			this.headers = headers ?? {};
			return this;
		},
		end(body) {
			this.body = body ?? null;
			this.json = body ? JSON.parse(body) : null;
		},
	};
}

function routes(overrides = {}, body = {}) {
	const calls = { uiResponses: [], runtime: [] };
	const port = {
		deps: {
			listModels: async () => [{ id: "model-a", provider: "p", name: "Model A" }],
			listSessions: async () => [{ id: "s1", projectId: "p1" }],
			listAgentProfiles: () => [{ id: "agent-a", name: "Agent A", description: "", icon: "A", category: "coding", builtin: true, usageCount: 0, updatedAt: 1 }],
			respondToUi: async (input) => calls.uiResponses.push(input),
			...overrides,
		},
		sendJson: (res, value) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify(value));
		},
		sendError: (res, status, code, message) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { code, message } }));
		},
		sendNoContent: (res) => res.writeHead(204, {}),
		readJson: async () => body,
		queryNumber: () => undefined,
		getState: async () => ({ projects: [{ id: "p1" }], sessions: [{ id: "s1", projectId: "p1" }], runtimes: [], pendingUiRequests: [] }),
		runtimeAgentIdForSession: () => "agent-a",
		runtimeTargetForSession: () => ({ sessionId: "s1", agentId: "agent-a", runtimeGeneration: 3 }),
		executeRestartWithProgress: async () => {},
		handleStream: () => {},
		writeStreamError: () => {},
	};
	return { api: new WebApiRoutes(port), calls };
}

async function invoke(api, method, path) {
	const res = response();
	const handled = await api.handle(new URL(`https://desktop.example${path}`), { method, headers: {} }, res);
	assert.equal(handled, true, `${method} ${path} must be an actual desktop API route`);
	return res;
}

test("mobile consumes actual desktop state, model, Agent, and session routes", async () => {
	const { api } = routes();
	assert.equal((await invoke(api, "GET", "/api/state")).json.sessions[0].id, "s1");
	assert.equal((await invoke(api, "GET", "/api/models")).json.models[0].id, "model-a");
	assert.equal((await invoke(api, "GET", "/api/agents")).json.agents[0].id, "agent-a");
	assert.equal((await invoke(api, "GET", "/api/projects/p1/sessions")).statusCode, 200);
});

test("mobile approval response uses the desktop target identity contract", async () => {
	const { api, calls } = routes({}, { sessionId: "s1", requestId: "ask-2", agentId: "agent-a", runtimeGeneration: 3, response: { approved: true } });
	const result = await invoke(api, "POST", "/api/ui-response");
	assert.equal(result.statusCode, 200);
	assert.deepEqual(JSON.parse(JSON.stringify(calls.uiResponses[0])), { sessionId: "s1", requestId: "ask-2", agentId: "agent-a", runtimeGeneration: 3, response: { approved: true } });
});

test("mobile model and permission changes use the actual session runtime routes", async () => {
	const changes = [];
	const { api } = routes(
		{
			setSessionRuntimeModel: async (...args) => {
				changes.push(["model", ...args]);
				return { ok: true, value: { value: {} } };
			},
			setSessionRuntimePermission: async (...args) => {
				changes.push(["permission", ...args]);
				return { ok: true, value: { value: {} } };
			},
		},
		{ target: { sessionId: "s1", agentId: "agent-a", runtimeGeneration: 3 }, provider: "p", modelId: "model-a", preset: "ask" },
	);
	await invoke(api, "POST", "/api/sessions/s1/runtime/model");
	await invoke(api, "POST", "/api/sessions/s1/runtime/permission");
	assert.equal(changes[0][0], "model");
	assert.deepEqual(changes[0][1], { sessionId: "s1", agentId: "agent-a", runtimeGeneration: 3 });
	assert.deepEqual(changes[0].slice(2), ["p", "model-a", undefined]);
	assert.equal(changes[1][0], "permission");
	assert.equal(changes[1][2], "ask");
});

test("desktop chat route preserves the message id as its idempotency key", async () => {
	const prompts = [];
	const { api } = routes(
		{
			sendSessionPrompt: async (input) => {
				prompts.push(input);
				return { accepted: true };
			},
		},
		{
			id: "s1",
			messageId: "mobile-message-9",
			messages: [{ role: "user", parts: [{ type: "text", text: "continue" }] }],
		},
	);
	await invoke(api, "POST", "/api/chat");
	assert.equal(prompts.length, 1);
	assert.equal(prompts[0].sessionId, "s1");
	assert.equal(prompts[0].requestId, "mobile-message-9");
});

test("mobile HTTPS pairing contract rejects insecure or malformed desktop origins", () => {
	assert.equal(normalizeSecureOrigin("https://desktop.example/"), "https://desktop.example");
	for (const origin of ["http://desktop.example", "https://user:pass@desktop.example", "https://desktop.example/path"]) {
		assert.throws(() => normalizeSecureOrigin(origin));
	}
	assert.throws(() => validateMobileCredential({ serverOrigin: "http://desktop.example", deviceId: "d1", deviceToken: "t1", expiresAt: null }));
});

test("pairing reports success only after server exchange and secure storage succeed", async () => {
	const storage = {
		writes: [],
		async write(credential) {
			this.writes.push(credential);
		},
		async read() {
			return null;
		},
		async remove() {},
	};
	const credential = { serverOrigin: "https://desktop.example", deviceId: "device-7", deviceToken: "device-token", expiresAt: null };
	const paired = await pairMobileDevice(
		{ method: "manual", code: "once-only-code" },
		{
			async exchange(input) {
				assert.equal(input.code, "once-only-code");
				return credential;
			},
		},
		storage,
	);
	assert.equal(paired.deviceId, "device-7");
	assert.equal(storage.writes.length, 1);
	await assert.rejects(
		pairMobileDevice(
			{ method: "qr", payload: "one-time-qr" },
			{
				async exchange() {
					throw new Error("pairing route unavailable");
				},
			},
			storage,
		),
	);
	assert.equal(storage.writes.length, 1, "failed exchange never stores a fabricated credential");
});
