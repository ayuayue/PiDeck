import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

function input(overrides = {}) {
	return {
		key: "b",
		type: "keyDown",
		control: false,
		meta: false,
		shift: false,
		alt: false,
		isComposing: false,
		isAutoRepeat: false,
		...overrides,
	};
}

function loadShortcuts(platform) {
	return createTsSandbox({ globals: { process: { platform } } })("src/shared/shortcuts.ts");
}

function loadAppShortcuts(platform) {
	return createTsSandbox({ globals: { process: { platform } } })("src/main/appShortcuts.ts");
}

test("注册表：toggleSidebar 默认键 win32/linux=Ctrl+B、darwin=Cmd+B，无默认冲突且支持覆盖与展示", () => {
	for (const platform of ["win32", "linux", "darwin"]) {
		const s = loadShortcuts(platform);
		const expected = platform === "darwin" ? "Cmd+B" : "Ctrl+B";
		const def = s.getShortcutDef("toggleSidebar");
		assert.ok(def, `${platform} 应注册 toggleSidebar`);
		assert.equal(s.resolveDefaultAccelerator(def, platform), expected);
		const bindings = s.resolveShortcutBindings({}, platform);
		assert.equal(bindings.toggleSidebar, expected);
		const collisions = Object.entries(bindings).filter(([id, acc]) => id !== "toggleSidebar" && acc === expected);
		assert.deepEqual(collisions, [], `${platform} 默认键 ${expected} 不应与其它快捷键冲突`);

		assert.equal(s.formatAccelerator(expected, platform), platform === "darwin" ? "⌘B" : "Ctrl+B");
		assert.equal(s.toAriaKeyShortcuts(expected, platform), platform === "darwin" ? "Meta+B" : "Control+B");
		assert.equal(s.resolveShortcutBindings({ toggleSidebar: "Ctrl+Shift+B" }, platform).toggleSidebar, "Ctrl+Shift+B");
		assert.equal(s.resolveShortcutBindings({ toggleSidebar: "B" }, platform).toggleSidebar, expected);
	}
});

test("主进程匹配：isShortcutInput 识别 Ctrl+B / Cmd+B，忽略额外修饰键、keyUp、isComposing，并响应覆盖", () => {
	const win = loadAppShortcuts("win32");
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true })), true);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "B", control: true })), true);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true, shift: true })), false);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true, alt: true })), false);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", meta: true })), false);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true, type: "keyUp" })), false);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true, isComposing: true })), false);

	win.refreshShortcutBindings({ shortcuts: { toggleSidebar: "Ctrl+Shift+B" } });
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true })), false);
	assert.equal(win.isShortcutInput("toggleSidebar", input({ key: "b", control: true, shift: true })), true);

	const mac = loadAppShortcuts("darwin");
	assert.equal(mac.isShortcutInput("toggleSidebar", input({ key: "b", meta: true })), true);
	assert.equal(mac.isShortcutInput("toggleSidebar", input({ key: "b", control: true })), false);
});

test("browserPanelHost：webview guest 命中 Ctrl+B 时阻止默认并广播 toggleSidebar，长按重复只阻止默认不重复广播", () => {
	const listeners = new Map();
	const guestListeners = new Map();
	const sent = [];
	const browserSession = {
		setPermissionCheckHandler() {},
		setPermissionRequestHandler() {},
		setDevicePermissionHandler() {},
		protocol: {},
		webRequest: { onBeforeRequest() {} },
	};
	const load = createTsSandbox({
		globals: { process: { platform: "win32" } },
		stubs: {
			electron: {
				Menu: { buildFromTemplate: () => ({ popup() {} }) },
				session: { fromPartition: () => browserSession },
			},
			"../htmlPreviewProtocol": { registerHtmlPreviewProtocol() {} },
			"../devTools": { toggleMainWindowDevTools() {} },
			"../plugins/hostPluginPolicy": { HOST_PLUGIN_SCHEME: "host-plugin" },
			"../plugins/hostPluginWebviewPolicy": {
				hostPluginPartitionId: () => null,
				hostPluginWebviewBridge: () => null,
			},
			"../v8HeapLimits": { rendererHeapAdditionalArguments: () => [] },
		},
	});
	const { ipcChannels } = load("src/shared/ipc.ts");
	const { configureBrowserPanelWebviewHost } = load("src/main/window/browserPanelHost.ts");
	const hostWindow = {
		isDestroyed: () => false,
		isVisible: () => true,
		show() {},
		webContents: {
			on(event, fn) {
				listeners.set(event, fn);
			},
			send(channel, payload) {
				sent.push({ channel, payload });
			},
		},
	};
	configureBrowserPanelWebviewHost(hostWindow, {
		getAppLogger: () => ({ warn: async () => undefined }),
		getBrowserAgentService: () => null,
		handleWindowZoomShortcut: () => false,
		openExternalUrl: async () => undefined,
		openLinkLabel: () => "Open",
	});

	const guest = {
		session: browserSession,
		on(event, fn) {
			guestListeners.set(event, fn);
		},
		setWindowOpenHandler() {},
		getURL: () => "https://example.com",
		close() {},
	};
	listeners.get("did-attach-webview")({}, guest);
	const onBeforeInput = guestListeners.get("before-input-event");
	assert.equal(typeof onBeforeInput, "function");

	let prevented = 0;
	onBeforeInput({ preventDefault: () => (prevented += 1) }, input({ key: "b", control: true }));
	assert.equal(prevented, 1);
	assert.deepEqual(sent, [{ channel: ipcChannels.appShortcutTriggered, payload: "toggleSidebar" }]);

	onBeforeInput({ preventDefault: () => (prevented += 1) }, input({ key: "b", control: true, isAutoRepeat: true }));
	assert.equal(prevented, 2);
	assert.equal(sent.length, 1);
});

