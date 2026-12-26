/**
 * Linux 通知主进程宿主客户端：用独立 Node 进程（resources/linux-notification-host.mjs）异步走 D-Bus
 * 发 freedesktop 通知，彻底避开 Electron 主线程 `Notification.show()` 同步等待 libnotify 造成的 3–4s 卡顿。
 *
 * 铁律：Linux 接管后绝不回退 `input.fallbackShow()`。失败只回调 `onFailed`（由调用方记日志，
 * 应用内时间线/气泡已经展示结果）并走连续失败熔断，否则慢通知服务会让用户每完成一个任务卡一次。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { sanitizePiChildEnv } from "../pi/piLocator/piLaunchEnv";
import { clampNotificationBody, clampNotificationTitle } from "./notificationText";

export const LINUX_TOAST_PROTOCOL_VERSION = 1;

const DEFAULT_BOOT_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 3_500;
const DEFAULT_NOTIFY_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_PENDING = 64;
const MAX_CLICKS = 64;
const MAX_LINE_CHARS = 64 * 1024;
const MAX_ACTION_LABEL_CHARS = 64;
const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 30_000;

export type LinuxToastInput = {
	title: string;
	body: string;
	actionLabel?: string;
	onClick: () => void;
	onFailed?: (error: string) => void;
};

export type LinuxHostEvent = { type: "ready" } | { type: "shown" | "activated" | "closed"; id: string } | { type: "failed"; id: string; message: string } | { type: "fatal"; message: string } | { type: "invalid-protocol" } | { type: "ignore" };

export function parseLinuxHostEvent(line: string): LinuxHostEvent {
	if (!line.trim()) return { type: "ignore" };
	let raw: unknown;
	try {
		raw = JSON.parse(line);
	} catch {
		return { type: "ignore" };
	}
	if (!raw || typeof raw !== "object") return { type: "ignore" };
	const record = raw as Record<string, unknown>;
	if (record.type === "ready") {
		return record.protocolVersion === LINUX_TOAST_PROTOCOL_VERSION ? { type: "ready" } : { type: "invalid-protocol" };
	}
	if ((record.type === "shown" || record.type === "activated" || record.type === "closed") && typeof record.id === "string" && record.id) {
		return { type: record.type, id: record.id };
	}
	if (record.type === "failed" && typeof record.id === "string" && record.id) {
		return { type: "failed", id: record.id, message: typeof record.message === "string" ? record.message : "linux toast failed" };
	}
	if (record.type === "fatal") {
		return { type: "fatal", message: typeof record.message === "string" ? record.message : "linux toast fatal" };
	}
	return { type: "ignore" };
}

/** 只在 Linux 的真实 Electron 主进程接管；Node 单测不接管，交给 fallbackShow。 */
export function shouldUseLinuxToastHost(env: { platform: string; electron?: string } = { platform: process.platform, electron: process.versions.electron }): boolean {
	return env.platform === "linux" && Boolean(env.electron);
}

export function resolveLinuxToastHostScript(paths: { isPackaged: boolean; resourcesPath?: string; appPath: string }): string {
	return paths.isPackaged ? join(paths.resourcesPath ?? "", "linux-notification-host.mjs") : join(paths.appPath, "resources", "linux-notification-host.mjs");
}

/**
 * 复用 pi 子进程 env 消毒（剔除 ELECTRON_* 注入、API key 等），但保留 D-Bus 会话地址与桌面身份。
 * `CHROME_DESKTOP` 被通用消毒当 CHROME_ 前缀删掉，提前取出回填用于 desktop-entry hint；
 * `ELECTRON_RUN_AS_NODE=1` 在消毒后写入，并删 `NODE_OPTIONS` / `NODE_PATH` 防外部 loader 劫持通知侧车。
 */
export function buildLinuxToastChildEnv(baseEnv: NodeJS.ProcessEnv, notifyTimeoutMs: number): NodeJS.ProcessEnv {
	const desktopEntry = baseEnv.CHROME_DESKTOP;
	const env = sanitizePiChildEnv(baseEnv);
	if (desktopEntry) env.CHROME_DESKTOP = desktopEntry;
	delete env.NODE_OPTIONS;
	delete env.NODE_PATH;
	env.ELECTRON_RUN_AS_NODE = "1";
	env.NODE_NO_WARNINGS = "1";
	env.PIDECK_TOAST_NOTIFY_TIMEOUT_MS = String(notifyTimeoutMs);
	return env;
}

