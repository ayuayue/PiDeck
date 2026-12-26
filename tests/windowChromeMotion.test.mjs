import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { canAnimateBounds, easeOutCubic, lerpRect, minimizeTarget, motionFrames, shouldAnimateWindowChrome } = loadTsCommonJs("src/main/window/windowChromeMotion.ts");
const runner = readFileSync("src/main/window/windowChromeMotionRunner.ts", "utf8");
const ipc = readFileSync("src/main/ipc/systemAppIpc.ts", "utf8");

const rect = (overrides = {}) => ({ x: 100, y: 80, width: 1200, height: 800, ...overrides });

/** 加载真实 runner；开关值模拟 Electron 启动时写回的 ozone-platform。计时器不推进，只看点击当下做了什么。 */
function clickOnce({ platform = "linux", ozonePlatform = "", method = "animateWindowMinimize", args = [] }) {
	const calls = [];
	const record = (name) => () => calls.push(name);
	const load = createTsSandbox({
		stubs: {
			electron: {
				app: { commandLine: { getSwitchValue: (name) => (name === "ozone-platform" ? ozonePlatform : "") } },
				screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
			},
		},
		globals: { process: { platform, env: {}, argv: [] }, setTimeout: () => 0, clearTimeout: () => undefined },
	});
	load("src/main/linuxDisplayBackend.ts").applyLinuxDisplayBackendWorkaround();
	load("src/main/window/windowChromeMotionRunner.ts")[method](
		{
			isDestroyed: () => false,
			isMinimized: () => false,
			isMaximized: () => false,
			isFullScreen: () => false,
			getBounds: () => rect(),
			getNormalBounds: () => rect(),
			getMinimumSize: () => [880, 640],
			setMinimumSize: record("setMinimumSize"),
			setBounds: record("setBounds"),
			setOpacity: record("setOpacity"),
			minimize: record("minimize"),
			maximize: record("maximize"),
			unmaximize: record("unmaximize"),
			once: () => undefined,
			webContents: { isDestroyed: () => false, executeJavaScript: () => Promise.resolve() },
		},
		...args,
	);
	return calls;
}

test("缩放只在 Windows 和 Linux X11/XWayland 的非 e2e 会话里启用", () => {
	assert.equal(shouldAnimateWindowChrome({ e2e: false, platform: "win32", nativeWayland: false }), true);
	assert.equal(shouldAnimateWindowChrome({ e2e: false, platform: "linux", nativeWayland: false }), true);
	assert.equal(shouldAnimateWindowChrome({ e2e: false, platform: "linux", nativeWayland: true }), false);
	assert.equal(shouldAnimateWindowChrome({ e2e: true, platform: "win32", nativeWayland: false }), false);
	assert.equal(shouldAnimateWindowChrome({ e2e: false, platform: "darwin", nativeWayland: false }), false);
});

test("原生 Wayland 上直接交给系统，不改几何、最小尺寸和透明度（#765）", () => {
	assert.deepEqual(clickOnce({ ozonePlatform: "wayland" }), ["minimize"]);
	assert.deepEqual(clickOnce({ ozonePlatform: "wayland", method: "animateWindowMaximizeToggle", args: [true] }), ["maximize"]);
	assert.deepEqual(clickOnce({ ozonePlatform: "wayland", method: "animateWindowMaximizeToggle", args: [false] }), ["unmaximize"]);
});

test("X11/XWayland 与 Windows 仍先缩小再最小化", () => {
	for (const input of [{ ozonePlatform: "x11" }, { platform: "win32" }]) {
		const calls = clickOnce(input);
		assert.ok(calls.includes("setMinimumSize"), JSON.stringify(input));
		assert.ok(!calls.includes("minimize"), JSON.stringify(input));
	}
});

test("最大化或全屏不允许改 bounds", () => {
	assert.equal(canAnimateBounds({ maximized: false, fullscreen: false }), true);
	assert.equal(canAnimateBounds({ maximized: true, fullscreen: false }), false);
	assert.equal(canAnimateBounds({ maximized: false, fullscreen: true }), false);
});

test("轨迹缓出，最后一帧停在目标矩形", () => {
	assert.equal(easeOutCubic(0), 0);
	assert.equal(easeOutCubic(1), 1);
	assert.ok(easeOutCubic(0.5) > 0.5);
	const frames = motionFrames(rect(), rect({ x: 0, y: 0, width: 1600, height: 900 }));
	assert.equal(frames.length, 8);
	assert.deepEqual({ ...frames.at(-1) }, { x: 0, y: 0, width: 1600, height: 900 });
	assert.ok(frames[0].width > 1200 && frames[0].width < frames.at(-1).width);
});

test("最小化缩向工作区底边中点，而不是停在原位", () => {
	const from = rect();
	const target = minimizeTarget(from, { x: 0, y: 0, width: 1920, height: 1080 });
	assert.ok(target.width < from.width / 2);
	assert.ok(target.height < from.height / 2);
	assert.ok(target.y + target.height > 1000);
	assert.ok(Math.abs(target.x + target.width / 2 - 960) < 2);
});

test("插值结果是整数矩形", () => {
	const mid = lerpRect(rect({ x: 1, width: 10 }), rect({ x: 4, width: 13 }), 0.5);
	for (const value of Object.values(mid)) assert.equal(value, Math.round(value));
});

test("按钮走动画，结束时仍把系统态交回去", () => {
	assert.match(ipc, /animateWindowMinimize\(win\)/);
	assert.match(ipc, /animateWindowMaximizeToggle\(win, nextMaximized\)/);
	assert.match(ipc, /emitMaximizedState\(win, nextMaximized\)/);
	assert.doesNotMatch(ipc, /ipcChannels\.appWindowMinimize[\s\S]{0,180}win\.minimize\(\)/);
	assert.match(runner, /canAnimateBounds\(\{ maximized: win\.isMaximized\(\), fullscreen: win\.isFullScreen\(\) \}\)/);
	assert.match(runner, /applyBounds\(win, from\)/);
	assert.match(runner, /win\.maximize\(\)/);
	assert.match(runner, /win\.minimize\(\)/);
	assert.match(runner, /setMinimumSize\(minWidth \|\| MIN_WINDOW_WIDTH, minHeight \|\| MIN_WINDOW_HEIGHT\)/);
	assert.match(runner, /freezeRendererLayout\(win\)/);
	assert.match(runner, /unfreezeRendererLayout\(win\)/);
	assert.match(runner, /executeJavaScript/);
	assert.match(runner, /WINDOW_CHROME_MOTION_MS/);
	assert.match(runner, /pideck-chrome-motion-end/);
});
