import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const CLASSIC = "classic.png";
const CLASSIC_MAC = "classic-mac.png";
const CLASSIC_WINDOWS = "classic-windows.png";
const PADDED = "pi-tui.png";
const MAC = "pi-tui-mac.png";
const WINDOWS = "pi-tui-windows.png";
const CLASSIC_TRAY = "classic-tray.png";
const CLASSIC_TRAY_DARK = "classic-tray-dark.png";
const TUI_TRAY = "pi-tui-tray.png";

/** 隔离 Electron 读图边界，实际执行生产解析器及 LogoStyle 回落逻辑。 */
function createHarness(platform, { customEmpty = false, builtinEmpty = false, darkSystem = false, darkApp = false } = {}) {
	const paths = [];
	const nativeTheme = { shouldUseDarkColorsForSystemIntegratedUI: darkSystem, shouldUseDarkColors: darkApp };
	const createImage = (source, empty) => ({ source, isEmpty: () => empty, resize: (size) => ({ source, size }) });
	const customImage = createImage("custom", customEmpty);
	const module = loadTsCommonJs("src/main/appWindowLogo.ts", {
		stubs: {
			electron: {
				app: {},
				nativeTheme,
				nativeImage: {
					createFromPath: (source) => {
						paths.push(source);
						return createImage(source, builtinEmpty);
					},
					createFromDataURL: () => customImage,
				},
			},
			"../../build/icon.png?asset": CLASSIC,
			"../../build/icons/512x512.png?asset": "pd-linux",
			"../../build/icon-pideck-mac.png?asset": "pd-mac",
			"../../build/icon-pideck-windows.ico?asset&asarUnpack": "pd-windows.ico",
			"../../build/icon-pideck-tray.png?asset": "pd-tray",
			"../../build/icon-pideck-tray.ico?asset&asarUnpack": "pd-tray.ico",
			"../../build/icon-pideck-tray-dark.ico?asset&asarUnpack": "pd-tray-dark.ico",
			"../../build/icon-pideck-tray-dark.png?asset": "pd-tray-dark",
			"../../build/icon-classic-mac.png?asset": CLASSIC_MAC,
			"../../build/icon-classic-windows.png?asset": CLASSIC_WINDOWS,
			"../../build/icon-pi-tui.png?asset": PADDED,
			"../../build/icon-pi-tui-mac.png?asset": MAC,
			"../../build/icon-pi-tui-windows.png?asset": WINDOWS,
			"../../build/icon-classic-tray.png?asset": CLASSIC_TRAY,
			"../../build/icon-classic-tray-dark.png?asset": CLASSIC_TRAY_DARK,
			"../../build/icon-pi-tui-tray.png?asset": TUI_TRAY,
			"./logging/sharedLogger": { getAppLogger: () => null },
		},
		globals: { process: { platform } },
	});
	return { ...module, paths, customImage, nativeTheme };
}

test("Windows 默认与旧设置回落使用像素对齐多尺寸 PD ICO", () => {
	const harness = createHarness("win32");
	for (const style of ["pideck", undefined, null, "unknown"]) {
		const entry = harness.resolveLogoImage(style);
		assert.equal(entry.resolved, "pideck");
		assert.equal(entry.image.source, "pd-windows.ico");
	}
});

test("macOS 使用 Dock 专用图标，Linux 继续使用原有留白的图标", () => {
	assert.equal(createHarness("darwin").resolveLogoImage(undefined).image.source, "pd-mac");
	assert.equal(createHarness("linux").resolveLogoImage(undefined).image.source, "pd-linux");
	assert.equal(createHarness("win32").resolveLogoImage("pi-tui").image.source, WINDOWS);
	assert.equal(createHarness("darwin").resolveLogoImage("pi-tui").image.source, MAC);
	assert.equal(createHarness("linux").resolveLogoImage("pi-tui").image.source, PADDED);
});

test("经典标使用对应平台资源，自定义图片保持原样", () => {
	for (const platform of ["win32", "darwin", "linux"]) {
		const harness = createHarness(platform);
		const expectedClassic = { win32: CLASSIC_WINDOWS, darwin: CLASSIC_MAC, linux: CLASSIC }[platform];
		assert.equal(harness.resolveLogoImage("classic").image.source, expectedClassic);
		const custom = harness.resolveLogoImage("custom", "data:image/png;base64,custom");
		assert.equal(custom.resolved, "custom");
		assert.equal(custom.image, harness.customImage);
		assert.deepEqual(harness.paths, [expectedClassic], "custom image must not be replaced by a platform asset");
	}
});

test("Windows 自定义图片缺失或解码失败时回落到像素对齐默认 ICO", () => {
	for (const source of [undefined, "", "https://example.com/logo.png", "data:image/png;base64,broken"]) {
		const harness = createHarness("win32", { customEmpty: true });
		const entry = harness.resolveLogoImage("custom", source);
		assert.equal(entry.resolved, "pideck");
		assert.equal(entry.image.source, "pd-windows.ico");
	}
});

