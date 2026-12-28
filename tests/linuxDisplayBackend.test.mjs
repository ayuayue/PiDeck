import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

function loadModule(mockProcess = {}, launchOzonePlatform = "", spawnImpl) {
	const source = readFileSync("src/main/linuxDisplayBackend.ts", "utf8");
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	});
	const appendedSwitches = [];
	const switches = { "ozone-platform": launchOzonePlatform };
	const spawned = [];
	const exitCalls = [];
	let disableHardwareAccelerationCalls = 0;
	const sandbox = {
		exports: {},
		process: {
			platform: "linux",
			env: {},
			argv: [],
			execPath: "/usr/bin/pideck",
			...mockProcess,
		},
		require: (id) => {
			if (id === "electron") {
				return {
					app: {
						disableHardwareAcceleration: () => {
							disableHardwareAccelerationCalls++;
						},
						commandLine: {
							appendSwitch: (name, value) => {
								appendedSwitches.push({ name, value });
								switches[name] = value ?? "";
							},
							getSwitchValue: (name) => switches[name] ?? "",
						},
						exit: (code) => {
							exitCalls.push(code);
						},
					},
				};
			}
			if (id === "node:child_process") {
				return {
					spawn:
						spawnImpl ??
						((command, args, options) => {
							spawned.push({ command, args, options });
							return { unref() {}, on() {} };
						}),
				};
			}
			return require(id);
		},
	};
	vm.runInNewContext(outputText, sandbox, {
		filename: "linuxDisplayBackend.ts",
	});
	return {
		...sandbox.exports,
		appendedSwitches,
		spawned,
		exitCalls,
		getDisableHardwareAccelerationCalls: () => disableHardwareAccelerationCalls,
	};
}

test("uses X11 ozone backend on Linux Wayland when the desktop pet is enabled", () => {
	const { getLinuxDisplayBackendSwitches } = loadModule();

	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "linux",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
					},
					argv: [],
					petEnabled: true,
				}),
			),
		),
		[
			{ name: "ozone-platform", value: "x11" },
			{ name: "log-level", value: "3" },
		],
	);
});

test("does not force X11 by default when the desktop pet is disabled (#108)", () => {
	const { getLinuxDisplayBackendSwitches } = loadModule();

	// 未传 petEnabled（默认未启用宠物）时，即使处于 Wayland + XWayland 环境
	// 也不得强制 ozone-platform=x11，否则主窗口在部分 GNOME/Wayland 环境不可见。
	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "linux",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
					},
					argv: [],
				}),
			),
		),
		[],
	);
	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "linux",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
					},
					argv: [],
					petEnabled: false,
				}),
			),
		),
		[],
	);
});

test("forces X11 without the pet when the backend is explicitly set to x11", () => {
	const { getLinuxDisplayBackendSwitches } = loadModule();

	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "linux",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
						PIDECK_LINUX_DISPLAY_BACKEND: "x11",
					},
					argv: [],
				}),
			),
		),
		[
			{ name: "ozone-platform", value: "x11" },
			{ name: "log-level", value: "3" },
		],
	);
});

test("does not force X11 when user opts into native Wayland", () => {
	const { getLinuxDisplayBackendSwitches } = loadModule();

	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "linux",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
						PIDECK_LINUX_DISPLAY_BACKEND: "wayland",
					},
					argv: [],
					petEnabled: true,
				}),
			),
		),
		[],
	);
});

test("does not override an explicit ozone platform argument", () => {
	const { getLinuxDisplayBackendSwitches } = loadModule();

	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "linux",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
					},
					argv: ["pideck", "--ozone-platform=wayland"],
					petEnabled: true,
				}),
			),
		),
		[],
	);
});

test("does not force X11 outside Linux", () => {
	const { getLinuxDisplayBackendSwitches } = loadModule();

	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				getLinuxDisplayBackendSwitches({
					platform: "darwin",
					env: {
						XDG_SESSION_TYPE: "wayland",
						WAYLAND_DISPLAY: "wayland-0",
						DISPLAY: ":0",
					},
					argv: [],
					petEnabled: true,
				}),
			),
		),
		[],
	);
});

