import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isLanDirectBase, isPrivateLanIpv4, joinLanApi, privateLanBases } = loadTsCommonJs("src/shared/lanDirect.ts");
const { MobilePairing } = loadTsCommonJs("src/main/web/MobilePairing.ts");
const { createMobileService } = loadTsCommonJs("src/renderer/src/mobile/mobileService.ts", {
	globals: { fetch: globalThis.fetch, Request, Response, Headers, ReadableStream, TransformStream, WritableStream, MessageEvent, Event, EventTarget, DOMException, performance },
});

const TOKEN = `pdm_${"A".repeat(43)}`;
const TICKET = `pdt_${"b".repeat(43)}`;
const ORIGIN = "https://desk.example";
const BASE = "http://192.168.1.20:9";

test("private LAN bases reject public, loopback and link-local addresses", () => {
	assert.equal(isPrivateLanIpv4("192.168.1.20"), true);
	assert.equal(isPrivateLanIpv4("10.1.2.3"), true);
	assert.equal(isPrivateLanIpv4("172.16.0.1"), true);
	assert.equal(isPrivateLanIpv4("172.32.0.1"), false);
	assert.equal(isPrivateLanIpv4("127.0.0.1"), false);
	assert.equal(isPrivateLanIpv4("169.254.1.1"), false);
	assert.equal(isPrivateLanIpv4("8.8.8.8"), false);
	assert.equal(isPrivateLanIpv4("192.168.001.1"), false);
	assert.equal(JSON.stringify(privateLanBases(["192.168.1.20", "8.8.8.8", "127.0.0.1", "192.168.1.20"], 9)), JSON.stringify([BASE]));
	assert.equal(isLanDirectBase(BASE), true);
	assert.equal(isLanDirectBase("https://192.168.1.20:9"), false);
	assert.equal(isLanDirectBase("http://192.168.1.20:9/h/extra"), false);
	assert.equal(joinLanApi(BASE, "/api/mobile/ping").href, `${BASE}/api/mobile/ping`);
	assert.throws(() => joinLanApi(BASE, "/api/../state"));
});

test("LAN ticket is accepted only from a private address and never replaces the device token", async () => {
	const pairing = new MobilePairing(
		"memory",
		async () => ORIGIN,
		async () => true,
	);
	const service = { host: "0.0.0.0", port: 9, requiresAuth: true };
	const status = await pairing.manage({ action: "invite" }, service);
	const response = { destroyed: false, once() {}, off() {}, destroy() {} };
	const issued = await pairing.exchange({ socket: { remoteAddress: "127.0.0.1" }, headers: { origin: "http://localhost" } }, service, { code: status.invite.code, deviceName: "phone" }, response);
	assert.equal(typeof issued.deviceId, "string");
	assert.equal(await pairing.authorize({ socket: { remoteAddress: "192.168.1.20" }, headers: { authorization: `Bearer ${issued.token}` } }, response, service), undefined);
	const minted = pairing.direct(issued.deviceId, 9, ["192.168.1.20", "8.8.8.8", "127.0.0.1"]);
	assert.equal(JSON.stringify(minted.bases), JSON.stringify([BASE]));
	assert.match(minted.ticket, /^pdt_[A-Za-z0-9_-]{43}$/);
	const lane = { url: "/api/state", socket: { remoteAddress: "::ffff:192.168.1.20" }, headers: { authorization: `Bearer ${minted.ticket}` } };
	assert.equal(pairing.authorizeLane(lane, response), issued.deviceId);
	assert.equal(pairing.authorizeLane({ ...lane, socket: { remoteAddress: "8.8.8.8" } }, response), undefined);
	assert.equal(pairing.authorizeLane({ ...lane, url: "/api/pair/revoke" }, response), undefined);
	const next = pairing.direct(issued.deviceId, 9, ["192.168.1.20"]);
	assert.equal(pairing.authorizeLane(lane, response), undefined);
	assert.equal(pairing.authorizeLane({ ...lane, headers: { authorization: `Bearer ${next.ticket}` } }, response), issued.deviceId);
	await pairing.manage({ action: "revoke", deviceId: issued.deviceId }, service);
	assert.equal(pairing.authorizeLane({ ...lane, headers: { authorization: `Bearer ${next.ticket}` } }, response), undefined);
});

