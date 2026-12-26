import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { build, transform } from "esbuild";
import { unzipSync } from "fflate";
import { Agent, fetch as undiciFetch } from "undici";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mobileLoopbackReady } from "./helpers/mobileLoopbackReady.mjs";

async function loadDesktop() {
	const root = process.env.PIDECK_MOBILE_HOST_ROOT ?? ".";
	if (existsSync(resolve(root, "src/main/web/MobilePairing.ts"))) return { ...loadTsCommonJs(resolve(root, "src/main/web/WebServiceManager.ts")), ...loadTsCommonJs(resolve(root, "src/main/web/MobilePairing.ts")) };
	const archive = execFileSync("git", ["archive", "--format=zip", "fd4f0f87ae7246c4e556044d96bd65ec8e7ed2fc", "src/main/web"], { maxBuffer: 4 * 1024 * 1024 });
	const files = unzipSync(archive);
	const result = await build({
		stdin: { resolveDir: resolve("src/main/web"), contents: `export * from './WebServiceManager'; export * from './MobilePairing'` },
		bundle: true,
		write: false,
		platform: "node",
		packages: "external",
		plugins: [
			{
				name: "desktop-sample",
				setup(builder) {
					builder.onResolve({ filter: /^\.\// }, ({ path, resolveDir }) => {
						if (resolveDir !== resolve("src/main/web")) return;
						return { path: `src/main/web/${path.slice(2)}.ts`, namespace: "desktop" };
					});
					builder.onLoad({ filter: /.*/, namespace: "desktop" }, ({ path }) => ({ contents: files[path], loader: "ts", resolveDir: resolve("src/main/web") }));
				},
			},
		],
	});
	const module = { exports: {} };
	new Function("module", "require", "__dirname", result.outputFiles[0].text)(module, createRequire(import.meta.url), resolve("src/main/web"));
	return module.exports;
}
const { WebServiceManager, MobilePairing } = await loadDesktop();
const { mobileWebPlugin } = loadTsCommonJs("src/renderer/src/mobile/mobileWebPlugin.ts");
const mobile = mobileWebPlugin();

async function renderer() {
	const result = await build({
		stdin: {
			resolveDir: resolve("src/renderer/src"),
			contents: `export * from './mobile'; export * from './mobile/mobileWeb'; export * as api from './web/webApi'; export * from './web/webStateEvents'; export * from './web/webExternalStream'`,
		},
		bundle: true,
		write: false,
		platform: "node",
		packages: "external",
		plugins: [
			{
				name: mobile.name,
				setup(builder) {
					builder.onLoad({ filter: /[\\/]web[\\/].+\.ts$/ }, async ({ path }) => {
						const output = mobile.transform(await readFile(path, "utf8"), path);
						if (output) return { contents: output.code, loader: "ts" };
					});
				},
			},
		],
	});
	const module = { exports: {} };
	const require = createRequire(import.meta.url);
	const effects = [];
	const cleanups = [];
	const hooks = {
		useRef: (current) => ({ current }),
		useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
		useEffect: (callback) => effects.push(callback),
	};
	const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
	new Function("module", "require", "document", result.outputFiles[0].text)(module, (id) => (id === "react" ? hooks : require(id)), document);
	const entry = resolve("src/renderer/src/web/WebChatApp.tsx");
	const chat = await transform(mobile.transform(await readFile(entry, "utf8"), entry).code, { format: "cjs", loader: "tsx" });
	const app = { exports: {} };
	let transport;
	const captured = new Error("Captured WebChat transport");
	const imports = {
		react: hooks,
		ai: require("ai"),
		"./webApi": module.exports.api,
		"../mobile/mobileWeb": module.exports,
		"./useWebHeaderAutoHide": { useWebHeaderAutoHide: () => ({}) },
		"./useWebComposerChrome": { useWebComposerChrome: () => undefined, loadNotedState: () => ({}) },
		"./webViewCache": { cachedWebState: { projects: [], runtimes: [] }, cachedActiveSessionId: "", cachedSessionMessages: () => ({}), writeWebViewCache: () => {} },
		"./useIsMobileViewport": { useIsMobileViewport: () => true },
		"@ai-sdk/react": {
			useChat(options) {
				transport = options.transport;
				throw captured;
			},
		},
	};
	new Function("module", "require", chat.code)(app, (id) => imports[id] ?? {});
	assert.throws(
		() => app.exports.WebChatApp(),
		(error) => error === captured,
	);
	return {
		...module.exports,
		transport,
		mount() {
			for (const effect of effects) cleanups.push(effect());
		},
		unmount() {
			for (const cleanup of cleanups) cleanup?.();
		},
	};
}

