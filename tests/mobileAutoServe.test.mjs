import assert from "node:assert/strict";
import * as nodeChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mobileLoopbackReady } from "./helpers/mobileLoopbackReady.mjs";

const mobileServe = loadTsCommonJs("src/main/web/remoteAccess/mobileServe.ts");
const { MobileHost } = loadTsCommonJs("src/main/web/MobileHost.ts", { stubs: { "./remoteAccess/mobileServe": mobileServe } });
const { inspectMobilePort, MobileServeError } = mobileServe;
const dns = "desktop.example.ts.net";
const address = dns + ":18443";
const origin = "https://" + address;

test("Quick Tunnel reports provisioning 429, only retries with the saved local proxy on request and never persists it", async () => {
	const calls = [];
	const saved = "http://127.0.0.1:9876";
	let local = saved;
	let rules = "DIRECT";
	const { mobileCloudflare } = loadTsCommonJs("src/main/web/remoteAccess/mobileServe.ts", {
		stubs: {
			"node:fs": { existsSync: () => true },
			"node:child_process": {
				execFile() {
					assert.fail("unexpected execFile");
				},
				spawn(_binary, args, options) {
					calls.push({ args, env: options.env });
					const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null });
					queueMicrotask(() => {
						child.stderr.emit("data", "quick tunnel provisioning failed with sta");
						child.stderr.emit("data", "tus 429: [10000] Tunnelstore request failed");
						child.exitCode = 1;
						child.emit("exit", 1, null);
						child.emit("close", 1, null);
					});
					return child;
				},
			},
		},
	});
	const open = mobileCloudflare(
		{ info() {}, warn() {} },
		async () => rules,
		() => local,
	);
	const check = (retry, issue) =>
		assert.rejects(
			open(35678, () => {}, retry),
			(error) => error.issue === issue,
		);
	const before = process.env.HTTPS_PROXY;
	await check(false, "cloudLimitedLocal");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].env?.HTTPS_PROXY ?? before, before);
	await check(true, "cloudLimited");
	assert.equal(calls[1].env.HTTPS_PROXY, saved);
	assert.equal(calls[1].env.HTTP_PROXY, saved);
	assert.ok(!calls[1].args.includes(saved));
	assert.equal(process.env.HTTPS_PROXY, before);
	local = "http://remote.example:7890";
	await check(true, "cloudLimited");
	assert.equal(calls.length, 2);
	await check(false, "cloudLimited");
	assert.equal(calls[2].env?.HTTPS_PROXY ?? before, before);
	rules = "PROXY 127.0.0.1:1234; DIRECT";
	await check(false, "cloudLimited");
	assert.equal(calls[3].env.HTTPS_PROXY, "http://127.0.0.1:1234");
});

test("only a rate-limited host accepts one explicit local retry, then returns to the default route", async (context) => {
	const attempts = [];
	const host = new MobileHost(
		{},
		join(tmpdir(), "unused-cloud-" + process.pid),
		async (_port, _disconnect, retry) => {
			attempts.push(retry);
			if (!retry) throw new MobileServeError("cloudLimitedLocal");
			return { origin: "https://phone.trycloudflare.com", stop: async () => {} };
		},
		async () => false,
	);
	context.after(() => host.dispose());
	const retry = () => host.manage({ action: "enable", retryLocalProxy: true });
	await assert.rejects(retry(), /unavailable/);
	assert.equal((await host.manage({ action: "enable" })).issue, "cloudLimitedLocal");
	assert.equal(host.listener.server, null);
	assert.ok((await retry()).invite);
	await host.manage({ action: "disable" });
	await assert.rejects(retry(), /unavailable/);
	await host.manage({ action: "enable" });
	assert.deepEqual(attempts, [false, true, false]);
});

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
	const host = new MobileHost(
		{ persistToken: () => assert.fail("phone wrote web settings") },
		join(dir, "phones.json"),
		async () => assert.fail("unexpected public tunnel"),
		async () => true,
		async (port, onClose) => {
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
		},
	);
	context.after(async () => {
		await host.dispose();
		await rm(dir, { recursive: true, force: true });
	});
	const run = (action) => host.manage({ action, channel: "tailscale" });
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
	assert.equal(resumed.devices[0].channel, "tailscale");
	assert.equal(resumed.invite, undefined);
	disconnect();
	assert.equal((await run("status")).issue, "offline");
	assert.equal(host.listener.server, null);
	assert.equal((await run("enable")).state, "ready");
	await host.dispose();
	assert.equal(stops, 3);
	assert.equal((await run("enable")).state, "disabled");
});

