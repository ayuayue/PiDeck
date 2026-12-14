import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness() {
	const windows = [];
	const calls = [];
	const handlers = new Map();
	const parent = { isDestroyed: () => false, webContents: { mainFrame: {} } };
	const event = { sender: parent.webContents, senderFrame: parent.webContents.mainFrame };
	const isolated = Object.assign(new EventEmitter(), {
		setProxy: async (config) => {
			isolated.proxy = config;
		},
		setPermissionCheckHandler: (handler) => {
			isolated.check = handler;
		},
		setPermissionRequestHandler: (handler) => {
			isolated.request = handler;
		},
		fetch: async (url, init) => {
			calls.push({ url, init });
			if (!isolated.ready) return { ok: false, status: 403 };
			return { ok: true, status: 200, text: async () => '<article data-package-card="true" data-package-name="pi-test"></article>' };
		},
	});
	class BrowserWindow extends EventEmitter {
		constructor(options) {
			super();
			this.options = options;
			this.webContents = Object.assign(new EventEmitter(), {
				setWindowOpenHandler: (handler) => {
					this.popup = handler;
				},
			});
			windows.push(this);
		}
		async loadURL(url) {
			this.url = url;
		}
		focus() {}
		isDestroyed() {
			return false;
		}
	}
	const electron = {
		BrowserWindow,
		session: {
			fromPartition: (name) => {
				assert.match(name, /^persist:.*pi-catalog/);
				return isolated;
			},
		},
		ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
		ipcRenderer: { invoke: (key, ...args) => handlers.get(key)(event, ...args) },
	};
	const load = (path) => loadTsCommonJs(path, { stubs: { electron } });
	const { createPiCatalogSession } = load("src/main/extensions/piCatalogSession.ts");
	const { registerStoreIpc } = load("src/main/ipc/storeIpc.ts");
	const { extensions } = load("src/preload/api/resources.ts").resourcesApi;
	const npm = [];
	registerStoreIpc({
		catalogSession: createPiCatalogSession(
			() => ({ desktopProxyEnabled: true, desktopProxyUrl: "localhost:8080", desktopProxyBypass: "localhost" }),
			() => parent,
		),
		netFetch: async (url, init) => {
			npm.push({ url, init });
			return { ok: true, status: 200, text: async () => '{"objects":[],"total":0}' };
		},
	});
	return { extensions, windows, event, isolated, calls, npm };
}

test("官网与验证窗口使用同一持久会话，npm 走原网络；关闭后其他搜索也不再命中旧回退", async () => {
	const { extensions, windows, isolated, calls, npm } = harness();
	assert.equal((await extensions.catalog({ query: "a" })).source, "npm");
	assert.equal((await extensions.catalog({ query: "b" })).source, "npm");
	assert.equal(windows.length, 0);
	assert.equal(calls[0].init.credentials, "include");
	assert.equal(calls[0].init.redirect, "error");
	assert.equal(isolated.proxy.proxyRules, "http://localhost:8080");
	assert.equal(new URL(npm[0].url).hostname, "registry.npmjs.org");
	assert.equal(npm[0].init.credentials, undefined);
	const pending = extensions.verifyCatalog({ query: "a", url: "https://example.org/" });
	const second = extensions.verifyCatalog();
	await new Promise(setImmediate);
	assert.equal(windows.length, 1);
	assert.equal(windows[0].options.webPreferences.session, isolated);
	assert.equal(windows[0].url, "https://pi.dev/packages?name=a");
	assert.equal(windows[0].url, calls[0].url);
	isolated.ready = true;
	windows[0].emit("closed");
	assert.equal(await pending, true);
	assert.equal(await second, true);
	assert.equal((await extensions.catalog({ query: "a", refresh: true })).items[0].name, "pi-test");
	assert.equal((await extensions.catalog({ query: "b" })).source, "pi.dev");
	assert.equal(npm.length, 2);
});

test("验证仅限主窗口主框架；禁止弹窗、下载、越域导航和跨域重定向", async () => {
	const { extensions, windows, isolated, event } = harness();
	const frame = event.senderFrame;
	event.senderFrame = {};
	assert.equal(await extensions.verifyCatalog(), false);
	assert.equal(windows.length, 0);
	event.senderFrame = frame;
	const pending = extensions.verifyCatalog();
	await new Promise(setImmediate);
	const [win] = windows;
	const prefs = win.options.webPreferences;
	assert.equal(prefs.sandbox, true);
	assert.equal(prefs.nodeIntegration, false);
	assert.equal(prefs.preload, undefined);
	assert.equal(win.popup().action, "deny");
	assert.equal(isolated.check(), false);
	let blocked = false;
	isolated.emit("will-download", {
		preventDefault: () => {
			blocked = true;
		},
	});
	assert.ok(blocked);
	for (const name of ["will-frame-navigate", "will-redirect"]) {
		for (const [url, isMainFrame, expected] of [
			["https://pi.dev/packages", true, false],
			["https://challenges.cloudflare.com/", false, false],
			["https://challenges.cloudflare.com/", true, true],
			["https://pi.dev.example/", true, true],
			["file:///test", false, true],
		]) {
			let denied = false;
			win.webContents.emit(name, {
				url,
				isMainFrame,
				preventDefault: () => {
					denied = true;
				},
			});
			assert.equal(denied, expected, url);
		}
	}
	win.emit("closed");
	await pending;
	assert.equal((await extensions.catalog({})).source, "npm");
});
