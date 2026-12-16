import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { RemoteAccessManager } = loadTsCommonJs("src/main/web/remoteAccess/RemoteAccessManager.ts");
const { TailscaleAccessReader } = loadTsCommonJs("src/main/web/remoteAccess/tailscaleAccess.ts");
const host = "box.tail.ts.net";
const root = `${host}:443`;
const other = `${host}:7443`;
const target = "http://127.0.0.1:3773";
const enable = `serve --bg --accept-risk=serve ${target}`;
const disable = "serve --https=443 --set-path=/ off";
const site = (proxy) => ({ Handlers: { "/": { Proxy: proxy } } });

function fixture(existing = false) {
	const web = { running: true, port: 3773, requiresAuth: true, token: "" };
	const device = { Online: true, ID: "node-a", DNSName: `${host}.` };
	const config = { TCP: { 7443: { HTTPS: true } }, Web: { [other]: site("http://127.0.0.1:8080") } };
	const writes = [];
	const hooks = {};
	function install(proxy = target) {
		config.TCP[443] = { HTTPS: true };
		config.Web[root] = site(proxy);
	}
	if (existing) install();
	const commandFn = async (args) => {
		const command = args.join(" ");
		if (command === "status --json") return { stdout: JSON.stringify({ BackendState: "Running", Self: device }) };
		if (command === "serve status --json") return { stdout: hooks.read ? hooks.read() : JSON.stringify(config) };
		writes.push(command);
		if (args.includes("--bg")) {
			await hooks.start?.();
			install(args.at(-1));
		} else if (args.at(-1) === "off") {
			delete config.TCP[443];
			delete config.Web[root];
		} else throw new Error("unexpected write");
		return { stdout: "", stderr: "" };
	};
	const manager = new RemoteAccessManager({
		logger: { info() {}, warn() {} },
		getWebServiceStatus: () => web,
		pushState() {},
		detectCloudflared: () => "",
		detectEasyTier: () => "",
		detectTailscale: () => "fake",
		readerFactory: (deps) => new TailscaleAccessReader({ ...deps, commandFn }),
	});
	return { manager, config, device, web, hooks, writes, install };
}

test("既有私有 443 根入口可见，但 refresh 后退出绝不写 Serve", async () => {
	const { manager, config, writes } = fixture(true);
	const before = structuredClone(config);
	assert.equal((await manager.refresh()).tailscale.serveActive, true);
	await manager.dispose();
	assert.deepEqual(writes, []);
	assert.deepEqual(config, before);
});

test("既有入口即使重复开启、Web 禁用、换端口重启也不被接管", async () => {
	const { manager, writes, web } = fixture(true);
	await manager.refresh();
	assert.equal((await manager.start("tailscale")).tailscale.serveActive, true);
	web.running = false;
	await manager.syncWebService();
	assert.equal(manager.getState().tailscale.serveActive, false);
	web.running = true;
	web.port++;
	await manager.syncWebService();
	await manager.dispose();
	assert.deepEqual(writes, []);
});

test("仅用户明确关闭可摘除已展示且复查未变的外部入口，保留 7443", async () => {
	const { manager, config, writes } = fixture(true);
	await manager.refresh();
	assert.equal((await manager.stop("tailscale")).tailscale.serveActive, false);
	await manager.stop("tailscale");
	await manager.dispose();
	assert.deepEqual(writes, [disable]);
	assert.deepEqual(config, fixture().config);
});

test("本实例从空闲创建的规则可随 Web 暂停、恢复、换端口和退出精确清理", async () => {
	const { manager, config, writes, web } = fixture();
	await manager.refresh();
	assert.equal((await manager.start("tailscale")).tailscale.serveActive, true);
	await manager.refresh();
	web.running = false;
	await manager.syncWebService();
	await manager.syncWebService();
	assert.deepEqual(writes, [enable, disable]);
	web.running = true;
	await manager.syncWebService();
	web.port++;
	await manager.syncWebService();
	assert.deepEqual(config.Web[root], site("http://127.0.0.1:3774"));
	await manager.dispose();
	await manager.dispose();
	assert.deepEqual(writes, [enable, disable, enable, enable.replace("3773", "3774"), disable]);
	assert.deepEqual(config, fixture().config);
});

