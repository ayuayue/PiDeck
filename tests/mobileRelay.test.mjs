import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const relayModule = loadTsCommonJs("src/main/web/remoteAccess/mobileRelay.ts");
const { MobileHost } = loadTsCommonJs("src/main/web/MobileHost.ts");
const { normalizeRelayConfig, normalizeRelayOrigin, normalizeRelayPort, normalizeRelayToken, MobileRelayStore, mobileRelay, mobileRelayDefaults } = relayModule;
const origin = "https://phone.pideck.dev";
const plain = (value) => JSON.parse(JSON.stringify(value));
const token = "T".repeat(48);

function listen(server, port = 0) {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => {
			server.off("error", reject);
			resolve(server.address().port);
		});
	});
}

function close(server) {
	return new Promise((resolve) => server.close(() => resolve()));
}

async function freePort() {
	const server = createTcpServer();
	const port = await listen(server);
	await close(server);
	return port;
}

/** 本地模拟 Cloudflare 边缘：真实 HTTP 反向代理到本机固定端口。 */
async function proxyTo(upstream) {
	const server = createServer((request, response) => {
		const outgoing = httpRequest(
			{
				host: "127.0.0.1",
				port: upstream,
				// The relay can restart on the same port. A pooled socket to the old
				// listener would test a TCP reset instead of the new listener's policy.
				agent: false,
				path: request.url?.startsWith("/") ? request.url : "/",
				method: request.method,
				headers: { ...request.headers, host: "phone.pideck.dev", "x-forwarded-proto": "https" },
			},
			(upstreamResponse) => {
				response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
				upstreamResponse.pipe(response);
			},
		);
		outgoing.on("error", () => {
			if (!response.headersSent) response.writeHead(502);
			response.end();
		});
		request.pipe(outgoing);
	});
	const port = await listen(server);
	return { origin: `http://127.0.0.1:${port}`, server };
}

function spawnStub(spawns) {
	return (binary, args, env) => {
		const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined, kill: () => child.emit("exit", 0, null) });
		spawns.push({ binary, args, env });
		queueMicrotask(() => child.stderr.emit("data", Buffer.from("INF Registered tunnel connection connIndex=0 connection=abc\n")));
		return child;
	};
}

/** 第 failAt 次启动的隧道认证失败，其余启动就绪。 */
function spawnFailingAt(spawns, failAt) {
	return (binary, args, env) => {
		const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined, kill: () => child.emit("exit", 0, null) });
		spawns.push({ binary, args, env });
		const attempt = spawns.length;
		queueMicrotask(() => {
			if (attempt === failAt) {
				child.stderr.emit("data", Buffer.from("ERR failed to connect: Unauthorized: Invalid tunnel secret\n"));
				child.emit("exit", 1, null);
				return;
			}
			child.stderr.emit("data", Buffer.from("INF Registered tunnel connection connIndex=0 connection=abc\n"));
		});
		return child;
	};
}

const emptyState = { listCatalogSessions: async () => [], listProjects: () => [], listSessionRuntimes: () => [], listPendingUiRequests: () => [] };

function hostWith(relay, devicesFile, approve = async () => true) {
	return new MobileHost(
		emptyState,
		devicesFile,
		async () => assert.fail("unexpected quick tunnel"),
		approve,
		async () => assert.fail("unexpected tailscale"),
		relay,
	);
}

function makeRelay(file, spawns, detect = () => "/fake/cloudflared") {
	return mobileRelay({ file, spawnFn: spawnStub(spawns), detectBinary: detect, readyTimeoutMs: 2_000 });
}