async function sample(context, hostname = "127.0.0.1") {
	const folder = await mkdtemp(join(tmpdir(), "pideck-react-"));
	context.after(() => rm(folder, { recursive: true, force: true }));
	const gitOpenSSL = "C:/Program Files/Git/usr/bin/openssl.exe";
	execFileSync(existsSync(gitOpenSSL) ? gitOpenSSL : "openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:desktop.test,DNS:phone.trycloudflare.com", "-keyout", "key.pem", "-out", "cert.pem"], {
		cwd: folder,
		stdio: "pipe",
		windowsHide: true,
	});
	const cert = readFileSync(join(folder, "cert.pem"));
	const dispatcher = new Agent({ connect: { ca: cert, lookup: (_hostname, options, callback) => callback(null, options.all ? [{ address: "127.0.0.1", family: 4 }] : "127.0.0.1", 4) } });
	let origin;
	let emit;
	const prompts = [];
	const approvals = [];
	const manager = new WebServiceManager({
		mobilePairing: new MobilePairing(
			join(folder, "devices.json"),
			async () => origin,
			async () => true,
		),
		listProjects: () => [{ id: "project" }],
		listCatalogSessions: async () => [{ id: "session", projectId: "project", title: "test" }],
		listSessionRuntimes: () => [],
		listPendingUiRequests: () => [],
		listAgentProfiles: () => [{ id: "profile", name: "test" }],
		listModels: async () => [{ id: "model" }],
		respondToUi: async (body) => approvals.push(body),
		getSessionIdForAgent: () => "session",
		subscribePiEvents(handler) {
			emit = (event) => handler("agent", event);
			return () => {};
		},
		readSessionMessagePage: async () => ({ total: 1, nextBefore: null, messages: [{ id: "history", role: "assistant", text: "restored", timestamp: 1 }] }),
		mobileDeliveryStatus: (_session, requestId) => (prompts.some((prompt) => prompt.requestId === requestId) ? "accepted" : "missing"),
		sendSessionPrompt: async (body) => {
			prompts.push(body);
			emit({ type: "message_start", message: { role: "assistant", id: "answer" } });
			emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "你好" } });
			emit({ type: "agent_settled" });
			return { accepted: true };
		},
	});
	await manager.start("127.0.0.1", 0, true);
	const calls = [];
	const live = new Map();
	const server = createServer({ key: readFileSync(join(folder, "key.pem")), cert }, (incoming, outgoing) => {
		const { url, method, headers } = incoming;
		calls.push({ url, method, bearer: /^Bearer pdm_[\w-]{43}$/.test(headers.authorization ?? ""), origin: headers.origin, time: Date.now() });
		if (url === "/api/redirect") {
			outgoing.writeHead(307, { location: `http://127.0.0.1:${manager.current.port}/api/unexpected` });
			outgoing.end();
			return;
		}
		const upstream = request({ hostname: "127.0.0.1", port: manager.current.port, path: url, method, headers }, (response) => {
			live.set(url, outgoing);
			outgoing.writeHead(response.statusCode, response.headers);
			outgoing.flushHeaders();
			response.on("error", () => outgoing.destroy());
			response.pipe(outgoing);
		});
		upstream.on("error", (error) => {
			if (!outgoing.destroyed) context.diagnostic(`HTTP upstream 127.0.0.1:${manager.current?.port} failed after readiness: ${error.syscall ?? "request"} ${error.code ?? "unknown"}`);
			outgoing.destroy();
		});
		outgoing.on("close", () => upstream.destroy());
		incoming.pipe(upstream);
	});
	context.after(async () => {
		await dispatcher.destroy();
		server.closeAllConnections();
		if (server.listening) await new Promise((resolve) => server.close(resolve));
		await manager.stop();
	});
	await mobileLoopbackReady(context, manager.server);
	await new Promise((accept, reject) => server.once("error", reject).listen(0, "127.0.0.1", accept));
	await mobileLoopbackReady(context, server, cert);
	origin = `https://${hostname}:${server.address().port}`;
	const stored = new Map();
	const storage = { get: async (key) => stored.get(key) ?? null, set: async (key, value) => stored.set(key, value), remove: async (key) => stored.delete(key) };
	// Keep the local TLS transport and dispatcher on one API version (Node 26 bundles Undici 8).
	const nativeFetch = (url, init) => undiciFetch(url, { ...init, dispatcher });
	return { origin, calls, live, prompts, approvals, stored, storage, nativeFetch, emit, devices: async () => (await manager.manageMobile({ action: "status" })).devices, invite: async () => (await manager.manageMobile({ action: "invite" })).invite };
}

