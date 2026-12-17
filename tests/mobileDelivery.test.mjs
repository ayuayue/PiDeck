import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { build } from "esbuild";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SessionRuntimeCoordinator } = loadTsCommonJs("src/main/sessions/SessionRuntimeCoordinator.ts");
const { createWebRuntimeDeps } = loadTsCommonJs("src/main/startup/webServiceDepsRuntime.ts");

async function mobileFixture(mode, waitForStatus) {
	const bundle = await build({ entryPoints: ["src/renderer/src/mobile/mobileService.ts"], bundle: true, write: false, format: "esm", platform: "browser" });
	const { createMobileService } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);
	const requests = [];
	const origin = "https://desktop.example";
	const service = createMobileService({
		origin,
		storage: { get: async () => null, set: async () => {}, remove: async () => {} },
		nativeFetch: async (url, init) => {
			const path = new URL(url).pathname;
			requests.push(path);
			if (path === "/api/pair/exchange") return Response.json({ deviceId: "phone", token: `pdm_${"a".repeat(43)}` });
			if (path === "/api/chat/status") {
				assert.equal(JSON.parse(init.body).messageId, "first");
				if (waitForStatus) return waitForStatus();
				return Response.json({ status: mode === "history" ? "missing" : mode === "eof" ? "trust" : mode });
			}
			if (path.endsWith("/messages/page")) return Response.json({ messages: mode === "history" ? [{ role: "user", id: "first" }] : [] });
			if (path === "/api/chat" && mode === "eof") return new Response(": connected\n\n");
			throw new TypeError("lost connection");
		},
	});
	await service.pair("12345678", "phone");
	return { requests, service };
}

for (const mode of ["trust", "history", "eof", "accepted", "unknown"]) {
	test(`mobile interrupted ${mode}: check delivery and history, no blind replay`, async () => {
		const { requests, service } = await mobileFixture(mode);
		const body = JSON.stringify({ id: "session", messages: [{ id: "first", role: "user", content: "hello" }] });
		await assert.rejects(async () => (await service.fetch("/api/chat", { method: "POST", body })).text());
		assert.equal(requests.filter((path) => path === "/api/chat").length, 1);
		await service.delivery.refresh("session");
		assert.ok(requests.includes("/api/chat/status"));
		if (mode === "history") assert.ok(requests.includes("/api/sessions/session/messages/page"));
		assert.equal(service.delivery.get("session").status, mode === "history" ? "accepted" : mode === "eof" ? "trust" : mode);
		assert.equal(service.delivery.get("other"), undefined);
		service.dispose();
		assert.equal(service.delivery.get("session"), undefined);
	});
}

test("late status cannot repopulate delivery or request history after disposal", async () => {
	const status = Promise.withResolvers();
	const { requests, service } = await mobileFixture("eof", () => status.promise);
	const body = JSON.stringify({ id: "session", messages: [{ id: "first", role: "user", content: "hello" }] });
	await assert.rejects(async () => (await service.fetch("/api/chat", { method: "POST", body })).text());
	assert.ok(requests.includes("/api/chat/status"));
	service.dispose();
	status.resolve(Response.json({ status: "missing" }));
	await new Promise(setImmediate);
	assert.equal(service.delivery.get("session"), undefined);
	assert.ok(!requests.includes("/api/sessions/session/messages/page"));
});

function fixture() {
	let timeout;
	let dialog;
	const { ProjectTrustGate } = loadTsCommonJs("src/main/pi/projectTrustGate.ts", {
		globals: {
			setTimeout(callback, delay) {
				assert.equal(delay, 60_000);
				timeout = callback;
			},
			clearTimeout() {
				timeout = undefined;
			},
		},
	});
	const gate = new ProjectTrustGate({
		getWslEnvironment: () => null,
		getConfigStore: () => ({ getProjectTrustDecision: async () => null }),
		getWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel, request) => (dialog = request) } }),
	});
	gate.hasTrustRequiringResources = () => true;
	const session = { id: "session", projectId: "project", status: "draft" };
	const tab = { id: "agent", projectId: "project", status: "idle", deckSessionId: session.id };
	const sent = [];
	const choices = [];
	const agents = {
		list: () => (choices.length ? [tab] : []),
		isWaitingForProjectTrust: (id) => gate.isWaiting(id),
		create: async ({ deckSessionId }) => {
			choices.push(await gate.ensureProjectTrust({ name: "private", path: "private/path" }, deckSessionId));
			return tab;
		},
		publishRuntimeState: async () => {},
	};
	const catalog = { get: () => session, getRecord: () => session, getLocator: () => undefined, attachRuntime: async () => {} };
	const coordinator = new SessionRuntimeCoordinator(catalog, agents, async (input) => {
		sent.push(input.requestId);
		return { accepted: true };
	});
	const deps = createWebRuntimeDeps({ getAgentProfileStore: () => null, getSessionRuntimeCoordinator: () => coordinator, agentManager: agents, emitSessionRuntimeEvent() {} });
	return {
		deps,
		sent,
		choices,
		start: (requestId = "first") => deps.sendSessionPrompt({ sessionId: session.id, requestId, message: "same" }, "owner"),
		status: (device = "owner", cancel = false) => deps.mobileDeliveryStatus(session.id, "first", device, cancel),
		finish: (expired) => (expired ? timeout() : gate.respondTrustRequest(dialog.requestId, "deny")),
	};
}