test("relay config accepts real domains and rejects unsafe or placeholder addresses", () => {
	assert.equal(normalizeRelayOrigin("phone.pideck.dev"), origin);
	assert.equal(normalizeRelayOrigin("https://PHONE.pideck.dev:443/"), origin);
	assert.equal(normalizeRelayPort("18444"), 18444);
	assert.equal(normalizeRelayPort(1024), 1024);
	assert.equal(normalizeRelayToken(` ${token} `), token);
	assert.deepEqual(plain(normalizeRelayConfig({ origin, port: 18444, token })), { origin, port: 18444, token });
	assert.deepEqual(plain(normalizeRelayConfig({ origin, port: 18444, token: "" }, token)), { origin, port: 18444, token });
	for (const value of [
		"http://phone.pideck.dev",
		"https://user:" + "x".repeat(8) + "@phone.pideck.dev",
		"https://phone.pideck.dev/pair",
		"https://phone.pideck.dev/?x=1",
		"https://phone.pideck.dev:8443",
		"https://127.0.0.1",
		"https://localhost",
		"https://phone.local",
		"https://phone.internal",
		"https://x.trycloudflare.com",
		"https://phone.example.com",
		"https://*.pideck.dev",
		"https://phone_pideck",
	]) {
		assert.throws(() => normalizeRelayOrigin(value), /relayInvalid/, value);
	}
	for (const value of [80, 1023, 65536, 18444.5, "abc", Number.NaN]) assert.throws(() => normalizeRelayPort(value), /relayInvalid/, String(value));
	for (const value of ["short", "has space in token here.........................", "x".repeat(4097)]) assert.throws(() => normalizeRelayToken(value), /relayInvalid/);
	assert.throws(() => normalizeRelayConfig({ origin, port: 18444 }), /relayTokenRequired/);
	assert.deepEqual(plain(normalizeRelayConfig({ origin, port: 18444, external: true }, token)), { origin, port: 18444 });
	assert.deepEqual(plain(normalizeRelayConfig({ origin, port: 18444, external: true, token })), { origin, port: 18444 });
	assert.deepEqual(plain(mobileRelayDefaults({ PIDECK_MOBILE_RELAY_ORIGIN: "preset.pideck.dev" })), { origin: "preset.pideck.dev", port: 18444 });
});

test("relay store persists the token privately, prefers saved config over injected defaults and survives a corrupt file", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-store-"));
	const file = join(dir, "mobile-relay.json");
	context.after(() => rm(dir, { recursive: true, force: true }));
	const injected = mobileRelayDefaults({ PIDECK_MOBILE_RELAY_ORIGIN: "preset.pideck.dev", PIDECK_MOBILE_RELAY_PORT: "19000", PIDECK_MOBILE_RELAY_TOKEN: token });
	assert.deepEqual(plain(injected), { origin: "preset.pideck.dev", port: "19000", token });
	const preset = new MobileRelayStore(file, injected);
	assert.deepEqual(plain(await preset.info()), { configured: true, hasToken: true, source: "default", origin: "https://preset.pideck.dev", port: 19000 });
	await preset.save({ origin, port: 18444, token });
	const info = await preset.info();
	assert.deepEqual(plain(info), { configured: true, hasToken: true, source: "saved", origin, port: 18444 });
	assert.ok(!("token" in info));
	if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
	await preset.save({ origin, port: 18555 });
	assert.equal((await preset.config()).token, token);
	await preset.save({ origin, port: 18666, external: true });
	assert.equal((await preset.config()).token, undefined);
	assert.deepEqual(plain(await preset.info()), { configured: true, hasToken: false, source: "saved", origin, port: 18666 });
	assert.equal((await new MobileRelayStore(file, injected).info()).source, "saved");
	await chmod(file, 0o600).catch(() => undefined);
	await writeFile(file, "{not json");
	assert.deepEqual(plain(await new MobileRelayStore(file, undefined).info()), { configured: false, hasToken: false });
});