async function until(condition) {
	const deadline = Date.now() + 5000;
	while (!condition()) {
		if (Date.now() > deadline) assert.fail(`Timed out waiting for ${condition}`);
		await sleep(20);
	}
}

function webViewFetch(host, origin) {
	return async (url, init) => {
		const headers = new Headers(init.headers);
		headers.set("origin", origin);
		const response = await host.nativeFetch(url, { ...init, headers });
		assert.equal(response.headers.get("access-control-allow-origin"), origin, url);
		assert.match(response.headers.get("vary"), /\borigin\b/i);
		assert.equal(response.headers.get("access-control-allow-credentials"), null);
		return response;
	};
}

test("TLS → exact WebView CORS preflights and device authorization", { timeout: 20000 }, async (context) => {
	const host = await sample(context);
	const web = await renderer();
	const invitation = await host.invite();
	const preflight = (origin, path, method, headers) => host.nativeFetch(host.origin + path, { method: "OPTIONS", headers: { origin, "access-control-request-method": method, "access-control-request-headers": headers } });
	for (const origin of ["https://localhost", "http://localhost:4200", "capacitor://localhost.example", "null"]) {
		const options = await preflight(origin, "/api/pair/exchange", "POST", "content-type");
		assert.equal(options.status, 403);
		assert.equal(options.headers.get("access-control-allow-origin"), null);
		const denied = await host.nativeFetch(`${host.origin}/api/pair/exchange`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code: invitation.code, deviceName: "phone" }) });
		assert.equal(denied.status, 403);
		assert.equal(denied.headers.get("access-control-allow-origin"), null);
	}
	for (const origin of ["capacitor://localhost", "http://localhost"]) {
		for (const [path, method, headers] of [
			["/api/pair/exchange", "POST", "content-type"],
			["/api/events", "GET", "authorization"],
			["/api/sessions/session/stream", "GET", "authorization"],
			["/api/chat", "POST", "authorization,content-type"],
		]) {
			const options = await preflight(origin, path, method, headers);
			assert.equal(options.status, 204);
			assert.equal(options.headers.get("access-control-allow-origin"), origin);
			assert.match(options.headers.get("access-control-allow-headers"), /authorization/i);
		}
		assert.equal((await preflight(origin, "/api/state", "GET", "authorization,x-other")).status, 403);
		assert.equal((await preflight(origin, "/api/pair/exchange", "GET", "content-type")).status, 403);
		const fetchView = webViewFetch(host, origin);
		assert.equal((await fetchView(`${host.origin}/api/state`, {})).status, 401);
		assert.equal((await fetchView(`${host.origin}/api/state?token=bad`, {})).status, 403);
	}
	const service = web.createMobileService({ ...host, nativeFetch: webViewFetch(host, "capacitor://localhost") });
	await service.pair(invitation.uri, "phone");
	const denied = web.createMobileService({
		...host,
		nativeFetch: async (url, init) => {
			const headers = new Headers(init.headers);
			headers.set("origin", "http://localhost:4200");
			return host.nativeFetch(url, { ...init, headers });
		},
	});
	await denied.restore();
	const response = await denied.fetch("/api/state");
	assert.equal(response.status, 403);
	assert.equal(response.headers.get("access-control-allow-origin"), null);
	await service.revoke();
});