test("所有平台的托盘使用透明底专用资源，不再复用窗口底板", () => {
	for (const platform of ["win32", "darwin", "linux"]) {
		const harness = createHarness(platform);
		assert.equal(harness.resolveLogoImage("classic", undefined, "tray").image.source, CLASSIC_TRAY);
		assert.equal(harness.resolveLogoImage("pi-tui", undefined, "tray").image.source, TUI_TRAY);
		for (const style of ["pideck", undefined, "unknown"]) {
			assert.equal(harness.resolveLogoImage(style, undefined, "tray").image.source, platform === "win32" ? "pd-tray.ico" : "pd-tray");
		}
	}
});

test("经典托盘标随系统托盘明暗选色，不误跟随 Windows 应用主题", () => {
	for (const darkApp of [false, true]) {
		const dark = createHarness("win32", { darkSystem: true, darkApp });
		assert.equal(dark.resolveLogoImage("classic", undefined, "tray").image.source, CLASSIC_TRAY_DARK);
		const light = createHarness("win32", { darkSystem: false, darkApp });
		assert.equal(light.resolveLogoImage("classic", undefined, "tray").image.source, CLASSIC_TRAY);
	}
});

test("托盘自定义图片保持原样，图片无效时回落到透明底默认标", () => {
	const harness = createHarness("win32");
	assert.equal(harness.resolveLogoImage("custom", "data:image/png;base64,custom", "tray").image, harness.customImage);
	const invalid = createHarness("win32", { customEmpty: true });
	assert.equal(invalid.resolveLogoImage("custom", "data:image/png;base64,broken", "tray").image.source, "pd-tray.ico");
});

test("切换 Logo 只给托盘设置透明底 16px 图，不改变窗口资源", () => {
	const harness = createHarness("win32");
	let trayImage;
	let windowImage;
	harness.applyTrayLogoStyle("pi-tui", () => ({ isDestroyed: () => false, setImage: (image) => (trayImage = image) }));
	harness.applyWindowLogoStyle("pi-tui", () => ({ isDestroyed: () => false, setIcon: (image) => (windowImage = image) }));
	assert.equal(trayImage.source, TUI_TRAY);
	assert.equal(trayImage.size.width, 16);
	assert.equal(trayImage.size.height, 16);
	assert.equal(windowImage.source, WINDOWS);
});

test("首次创建托盘也使用透明底资源", () => {
	const harness = createHarness("win32");
	const created = [];
	const settings = { logoStyle: "pideck" };
	let onThemeUpdated;
	let cleanup;
	let themeListenerRemoved = false;
	harness.nativeTheme.on = (event, listener) => {
		assert.equal(event, "updated");
		onThemeUpdated = listener;
	};
	harness.nativeTheme.removeListener = (event, listener) => {
		assert.equal(event, "updated");
		assert.equal(listener, onThemeUpdated);
		themeListenerRemoved = true;
	};
	class FakeTray {
		constructor(image) {
			this.image = image;
			created.push(this);
		}
		setImage(image) {
			this.image = image;
		}
		isDestroyed() {
			return false;
		}
		destroy() {}
		setToolTip() {}
		on() {}
		setContextMenu() {}
	}
	const { setupTray } = loadTsCommonJs("src/main/window/tray.ts", {
		stubs: {
			electron: { app: { getVersion: () => "test" }, nativeTheme: harness.nativeTheme, Tray: FakeTray, Menu: { buildFromTemplate: (template) => template } },
			"../../../build/icon-pideck-tray.png?asset": "pd-tray",
			"../appWindowLogo": harness,
			"../fs/openPath": { openSystemPath: () => {} },
			"../tray/trayRegistrationVerify": {},
			"../tray/trayMenuTemplate": { buildTrayMenuTemplate: () => [], TRAY_RECENT_PROJECTS_LIMIT: 5 },
		},
		globals: { process: { platform: "win32" } },
	});
	setupTray({
		settings: () => settings,
		projectStore: () => ({ list: () => [], onChanged: () => () => {} }),
		quitCleanup: () => ({ register: (name, handler) => (cleanup = handler) }),
	});
	assert.equal(created.length, 1);
	assert.equal(created[0].image.source, "pd-tray.ico");
	assert.equal(created[0].image.size, undefined, "首建不得把多尺寸 ICO 压成 16px");
	settings.logoStyle = "classic";
	harness.nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = true;
	onThemeUpdated();
	assert.equal(created[0].image.source, CLASSIC_TRAY_DARK, "theme changes must use current settings, not the startup logo");
	settings.logoStyle = "pideck";
	onThemeUpdated();
	assert.equal(created[0].image.source, "pd-tray-dark.ico");
	assert.equal(created[0].image.size, undefined, "切换主题后也应保留原始 ICO");
	cleanup();
	assert.equal(themeListenerRemoved, true);
});

test("平台图标资源缺失时保持现有图标", () => {
	const harness = createHarness("win32", { builtinEmpty: true });
	assert.equal(harness.resolveLogoImage("pi-tui"), null);
});