test("fixed relay uses the saved port and token env, then keeps devices, and re-pairs after the address changes", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-live-"));
	const devicesFile = join(dir, "mobile-devices.json");
	const relayFile = join(dir, "mobile-relay.json");
	const port = await freePort();
	const proxy = await proxyTo(port);
	const hosts = [];
	const spawns = [];
	const cleanup = async () => {
		for (const host of hosts) await host.dispose();
		await close(proxy.server);
		await rm(dir, { recursive: true, force: true });
	};
	context.after(cleanup);
	const relay1 = makeRelay(relayFile, spawns);
	await relay1.save({ origin, port, token });
	const host1 = hostWith(relay1, devicesFile);
	hosts.push(host1);
	const first = await host1.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(first.state, "ready");
	assert.equal(first.channel, "cloudflareRelay");
	assert.equal(first.relay?.origin, origin);
	assert.equal(first.relay?.port, port);
	assert.equal(first.baseURL, origin);
	assert.equal(first.devices.length, 0);
	assert.equal(first.invite?.baseURL, origin);
	assert.match(first.invite?.uri ?? "", /^pideck:\/\/pair\?url=https%3A%2F%2Fphone\.pideck\.dev&code=[A-Za-z0-9_-]{43}$/);
	assert.equal(spawns.length, 1);
	assert.equal(spawns[0].binary, "/fake/cloudflared");
	assert.ok(spawns[0].args.includes("run"));
	assert.equal(spawns[0].env.TUNNEL_TOKEN, token);
	assert.ok(spawns[0].env.NO_PROXY.includes("127.0.0.1"));
	assert.ok(!spawns[0].args.includes(token));

	const exchange = await fetch(`${proxy.origin}/api/pair/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: first.invite.code, deviceName: "relay phone" }) });
	assert.equal(exchange.status, 200);
	const { deviceId, token: deviceToken } = await exchange.json();
	const auth = { authorization: `Bearer ${deviceToken}` };
	const events = await fetch(`${proxy.origin}/api/events?transport=poll`, { headers: auth });
	assert.equal(events.status, 200);
	assert.match((await events.json()).stream, /^[0-9a-f-]{36}$/);
	await host1.dispose();
	hosts.length = 0;

	const relay2 = makeRelay(relayFile, spawns);
	const host2 = hostWith(relay2, devicesFile);
	hosts.push(host2);
	const resumed = await host2.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(resumed.state, "ready");
	assert.equal(resumed.invite, undefined);
	assert.deepEqual(plain(resumed.devices.map((device) => device.deviceId)), [deviceId]);
	assert.equal(resumed.devices[0].channel, "cloudflareRelay");
	const authorized = await fetch(`${proxy.origin}/api/events?transport=poll`, { headers: auth });
	assert.equal(authorized.status, 200);
	await host2.dispose();
	hosts.length = 0;

	const nextOrigin = "https://phone-new.pideck.dev";
	await relay2.save({ origin: nextOrigin, port });
	const relay3 = makeRelay(relayFile, spawns);
	const host3 = hostWith(relay3, devicesFile);
	hosts.push(host3);
	const moved = await host3.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(moved.baseURL, nextOrigin);
	assert.equal(moved.devices.length, 0);
	assert.equal(moved.invite?.baseURL, nextOrigin);
	const stale = await fetch(`${proxy.origin}/api/events?transport=poll`, { headers: auth });
	assert.equal(stale.status, 401);
	const reExchange = await fetch(`${proxy.origin}/api/pair/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: moved.invite.code, deviceName: "relay phone 2" }) });
	assert.equal(reExchange.status, 200);
	const renewed = await reExchange.json();
	const revoke = await fetch(`${proxy.origin}/api/pair/revoke`, { method: "POST", headers: { authorization: `Bearer ${renewed.token}` } });
	assert.equal(revoke.status, 200);
	const denied = await fetch(`${proxy.origin}/api/events?transport=poll`, { headers: { authorization: `Bearer ${renewed.token}` } });
	assert.equal(denied.status, 401);
	assert.equal(spawns.length, 3);
	assert.ok(spawns.every((call) => call.env.TUNNEL_TOKEN === token));
	const stored = JSON.parse(await readFile(relayFile, "utf8"));
	assert.equal(stored.origin, nextOrigin);
	assert.equal(stored.token, token);
});

test("relay config can leave the tunnel to an external cloudflared and starts only the local port", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-external-"));
	const file = join(dir, "mobile-relay.json");
	const port = await freePort();
	const spawns = [];
	let detected = 0;
	const relay = mobileRelay({
		file,
		spawnFn: spawnStub(spawns),
		detectBinary: () => {
			detected += 1;
			return "/fake/cloudflared";
		},
		readyTimeoutMs: 500,
	});
	const host = hostWith(relay, join(dir, "devices.json"));
	context.after(async () => {
		await host.dispose();
		await rm(dir, { recursive: true, force: true });
	});
	await relay.save({ origin, port, token, external: true });
	assert.deepEqual(plain(await relay.info()), { configured: true, hasToken: false, source: "saved", origin, port });
	assert.deepEqual(plain(JSON.parse(await readFile(file, "utf8"))), { version: 1, origin, port });
	assert.deepEqual(plain(await new MobileRelayStore(file).config()), { origin, port });
	const status = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(status.state, "ready");
	assert.equal(status.baseURL, origin);
	assert.equal(detected, 0);
	assert.equal(spawns.length, 0);
});

test("a busy fixed port fails safely without launching cloudflared", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-busy-"));
	const blocker = createTcpServer();
	const port = await listen(blocker);
	const spawns = [];
	const relay = makeRelay(join(dir, "mobile-relay.json"), spawns);
	await relay.save({ origin, port, token });
	const host = hostWith(relay, join(dir, "devices.json"));
	context.after(async () => {
		await host.dispose();
		await close(blocker);
		await rm(dir, { recursive: true, force: true });
	});
	const status = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(status.issue, "relayPortBusy");
	assert.equal(status.state, "disabled");
	assert.equal(spawns.length, 0);
});