test("TLS → desktop pairing, WebView Bearer, Web API, chat retry and revocation", { timeout: 20000 }, async (context) => {
	const host = await sample(context);
	const web = await renderer();
	const invitation = await host.invite();
	const fetchView = webViewFetch(host, "http://localhost");
	const bodies = [];
	const service = web.createMobileService({
		...host,
		nativeFetch: async (url, init) => {
			assert.equal(init.redirect, "error");
			assert.equal(new URL(url).origin, host.origin);
			if (url.endsWith("/api/chat")) {
				bodies.push(init.body);
				if (bodies.length === 1) throw new TypeError("interrupted before response");
			}
			return fetchView(url, init);
		},
	});
	const release = web.bindMobileWeb(service);
	context.after(release);
	await assert.rejects(service.pair("pideck://pair?url=https%3A%2F%2Fother.invalid&code=12345678", "phone"));
	await service.pair(invitation.uri, "phone");
	assert.equal(host.stored.size, 1);
	const replay = web.createMobileService({ ...host, storage: { ...host.storage, get: async () => null } });
	await assert.rejects(replay.pair(invitation.code, "other"), /401/);
	assert.equal((await web.api.fetchState()).projects[0].id, "project");
	assert.equal((await web.api.fetchModels())[0].id, "model");
	assert.equal((await web.api.fetchAgents())[0].id, "profile");
	await web.api.respondToUi({ sessionId: "session", agentId: "agent", requestId: "ask", runtimeGeneration: 7, response: { confirmed: true } });
	assert.equal(host.approvals[0].runtimeGeneration, 7);
	for (const path of ["https://outside.invalid/api/state", "//outside.invalid/api/state", "/api/../other", "/api/state?token=bad"]) await assert.rejects(service.fetch(path));
	await assert.rejects(service.fetch("/api/redirect"));
	assert.equal(host.calls.at(-1).url, "/api/redirect");
	const result = await web.transport.sendMessages({ chatId: "session", trigger: "submit-message", messages: [{ id: "user-1", role: "user", parts: [{ type: "text", text: "hello" }] }] });
	const chunks = await Array.fromAsync(result);
	assert.equal(chunks.find((chunk) => chunk.type === "text-delta").delta, "你好");
	assert.equal(chunks.at(-1).type, "finish");
	assert.equal(bodies.length, 2);
	assert.equal(bodies[0], bodies[1]);
	assert.ok(host.calls.some(({ url, bearer }) => url === "/api/chat/status" && bearer));
	assert.ok(host.calls.some(({ url, bearer }) => url === "/api/sessions/session/messages/page" && bearer));
	assert.equal(host.prompts[0].requestId, "user-1");
	await (await service.fetch("/api/chat", { method: "POST", body: JSON.stringify({ id: "session", messageId: "explicit", messages: [{ id: "other", role: "user", content: "next" }] }) })).text();
	assert.equal(host.prompts[1].requestId, "explicit");
	const restored = web.createMobileService(host);
	assert.equal(await restored.restore(), true);
	await service.revoke();
	assert.equal(host.stored.size, 0);
	await assert.rejects(restored.fetch("/api/state"), /expired/);
	assert.ok(host.calls.filter(({ url }) => !url.includes("exchange")).every(({ bearer, url }) => bearer && !url.includes("token=")));
});

test("Capacitor selects a desktop at runtime, repeatedly restores it and handles remote revoke", { timeout: 20000 }, async (context) => {
	const first = await sample(context, "desktop.test");
	const second = await sample(context, "desktop.test");
	const web = await renderer();
	const pairing = loadTsCommonJs("mobile-capacitor/src/pairing.ts", {
		stubs: { "./native": { secureCredentials: first.storage }, "@renderer/mobile": web },
		globals: {
			fetch(url, init) {
				const target = [first, second].find((host) => host.origin === new URL(url).origin);
				assert.ok(target);
				return webViewFetch(target, "http://localhost")(url, init);
			},
		},
	});
	assert.equal(await pairing.loadSavedOrigin(), null);
	await assert.rejects(pairing.pairDesktop("http://localhost", "12345678", "phone"), /HTTPS/);
	for (const address of ["127.0.0.1", "127.1", "127.123.4.5", "localhost", "phone.localhost.", "[::1]", "[::ffff:127.0.0.1]", "0.0.0.0", "[::]"]) {
		const target = `https://${address}:9443`;
		await assert.rejects(pairing.pairDesktop(target, "12345678", "phone"), /non-loopback/);
		assert.throws(() => pairing.scannedInvitation(`pideck://pair?url=${encodeURIComponent(target)}&code=12345678`), /non-loopback/);
		await first.storage.set(pairing.savedOriginKey, target);
		assert.equal(await pairing.loadSavedOrigin(), null);
	}
	assert.equal(first.calls.length + second.calls.length, 0);
	assert.equal(pairing.desktopOrigin("192.168.1.2:9443"), "https://192.168.1.2:9443");
	const invite = (query) => `pideck://pair?${query}`;
	assert.equal(pairing.scannedInvitation(invite(`url=${encodeURIComponent("https://desktop.test")}&code=00345678`)).code, "00345678");
	for (const query of [`url=${encodeURIComponent("https://desktop.test")}`, `url=${encodeURIComponent("https://desktop.test")}&code=1234567`, `url=${encodeURIComponent("https://desktop.test")}&code=1234567a`]) {
		assert.throws(() => pairing.scannedInvitation(invite(query)), /Invalid mobile invitation/);
	}
	assert.throws(() => pairing.scannedInvitation("https://desktop.test/?code=12345678"), /Invalid mobile invitation/);
	for (const host of [first, second]) {
		const invitation = await host.invite();
		const origin = host === first ? pairing.scannedInvitation(invitation.uri).origin : ` ${host.origin.slice("https://".length)}/ `;
		await pairing.pairDesktop(origin, host === first ? invitation.uri : invitation.code, "phone");
		let expired = 0;
		for (let attempt = 0; attempt < 2; attempt++) {
			const saved = await pairing.loadSavedOrigin();
			assert.equal(saved, host.origin);
			const service = pairing.connectService(saved, () => expired++);
			assert.equal(await service.restore(), true);
			await service.resume();
			if (attempt === 1) {
				const remote = pairing.connectService(saved);
				assert.equal(await remote.restore(), true);
				await remote.revoke();
				remote.dispose();
				await assert.rejects(service.resume(), /expired/);
				assert.equal(expired, 1);
				await pairing.clearSavedOrigin();
			}
			service.dispose();
		}
		assert.equal(await pairing.loadSavedOrigin(), null);
		assert.ok(
			(await pairing.loadConnections()).some((row) => row.origin === host.origin),
			"remote revoke clears the active desktop but keeps the connection record",
		);
	}
});

