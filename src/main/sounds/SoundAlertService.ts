/**
 * SoundAlertService —— 主进程声音提醒服务。
 *
 * 职责：监听 AgentManager 的三类事件（完成 settled / 出错状态边沿 / 等待输入 ui-request），
 * 经 soundAlertTracker 去重冷却后，按设置（总开关/分事件开关/音量/音效引用 + 仅失焦提醒）决定
 * 是否向主窗口推送 `sounds:play`。播放本身在渲染层（HTMLAudioElement），
 * 主进程只做「事件判定 + 设置门控」，与 PetStateBridge 的分工保持一致。
 */
import { agentEventTags, ipcChannels } from "../../shared/ipc";
import type { SoundAlertKind } from "../../shared/types/soundAlert";
import type { AgentManager } from "../pi/AgentManager";
import type { SettingsStore } from "../settings/SettingsStore";
import { createSoundAlertTrackerState, resolveSoundPlayback, trackAgentSettled, trackAgentTabs, trackUiRequest, type SoundAlertTrackerState } from "./soundAlertTracker";
import { shouldAlertNow } from "../notifications/alertFocusGate";
import { shouldSuppressDesktopAlerts } from "../notifications/agentToast";

export type SoundAlertServiceDeps = {
	agentManager: AgentManager;
	settingsStore: SettingsStore;
	/** 主窗口获取器：窗口已销毁/未创建时丢弃推送（无窗口可响）。 */
	getMainWindow: () => { webContents: { send(channel: string, payload: unknown): void } } | null;
	/** 主窗口是否有焦点：配合「仅失焦提醒」开关，前台时不播提示音。 */
	isWindowFocused: () => boolean;
	/** 日志回调（appLogger.info 的窄接口），便于测试注入。 */
	log?: (domain: string, message: string, details?: Record<string, unknown>) => void;
};

export class SoundAlertService {
	private state: SoundAlertTrackerState = createSoundAlertTrackerState();
	private offSettled: (() => void) | null = null;
	private offState: (() => void) | null = null;
	private offOutput: (() => void) | null = null;
	private attached = false;

	constructor(private readonly deps: SoundAlertServiceDeps) {}

	/** 挂载 AgentManager 监听；重复调用安全（先卸载旧的）。 */
	attach(): void {
		if (this.attached) return;
		this.attached = true;
		this.offSettled = this.deps.agentManager.onAgentSettled((info) => {
			const event = trackAgentSettled(this.state, info.agentId, info.title, Date.now());
			if (event) this.maybePlay(event.kind, event.title);
		});
		this.offState = this.deps.agentManager.addStateListener((tabs) => {
			const events = trackAgentTabs(this.state, tabs, Date.now());
			for (const event of events) this.maybePlay(event.kind, event.title);
		});
		// waiting：复用主进程输出订阅，只消费已规范化的 agents:ui-request
		this.offOutput = this.deps.agentManager.onOutput((channel, payload) => {
			if (channel !== agentEventTags.agentsUiRequest || !payload || typeof payload !== "object") return;
			const event = trackUiRequest(this.state, payload as Parameters<typeof trackUiRequest>[1], Date.now());
			if (event) this.maybePlay(event.kind, event.title);
		});
	}

	/** 卸载全部监听（退出清理路径）。 */
	detach(): void {
		if (!this.attached) return;
		this.attached = false;
		this.offSettled?.();
		this.offSettled = null;
		this.offState?.();
		this.offState = null;
		this.offOutput?.();
		this.offOutput = null;
		this.state = createSoundAlertTrackerState();
	}

	/**
	 * 设置门控 + 推送：门控/音效回落/音量钳制全部在 resolveSoundPlayback（纯函数，可单测）；
	 * 这里只负责取设置 + 发窗口，任何异常都不能影响主链路（提醒是尽力而为）。
	 */
	private maybePlay(kind: SoundAlertKind, title: string): void {
		try {
			// 测试态不播：E2E 的 mock 后端每轮都结算一次，真播会把跑回归的人“打”一遍。
			if (shouldSuppressDesktopAlerts()) return;
			const snapshot = this.deps.settingsStore.get();
			// 仅失焦提醒：窗口在前台时不播提示音（同一开关也门控系统通知，见 notifications/alertFocusGate）
			if (!shouldAlertNow(snapshot.alertOnlyWhenUnfocused, this.deps.isWindowFocused())) return;
			const playback = resolveSoundPlayback(kind, title, snapshot.soundAlert);
			if (!playback) return;
			const window = this.deps.getMainWindow();
			if (!window) return;
			window.webContents.send(ipcChannels.soundsPlay, playback);
			this.deps.log?.("sound-alert", "Play sound alert", { kind, title });
		} catch (error) {
			this.deps.log?.("sound-alert", "Sound alert failed", { kind, error: String(error) });
		}
	}
}