test("an enable that fails to bind or to start its tunnel keeps the paired origin, its bytes and its token", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-rollback-"));
	const devicesFile = join(dir, "mobile-devices.json");
	const relayFile = join(dir, "mobile-relay.json");
	const nextOrigin = "https://phone-b.pideck.dev";
	const port = await freePort();
	const proxy = await proxyTo(port);
	const blocker = createTcpServer();
	const spawns = [];
	const approvals = [];
	const relay = mobileRelay({ file: relayFile, spawnFn: spawnFailingAt(spawns, 2), detectBinary: () => "/fake/cloudflared", readyTimeoutMs: 2_000 });
	await relay.save({ origin, port, token });
	const host = hostWith(relay, devicesFile, async (device) => {
		approvals.push(device);
		return true;
	});
	context.after(async () => {
		await host.dispose();
		await close(blocker);
		await close(proxy.server);
		await rm(dir, { recursive: true, force: true });
	});

	const first = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(first.state, "ready");
	const exchange = await fetch(`${proxy.origin}/api/pair/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: first.invite.code, deviceName: "relay phone" }) });
	assert.equal(exchange.status, 200);
	const { deviceId, token: deviceToken } = await exchange.json();
	const auth = { authorization: `Bearer ${deviceToken}` };
	assert.equal((await fetch(`${proxy.origin}/api/state`, { headers: auth })).status, 200);
	assert.deepEqual(approvals, ["relay phone"]);
	const paired = await readFile(devicesFile);

	// 换到新域名但固定端口被别的进程占用：enable 失败，不能提交新 origin。
	await host.manage({ action: "relay-save", relay: { origin: nextOrigin, port, token } });
	await listen(blocker, port);
	const busy = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(busy.issue, "relayPortBusy");
	assert.equal(busy.state, "disabled");
	assert.deepEqual(plain(busy.devices.map((device) => device.deviceId)), [deviceId]);
	assert.equal(spawns.length, 1);
	assert.ok((await readFile(devicesFile)).equals(paired), "busy port rewrote the device store");
	const afterBusy = await host.manage({ action: "status" });
	assert.deepEqual(plain(afterBusy.devices.map((device) => device.deviceId)), [deviceId]);
	assert.ok((await readFile(devicesFile)).equals(paired), "status read after the busy port rewrote the device store");

	// 端口空闲但隧道启动失败：同样不能提交新 origin。
	await close(blocker);
	const tunnel = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(tunnel.issue, "relayAuth");
	assert.deepEqual(plain(tunnel.devices.map((device) => device.deviceId)), [deviceId]);
	assert.equal(spawns.length, 2);
	assert.ok((await readFile(devicesFile)).equals(paired), "failed tunnel start rewrote the device store");

	// 回退旧域名 + 同端口空闲：原 token 直接可用，不需要批准，也不会发新邀请码。
	await host.manage({ action: "relay-save", relay: { origin, port, token } });
	const restored = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(restored.state, "ready");
	assert.equal(restored.baseURL, origin);
	assert.equal(restored.invite, undefined);
	assert.deepEqual(plain(restored.devices.map((device) => device.deviceId)), [deviceId]);
	assert.deepEqual(approvals, ["relay phone"]);
	const stillPaired = await fetch(`${proxy.origin}/api/state`, { headers: auth });
	assert.equal(stillPaired.status, 200);

	// 真正换到 B 仍必须裁剪 A 的配对：旧 token 401，新邀请可换到可用 token。
	await host.manage({ action: "relay-save", relay: { origin: nextOrigin, port, token } });
	const moved = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(moved.baseURL, nextOrigin);
	assert.equal(moved.devices.length, 0);
	assert.equal(moved.invite?.baseURL, nextOrigin);
	assert.equal((await fetch(`${proxy.origin}/api/state`, { headers: auth })).status, 401);
	const renewed = await fetch(`${proxy.origin}/api/pair/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: moved.invite.code, deviceName: "relay phone 2" }) });
	assert.equal(renewed.status, 200);
	const fresh = await renewed.json();
	assert.equal((await fetch(`${proxy.origin}/api/state`, { headers: { authorization: `Bearer ${fresh.token}` } })).status, 200);
	assert.deepEqual(approvals, ["relay phone", "relay phone 2"]);
	assert.equal(spawns.length, 4);
});

