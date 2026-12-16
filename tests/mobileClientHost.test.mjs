import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import { mobileLoopbackReady } from "./helpers/mobileLoopbackReady.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("mobile Go client exchanges real WebServiceManager HTTP and SSE frames", async (context) => {
	const { WebServiceManager } = loadTsCommonJs("src/main/web/WebServiceManager.ts", { globals: { fetch, Response, ReadableStream } });
	const session = { id: "s", projectId: "p", title: "Test", source: "dsh", status: "draft", createdAt: 1, updatedAt: 1 };
	const target = { sessionId: "s", agentId: "dsh:s", runtimeGeneration: 1 };
	let channel;
	const received = {};
	const manager = new WebServiceManager({
		subscribePiEvents: () => () => {},
		subscribeAgentChannelEvents(handler) {
			channel = handler;
			return () => {};
		},
		getSessionIdForAgent: () => "s",
		listProjects: () => [{ id: "p", name: "Test" }],
		listCatalogSessions: async () => [session],
		listSessionRuntimes: () => [{ ...target, status: "running", projectId: "p" }],
		listPendingUiRequests: () => [],
		listAcpTools: () => [{ id: "tool", name: "Test" }],
		readSessionMessagePage: async (id, before, pageSize) => ({ messages: [{ id: before === 1 ? "old" : "new" }], total: 2, nextBefore: before === undefined && pageSize === 1 ? 1 : null }),
		createSessionDraft: async (input) => {
			received.draft = input;
			return session;
		},
		setSessionRuntimeThinking: async (runtime, level) => {
			received.thinking = { runtime, level };
			return { ok: true, value: { target, value: level } };
		},
		setSessionRuntimePermission: async () => ({ ok: false, error: { code: "unsupported" } }),
		respondToUi: async (input) => {
			received.ui = input;
		},
		sendSessionPrompt: async (input) => {
			received.prompt = input;
			const event = { agentId: target.agentId, text: "world" };
			channel(target.agentId, "agents:text-stream", { ...event, done: false });
			channel(target.agentId, "agents:text-stream", { ...event, done: true, turnEnded: true });
			return { accepted: true };
		},
	});
	await manager.start("127.0.0.1", 0, true, { token: "sample" });
	try {
		await mobileLoopbackReady(context, manager.server);
		const { stdout } = await promisify(execFile)("go", ["test", "-v", "-count=1", "-timeout=30s", "./mobile/internal/client"], {
			env: { ...process.env, GO111MODULE: "off", PIDECK_CLIENT_TEST_PORT: String(manager.current.port) },
			windowsHide: true,
		}).catch((error) => {
			throw new Error(error.stdout + error.stderr);
		});
		assert.match(stdout, /PASS: TestHostRoutes/);
		assert.deepEqual(JSON.parse(JSON.stringify(received)), {
			draft: { projectId: "p", backend: "acp", acpToolId: "tool" },
			thinking: { runtime: target, level: "high" },
			ui: { ...target, requestId: "req", response: { confirmed: true } },
			prompt: { sessionId: "s", requestId: "mobile-1", message: "hello", images: [{ type: "image", mimeType: "image/png", data: "cG5n" }] },
		});
	} finally {
		await manager.stop();
	}
});