test("default Quick Tunnel needs a live desktop approval, isolates credentials and invalidates them on restart", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "phone-cloud-"));
	let local;
	let stops = 0;
	let decision = Promise.withResolvers();
	let asked = Promise.withResolvers();
	const host = new MobileHost(
		{},
		join(dir, "devices.json"),
		async (port) => {
			local = "http://127.0.0.1:" + port;
			return {
				origin: "https://phone.trycloudflare.com",
				stop: async () => {
					stops++;
				},
			};
		},
		async (name, signal) => {
			assert.equal(name, "Android 1234");
			asked.resolve(signal);
			return decision.promise;
		},
	);
	context.after(async () => {
		await host.dispose();
		await rm(dir, { recursive: true, force: true });
	});
	const run = (action) => host.manage({ action });
	const exchange = (code) => fetch(local + "/api/pair/exchange", { method: "POST", body: JSON.stringify({ code, deviceName: "Android 1234" }), signal: AbortSignal.timeout(6000) });
	const first = await run("enable");
	assert.equal(first.channel, "cloudflare");
	await mobileLoopbackReady(context, host.listener.server);
	const auth = (token) => ({ headers: { authorization: "Bearer " + token } });
	assert.equal((await fetch(local + "/api/health")).status, 401);
	assert.equal((await fetch(local + "/api/state", auth(host.listener.getStatus().token))).status, 401);
	const denied = exchange(first.invite.code);
	await asked.promise;
	assert.equal((await run("status")).devices.length, 0);
	assert.equal((await exchange(first.invite.code)).status, 401);
	decision.resolve(false);
	assert.equal((await denied).status, 401);
	decision = Promise.withResolvers();
	asked = Promise.withResolvers();
	const late = exchange((await run("invite")).invite.code);
	const signal = await asked.promise;
	await run("cancel");
	assert.equal(signal.aborted, true);
	decision.resolve(true);
	assert.equal((await late).status, 401);
	const result = await exchange((await run("invite")).invite.code);
	assert.equal(result.status, 200);
	const { token } = await result.json();
	const paired = await run("status");
	assert.equal(paired.devices.length, 1);
	assert.equal(paired.devices[0].channel, "cloudflare");
	await run("disable");
	assert.equal(stops, 1);
	const restarted = await run("enable");
	assert.equal(restarted.devices.length, 0);
	assert.ok(restarted.invite);
	await mobileLoopbackReady(context, host.listener.server);
	assert.equal((await fetch(local + "/api/state", auth(token))).status, 401);
});

test("startup error and early Serve exit clear the listener and do not poison later requests", async () => {
	const host = new MobileHost(
		{},
		join(tmpdir(), "unused-phone-" + process.pid),
		async () => assert.fail("unexpected public tunnel"),
		async () => true,
		async (_port, disconnected) => {
			disconnected();
			throw new Error("start failed");
		},
	);
	assert.equal((await host.manage({ action: "enable", channel: "tailscale" })).issue, "serve");
	assert.equal((await host.manage({ action: "status" })).issue, "serve");
	assert.equal(host.listener.server, null);
	await host.dispose();
});

function loadMobileServeWithChild(spawnImpl, commandImpl) {
	const realTailscaleAccess = loadTsCommonJs("src/main/web/remoteAccess/tailscaleAccess.ts");
	return loadTsCommonJs("src/main/web/remoteAccess/mobileServe.ts", {
		stubs: {
			"./tailscaleAccess": {
				...realTailscaleAccess,
				detectTailscaleBinary: () => join(tmpdir(), process.platform === "win32" ? "tailscale.exe" : "tailscale"),
				defaultCommandFn: () => commandImpl,
			},
			"node:child_process": { ...nodeChildProcess, spawn: spawnImpl },
		},
	});
}

