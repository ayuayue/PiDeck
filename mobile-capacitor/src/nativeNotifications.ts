import { App } from "@capacitor/app";
import { t } from "@renderer/i18n";
import { diffNativeAlerts, enqueueNativeAlert, notificationId, restoreAlertMemory, shouldPostNativeAlert, snapshotAlertMemory, type AlertMemory, type AlertState, type NativeAlert } from "@renderer/mobile/nativeAlertDiff";
import { sessionFromPath, sessionPath } from "@renderer/web/webSessionRoute";

const CHANNEL_ID = "pideck-agent";
const APP_NAME = "PiDeck";
const MEMORY_KEY = "pideck.native-alert-memory";

type AlertSource = {
	openStream(path: string): EventTarget & { close(): void; restart?: () => void };
};

type LocalNotificationsPlugin = {
	checkPermissions(): Promise<{ display: string }>;
	requestPermissions(): Promise<{ display: string }>;
	createChannel(channel: { id: string; name: string; importance: number; visibility: number; vibration: boolean }): Promise<void>;
	schedule(input: { notifications: Array<{ id: number; title: string; body: string; channelId?: string; extra: { sessionId: string } }> }): Promise<unknown>;
	addListener(event: "localNotificationActionPerformed", handler: (event: { notification: { extra?: { sessionId?: unknown } } }) => void): Promise<{ remove(): Promise<void> }>;
};

let plugin: Promise<LocalNotificationsPlugin | null> | undefined;
let tapsInstalled = false;

function loadPlugin(): Promise<LocalNotificationsPlugin | null> {
	plugin ??= import("@capacitor/local-notifications")
		.then((mod) => mod.LocalNotifications as LocalNotificationsPlugin)
		.catch(() => null);
	return plugin;
}

function formatAlert(alert: NativeAlert): string {
	const title = alert.sessionTitle || APP_NAME;
	if (alert.kind === "done") return t("mainNotification.sessionDone", { title });
	const question = alert.question.length > 60 ? `${alert.question.slice(0, 60)}…` : alert.question;
	return question ? t("mainNotification.askQuestion", { title, question }) : t("mainNotification.askPending", { title });
}

let promptedThisProcess = false;
let pendingAlerts: NativeAlert[] = [];
let flushing = false;

function loadMemory(): AlertMemory | null {
	try {
		return restoreAlertMemory(JSON.parse(localStorage.getItem(MEMORY_KEY) || "null"));
	} catch {
		return null;
	}
}

function saveMemory(memory: AlertMemory): void {
	try {
		localStorage.setItem(MEMORY_KEY, JSON.stringify(snapshotAlertMemory(memory)));
	} catch {
		// 配额满时下一帧仍用内存差分，不打断会话。
	}
}

/** 只在应用已经到前台时弹系统框。Activity 还没 resume 时请求会静默失败，返回 prompt 就再试。
 *  渠道创建失败时不带 channelId：带一个不存在的渠道，Android 会把这条通知直接丢掉。 */
async function ensureReady(prompt: boolean): Promise<{ notifications: LocalNotificationsPlugin; channelId?: string } | null> {
	const notifications = await loadPlugin();
	if (!notifications) return null;
	let channelId: string | undefined;
	try {
		await notifications.createChannel({ id: CHANNEL_ID, name: APP_NAME, importance: 5, visibility: 1, vibration: true });
		channelId = CHANNEL_ID;
	} catch {
		channelId = undefined;
	}
	let current: { display: string };
	try {
		current = await notifications.checkPermissions();
	} catch {
		return null;
	}
	if (current.display !== "granted" && prompt && !promptedThisProcess) {
		try {
			current = await notifications.requestPermissions();
		} catch {
			return null;
		}
		if (current.display === "granted" || current.display === "denied") promptedThisProcess = true;
	}
	if (current.display === "denied") {
		pendingAlerts = [];
		return null;
	}
	return current.display === "granted" ? { notifications, channelId } : null;
}

async function post(alert: NativeAlert, prompt: boolean): Promise<boolean> {
	try {
		const ready = await ensureReady(prompt);
		if (!ready) return false;
		await ready.notifications.schedule({
			notifications: [{ id: notificationId(alert.kind, alert.sessionId), title: APP_NAME, body: formatAlert(alert), ...(ready.channelId ? { channelId: ready.channelId } : {}), extra: { sessionId: alert.sessionId } }],
		});
		return true;
	} catch {
		// 通知失败不得打断会话。插件未打进当前安装包时也走这里。
		return false;
	}
}

function remember(alert: NativeAlert): void {
	pendingAlerts = enqueueNativeAlert(pendingAlerts, alert);
}

async function flush(prompt: boolean): Promise<void> {
	if (flushing || pendingAlerts.length === 0) return;
	flushing = true;
	const batch = pendingAlerts;
	pendingAlerts = [];
	try {
		for (const alert of batch) {
			if (!(await post(alert, prompt))) remember(alert);
		}
	} finally {
		flushing = false;
	}
}

function openSession(sessionId: unknown): void {
	if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return;
	history.pushState({ mobileRoot: true }, "", sessionPath(sessionId));
	window.dispatchEvent(new PopStateEvent("popstate"));
}

/** 冷启动点通知时会话页可能还没挂上，所以监听要早于连接恢复。 */
export function installNotificationOpen(): void {
	if (tapsInstalled) return;
	tapsInstalled = true;
	void loadPlugin().then((notifications) => {
		if (!notifications) return;
		void notifications.addListener("localNotificationActionPerformed", (event) => openSession(event.notification.extra?.sessionId)).catch(() => undefined);
	});
}

/**
 * 订阅桌面状态流。后台期间连接可能被系统挂起，所以离开前台后的第一帧也要补发。
 */
export function installNativeAgentAlerts(service: AlertSource): () => void {
	let memory = loadMemory();
	let active = true;
	let catchUp = false;
	let closed = false;
	const stream = service.openStream("/api/events");
	const onState = (event: Event) => {
		const data = (event as MessageEvent<string>).data;
		if (!data) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(data);
		} catch {
			return;
		}
		if (!parsed || typeof parsed !== "object") return;
		const result = diffNativeAlerts(memory, parsed as AlertState);
		const seeded = memory !== null;
		memory = result.memory;
		saveMemory(memory);
		if (!seeded || closed) return;
		const visibleSessionId = sessionFromPath(window.location.pathname);
		for (const alert of result.alerts) {
			if (!shouldPostNativeAlert({ active, catchUp, kind: alert.kind, sessionId: alert.sessionId, visibleSessionId })) continue;
			void post(alert, active).then((posted) => {
				if (!posted) remember(alert);
			});
		}
		if (active) {
			catchUp = false;
			void flush(true);
		}
	};
	stream.addEventListener("state", onState);
	const promptWhenActive = () => {
		if (active) void ensureReady(true);
	};
	void App.getState().then((state) => {
		active = state.isActive;
		promptWhenActive();
	}).catch(() => undefined);
	let removeApp = () => undefined;
	void App.addListener("appStateChange", ({ isActive }) => {
		if (!isActive) catchUp = true;
		active = isActive;
		if (!isActive) return;
		// 后台期间系统会挂起 SSE。重连后服务端会立刻推一帧状态，离开期间的完成才能补发。
		stream.restart?.();
		void ensureReady(true).then(() => flush(true));
	}).then((handle) => {
		removeApp = () => void handle.remove();
	}).catch(() => undefined);
	return () => {
		closed = true;
		stream.removeEventListener("state", onState);
		stream.close();
		removeApp();
	};
}
