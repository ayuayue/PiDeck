import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { createMobileService } = loadTsCommonJs("src/renderer/src/mobile/mobileService.ts", {
	globals: {
		fetch: globalThis.fetch,
		Request,
		Response,
		Headers,
		ReadableStream,
		TransformStream,
		WritableStream,
		MessageEvent,
		Event,
		EventTarget,
		DOMException,
		performance,
	},
});

const TOKEN = `pdm_${"A".repeat(43)}`;
const DESK = "https://desk.example";
const TUNNEL = "https://unit-test.trycloudflare.com";
const keyFor = (origin) => `pideck.mobile.v1.${encodeURIComponent(origin)}`;

function memoryStorage() {
	const data = new Map();
	return {
		data,
		async get(key) {
			return data.get(key) ?? null;
		},
		async set(key, value) {
			data.set(key, value);
		},
		async remove(key) {
			data.delete(key);
		},
	};
}

function stored(origin, extra = {}) {
	return JSON.stringify({ serverOrigin: origin, deviceId: "device-1", deviceToken: TOKEN, expiresAt: null, ...extra });
}

function json(body, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function exchange(extra = {}) {
	return json({ deviceId: "device-1", token: TOKEN, expiresAt: null, ...extra });
}

function unreachable() {
	return async () => {
		throw new Error("This test must not reach the network");
	};
}

async function until(condition, label = "condition") {
	const deadline = Date.now() + 5000;
	while (!condition()) {
		if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}`);
		await sleep(10);
	}
}

/** DOMException is not an Error subclass in browsers; classify abort/timeout reasons by name. */
function errorName(reason) {
	return typeof reason?.name === "string" ? reason.name : undefined;
}

/** Load the Capacitor lifecycle bridge with the native plugins stubbed out. */
function loadLifecycleBridge() {
	const appHandlers = new Map();
	const bridgeWindow = new EventTarget();
	const bridgeDocument = new EventTarget();
	const imports = loadTsCommonJs("mobile-capacitor/src/native.ts", {
		globals: { window: bridgeWindow, document: bridgeDocument, Event, DOMException },
		stubs: {
			"@capacitor/app": {
				App: {
					async addListener(name, handler) {
						appHandlers.set(name, handler);
						return { remove: async () => appHandlers.delete(name) };
					},
					async minimizeApp() {},
				},
			},
			"@capacitor/core": { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } },
			"@capacitor-mlkit/barcode-scanning": { BarcodeFormat: { QrCode: "qr" }, BarcodeScanner: {}, LensFacing: { Back: "back" } },
			"@aparajita/capacitor-secure-storage": { KeychainAccess: { whenUnlockedThisDeviceOnly: 1 }, SecureStorage: {} },
		},
	});
	return { installNativeLifecycleBridge: imports.installNativeLifecycleBridge, appHandlers, bridgeWindow, bridgeDocument };
}

/** A stream that only ends when its request aborts, like a live SSE connection. */
function liveStream(init) {
	const body = new ReadableStream({
		start(controller) {
			init?.signal?.addEventListener("abort", () => {
				try {
					controller.error(new Error("aborted"));
				} catch {
					// Already closed by the test.
				}
			});
		},
	});
	return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

test("restore drops corrupt and expired credentials instead of wedging startup", async () => {
	const storage = memoryStorage();
	const service = createMobileService({ origin: DESK, storage, nativeFetch: unreachable() });
	await storage.set(keyFor(DESK), "{not json");
	assert.equal(await service.restore(), false);
	assert.equal(storage.data.has(keyFor(DESK)), false);
	await storage.set(keyFor(DESK), stored(DESK, { expiresAt: 1 }));
	assert.equal(await service.restore(), false);
	assert.equal(storage.data.has(keyFor(DESK)), false);
	assert.equal(await service.restore(), false);
	service.dispose();
});

test("restore refuses a credential issued to another server without deleting it", async () => {
	const shared = { value: stored(DESK, { transport: "poll" }) };
	const storage = {
		async get() {
			return shared.value;
		},
		async set(_key, value) {
			shared.value = value;
		},
		async remove() {
			shared.value = null;
		},
	};
	const service = createMobileService({ origin: "https://other.example", storage, nativeFetch: unreachable() });
	assert.equal(await service.restore(), false);
	// The foreign entry is neither accepted nor deleted by this server's client.
	assert.equal(shared.value, stored(DESK, { transport: "poll" }));
	assert.equal(service.transport, "sse");
	await assert.rejects(service.fetch("/api/state"), /unavailable/);
	// A failed exchange on this host must not delete the other server's entry either.
	const failing = createMobileService({
		origin: "https://other.example",
		storage,
		nativeFetch: async () => {
			throw new Error("offline");
		},
	});
	await assert.rejects(failing.pair("12345678", "phone"), /offline/);
	assert.equal(shared.value, stored(DESK, { transport: "poll" }));
	failing.dispose();
	service.dispose();
});

test("pairing replaces an unusable stored entry but still requires revoking a usable one", async () => {
	const storage = memoryStorage();
	let exchanges = 0;
	const nativeFetch = async (url) => {
		assert.equal(String(url), `${DESK}/api/pair/exchange`);
		exchanges += 1;
		return exchange();
	};
	await storage.set(keyFor(DESK), stored(DESK, { deviceToken: "pdm_short" }));
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	await service.pair("12345678", "phone");
	assert.equal(exchanges, 1);
	assert.equal(JSON.parse(storage.data.get(keyFor(DESK))).deviceToken, TOKEN);
	await assert.rejects(service.pair("12345678", "phone"), /Revoke the previous device first/);
	assert.equal(exchanges, 1);
	service.dispose();
});

test("a Cloudflare fixed hostname negotiates, persists and uses long polling", async () => {
	const storage = memoryStorage();
	const origin = "https://phone.example.com";
	const streamId = randomUUID();
	const seen = [];
	let inFlight = 0;
	let peak = 0;
	const frames = ['event: state\ndata: {"ok":true}\n\n', ""];
	const nativeFetch = async (url, init = {}) => {
		const target = String(url);
		seen.push({ method: init.method ?? "GET", url: target.replace(origin, ""), authorization: new Headers(init.headers).get("authorization") });
		if (target === `${origin}/api/pair/exchange`) return exchange({ transport: "poll" });
		if (target === `${origin}/api/events?transport=poll`) return json({ stream: streamId });
		if (target === `${origin}/api/mobile/poll`) {
			inFlight += 1;
			peak = Math.max(peak, inFlight);
			await sleep(5);
			inFlight -= 1;
			const wire = frames.shift() ?? "";
			return json({ wire, done: frames.length === 0 });
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin, storage, nativeFetch });
	assert.equal(service.transport, "sse");
	await service.pair("12345678", "phone");
	assert.equal(service.transport, "poll");
	assert.equal(JSON.parse(storage.data.get(keyFor(origin))).transport, "poll");
	const received = [];
	const stream = service.openStream("/api/events");
	stream.addEventListener("state", (event) => received.push(event.data));
	await until(() => received.length === 1, "polled state frame");
	assert.deepEqual(received, ['{"ok":true}']);
	const open = seen.find((entry) => entry.url === "/api/events?transport=poll");
	assert.equal(open?.authorization, `Bearer ${TOKEN}`);
	assert.ok(seen.some((entry) => entry.method === "POST" && entry.url === "/api/mobile/poll"));
	assert.equal(peak, 1);
	service.dispose();
	await sleep(30);
	const settled = seen.length;
	await sleep(120);
	assert.equal(seen.length, settled, "disposed service must stop polling");
});

test("a restored credential keeps polling after a reload without re-pairing", async () => {
	const storage = memoryStorage();
	const origin = "https://phone.example.com";
	await storage.set(keyFor(origin), stored(origin, { transport: "poll" }));
	const streamId = randomUUID();
	const seen = [];
	let polls = 0;
	const nativeFetch = async (url) => {
		const target = String(url);
		seen.push(target.replace(origin, ""));
		if (target === `${origin}/api/events?transport=poll`) return json({ stream: streamId });
		// One frame proves the restored stream works; heartbeats keep the long poll open afterwards.
		if (target === `${origin}/api/mobile/poll`) return json({ wire: polls++ === 0 ? 'event: state\ndata: {"ok":true}\n\n' : "", done: false });
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin, storage, nativeFetch });
	assert.equal(await service.restore(), true);
	assert.equal(service.transport, "poll");
	const received = [];
	service.openStream("/api/events").addEventListener("state", (event) => received.push(event.data));
	await until(() => received.length === 1, "restored polled frame");
	assert.equal(received[0], '{"ok":true}');
	await until(() => polls >= 3, "continued polling");
	assert.ok(seen.includes("/api/events?transport=poll"));
	assert.equal(seen.includes("/api/pair/exchange"), false);
	service.dispose();
});

test("transport defaults keep private channels on SSE and Quick Tunnels on polling", () => {
	const storage = memoryStorage();
	assert.equal(createMobileService({ origin: DESK, storage, nativeFetch: unreachable() }).transport, "sse");
	assert.equal(createMobileService({ origin: TUNNEL, storage, nativeFetch: unreachable() }).transport, "poll");
	assert.equal(createMobileService({ origin: DESK, storage, nativeFetch: unreachable(), transport: "poll" }).transport, "poll");
	assert.equal(createMobileService({ origin: TUNNEL, storage, nativeFetch: unreachable(), transport: "sse" }).transport, "sse");
});

test("an expired device token clears local state even when the stored entry is corrupt", async () => {
	const storage = memoryStorage();
	let unauthorized = 0;
	const nativeFetch = async (url) => {
		if (String(url) === `${DESK}/api/pair/exchange`) return exchange();
		return new Response("", { status: 401 });
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch, onUnauthorized: () => (unauthorized += 1) });
	await service.pair("12345678", "phone");
	await storage.set(keyFor(DESK), "{corrupt");
	await assert.rejects(service.fetch("/api/state"), /Mobile authentication expired/);
	assert.equal(unauthorized, 1);
	assert.equal(storage.data.has(keyFor(DESK)), false);
	await assert.rejects(service.fetch("/api/state"), /Mobile connection unavailable/);
	service.dispose();
});

test("revoking a paired device removes a corrupt stored entry instead of failing", async () => {
	const storage = memoryStorage();
	const nativeFetch = async (url) => {
		const target = String(url);
		if (target === `${DESK}/api/pair/exchange`) return exchange();
		if (target === `${DESK}/api/pair/revoke`) return json({ ok: true });
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	await service.pair("12345678", "phone");
	await storage.set(keyFor(DESK), "garbage");
	await service.revoke();
	assert.equal(storage.data.has(keyFor(DESK)), false);
	service.dispose();
});

test("pairing completes once the credential is durable, even if the caller unmounted mid-write", async () => {
	const storage = memoryStorage();
	let service;
	const setToken = storage.set;
	storage.set = async (key, value) => {
		service.dispose();
		await setToken(key, value);
	};
	const nativeFetch = async () => exchange();
	service = createMobileService({ origin: DESK, storage, nativeFetch });
	await service.pair("12345678", "phone");
	assert.equal(JSON.parse(storage.data.get(keyFor(DESK))).deviceToken, TOKEN);
	const next = createMobileService({ origin: DESK, storage, nativeFetch: unreachable() });
	assert.equal(await next.restore(), true);
	next.dispose();
});

test("repeated foreground resumes share one state refresh and one stream restart", async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	let stateCalls = 0;
	let streamCalls = 0;
	let release;
	const gate = new Promise((resolve) => (release = resolve));
	const nativeFetch = async (url, init = {}) => {
		const target = String(url);
		if (target === `${DESK}/api/state`) {
			stateCalls += 1;
			await gate;
			return json({ ok: true });
		}
		if (target === `${DESK}/api/events`) {
			streamCalls += 1;
			return liveStream(init);
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	assert.equal(await service.restore(), true);
	service.openStream("/api/events");
	await until(() => streamCalls === 1, "initial stream");
	const first = service.resume();
	const second = service.resume();
	await until(() => stateCalls === 1, "state refresh");
	release();
	await Promise.all([first, second]);
	assert.equal(stateCalls, 1);
	assert.equal(streamCalls, 2);
	service.dispose();
});

test("a network switch supersedes a hung recovery without dropping authorization", { timeout: 20000 }, async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	const bridge = loadLifecycleBridge();
	const gate = Promise.withResolvers();
	let stateCalls = 0;
	let streamOpens = 0;
	let unauthorized = 0;
	let staleReleased = false;
	const nativeFetch = async (url, init = {}) => {
		const target = String(url);
		if (target === `${DESK}/api/events`) {
			streamOpens += 1;
			return liveStream(init);
		}
		if (target === `${DESK}/api/state`) {
			stateCalls += 1;
			if (stateCalls === 1) {
				// The dead socket ignores the abort and answers long after the app moved on.
				await gate.promise;
				staleReleased = true;
				return new Response("", { status: 401 });
			}
			return json({ ok: true });
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch, onUnauthorized: () => (unauthorized += 1) });
	assert.equal(await service.restore(), true);
	service.openStream("/api/events");
	await until(() => streamOpens === 1, "initial stream");
	let errors = 0;
	const remove = await bridge.installNativeLifecycleBridge(service, () => (errors += 1));
	let refreshes = 0;
	bridge.bridgeDocument.addEventListener("visibilitychange", () => (refreshes += 1));

	bridge.bridgeWindow.dispatchEvent(new Event("online"));
	await until(() => stateCalls === 1, "first recovery refresh");
	assert.equal(streamOpens, 2);

	// The network comes back while the first attempt is still stuck on the dead socket.
	bridge.bridgeWindow.dispatchEvent(new Event("online"));
	await until(() => stateCalls === 2, "replacement refresh");
	await until(() => refreshes === 1, "replacement refresh completed");
	assert.equal(staleReleased, false, "the replacement must not wait for the stale socket");
	assert.equal(streamOpens, 3, "the replacement restarts the subscription exactly once");

	gate.resolve();
	await sleep(50);
	assert.equal(staleReleased, true);
	// The late 401 came from an attempt the app already abandoned: authorization survives.
	assert.equal(unauthorized, 0);
	assert.equal(storage.data.has(keyFor(DESK)), true);
	assert.equal(errors, 0);
	assert.equal((await service.fetch("/api/state")).ok, true);
	remove();
	service.dispose();
});

test("a recovery refresh on a dead socket gives up after about five seconds", { timeout: 20000 }, async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	let stateCalls = 0;
	const nativeFetch = async (url, init = {}) => {
		assert.equal(String(url), `${DESK}/api/state`);
		stateCalls += 1;
		// A real fetch rejects with the abort reason; this socket never answers on its own.
		return new Promise((_, reject) => {
			init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
			if (init.signal.aborted) reject(init.signal.reason);
		});
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	assert.equal(await service.restore(), true);
	const started = Date.now();
	const reason = await service.resume().then(
		() => assert.fail("resume must not succeed"),
		(error) => error,
	);
	const elapsed = Date.now() - started;
	assert.equal(stateCalls, 1);
	assert.equal(errorName(reason), "TimeoutError");
	assert.ok(elapsed >= 4500 && elapsed < 12000, `recovery answered after ${elapsed}ms`);
	service.dispose();
});

test("a retried recovery keeps the subscription that already reconnected", { timeout: 20000 }, async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	const bridge = loadLifecycleBridge();
	let stateCalls = 0;
	let streamOpens = 0;
	const nativeFetch = async (url, init = {}) => {
		const target = String(url);
		if (target === `${DESK}/api/events`) {
			streamOpens += 1;
			return liveStream(init);
		}
		if (target === `${DESK}/api/state`) {
			stateCalls += 1;
			return stateCalls === 1 ? new Response("unavailable", { status: 503 }) : json({ ok: true });
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	assert.equal(await service.restore(), true);
	service.openStream("/api/events");
	await until(() => streamOpens === 1, "initial stream");
	let refreshes = 0;
	const remove = await bridge.installNativeLifecycleBridge(service, () => assert.fail("a 503 recovery must not surface"));
	bridge.bridgeDocument.addEventListener("visibilitychange", () => (refreshes += 1));

	bridge.bridgeWindow.dispatchEvent(new Event("online"));
	await until(() => streamOpens === 2, "burst stream restart");
	await until(() => stateCalls === 2, "backoff retry");
	await until(() => refreshes === 1, "retried refresh completed");
	assert.equal(streamOpens, 2, "the retry must not interrupt the recovered subscription");

	// A new network transition is a new burst and restarts the subscription again.
	bridge.bridgeWindow.dispatchEvent(new Event("online"));
	await until(() => streamOpens === 3, "new burst stream restart");
	await until(() => stateCalls === 3, "new burst refresh");
	await until(() => refreshes === 2, "new burst refresh completed");
	remove();
	service.dispose();
});

test("a refused recovery surfaces once instead of retrying", { timeout: 20000 }, async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	const bridge = loadLifecycleBridge();
	let stateCalls = 0;
	const nativeFetch = async (url, init = {}) => {
		const target = String(url);
		if (target === `${DESK}/api/events`) return liveStream(init);
		if (target === `${DESK}/api/state`) {
			stateCalls += 1;
			return new Response("forbidden", { status: 403 });
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	assert.equal(await service.restore(), true);
	service.openStream("/api/events");
	const failures = [];
	const remove = await bridge.installNativeLifecycleBridge(service, (error) => failures.push(error));
	bridge.bridgeWindow.dispatchEvent(new Event("online"));
	await until(() => failures.length === 1, "reported recovery failure");
	await sleep(900);
	assert.equal(stateCalls, 1, "a 403 recovery is not retried");
	assert.match(failures[0].message, /Mobile resume 403/);
	remove();
	service.dispose();
});

test("revoking a device aborts an in-flight recovery instead of waiting for it", { timeout: 20000 }, async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	let stateCalls = 0;
	let revokes = 0;
	let unauthorized = 0;
	const nativeFetch = async (url, init = {}) => {
		const target = String(url);
		if (target === `${DESK}/api/events`) return liveStream(init);
		if (target === `${DESK}/api/pair/revoke`) {
			revokes += 1;
			return json({ ok: true });
		}
		if (target === `${DESK}/api/state`) {
			stateCalls += 1;
			return new Promise((_, reject) => {
				init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
				if (init.signal.aborted) reject(init.signal.reason);
			});
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch, onUnauthorized: () => (unauthorized += 1) });
	assert.equal(await service.restore(), true);
	service.openStream("/api/events");
	const pending = service.resume();
	await until(() => stateCalls === 1, "hung recovery refresh");
	await service.revoke();
	assert.equal(revokes, 1);
	await assert.rejects(pending, (reason) => errorName(reason) === "AbortError");
	assert.equal(unauthorized, 0);
	assert.equal(storage.data.has(keyFor(DESK)), false);
	service.dispose();
});

test("a refused stream path stops retrying while a transient failure reconnects", async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK));
	let refused = 0;
	const refusedFetch = async () => {
		refused += 1;
		return new Response("gone", { status: 404 });
	};
	const refusedService = createMobileService({ origin: DESK, storage, nativeFetch: refusedFetch });
	assert.equal(await refusedService.restore(), true);
	refusedService.openStream("/api/sessions/session-1/stream");
	await until(() => refused === 1, "first refused stream");
	await sleep(1200);
	assert.equal(refused, 1, "a 404 stream must not retry");
	refusedService.dispose();

	let transient = 0;
	const transientFetch = async () => {
		transient += 1;
		return new Response("unavailable", { status: 503 });
	};
	const transientService = createMobileService({ origin: DESK, storage, nativeFetch: transientFetch });
	assert.equal(await transientService.restore(), true);
	transientService.openStream("/api/sessions/session-1/stream");
	await until(() => transient === 1, "first transient stream");
	await until(() => transient >= 2, "stream reconnect");
	transientService.dispose();
});

test("a broken poll reconnects with the same stream contract", async () => {
	const storage = memoryStorage();
	await storage.set(keyFor(DESK), stored(DESK, { transport: "poll" }));
	const streamId = randomUUID();
	let opens = 0;
	let polls = 0;
	const nativeFetch = async (url) => {
		const target = String(url);
		if (target === `${DESK}/api/events?transport=poll`) {
			opens += 1;
			return json({ stream: streamId });
		}
		if (target === `${DESK}/api/mobile/poll`) {
			polls += 1;
			if (polls === 1) return new Response("bad gateway", { status: 502 });
			return json({ wire: 'event: state\ndata: {"ok":true}\n\n', done: false });
		}
		throw new Error(`Unexpected request ${target}`);
	};
	const service = createMobileService({ origin: DESK, storage, nativeFetch });
	assert.equal(await service.restore(), true);
	const received = [];
	service.openStream("/api/events").addEventListener("state", (event) => received.push(event.data));
	await until(() => received.length >= 1, "frame after reconnect");
	assert.equal(received[0], '{"ok":true}');
	assert.ok(opens >= 2, "the poll consumer reconnects after a failed poll");
	service.dispose();
	await sleep(30);
});

test("a failed origin write after pairing revokes, or forgets locally, instead of orphaning the device", async () => {
	const calls = [];
	const fakeService = {
		async pair() {
			calls.push("pair");
		},
		async revoke() {
			calls.push("revoke");
			throw new Error("desktop offline");
		},
		async forget() {
			calls.push("forget");
		},
		dispose() {
			calls.push("dispose");
		},
	};
	const pairing = loadTsCommonJs("mobile-capacitor/src/pairing.ts", {
		stubs: {
			"@renderer/mobile": { createMobileService: () => fakeService },
			"./native": {
				secureCredentials: {
					get: async () => null,
					set: async () => {
						throw new Error("keychain write failed");
					},
					remove: async () => undefined,
				},
			},
		},
	});
	await assert.rejects(pairing.pairDesktop("https://desk.example", "12345678", "phone"), /keychain write failed/);
	assert.deepEqual(calls, ["pair", "revoke", "forget", "dispose"]);
});

test("a successful origin write keeps the paired device and disposes the throwaway service", async () => {
	const calls = [];
	const writes = [];
	const fakeService = {
		async pair() {
			calls.push("pair");
		},
		async revoke() {
			calls.push("revoke");
		},
		async forget() {
			calls.push("forget");
		},
		dispose() {
			calls.push("dispose");
		},
	};
	const pairing = loadTsCommonJs("mobile-capacitor/src/pairing.ts", {
		stubs: {
			"@renderer/mobile": { createMobileService: () => fakeService },
			"./native": {
				secureCredentials: {
					get: async () => null,
					set: async (key, value) => writes.push([key, value]),
					remove: async () => undefined,
				},
			},
		},
	});
	await pairing.pairDesktop("desk.example", "12345678", "phone");
	assert.deepEqual(calls, ["pair", "dispose"]);
	assert.equal(writes[0][0], pairing.connectionsKey);
	assert.match(writes[0][1], /"origin":"https:\/\/desk\.example"/);
	assert.deepEqual(writes[1], [pairing.savedOriginKey, "https://desk.example"]);
});
