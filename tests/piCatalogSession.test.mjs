import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";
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
				getURL: () => this.url,
				executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => {
					assert.ok(world > 0 && world !== 999);
					const document = { querySelectorAll: () => (this.card ? [{ outerHTML: this.card }] : []) };
					return runInNewContext(code, { document, location: new URL(this.url) });
				},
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

function storeView(extensions) {
	const host = quickMessageHookHost();
	const { ExtensionStoreTab } = loadTsCommonJs("src/renderer/src/config/ExtensionStoreTab.tsx", {
		stubs: {
			react: host.react,
			"./useConfigEditorApi": { useConfigEditor: () => ({ api: { extensions } }) },
			"../i18n": { t: (key) => key },
			"../components/ui-shadcn/button": { Button: "button" },
			"../components/ui-shadcn/select": { Select: "select" },
			"./StoreSearchBar": { StoreSearchBar: "search" },
			"../utils/notice": { showNotice: assert.fail },
			"../utils/clipboard": {},
			"lucide-react": {},
		},
	});
	function flatten(node) {
		if (Array.isArray(node)) return node.flatMap(flatten);
		return node?.props ? [node, ...flatten(node.props.children)] : [node];
	}
	return () => flatten(host.render(() => ExtensionStoreTab({ installedSources: new Set() })));
}

test("进商店、输入和首次筛选不联网；空词主动搜索仍可浏览目录", async () => {
	const { extensions, calls } = harness();
	const render = storeView(extensions);
	const search = () => render().find((node) => node?.type === "search").props;
	search().onChange("foo");
	render()
		.find((node) => node?.type === "select")
		.props.onValueChange("skill");
	search().onChange("");
	const bar = search();
	await new Promise(setImmediate);
	assert.equal(calls.length, 0);
	bar.onSearch();
	render();
	await new Promise(setImmediate);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "https://pi.dev/packages?type=skill");
});

test("窗口显示了正确结果但后台一直 403，关闭后显示并缓存官网结果，不再出现验证提示", async () => {
	const { extensions, windows, calls } = harness();
	const render = storeView(extensions);
	const search = () => render().find((node) => node?.type === "search").props;
	search().onChange("pi-live");
	search().onKeyDown({ key: "Enter" });
	render();
	await new Promise(setImmediate);
	const verify = render().find((node) => node?.props?.children === "config.extensionStoreVerify");
	const pending = verify.props.onClick();
	await new Promise(setImmediate);
	const [win] = windows;
	win.webContents.emit("dom-ready");
	win.card = '<article data-package-card="true" data-package-name="pi-live"></article>';
	win.webContents.emit("did-finish-load");
	await new Promise(setImmediate);
	const before = calls.length;
	win.emit("closed");
	await pending;
	const result = render();
	assert.ok(result.includes("pi-live"));
	assert.ok(!result.includes("config.extensionStoreVerify"));
	assert.equal((await extensions.catalog({ query: "pi-live" })).source, "pi.dev");
	assert.equal(calls.length, before);
});

test("提前关闭未取得结果时仅重试一次，仍失败就说明读不到目录，不重复验证指引", async () => {
	const { extensions, windows, calls } = harness();
	const render = storeView(extensions);
	const idle = render();
	assert.ok(idle.includes("config.extensionStoreIdle"));
	idle.find((node) => node?.type === "search").props.onSearch();
	render();
	await new Promise(setImmediate);
	const fallback = render();
	assert.ok(fallback.includes("config.extensionStoreVerifyHint"));
	const verify = fallback.find((node) => node?.props?.children === "config.extensionStoreVerify");
	const pending = verify.props.onClick();
	await new Promise(setImmediate);
	windows[0].emit("closed");
	await pending;
	const result = render();
	assert.equal(calls.length, 2);
	assert.ok(result.includes("config.extensionStoreNpm"));
	assert.ok(result.includes("config.extensionStoreRetryHint"));
	assert.ok(!result.includes("config.extensionStoreVerifyHint"));
});

test("验证后恢复原搜索地址时，官网明确的空结果也能取代 npm 回退", async () => {
	const { extensions, windows, calls } = harness();
	const query = { query: "not-found" };
	const pending = extensions.verifyCatalog(query);
	await new Promise(setImmediate);
	const [win] = windows;
	const destination = win.url;
	win.url += "&temporary=1";
	win.webContents.emit("did-finish-load");
	win.card = '<div class="packages-empty">No results</div>';
	win.url = destination;
	win.webContents.emit("did-navigate-in-page");
	await new Promise(setImmediate);
	win.emit("closed");
	await pending;
	const result = await extensions.catalog(query);
	assert.equal(result.source, "pi.dev");
	assert.equal(result.items.length, 0);
	assert.equal(calls.length, 0);
});

test("其他搜索页的卡片不能写进当前搜索缓存", async () => {
	const { extensions, windows } = harness();
	const pending = extensions.verifyCatalog({ query: "original" });
	await new Promise(setImmediate);
	const [win] = windows;
	win.url = "https://pi.dev/packages?name=other";
	win.card = '<article data-package-card="true" data-package-name="other"></article>';
	win.webContents.emit("did-finish-load");
	await new Promise(setImmediate);
	win.emit("closed");
	await pending;
	assert.equal((await extensions.catalog({ query: "original" })).source, "npm");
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