test("recognizes tailnet Serve/HTTPS disabled output and only keeps official Tailscale setup URLs", () => {
	const { parseServeDisabledUrl } = mobileServe;
	const official = "https://login.tailscale.com/f/serve?node=nRvaqssUch11CNTRL";
	assert.equal(parseServeDisabledUrl(`Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ${official}\n`), official);
	assert.equal(parseServeDisabledUrl(`https://evil.example/phish\nServe is not enabled on your tailnet. See ${official}`), official);
	assert.equal(parseServeDisabledUrl("Serve is not enabled on your tailnet."), "https://login.tailscale.com/admin/dns");
	assert.equal(parseServeDisabledUrl("serve: https not enabled on your tailnet"), "https://login.tailscale.com/admin/dns");
	assert.equal(parseServeDisabledUrl(""), undefined);
	assert.equal(parseServeDisabledUrl("permission denied: access to tailscaled socket denied"), undefined);
	assert.equal(parseServeDisabledUrl("serve: port 18443 is already in use"), undefined);
});

test("openMobileServe fails fast on tailnet Serve disabled while the CLI stays alive and kills the child", async () => {
	const official = "https://login.tailscale.com/f/serve?node=nRvaqssUch11CNTRL";
	const banner = `Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ${official}\n`;
	let killed = 0;
	const open = loadMobileServeWithChild(
		() => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill() {
					killed++;
					queueMicrotask(() => child.emit("close", null, "SIGTERM"));
				},
			});
			queueMicrotask(() => {
				// 跨 chunk 拆开输出，且进程像真实 tailscale 一样挂住不退出。
				child.stdout.emit("data", banner.slice(0, 35));
				child.stdout.emit("data", banner.slice(35));
			});
			return child;
		},
		async (args) => ({ stdout: args[0] === "status" ? JSON.stringify({ BackendState: "Running", Self: { ID: "node-1", Online: true, DNSName: dns + "." } }) : "{}", stderr: "" }),
	).openMobileServe;
	const started = Date.now();
	await assert.rejects(
		open(34567, () => {}, { warn() {} }),
		(error) => error.issue === "serveDisabled" && error.setupUrl === official,
	);
	assert.ok(Date.now() - started < 4000, "must not wait for the 12s readiness timeout when tailnet Serve is disabled");
	assert.equal(killed, 1);
});

test("MobileHost exposes serveSetupUrl only while serveDisabled is active and clears it on retry/disable", async (context) => {
	let nextError = new MobileServeError("serveDisabled", "https://login.tailscale.com/f/serve?node=nRvaqssUch11CNTRL");
	const host = new MobileHost(
		{},
		join(tmpdir(), "unused-serve-disabled-" + process.pid),
		async () => assert.fail("unexpected public tunnel"),
		async () => true,
		async () => {
			throw nextError;
		},
	);
	context.after(() => host.dispose());
	const failed = await host.manage({ action: "enable", channel: "tailscale" });
	assert.equal(failed.issue, "serveDisabled");
	assert.equal(failed.serveSetupUrl, "https://login.tailscale.com/f/serve?node=nRvaqssUch11CNTRL");
	assert.equal((await host.manage({ action: "status" })).serveSetupUrl, failed.serveSetupUrl);
	nextError = new MobileServeError("serve");
	const generic = await host.manage({ action: "enable", channel: "tailscale" });
	assert.equal(generic.issue, "serve");
	assert.equal(generic.serveSetupUrl, undefined);
	nextError = new MobileServeError("serveDisabled", "https://login.tailscale.com/admin/dns");
	await host.manage({ action: "enable", channel: "tailscale" });
	const disabled = await host.manage({ action: "disable" });
	assert.equal(disabled.issue, undefined);
	assert.equal(disabled.serveSetupUrl, undefined);
});
