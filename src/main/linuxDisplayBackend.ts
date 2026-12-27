import { app } from "electron";
import { spawn } from "node:child_process";

type DisplayBackendInput = {
	platform?: NodeJS.Platform | "linux";
	env?: NodeJS.ProcessEnv;
	argv?: string[];
	/**
	 * 桌面宠物是否启用（启动时快照）。宠物依赖 X11 的绝对窗口定位，
	 * 是应用 XWayland 兼容层的唯一理由；未启用时不得强制 XWayland（#108）。
	 */
	petEnabled?: boolean;
	/** Electron 在脚本执行前写回的 ozone-platform。空或 auto 表示没有明确选定。 */
	launchOzonePlatform?: string;
};

type CommandLineSwitch = {
	name: string;
	value?: string;
};

type RelaunchPlan = {
	execPath: string;
	args: string[];
};

const BACKEND_ENV = "PIDECK_LINUX_DISPLAY_BACKEND";
const DISABLE_GPU_ENV = "PIDECK_LINUX_DISABLE_GPU";
/** 自重启标记：带着它仍未选中 X11 时不再重启，避免环境拒绝参数后无限拉起。 */
const RELAUNCH_ARG = "--pideck-display-backend-relaunched";

/** Electron 启动时选定的 ozone 后端，由 applyLinuxDisplayBackendWorkaround 记录。 */
let launchOzonePlatform = "";

function normalizeBackend(value: string | undefined) {
	return value?.trim().toLowerCase();
}

function hasArg(argv: string[], name: string) {
	return argv.some((arg) => arg === name || arg.startsWith(`${name}=`));
}

function isWaylandSession(env: NodeJS.ProcessEnv) {
	return normalizeBackend(env.XDG_SESSION_TYPE) === "wayland" || Boolean(env.WAYLAND_DISPLAY);
}

function shouldDisableGpuForXWayland(env: NodeJS.ProcessEnv) {
	return normalizeBackend(env[DISABLE_GPU_ENV]) !== "0";
}

/**
 * Ubuntu/GNOME defaults to Wayland, but Electron 38 cannot freely position
 * BrowserWindow instances there. The desktop pet depends on absolute window
 * coordinates for initial placement, dragging and patrol, so prefer XWayland
 * when the session exposes a DISPLAY server.
 *
 * 见 #108：Electron 38 在 GNOME/Wayland 上强制 XWayland 会导致主窗口不可见，
 * 而兼容层的唯一收益是宠物的自由定位，因此默认不再无条件应用：
 * `PIDECK_LINUX_DISPLAY_BACKEND=wayland` 强制原生 Wayland；`=x11` 强制 XWayland；
 * 未设置时仅当桌面宠物已启用（petEnabled）才应用，未启用宠物的用户走原生
 * Wayland，宠物按 PetWindowCaps 探测结果降级为圆角小窗。
 */
export function getLinuxDisplayBackendSwitches(input: DisplayBackendInput = {}): CommandLineSwitch[] {
	const platform = input.platform ?? process.platform;
	const env = input.env ?? process.env;
	const argv = input.argv ?? process.argv;
	if (platform !== "linux") return [];

	const requestedBackend = normalizeBackend(env[BACKEND_ENV]);
	if (requestedBackend === "wayland") return [];
	if (hasArg(argv, "--ozone-platform") || hasArg(argv, "--ozone-platform-hint")) {
		return [];
	}

	// 默认仅宠物启用时才强制 XWayland；显式 =x11 视为无条件开启。
	if (requestedBackend !== "x11" && input.petEnabled !== true) return [];

	const hasXWaylandDisplay = Boolean(env.DISPLAY);
	if (!isWaylandSession(env) || !hasXWaylandDisplay) return [];

	const switches = [{ name: "ozone-platform", value: "x11" }];
	if (!hasArg(argv, "--log-level")) {
		switches.push({ name: "log-level", value: "3" });
	}
	return switches;
}

/**
 * 主进程脚本执行前 Electron 已经选定后端。此时 appendSwitch 只改开关值，
 * GPU 进程会拿到 x11、主进程仍走原生 Wayland，窗口不出现（#797）。
 * 需要 X11 且启动时没选中时，带 --ozone-platform=x11 重新拉起，让主进程从一开始就走 XWayland。
 */