test("a relay enable still opening rejects the previous origin token and keeps its devices", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-pending-"));
	const devicesFile = join(dir, "mobile-devices.json");
	const relayFile = join(dir, "mobile-relay.json");
	const nextOrigin = "https://phone-b.pideck.dev";
	const port = await freePort();
	const proxy = await proxyTo(port);
	const spawns = [];
	const baseRelay = mobileRelay({ file: relayFile, spawnFn: spawnStub(spawns), detectBinary: () => "/fake/cloudflared", readyTimeoutMs: 2_000 });
	// 第二次 open 挂在 gate 上：此时固定端口已 bind 完成，旧代理仍能转发进来。
	let openGate;
	const relay = {
		...baseRelay,
		async open(config, disconnected) {
			if (!openGate) return baseRelay.open(config, disconnected);
			const gate = openGate;
			openGate = undefined;
			gate.entered();
			return gate.promise;
		},
	};
	await relay.save({ origin, port, token });
	const host = hostWith(relay, devicesFile);
	let settle;
	let opening;
	context.after(async () => {
		settle?.reject(Object.assign(new Error("test cleanup"), { issue: "relayAuth" }));
		await opening?.catch(() => {});
		await host.dispose();
		await close(proxy.server);
		await rm(dir, { recursive: true, force: true });
	});

	const first = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(first.state, "ready");
	const exchange = await fetch(`${proxy.origin}/api/pair/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: first.invite.code, deviceName: "relay phone" }) });
	assert.equal(exchange.status, 200);
	const { deviceId, token: deviceToken } = await exchange.json();
	const auth = { authorization: `Bearer ${deviceToken}` };
	assert.equal((await fetch(`${proxy.origin}/api/state`, { headers: auth })).status, 200);
	const paired = await readFile(devicesFile);

	await host.manage({ action: "relay-save", relay: { origin: nextOrigin, port, token } });
	let markEntered;
	const entered = new Promise((resolve) => {
		markEntered = resolve;
	});
	openGate = { entered: markEntered, promise: new Promise((resolve, reject) => (settle = { resolve, reject })) };
	opening = host.manage({ action: "enable", channel: "cloudflareRelay" });
	await entered;
	// open 已被调用，说明 startRelayPort 已 resolve（端口正在监听），但新 origin 尚未提交。
	const during = await fetch(`${proxy.origin}/api/state`, { headers: auth });
	// 读完 body，避免反向代理在 close 时等待未消费的连接。
	const duringBody = await during.text();
	assert.ok([401, 503].includes(during.status), `old token got ${during.status} while the new origin was not ready: ${duringBody.slice(0, 80)}`);
	assert.ok((await readFile(devicesFile)).equals(paired), "pending enable rewrote the device store");

	settle.reject(Object.assign(new Error("invalid tunnel secret"), { issue: "relayAuth" }));
	const failed = await opening;
	assert.equal(failed.issue, "relayAuth");
	assert.deepEqual(plain(failed.devices.map((device) => device.deviceId)), [deviceId]);
	assert.ok((await readFile(devicesFile)).equals(paired), "failed enable rewrote the device store");

	// gate 失败后回退 A：配对仍保留，原 token 继续可用。
	await host.manage({ action: "relay-save", relay: { origin, port, token } });
	const restored = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(restored.state, "ready");
	assert.equal((await fetch(`${proxy.origin}/api/state`, { headers: auth })).status, 200);

	// gate 成功提交 B：旧 token 必须失效。
	await host.manage({ action: "relay-save", relay: { origin: nextOrigin, port, token } });
	const moved = await host.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(moved.baseURL, nextOrigin);
	assert.deepEqual(plain(moved.devices), []);
	assert.equal((await fetch(`${proxy.origin}/api/state`, { headers: auth })).status, 401);
});

test("missing cloudflared and rejected tokens map to actionable issues", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "relay-errors-"));
	const file = join(dir, "mobile-relay.json");
	const spawns = [];
	const port = await freePort();
	context.after(() => rm(dir, { recursive: true, force: true }));
	const noBinary = makeRelay(file, spawns, () => "");
	await noBinary.save({ origin, port, token });
	const missing = hostWith(noBinary, join(dir, "devices.json"));
	context.after(() => missing.dispose());
	const status = await missing.manage({ action: "enable", channel: "cloudflareRelay" });
	assert.equal(status.issue, "relayMissing");
	assert.equal(spawns.length, 0);

	const rejecting = (binary, args, env) => {
		const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined, kill: () => child.emit("exit", 1, null) });
		spawns.push({ binary, args, env });
		queueMicrotask(() => {
			child.stderr.emit("data", Buffer.from("ERR failed to connect: Unauthorized: Invalid tunnel secret\n"));
			child.emit("exit", 1, null);
		});
		return child;
	};
	const relay = mobileRelay({ file, spawnFn: rejecting, detectBinary: () => "/fake/cloudflared", readyTimeoutMs: 2_000 });
	const rejected = hostWith(relay, join(dir, "devices2.json"));
	context.after(() => rejected.dispose());
	assert.equal((await rejected.manage({ action: "enable", channel: "cloudflareRelay" })).issue, "relayAuth");
});