const waylandEnv = {
	XDG_SESSION_TYPE: "wayland",
	WAYLAND_DISPLAY: "wayland-0",
	DISPLAY: ":0",
};

test("relaunches with an X11 ozone argument when the launch backend is not X11 (#797)", () => {
	const { applyLinuxDisplayBackendWorkaround, appendedSwitches, spawned, exitCalls, getDisableHardwareAccelerationCalls } = loadModule(
		{
			platform: "linux",
			env: waylandEnv,
			argv: ["/usr/bin/pideck", "--user-data-dir=/tmp/pideck"],
			execPath: "/usr/bin/pideck",
		},
		"wayland",
	);

	applyLinuxDisplayBackendWorkaround(true);

	assert.deepEqual(appendedSwitches, []);
	assert.equal(getDisableHardwareAccelerationCalls(), 0);
	assert.deepEqual(exitCalls, [0]);
	assert.equal(spawned.length, 1);
	assert.equal(spawned[0].command, "/usr/bin/pideck");
	assert.equal(spawned[0].options.detached, true);
	assert.equal(spawned[0].options.stdio, "ignore");
	assert.deepEqual(spawned[0].args, ["--user-data-dir=/tmp/pideck", "--ozone-platform=x11", "--pideck-display-backend-relaunched", "--log-level=3", "--disable-gpu"]);
});

test("does not relaunch again when the previous restart already requested X11", () => {
	const { applyLinuxDisplayBackendWorkaround, appendedSwitches, spawned, exitCalls, getDisableHardwareAccelerationCalls } = loadModule(
		{
			platform: "linux",
			env: waylandEnv,
			argv: ["/usr/bin/pideck", "--ozone-platform=x11", "--pideck-display-backend-relaunched"],
		},
		"wayland",
	);

	applyLinuxDisplayBackendWorkaround(true);

	assert.deepEqual(spawned, []);
	assert.deepEqual(exitCalls, []);
	assert.deepEqual(appendedSwitches, []);
	// 上一轮没能把主进程选到 X11，再关 GPU 也换不了后端。
	assert.equal(getDisableHardwareAccelerationCalls(), 0);
});

test("does not exit when the replacement process cannot be spawned (#797)", () => {
	const { applyLinuxDisplayBackendWorkaround, exitCalls, appendedSwitches } = loadModule(
		{
			platform: "linux",
			env: waylandEnv,
			argv: ["/usr/bin/pideck"],
			execPath: "/usr/bin/pideck",
		},
		"wayland",
		() => {
			throw new Error("spawn failed");
		},
	);

	applyLinuxDisplayBackendWorkaround(true);

	assert.deepEqual(exitCalls, []);
	assert.deepEqual(appendedSwitches, [
		{ name: "ozone-platform", value: "x11" },
		{ name: "log-level", value: "3" },
	]);
});

test("keeps an explicit Chromium log level when relaunching onto X11", () => {
	const { planLinuxDisplayBackendRelaunch } = loadModule();

	assert.deepEqual(
		JSON.parse(
			JSON.stringify(
				planLinuxDisplayBackendRelaunch({
					platform: "linux",
					env: waylandEnv,
					argv: ["/usr/bin/pideck", "--log-level=2"],
					execPath: "/usr/bin/pideck",
					petEnabled: true,
					launchOzonePlatform: "wayland",
				}),
			),
		),
		{
			execPath: "/usr/bin/pideck",
			args: ["--log-level=2", "--ozone-platform=x11", "--pideck-display-backend-relaunched", "--disable-gpu"],
		},
	);
});

test("disables GPU through the relaunch argument, not the current Wayland process (#797)", () => {
	const { applyLinuxDisplayBackendWorkaround, spawned, getDisableHardwareAccelerationCalls } = loadModule(
		{
			platform: "linux",
			env: waylandEnv,
			argv: ["/usr/bin/pideck"],
			execPath: "/usr/bin/pideck",
		},
		"wayland",
	);

	applyLinuxDisplayBackendWorkaround(true);

	assert.equal(getDisableHardwareAccelerationCalls(), 0);
	assert.equal(spawned[0].args.includes("--disable-gpu"), true);
});