export function planLinuxDisplayBackendRelaunch(input: DisplayBackendInput & { execPath?: string; argv?: string[] } = {}): RelaunchPlan | null {
	const switches = getLinuxDisplayBackendSwitches(input);
	if (!switches.some((item) => item.name === "ozone-platform" && item.value === "x11")) return null;
	const argv = input.argv ?? process.argv;
	const launchBackend = normalizeBackend(input.launchOzonePlatform);
	if (launchBackend === "x11" || hasArg(argv, RELAUNCH_ARG)) return null;

	const args = argv.slice(1).filter((arg) => arg !== RELAUNCH_ARG && arg !== "--ozone-platform" && !arg.startsWith("--ozone-platform=") && arg !== "--disable-gpu");
	args.push("--ozone-platform=x11", RELAUNCH_ARG);
	if (switches.some((item) => item.name === "log-level") && !hasArg(args, "--log-level")) {
		args.push("--log-level=3");
	}
	if (shouldDisableGpuForXWayland(input.env ?? process.env) && !hasArg(args, "--disable-gpu")) {
		args.push("--disable-gpu");
	}
	return { execPath: input.execPath ?? process.execPath, args };
}

export function applyLinuxDisplayBackendWorkaround(petEnabled?: boolean, relaunch: (plan: RelaunchPlan) => boolean | void = defaultRelaunch) {
	// Electron 在主进程脚本执行前就选定后端，并把结果写回 ozone-platform 开关（没传参数时也有值）。
	// 之后 appendSwitch 只改开关、不换主进程已选定的后端，所以要在追加 x11 之前取快照。
	launchOzonePlatform = normalizeBackend(app.commandLine.getSwitchValue("ozone-platform")) ?? "";
	const plan = planLinuxDisplayBackendRelaunch({ petEnabled, launchOzonePlatform });
	if (plan) {
		const replaced = relaunch(plan);
		if (replaced !== false) return;
	}
	const switches = getLinuxDisplayBackendSwitches({ petEnabled });
	// 启动时已选中 X11，或上一轮重启没能选中时，不再改开关：改开关换不了后端，只会让 GPU 与主进程不一致。
	// 关 GPU 走重启参数里的 --disable-gpu，不在这一轮补调，否则会作用到仍停在 Wayland 的进程。
	if (launchOzonePlatform === "x11" || hasArg(process.argv, RELAUNCH_ARG)) return;
	for (const item of switches) {
		if (item.value === undefined) app.commandLine.appendSwitch(item.name);
		else app.commandLine.appendSwitch(item.name, item.value);
	}
}

function defaultRelaunch(plan: RelaunchPlan): boolean {
	// 不用 app.relaunch()：它会把本进程的 Chromium 开关再拼进命令行，可能把刚指定的 x11 冲掉。
	// 必须在抢单实例锁之前退出，否则替代进程会被同版本锁直接判成次实例。
	// spawn 失败就留在当前进程：没有替代进程时退出，用户会看到图标点了没窗口。
	try {
		const child = spawn(plan.execPath, plan.args, { detached: true, stdio: "ignore" });
		child.unref();
		child.on("error", () => {
			/* 异步启动失败时进程已经退出，这里只避免未处理的 error 事件。 */
		});
		app.exit(0);
		return true;
	} catch {
		return false;
	}
}

export function isUsingLinuxXWaylandWorkaround(petEnabled?: boolean) {
	return getLinuxDisplayBackendSwitches({ petEnabled }).some((item) => item.name === "ozone-platform" && item.value === "x11");
}

/** 窗口是否跑在原生 Wayland 上（XWayland 与 X11 返回 false）。 */
export function isNativeWaylandBackend() {
	if (launchOzonePlatform && launchOzonePlatform !== "auto") return launchOzonePlatform === "wayland";
	// 兜底：Electron 没有回写明确后端时，按最终开关和会话环境推断。
	if (process.platform !== "linux") return false;
	return normalizeBackend(app.commandLine.getSwitchValue("ozone-platform")) !== "x11" && isWaylandSession(process.env);
}