test("useResize：blurIfInsideSidebar 只释放侧栏内焦点，外部焦点与空值不受影响", () => {
	const load = createTsSandbox({
		stubs: {
			react: { useCallback: (fn) => fn, useEffect() {}, useRef: (v) => ({ current: v }), useState: (v) => [v, () => undefined] },
			"./usePersistedPanelWidth": { usePersistedPanelWidth() {} },
		},
	});
	const { blurIfInsideSidebar } = load("src/renderer/src/hooks/useResize.ts");

	let insideBlurred = 0;
	const insideEl = {
		closest: (selector) => (selector === ".shell-panel-list" ? {} : null),
		blur: () => (insideBlurred += 1),
	};
	assert.equal(blurIfInsideSidebar(insideEl), true);
	assert.equal(insideBlurred, 1);

	let outsideBlurred = 0;
	const outsideEl = {
		closest: () => null,
		blur: () => (outsideBlurred += 1),
	};
	assert.equal(blurIfInsideSidebar(outsideEl), false);
	assert.equal(outsideBlurred, 0);

	assert.equal(blurIfInsideSidebar(null), false);
	assert.equal(blurIfInsideSidebar(undefined), false);
});

test("useSidebarToggleShortcut：enabled=true 时仅响应 toggleSidebar 并清理订阅，enabled=false 不订阅；sidebarToggleTitle 拼接键位", () => {
	let listener = null;
	let subscribes = 0;
	let unsubscribes = 0;
	let cleanup = null;
	const load = createTsSandbox({
		stubs: {
			react: {
				useEffect(effect) {
					cleanup = effect() ?? null;
				},
				useRef(initial) {
					return { current: initial };
				},
			},
			"../desktopApi": {
				desktopApi: {
					app: {
						onShortcutTriggered(cb) {
							subscribes += 1;
							listener = cb;
							return () => {
								unsubscribes += 1;
								listener = null;
							};
						},
					},
				},
			},
			"../i18n": {
				t: (key) => (key === "app.expandList" ? "展开列表" : "折叠列表"),
			},
			"./useShortcutBindings": {
				useShortcutBindings: () => ({ bindings: null, platform: "win32" }),
			},
		},
	});
	const { useSidebarToggleShortcut, sidebarToggleTitle } = load("src/renderer/src/hooks/useSidebarToggleShortcut.ts");

	let toggled = 0;
	useSidebarToggleShortcut({ enabled: false, onToggle: () => (toggled += 1) });
	assert.equal(subscribes, 0);
	assert.equal(listener, null);

	useSidebarToggleShortcut({ enabled: true, onToggle: () => (toggled += 1) });
	assert.equal(subscribes, 1);
	listener("openSearch");
	assert.equal(toggled, 0);
	listener("toggleSidebar");
	assert.equal(toggled, 1);
	cleanup();
	assert.equal(unsubscribes, 1);
	assert.equal(listener, null);

	assert.equal(sidebarToggleTitle(false, "Ctrl+B"), "折叠列表 (Ctrl+B)");
	assert.equal(sidebarToggleTitle(true, "⌘B"), "展开列表 (⌘B)");
	assert.equal(sidebarToggleTitle(false, undefined), "折叠列表");
	assert.equal(sidebarToggleTitle(true, undefined), "展开列表");
});