export type LinuxToastLaunch = { command: string; args: string[]; env: NodeJS.ProcessEnv };

export type LinuxToastHostOptions = {
	spawnImpl?: typeof spawn;
	getPaths?: () => { isPackaged: boolean; resourcesPath?: string; appPath: string };
	existsSyncImpl?: (path: string) => boolean;
	execPath?: string;
	baseEnv?: NodeJS.ProcessEnv;
	resolveLaunch?: () => LinuxToastLaunch;
	bootTimeoutMs?: number;
	requestTimeoutMs?: number;
	notifyTimeoutMs?: number;
	maxPending?: number;
	failureThreshold?: number;
	cooldownMs?: number;
	now?: () => number;
	hookProcessExit?: boolean;
};

type RequestEntry = {
	id: string;
	input: LinuxToastInput;
	sent: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

function errorMessage(error: unknown): string {
	return String(error instanceof Error ? error.message : error).slice(0, 200);
}

/** 入口统一按码点截断，保证单行 JSON 远低于侧车 64 KiB stdin 单行上限（不拆 emoji）。 */
function normalizeToastInput(input: LinuxToastInput): LinuxToastInput {
	const actionLabel = input.actionLabel ? Array.from(input.actionLabel) : undefined;
	return {
		...input,
		title: clampNotificationTitle(input.title ?? ""),
		body: clampNotificationBody(input.body ?? ""),
		...(actionLabel ? { actionLabel: actionLabel.length > MAX_ACTION_LABEL_CHARS ? actionLabel.slice(0, MAX_ACTION_LABEL_CHARS).join("") : input.actionLabel } : {}),
	};
}

function safeFailed(input: LinuxToastInput, reason: string): void {
	try {
		input.onFailed?.(reason);
	} catch {
		// 通知日志回调抛错不得影响主流程
	}
}

export function createLinuxToastHost(options: LinuxToastHostOptions = {}) {
	const spawnImpl = options.spawnImpl ?? spawn;
	const execPath = options.execPath ?? process.execPath;
	const baseEnv = options.baseEnv ?? process.env;
	const existsSyncImpl = options.existsSyncImpl ?? existsSync;
	const bootTimeoutMs = options.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS;
	const notifyTimeoutMs = options.notifyTimeoutMs ?? DEFAULT_NOTIFY_TIMEOUT_MS;
	const requestTimeoutMs = options.requestTimeoutMs ?? (options.notifyTimeoutMs !== undefined ? notifyTimeoutMs + 1_500 : DEFAULT_REQUEST_TIMEOUT_MS);
	const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
	const failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
	const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
	const now = options.now ?? Date.now;

	let child: ChildProcessWithoutNullStreams | null = null;
	let ready = false;
	let stopping = false;
	let stdoutBuf = "";
	let readyTimer: ReturnType<typeof setTimeout> | undefined;
	let nextId = 1;
	let consecutiveFailures = 0;
	let cooldownUntil = 0;
	let exitHooked = false;

	/** 尚未收到 shown 的请求：失败或宿主退出时需要结算一次。 */
	const requests = new Map<string, RequestEntry>();
	/** 已 shown 的通知：只持有点击回调，收到 activated/closed/宿主退出/stop 即清除。 */
	const clicks = new Map<string, () => void>();

	const killHost = (): void => {
		const current = child;
		child = null;
		ready = false;
		stdoutBuf = "";
		clicks.clear();
		if (readyTimer) clearTimeout(readyTimer);
		readyTimer = undefined;
		if (!current) return;
		try {
			current.kill("SIGKILL");
		} catch {
			// 进程已退出
		}
	};

	const noteFailure = (): void => {
		consecutiveFailures += 1;
		if (consecutiveFailures >= failureThreshold) {
			cooldownUntil = now() + cooldownMs;
			consecutiveFailures = 0;
			// 熔断期间不留侧车占着会话总线；其余未决请求一并失败一次（不重复累加熔断计数）。
			killHost();
			failAllInFlight("linux toast cooling down", false);
		}
	};

	function failEntry(entry: RequestEntry, reason: string): boolean {
		const current = requests.get(entry.id);
		if (!current) return false;
		requests.delete(current.id);
		if (current.timer) clearTimeout(current.timer);
		safeFailed(current.input, reason);
		return true;
	}

	function failAllInFlight(reason: string, countFailure: boolean): void {
		const snapshot = [...requests.values()];
		for (const entry of snapshot) failEntry(entry, reason);
		if (countFailure) noteFailure();
	}

	function handleHostBroken(reason: string, brokenChild: ChildProcessWithoutNullStreams | null): void {
		if (brokenChild && child !== brokenChild) return;
		killHost();
		failAllInFlight(reason, true);
	}

	function buildDefaultLaunch(): LinuxToastLaunch {
		if (!options.getPaths) throw new Error("Linux toast host paths not configured");
		const scriptPath = resolveLinuxToastHostScript(options.getPaths());
		if (!existsSyncImpl(scriptPath)) throw new Error(`linux notification host script missing: ${scriptPath}`);
		// 先把软链接解析成真实路径再交给子进程（测试注入 existsSyncImpl 的假路径 realpath 失败则原样使用）。
		let launchPath = scriptPath;
		try {
			launchPath = realpathSync(scriptPath);
		} catch {
			launchPath = scriptPath;
		}
		return {
			command: execPath,
			args: [launchPath],
			env: buildLinuxToastChildEnv(baseEnv, notifyTimeoutMs),
		};
	}

	function writeShow(entry: RequestEntry): void {
		if (!child || !ready || !requests.has(entry.id)) return;
		const host = child;
		entry.sent = true;
		entry.timer = setTimeout(() => {
			if (!requests.has(entry.id)) return;
			// 主进程兜底超时说明侧车自身已卡死/失联，杀掉侧车结算所有未决请求。
			handleHostBroken("linux toast request backstop timeout", host);
		}, requestTimeoutMs);
		try {
			const message: Record<string, string> = { type: "show", id: entry.id, title: entry.input.title, body: entry.input.body };
			if (entry.input.actionLabel) message.actionLabel = entry.input.actionLabel;
			host.stdin.write(`${JSON.stringify(message)}\n`);
		} catch (error) {
			handleHostBroken(errorMessage(error), host);
		}
	}

	function handleEvent(event: LinuxHostEvent, host: ChildProcessWithoutNullStreams): void {
		if (child !== host || stopping) return;
		if (event.type === "ignore") return;
		if (event.type === "invalid-protocol") {
			handleHostBroken("linux toast protocol version mismatch", host);
			return;
		}
		if (event.type === "ready") {
			if (ready) return;
			ready = true;
			if (readyTimer) clearTimeout(readyTimer);
			readyTimer = undefined;
			// ready 只代表侧车进程起来了，不代表通知投递成功；清零熔断计数只放在 shown 分支，
			// 否则宿主反复 ready 后超时/崩溃会让计数 0→1→0→1 震荡，30s 熔断永久失效。
			for (const entry of [...requests.values()]) {
				if (!entry.sent) writeShow(entry);
			}
			return;
		}
		if (event.type === "shown") {
			const entry = requests.get(event.id);
			if (!entry) return;
			consecutiveFailures = 0;
			requests.delete(event.id);
			if (entry.timer) clearTimeout(entry.timer);
			clicks.set(event.id, entry.input.onClick);
			while (clicks.size > MAX_CLICKS) {
				const oldest = clicks.keys().next().value;
				if (oldest === undefined) break;
				clicks.delete(oldest);
			}
			return;
		}
		if (event.type === "activated") {
			const callback = clicks.get(event.id);
			// 先从 Map 删除再执行，重复 ActionInvoked 或紧随其后的 NotificationClosed 都不会二次触发。
			clicks.delete(event.id);
			if (callback) {
				try {
					callback();
				} catch {
					// 点击跳转异常不影响宿主
				}
			}
			return;
		}
		if (event.type === "closed") {
			clicks.delete(event.id);
			return;
		}
		if (event.type === "failed") {
			const entry = requests.get(event.id);
			if (!entry) return;
			if (failEntry(entry, event.message)) noteFailure();
			return;
		}
		if (event.type === "fatal") {
			handleHostBroken(event.message, host);
		}
	}

	function ensureHost(): void {
		if (child || stopping) return;
		const launch = options.resolveLaunch ? options.resolveLaunch() : buildDefaultLaunch();
		const host = spawnImpl(launch.command, launch.args, {
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			shell: false,
			env: launch.env,
		}) as ChildProcessWithoutNullStreams;
		child = host;
		ready = false;
		host.stdout.setEncoding("utf8");
		host.stdout.on("data", (chunk: string) => {
			if (child !== host) return;
			stdoutBuf += chunk;
			let nl = stdoutBuf.indexOf("\n");
			while (nl !== -1) {
				const line = stdoutBuf.slice(0, nl);
				stdoutBuf = stdoutBuf.slice(nl + 1);
				if (line.length > MAX_LINE_CHARS) {
					handleHostBroken("linux toast stdout line exceeds limit", host);
					return;
				}
				handleEvent(parseLinuxHostEvent(line), host);
				if (child !== host) return;
				nl = stdoutBuf.indexOf("\n");
			}
			if (stdoutBuf.length > MAX_LINE_CHARS) handleHostBroken("linux toast stdout buffer exceeds limit", host);
		});
		// stdin/stdout EPIPE 必须接住，否则子进程退出瞬间 uncaughtException 打崩主进程。
		host.stdin.on("error", (error) => handleHostBroken(errorMessage(error), host));
		host.stderr.resume();
		host.on("error", (error) => handleHostBroken(errorMessage(error), host));
		host.on("exit", (code) => handleHostBroken(`linux toast host exited: ${code ?? "signal"}`, host));
		readyTimer = setTimeout(() => handleHostBroken("linux toast host boot timeout", host), bootTimeoutMs);
		if (options.hookProcessExit && !exitHooked) {
			exitHooked = true;
			process.once("exit", () => killHost());
		}
	}

	return {
		deliver(input: LinuxToastInput): void {
			if (stopping) return;
			const normalized = normalizeToastInput(input);
			if (now() < cooldownUntil) {
				safeFailed(normalized, "linux toast host cooling down");
				return;
			}
			if (requests.size >= maxPending) {
				safeFailed(normalized, "linux toast queue full");
				return;
			}
			const entry: RequestEntry = { id: String(nextId++), input: normalized, sent: false };
			requests.set(entry.id, entry);
			try {
				ensureHost();
				if (ready) writeShow(entry);
			} catch (error) {
				// spawn 同步抛错 / 脚本缺失只失败一次并记一次熔断，绝不回退主线程 Notification。
				if (failEntry(entry, errorMessage(error))) noteFailure();
			}
		},
		stop(): void {
			if (stopping) return;
			stopping = true;
			for (const entry of requests.values()) {
				if (entry.timer) clearTimeout(entry.timer);
			}
			requests.clear();
			clicks.clear();
			killHost();
		},
	};
}

let defaultPathResolver: (() => { isPackaged: boolean; resourcesPath?: string; appPath: string }) | null = null;
let defaultHost: ReturnType<typeof createLinuxToastHost> | null = null;

export function configureLinuxToastHostPaths(resolver: () => { isPackaged: boolean; resourcesPath?: string; appPath: string }): void {
	defaultPathResolver = resolver;
}

function getDefaultHost(): ReturnType<typeof createLinuxToastHost> {
	if (!defaultHost) {
		defaultHost = createLinuxToastHost({
			getPaths: () => {
				if (!defaultPathResolver) throw new Error("Linux toast host paths not configured");
				return defaultPathResolver();
			},
			hookProcessExit: true,
		});
	}
	return defaultHost;
}

export function deliverLinuxToast(input: LinuxToastInput): void {
	getDefaultHost().deliver(input);
}

export function stopLinuxToastHost(): void {
	defaultHost?.stop();
}
