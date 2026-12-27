import { app, webContents } from "electron";
import { startBackgroundTrim } from "./backgroundTrim";

/**
 * 主进程「空闲即回收内存」的装配：跟踪用户交互、判断租户（agent/窗口）是否真的安静，
 * 再按平台挑选需要回收工作集的进程。节能回收本身在 `backgroundTrim.ts`，这里只回答
 * 「现在算不算空闲、该回收谁」。
 *
 * 为什么独立成模块：这段逻辑只依赖 Electron 的窗口/进程快照与 agent 状态快照，
 * 不关心应用启动顺序或业务状态；`index.ts` 只留平台门禁与退出清理的装配。
 */

/** 视为用户交互的 input 事件；纯悬停多是布局变化副产物，不应拦住空闲回收。 */
const INTERACTION_INPUT_TYPES = new Set(["mouseDown", "mouseUp", "mouseWheel", "contextMenu", "rawKeyDown", "keyDown", "keyUp", "char", "touchStart", "touchMove", "touchEnd", "pointerDown", "pointerUp"]);

/** 距最后一次交互超过该时长才允许回收：打字、拖拽、触摸都会刷新时间戳。 */
const IDLE_BEFORE_TRIM_MS = 30_000;

/** Windows 工作集回收只挑确有驻留的进程，避免对空窗口白白发信号。 */
const MIN_WORKING_SET_KB = 64 * 1024;

export type IdleMemoryTrimOptions = {
	/**
	 * 各 agent 当前状态；返回 undefined（网关尚未装配）按「非空闲」处理。
	 * 只有全部 idle 才允许回收——running/starting 的回合随时需要内存。
	 */
	listAgentStatuses?: () => ReadonlyArray<string | undefined> | undefined;
	/** Windows 空闲时额外纳入工作集回收的常驻子进程 PID（如通知宿主、补全侧车）。 */
	listExtraPids?: () => ReadonlyArray<number | undefined>;
};

/**
 * 开始监视空闲并注册后台回收，返回解除监视（同时停止回收）的清理函数。
 * 调用方负责平台门禁与退出清理注册。
 */
export function startIdleMemoryTrim(options: IdleMemoryTrimOptions = {}): () => void {
	let lastInteraction = Date.now();
	const onInput = (_event: Electron.Event, input: Electron.InputEvent) => {
		// 修饰键的 "buttondown" 状态覆盖 Electron 未单独上报的拖拽组合。
		if (INTERACTION_INPUT_TYPES.has(input.type) || input.modifiers?.some((key) => key.endsWith("buttondown"))) {
			lastInteraction = Date.now();
		}
	};
	const watch = (contents: Electron.WebContents) => contents.on("input-event", onInput);
	const onCreated = (_event: Electron.Event, contents: Electron.WebContents) => watch(contents);
	webContents.getAllWebContents().forEach(watch);
	app.on("web-contents-created", onCreated);

	const stopTrim = startBackgroundTrim(
		() => {
			const idleMs = Date.now() - lastInteraction;
			const statuses = options.listAgentStatuses?.();
			// 出声或仍在加载的窗口不算安静：音频/加载中的渲染进程吃掉的内存不该被回收。
			const quiet = webContents.getAllWebContents().every((contents) => !contents.isCurrentlyAudible() && !contents.isLoading());
			return idleMs >= IDLE_BEFORE_TRIM_MS && statuses?.every((status) => status === "idle") === true && quiet;
		},
		() => {
			if (process.platform !== "win32") return [process.pid];
			const pids = app
				.getAppMetrics()
				.filter((metric) => ["Browser", "Tab", "GPU"].includes(metric.type) && metric.memory.workingSetSize > MIN_WORKING_SET_KB)
				.map((metric) => metric.pid);
			try {
				for (const pid of options.listExtraPids?.() ?? []) {
					if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) pids.push(pid);
				}
			} catch {
				// 辅助进程 PID 枚举异常不影响主应用进程回收。
			}
			return pids;
		},
	);

	return () => {
		stopTrim();
		app.off("web-contents-created", onCreated);
		for (const contents of webContents.getAllWebContents()) contents.off("input-event", onInput);
	};
}