test("authenticated chat sends first bytes before trust, isolates status and survives disconnect without another dispatch", async (context) => {
	const { MobilePairing } = loadTsCommonJs("src/main/web/MobilePairing.ts", {
		stubs: { "node:fs/promises": { readFile: async () => "[]", writeFile: async () => {}, rename: async () => {}, rm: async () => {} } },
	});
	const { WebServiceManager } = loadTsCommonJs("src/main/web/WebServiceManager.ts");
	const host = fixture();
	const mobilePairing = new MobilePairing(
		"memory",
		async () => "https://desktop.example",
		async () => true,
	);
	const manager = new WebServiceManager({ ...host.deps, mobilePairing });
	manager.requiresAuth = true;
	manager.current = { host: "127.0.0.1", port: 0, requiresAuth: true };
	const post = (url, body, token) => {
		const req = Object.assign(new EventEmitter(), {
			url,
			method: "POST",
			socket: { remoteAddress: "127.0.0.1" },
			headers: { origin: "http://localhost", "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
			async *[Symbol.asyncIterator]() {
				yield Buffer.from(JSON.stringify(body));
			},
		});
		const res = Object.assign(new EventEmitter(), {
			req,
			wire: "",
			writeHead(code, headers) {
				this.code = code;
				this.headers = headers;
			},
			write(data) {
				this.wire += data;
			},
			end(data = "") {
				this.write(data);
				this.writableEnded = true;
				this.emit("close");
			},
			destroy() {
				this.destroyed = true;
				this.emit("close");
			},
		});
		context.after(() => res.destroy());
		return { res, finished: manager.handleRequest(req, res, "127.0.0.1", 0, {}) };
	};
	const json = async (...args) => {
		const { res, finished } = post(...args);
		await finished;
		assert.equal(res.code, 200);
		assert.equal(res.headers["access-control-allow-origin"], "http://localhost");
		return JSON.parse(res.wire);
	};
	const pair = async () => {
		const { invite } = await manager.manageMobile({ action: "invite" });
		return json("/api/pair/exchange", { code: invite.code, deviceName: "phone" });
	};
	const owner = await pair();
	const other = await pair();
	const target = { id: "session", messageId: "first" };
	const body = { ...target, messages: [{ role: "user", content: "hello" }] };
	const chat = post("/api/chat", { ...body, deviceId: other.deviceId }, owner.token);
	await new Promise(setImmediate);
	assert.equal(chat.res.code, 200);
	assert.equal(chat.res.wire, ": connected\n\n");
	chat.res.destroy();
	const check = (device, cancel = false) => json("/api/chat/status", { ...target, deviceId: owner.deviceId, cancel }, device.token);
	assert.deepEqual(await check(other, true), { status: "missing" });
	assert.deepEqual(await check(owner), { status: "trust" });
	const unauthorized = post("/api/chat/status", target);
	await unauthorized.finished;
	assert.equal(unauthorized.res.code, 401);
	const retry = post("/api/chat", body, owner.token);
	await new Promise(setImmediate);
	host.finish(false);
	await Promise.all([chat.finished, retry.finished]);
	assert.deepEqual(host.sent, ["first"]);
	assert.deepEqual(await check(owner), { status: "accepted" });
	const collision = post("/api/chat", { ...body, deviceId: owner.deviceId }, other.token);
	await collision.finished;
	assert.match(collision.res.wire, /Request ID unavailable/);
	assert.deepEqual(await check(other), { status: "missing" });
	assert.deepEqual(await check(owner), { status: "accepted" });
	assert.deepEqual(host.sent, ["first"]);
});

for (const outcome of ["deny", "expire", "cancel"]) {
	test(`mobile delayed desktop trust: ${outcome}, private state and one dispatch per ID`, async () => {
		const host = fixture();
		const first = host.start();
		await new Promise(setImmediate);
		assert.equal(host.status("other", true), "missing");
		assert.equal(host.status(), "trust");
		const retry = host.start();
		assert.deepEqual(host.sent, []);
		if (outcome === "cancel") {
			assert.equal(host.status("owner", true), "cancelled");
			assert.equal((await first).accepted, false);
		}
		host.finish(outcome === "expire");
		for (const result of await Promise.all([first, retry])) assert.equal(result.accepted, outcome !== "cancel");
		await new Promise(setImmediate);
		assert.deepEqual(host.choices, ["no-approve"]);
		assert.equal(host.status(), outcome === "cancel" ? "cancelled" : "accepted");
		assert.deepEqual(host.sent, outcome === "cancel" ? [] : ["first"]);
		assert.equal((await host.start("second")).accepted, true);
		assert.equal(host.sent.at(-1), "second");
	});
}