function pairedService({ calls, nativeFetch, lanFetch, onConnectionRoute }) {
	const storage = new Map([[`pideck.mobile.v1.${encodeURIComponent(ORIGIN)}`, JSON.stringify({ serverOrigin: ORIGIN, deviceId: "phone", deviceToken: TOKEN, expiresAt: null })]]);
	return createMobileService({
		origin: ORIGIN,
		storage: { get: async (name) => storage.get(name) ?? null, set: async (name, value) => storage.set(name, value), remove: async (name) => storage.delete(name) },
		nativeFetch,
		lanFetch,
		onConnectionRoute,
	});
}

function directFetch(calls) {
	return async (input, init) => {
		calls.push({ input: String(input), authorization: new Headers(init?.headers).get("authorization") });
		if (String(input).endsWith("/api/mobile/direct")) {
			return new Response(JSON.stringify({ bases: [BASE], ticket: TICKET, expiresAt: Date.now() + 600_000 }), { status: 200, headers: { "content-type": "application/json" } });
		}
		return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
	};
}

test("restoring waits for LAN discovery before the first state request", async () => {
	const calls = [];
	const routes = [];
	let releasePing;
	const pingGate = new Promise((resolve) => {
		releasePing = resolve;
	});
	const nativeFetch = directFetch(calls);
	const lanFetch = async (input, init) => {
		calls.push({ input: String(input), authorization: new Headers(init?.headers).get("authorization") });
		if (String(input).endsWith("/api/mobile/ping")) {
			await pingGate;
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}
		return new Response("{}", { status: 200 });
	};
	const service = pairedService({ calls, nativeFetch, lanFetch, onConnectionRoute: (route) => routes.push(route) });
	const restoring = service.restore();
	await sleep(5);
	assert.equal(
		calls.some((call) => call.input.endsWith("/api/mobile/ping")),
		true,
	);
	assert.equal(
		calls.some((call) => call.input === `${ORIGIN}/api/state`),
		false,
	);
	releasePing();
	assert.equal(await restoring, true);
	await service.fetch("/api/state");
	assert.equal(
		calls.some((call) => call.input === `${BASE}/api/state`),
		true,
	);
	assert.deepEqual(routes, ["lan"]);
});

test("a failed LAN read falls back to the paired origin and a failed write is not replayed", async () => {
	const reads = [];
	let failState = true;
	const readLane = async (input, init) => {
		reads.push({ lane: String(input), authorization: new Headers(init?.headers).get("authorization") });
		if (String(input).endsWith("/api/mobile/ping")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
		if (failState && String(input).endsWith("/api/state")) throw new Error("lan down");
		return new Response("{}", { status: 200 });
	};
	const reader = pairedService({ calls: reads, nativeFetch: directFetch(reads), lanFetch: readLane });
	assert.equal(await reader.restore(), true);
	let fellBack = false;
	for (let attempt = 0; attempt < 20 && !fellBack; attempt += 1) {
		await reader.fetch("/api/state");
		fellBack = reads.some((call) => call.lane?.endsWith("/api/state") && call.authorization === `Bearer ${TICKET}`) && reads.some((call) => call.input === `${ORIGIN}/api/state` && call.authorization === `Bearer ${TOKEN}`);
		await sleep(5);
	}
	assert.equal(fellBack, true);

	const writes = [];
	const writeLane = async (input, init) => {
		writes.push({ lane: String(input), authorization: new Headers(init?.headers).get("authorization") });
		if (String(input).endsWith("/api/mobile/ping")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
		if (String(input).endsWith("/api/state") && init?.method === "POST") throw new Error("lan down");
		return new Response("{}", { status: 200 });
	};
	const writer = pairedService({ calls: writes, nativeFetch: directFetch(writes), lanFetch: writeLane });
	assert.equal(await writer.restore(), true);
	let ready = false;
	for (let attempt = 0; attempt < 20 && !ready; attempt += 1) {
		await writer.fetch("/api/state");
		ready = writes.some((call) => call.lane?.endsWith("/api/state") && call.authorization === `Bearer ${TICKET}`);
		await sleep(5);
	}
	assert.equal(ready, true);
	const before = writes.length;
	await assert.rejects(writer.fetch("/api/state", { method: "POST", body: '{"ok":true}' }));
	assert.equal(
		writes.slice(before).some((call) => call.input),
		false,
	);
	assert.equal(
		writes.slice(before).some((call) => call.lane?.endsWith("/api/state") && call.authorization === `Bearer ${TICKET}`),
		true,
	);
});