test("discard delayed generations and roll back an exchange when keychain storage fails", { timeout: 20000 }, async (context) => {
	const host = await sample(context);
	const web = await renderer();
	const failed = web.createMobileService({
		...host,
		storage: {
			...host.storage,
			set: async () => {
				throw new Error("keychain locked");
			},
		},
	});
	await assert.rejects(failed.pair((await host.invite()).code, "test"), /keychain locked/);
	assert.equal((await host.devices()).length, 0);
	const pending = Promise.withResolvers();
	const delivered = Promise.withResolvers();
	const service = web.createMobileService({
		...host,
		nativeFetch: async (url, init) => {
			const response = await host.nativeFetch(url, init);
			if (url.endsWith("/api/state")) return new Response(await response.text(), response);
			if (url.endsWith("/api/models")) {
				const buffered = new Response(await response.text(), response);
				delivered.resolve();
				await pending.promise;
				return buffered;
			}
			return response;
		},
	});
	await service.pair((await host.invite()).code, "phone");
	const headersReceived = await service.fetch("/api/state");
	const stale = service.fetch("/api/models");
	await delivered.promise;
	assert.equal(await service.restore(), true);
	pending.resolve();
	await assert.rejects(stale, { name: "AbortError" });
	await assert.rejects(headersReceived.json(), { name: "AbortError" });
	const wrongHostStorage = { value: [...host.stored.values()][0] };
	const wrongHost = web.createMobileService({
		...host,
		origin: "https://other.invalid",
		storage: {
			get: async () => wrongHostStorage.value,
			set: async (_key, value) => (wrongHostStorage.value = value),
			remove: async () => (wrongHostStorage.value = null),
		},
	});
	assert.equal(await wrongHost.restore(), false);
	// A credential for another server is neither accepted nor deleted by this host.
	assert.equal(wrongHostStorage.value, [...host.stored.values()][0]);
	assert.equal(wrongHost.transport, "sse");
	await assert.rejects(wrongHost.fetch("/api/state"), /unavailable/);
	assert.equal(host.stored.size, 1);
	const observer = web.createMobileService(host);
	await observer.restore();
	await observer.revoke();
	await assert.rejects(service.fetch("/api/state"), /expired/);
	await service.pair((await host.invite()).code, "phone");
	await service.revoke();
});