test("keeps hardware acceleration when Linux GPU disable is opted out", () => {
	const { applyLinuxDisplayBackendWorkaround, getDisableHardwareAccelerationCalls, spawned } = loadModule(
		{
			platform: "linux",
			env: {
				...waylandEnv,
				PIDECK_LINUX_DISABLE_GPU: "0",
			},
			argv: ["pideck", "--ozone-platform=x11"],
		},
		"x11",
	);

	applyLinuxDisplayBackendWorkaround(true);

	assert.deepEqual(spawned, []);
	assert.equal(getDisableHardwareAccelerationCalls(), 0);
});

test("applies nothing and keeps GPU acceleration when the pet is disabled (#108)", () => {
	const { applyLinuxDisplayBackendWorkaround, appendedSwitches, getDisableHardwareAccelerationCalls } = loadModule({
		platform: "linux",
		env: {
			XDG_SESSION_TYPE: "wayland",
			WAYLAND_DISPLAY: "wayland-0",
			DISPLAY: ":0",
		},
		argv: ["pideck"],
	});

	// 默认（未启用宠物）不得改动任何 Chromium 启动参数。
	applyLinuxDisplayBackendWorkaround();

	assert.deepEqual(appendedSwitches, []);
	assert.equal(getDisableHardwareAccelerationCalls(), 0);
});

test("reports native Wayland from the backend Electron resolved at launch (#765)", () => {
	const launchedOn = (platform, ozonePlatform) => {
		const { applyLinuxDisplayBackendWorkaround, isNativeWaylandBackend } = loadModule({ platform }, ozonePlatform);
		applyLinuxDisplayBackendWorkaround();
		return isNativeWaylandBackend();
	};
	assert.equal(launchedOn("linux", "wayland"), true);
	assert.equal(launchedOn("linux", "x11"), false);
	assert.equal(launchedOn("win32", ""), false);
});

test("a late X11 request does not hide the native Wayland backend selected at launch (#797)", () => {
	const { applyLinuxDisplayBackendWorkaround, appendedSwitches, isNativeWaylandBackend, spawned } = loadModule(
		{
			platform: "linux",
			env: waylandEnv,
			argv: ["pideck", "--ozone-platform=x11", "--pideck-display-backend-relaunched"],
		},
		"wayland",
	);

	applyLinuxDisplayBackendWorkaround(true);

	assert.deepEqual(spawned, []);
	assert.deepEqual(appendedSwitches, []);
	assert.equal(isNativeWaylandBackend(), true);
});

test("falls back to the final switch and the session when Electron reports no clear backend", () => {
	const wayland = { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" };
	const launchedOn = ({ platform = "linux", env = wayland, ozonePlatform = "", petEnabled = false }) => {
		const { applyLinuxDisplayBackendWorkaround, isNativeWaylandBackend } = loadModule({ platform, env, argv: ["pideck"] }, ozonePlatform);
		applyLinuxDisplayBackendWorkaround(petEnabled);
		return isNativeWaylandBackend();
	};

	for (const ozonePlatform of ["", "auto", " Auto "]) {
		assert.equal(launchedOn({ ozonePlatform }), true);
		assert.equal(launchedOn({ ozonePlatform, env: { WAYLAND_DISPLAY: "wayland-0" } }), true);
		assert.equal(launchedOn({ ozonePlatform, env: { XDG_SESSION_TYPE: "x11", DISPLAY: ":0" } }), false);
		assert.equal(launchedOn({ ozonePlatform, petEnabled: true }), true); // 未选中 X11 时重启，本进程后端仍是启动快照
		assert.equal(launchedOn({ ozonePlatform, platform: "win32" }), false);
	}
	// 明确值优先于会话环境，并忽略大小写
	assert.equal(launchedOn({ ozonePlatform: "Wayland", env: { DISPLAY: ":0" } }), true);
	assert.equal(launchedOn({ ozonePlatform: "X11" }), false);
});