for (const [name, change] of Object.entries({
	其他目标: ({ install }) => install(`${target}0`),
	附加路径: ({ config }) => (config.Web[root].Handlers["/other"] = { Text: "another" }),
	同端口改写: ({ config }) => (config.Web[root].Handlers["/"].Proxy = `${target}/`),
	Funnel: ({ config }) => (config.AllowFunnel = { [root]: true }),
	设备切换: ({ device }) => (device.ID = "node-b"),
	域名切换: ({ device }) => (device.DNSName = "other.tail.ts.net."),
	探测错误: ({ hooks }) => (hooks.read = () => "not-json"),
})) {
	for (const action of ["dispose", "stop", "restart"]) {
		test(`本实例创建后遇到${name}，${action} 不删也不覆盖`, async () => {
			const state = fixture();
			const { manager, web, config, writes } = state;
			await manager.refresh();
			await manager.start("tailscale");
			change(state);
			const before = structuredClone(config);
			if (action === "stop") await manager.stop("tailscale");
			if (action === "restart") {
				web.port++;
				await manager.syncWebService();
			}
			await manager.dispose();
			assert.deepEqual(writes, [enable]);
			assert.deepEqual(config, before);
		});
	}
}

test("Web 暂停后同端口被外部占用，恢复时不重建也不认领", async () => {
	const { manager, web, writes, install } = fixture();
	await manager.refresh();
	await manager.start("tailscale");
	web.running = false;
	await manager.syncWebService();
	install();
	web.running = true;
	await manager.syncWebService();
	await manager.dispose();
	assert.deepEqual(writes, [enable, disable]);
});

test("外部删除已托管入口后不自动恢复，不回收随后出现的同名入口", async () => {
	const { manager, config, install, writes } = fixture();
	await manager.refresh();
	await manager.start("tailscale");
	delete config.TCP[443];
	delete config.Web[root];
	await manager.syncWebService();
	assert.equal(manager.getState().tailscale.serveActive, false);
	install();
	await manager.refresh();
	await manager.dispose();
	assert.deepEqual(writes, [enable]);
});

test("外部入口在 Web 原端口重新启用后仍可见，退出不会删除", async () => {
	const { manager, writes, web } = fixture(true);
	await manager.refresh();
	web.running = false;
	await manager.syncWebService();
	web.running = true;
	await manager.syncWebService();
	assert.equal(manager.getState().tailscale.serveActive, true);
	await manager.dispose();
	assert.deepEqual(writes, []);
});

test("旧 CLI 回退重试前已出现外部入口，不再写入", async () => {
	const { manager, hooks, install, writes } = fixture();
	await manager.refresh();
	hooks.start = () => {
		install();
		throw new Error("flag provided but not defined: -accept-risk");
	};
	assert.ok((await manager.start("tailscale")).tailscale.error);
	await manager.dispose();
	assert.deepEqual(writes, [enable]);
});

test("7443 回源同端口不代表 443；443 冲突时开启和显式关闭均不得改写", async () => {
	const { manager, config, writes, install } = fixture();
	config.Web[other] = site(target);
	install(`${target}0`);
	assert.equal((await manager.refresh()).tailscale.serveActive, false);
	assert.ok((await manager.start("tailscale")).tailscale.error);
	await manager.stop("tailscale");
	await manager.dispose();
	assert.deepEqual(writes, []);
});

test("创建前不可读不能视为空闲，创建后无法确认不能取得所有权", async () => {
	for (const after of [false, true]) {
		const { manager, writes, hooks } = fixture();
		await manager.refresh();
		const invalidate = () => (hooks.read = () => "not-json");
		if (after) hooks.start = invalidate;
		else invalidate();
		assert.ok((await manager.start("tailscale")).tailscale.error);
		delete hooks.read;
		await manager.refresh();
		await manager.dispose();
		assert.deepEqual(writes, after ? [enable] : []);
	}
});

test("创建与退出重叠：等待在途结果且只回收自己的入口一次", async () => {
	const { manager, writes, hooks } = fixture();
	const started = Promise.withResolvers();
	const release = Promise.withResolvers();
	hooks.start = () => {
		started.resolve();
		return release.promise;
	};
	await manager.refresh();
	const starting = manager.start("tailscale");
	await started.promise;
	const quitting = manager.dispose();
	release.resolve();
	await Promise.all([starting, quitting]);
	await manager.start("tailscale");
	assert.deepEqual(writes, [enable, disable]);
});
