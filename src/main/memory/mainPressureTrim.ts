import { createRequire } from "node:module";
import { webContents } from "electron";
import { windowsWorkingSetTrim } from "./backgroundTrim";

/**
 * 实验特性：Windows 主进程工作集压力回收（显式 opt-in）。
 *
 * 只有 `PIDECK_MAIN_PRESSURE_TRIM=1` 且在 win32 上才装配，默认关闭。
 * 连续两个 30s tick 中主进程 RSS 都不低于 192MiB，并且所有 agent 明确 idle、
 * 所有 webContents 无加载无音频、距上次回收满 5 分钟，才对 `process.pid`
 * 调用一次 K32EmptyWorkingSet。只回收主进程，不碰 renderer/GPU，不杀 agent，
 * 也不影响 `backgroundTrim.ts` 已有的深度空闲回收。
 *
 * 注意：K32EmptyWorkingSet 只归还可分页的驻留页，不减少 commit；页被再次
 * 访问时会产生缺页成本。它缓解的是“主进程长期驻留”这一现象，不是内存增长
 * 的根因修复——不要把它当作泄漏治理，也不要承诺泛化收益。
 */

const MIN_PRESSURE_RSS_BYTES = 192 * 1024 * 1024;
const REQUIRED_PRESSURE_TICKS = 2;
const PRESSURE_TICK_MS = 30_000;
const PRESSURE_COOLDOWN_MS = 5 * 60_000;

export type MainPressureTrimOptions = {
	/** 各 agent 当前状态；返回 undefined 或任一状态不是 "idle" 都按“不明确空闲”处理。 */
	listAgentStatuses?: () => ReadonlyArray<string | undefined> | undefined;
	/** 依赖注入点：单测替换平台、时钟、RSS、窗口安静判定与原生回收实现。 */
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	readRss?: () => number;
	isQuiet?: () => boolean;
	loadTrim?: () => (pid: number) => void;
	setInterval?: (run: () => void, ms: number) => unknown;
	clearInterval?: (handle: unknown) => void;
	warn?: (message: string, error?: unknown) => void;
	intervalMs?: number;
};

function isQuietNow(): boolean {
	return webContents.getAllWebContents().every((contents) => !contents.isCurrentlyAudible() && !contents.isLoading());
}

function loadWindowsTrim(): (pid: number) => void {
	const koffi = createRequire(__filename)("koffi") as typeof import("koffi");
	return windowsWorkingSetTrim(koffi.load);
}

/**
 * 启动压力回收计时器，返回幂等的停止函数；平台/开关不满足时直接返回空停止函数，
 * 不建计时器、也不加载原生模块。
 */
export function startMainPressureTrim(options: MainPressureTrimOptions = {}): () => void {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	if (platform !== "win32" || env.PIDECK_MAIN_PRESSURE_TRIM !== "1") return () => {};

	const now = options.now ?? (() => Date.now());
	const readRss = options.readRss ?? (() => process.memoryUsage().rss);
	const isQuiet = options.isQuiet ?? isQuietNow;
	const loadTrim = options.loadTrim ?? loadWindowsTrim;
	const schedule = options.setInterval ?? ((run: () => void, ms: number) => setInterval(run, ms));
	const cancel = options.clearInterval ?? ((handle: unknown) => clearInterval(handle as NodeJS.Timeout));
	const warn = options.warn ?? ((message: string, error?: unknown) => (error === undefined ? console.warn(message) : console.warn(message, error)));

	let highTicks = 0;
	let lastTrimAt: number | undefined;
	let trim: ((pid: number) => void) | undefined;
	let disabled = false;
	let warned = false;
	let stopped = false;
	let timer: unknown;

	const warnOnce = (message: string, error?: unknown) => {
		if (warned) return;
		warned = true;
		warn(message, error);
	};

	const stop = () => {
		if (stopped) return;
		stopped = true;
		if (timer !== undefined) {
			cancel(timer);
			timer = undefined;
		}
	};

	const safeNow = () => {
		try {
			const statuses = options.listAgentStatuses?.();
			if (statuses?.every((status) => status === "idle") !== true) return false;
			return isQuiet();
		} catch {
			// 状态/窗口查询失败按“不安全”处理：宁可少回收，也不要在有回合运行时清工作集。
			return false;
		}
	};

	const tick = () => {
		if (stopped || disabled) return;
		try {
			const rss = readRss();
			// 连续计数只累计“又大又安静”的 tick：一次 busy/audio/loading 或 RSS 回落
			// 都会清零，之后必须重新连续两次满足条件。
			if (!(typeof rss === "number" && Number.isFinite(rss) && rss >= MIN_PRESSURE_RSS_BYTES) || !safeNow()) {
				highTicks = 0;
				return;
			}
			highTicks += 1;
			if (highTicks < REQUIRED_PRESSURE_TICKS) return;

			const current = now();
			if (lastTrimAt !== undefined && current - lastTrimAt < PRESSURE_COOLDOWN_MS) {
				// 冷却期结束仍需重新提供两个连续高压 tick，不拿冷却前的旧证据立刻回收。
				highTicks = 0;
				return;
			}
			// 真正调用原生前再确认一次安全条件：这里以后可能插入异步工作，
			// 调用点必须自己成立，而不是依赖 tick 开头的判断。
			if (!safeNow()) {
				highTicks = 0;
				return;
			}
			if (!trim) {
				try {
					trim = loadTrim();
				} catch (error) {
					// 原生组件缺失/加载失败：只警告一次并停用，不每 30s 重试。
					warnOnce("[memory] Main pressure trim unavailable", error);
					disabled = true;
					stop();
					return;
				}
			}
			try {
				trim(process.pid);
			} catch (error) {
				warnOnce("[memory] Main pressure trim failed", error);
				// 单次调用失败给满冷却再试；只有加载失败才永久停用。
				lastTrimAt = current;
				highTicks = 0;
				return;
			}
			lastTrimAt = current;
			highTicks = 0;
		} catch (error) {
			highTicks = 0;
			warnOnce("[memory] Main pressure trim skipped", error);
		}
	};

	timer = schedule(tick, options.intervalMs ?? PRESSURE_TICK_MS);
	(timer as { unref?: () => void } | undefined)?.unref?.();

	return stop;
}