test("Quick Tunnel uses only finite authenticated responses for state, session and chat", { timeout: 20000 }, async (context) => {
	const host = await sample(context, "phone.trycloudflare.com");
	const web = await renderer();
	const view = webViewFetch(host, "http://localhost");
	let streamId;
	const service = web.createMobileService({
		...host,
		nativeFetch: async (url, init) => {
			const reply = await view(url, init);
			assert.match(reply.headers.get("content-type"), /^application\/json/);
			const buffered = await reply.text();
			if (url.includes("/api/events?")) streamId = JSON.parse(buffered).stream;
			return new Response(buffered, reply);
		},
	});
	const release = web.bindMobileWeb(service);
	context.after(release);
	await service.pair((await host.invite()).uri, "Android 123456");
	const state = service.openStream("/api/events");
	let snapshot;
	state.addEventListener("state", (event) => {
		snapshot = JSON.parse(event.data);
	});
	await until(() => snapshot);
	assert.equal(snapshot.sessions[0].id, "session");
	assert.ok(streamId);
	const other = web.createMobileService({ ...host, storage: { ...host.storage, get: async () => null, set: async () => {} } });
	await other.pair((await host.invite()).code, "Android 654321");
	const stolen = await other.fetch("/api/mobile/poll", { method: "POST", body: JSON.stringify({ stream: streamId }) });
	assert.equal(stolen.status, 404);
	await other.revoke();
	const live = service.openStream("/api/sessions/session/stream");
	const frames = [];
	const opened = Promise.withResolvers();
	live.onopen = opened.resolve;
	live.onmessage = (event) => frames.push(event.data);
	await opened.promise;
	host.emit({ type: "message_start", message: { role: "assistant", id: "live" } });
	host.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "partial" } });
	await until(() => frames.some((frame) => frame.includes("partial")));
	host.emit({ type: "agent_settled" });
	await until(() => frames.includes("[DONE]"));
	const result = await web.transport.sendMessages({ chatId: "session", trigger: "submit-message", messages: [{ id: "cloud", role: "user", parts: [{ type: "text", text: "hello" }] }] });
	const chunks = await Array.fromAsync(result);
	assert.equal(chunks.find((chunk) => chunk.type === "text-delta").delta, "你好");
	assert.equal(chunks.at(-1).type, "finish");
	assert.equal(host.prompts.length, 1);
	assert.ok(host.calls.some(({ url }) => url === "/api/chat?transport=poll"));
	assert.ok(host.calls.filter(({ url }) => url === "/api/mobile/poll").every(({ bearer }) => bearer));
	await service.revoke();
	assert.equal(host.stored.size, 0);
});

test("desktop state and session SSE reconnect, replay and WebChat history catch-up", { timeout: 20000 }, async (context) => {
	const host = await sample(context);
	const web = await renderer();
	const service = web.createMobileService({ ...host, nativeFetch: webViewFetch(host, "capacitor://localhost") });
	await service.pair((await host.invite()).code, "phone");
	const release = web.bindMobileWeb(service);
	context.after(() => {
		web.unmount();
		release();
	});
	const states = [];
	const history = [];
	web.useWebStateEvents((state) => states.push(state));
	web.useExternalSessionStream({ sessionId: "session", enabled: true, runtimeBusy: true, onSettled: async (id) => history.push(web.chatMessagesToUiMessages((await web.api.fetchMessagePage(id)).messages)) });
	web.mount();
	const path = "/api/sessions/session/stream";
	await until(() => history.length === 1 && states.length === 1);
	assert.equal(states[0].sessions[0].id, "session");
	const merger = new web.ExternalReplyMerger();
	const stream = service.openStream(path);
	let opened = 0;
	stream.onopen = () => {
		opened++;
		merger.reset();
	};
	stream.onmessage = ({ data }) => merger.applyFrame(JSON.parse(data));
	await until(() => opened === 1);
	host.emit({ type: "message_start", message: { role: "assistant", id: "live" } });
	host.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "first" } });
	await until(() => merger.snapshot()?.message.parts[0]?.text === "first");
	const lost = Date.now();
	host.live.get(path).destroy();
	host.live.get("/api/events").destroy();
	await until(() => opened === 2 && states.length >= 2 && merger.snapshot()?.message.parts[0]?.text === "first");
	assert.ok(Date.now() - lost >= 450);
	stream.close();
	await service.resume();
	await until(() => history.length >= 2 && states.length >= 3);
	assert.equal(history.at(-1)[0].parts[0].text, "restored");
	assert.ok(host.calls.slice(1).every(({ bearer, origin, url }) => bearer && origin === "capacitor://localhost" && !url.includes("token=")));
	await service.revoke();
	const count = host.calls.length;
	await sleep(600);
	assert.equal(host.calls.length, count);
});
