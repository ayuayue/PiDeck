import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mobileLoopbackReady } from "./helpers/mobileLoopbackReady.mjs";

const { MobileHost } = loadTsCommonJs("src/main/web/MobileHost.ts");
const { inspectMobilePort } = loadTsCommonJs("src/main/web/remoteAccess/mobileServe.ts");
const dns = "desktop.example.ts.net";
const address = dns + ":18443";
const origin = "https://" + address;

test("private phone port accepts only the requested HTTPS target, never a pre-existing rule", () => {
	const target = "http://127.0.0.1:34567";
	const entry = { TCP: { 18443: { HTTPS: true } }, Web: { [address]: { Handlers: { "/": { Proxy: target } } } } };
	const config = { TCP: { 443: { HTTPS: true } }, Foreground: { session: entry } };
	assert.equal(inspectMobilePort("{}", dns), false);
	assert.equal(inspectMobilePort(JSON.stringify(config), dns, target), true);
	for (const value of [entry, config]) assert.throws(() => inspectMobilePort(JSON.stringify(value), dns), /occupied/);
	assert.throws(() => inspectMobilePort(JSON.stringify(config), dns, target + "8"), /occupied/);
	assert.throws(() => inspectMobilePort(JSON.stringify({ ...config, AllowFunnel: { [address]: true } }), dns, target), /occupied/);
});

test("one switch pairs without browser settings, closes the listener and retains devices across reconnects", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "phone-switch-"));
	let disconnect;
	let starts = 0;
	let stops = 0;
	let local;
	const host = new MobileHost({ persistToken: () => assert.fail("phone wrote web settings") }, join(dir, "phones.json"), async (port, onClose) => {
		starts++;
		disconnect = onClose;
		local = "http://127.0.0.1:" + port;
		assert.ok(port > 0);
		return {
			origin,
			stop: async () => {
				stops++;
			},
		};
	});
	context.after(async () => {
		await host.dispose();
		await rm(dir, { recursive: true, force: true });
	});
	const run = (action) => host.manage({ action });
	assert.equal((await run("status")).state, "disabled");
	const [first, second] = await Promise.all([run("enable"), run("enable")]);
	assert.equal(starts, 1);
	assert.equal(first.invite.baseURL, origin);
	assert.equal(first.invite.uri, second.invite.uri);
	await mobileLoopbackReady(context, host.listener.server);
	const response = await fetch(local + "/api/pair/exchange", { method: "POST", body: JSON.stringify({ code: first.invite.code, deviceName: "phone" }) });
	assert.equal(response.status, 200);
	const { deviceId } = await response.json();
	assert.equal((await run("status")).invite, undefined);
	assert.equal((await run("disable")).state, "disabled");
	assert.equal(host.listener.server, null);
	assert.equal(stops, 1);
	const resumed = await run("enable");
	assert.equal(resumed.devices[0].deviceId, deviceId);
	assert.equal(resumed.invite, undefined);
	disconnect();
	assert.equal((await run("status")).issue, "offline");
	assert.equal(host.listener.server, null);
	assert.equal((await run("enable")).state, "ready");
	await host.dispose();
	assert.equal(stops, 3);
	assert.equal((await run("enable")).state, "disabled");
});

test("startup error and early Serve exit clear the listener and do not poison later requests", async () => {
	const host = new MobileHost({}, join(tmpdir(), "unused-phone-" + process.pid), async (_port, disconnected) => {
		disconnected();
		throw new Error("start failed");
	});
	assert.equal((await host.manage({ action: "enable" })).issue, "serve");
	assert.equal((await host.manage({ action: "status" })).issue, "serve");
	assert.equal(host.listener.server, null);
	await host.dispose();
});
