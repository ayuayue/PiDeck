/**
 * 手机浏览器里的系统通知。Capacitor 壳走 LocalNotifications，这里必须让开，避免同一条完成提示弹两次。
 * 页面在后台时浏览器会挂起 SSE；回到前台由调用方把 visibility 标成 catch-up，下一帧状态再补发。
 */
import { t } from "@/i18n";
import { diffNativeAlerts, enqueueNativeAlert, shouldPostNativeAlert, type AlertMemory, type AlertState, type NativeAlert } from "../mobile/nativeAlertDiff";

const APP_NAME = "PiDeck";

let memory: AlertMemory | null = null;
let catchUp = false;
let pending: NativeAlert[] = [];

export function isNativeNotificationShell(): boolean {
	const capacitor = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
	return Boolean(capacitor?.isNativePlatform?.());
}

function formatAlert(alert: NativeAlert): string {
	const title = alert.sessionTitle || APP_NAME;
	if (alert.kind === "done") return t("mainNotification.sessionDone", { title });
	const question = alert.question.length > 60 ? `${alert.question.slice(0, 60)}…` : alert.question;
	return question ? t("mainNotification.askQuestion", { title, question }) : t("mainNotification.askPending", { title });
}

function canNotify(): boolean {
	return typeof Notification !== "undefined" && !isNativeNotificationShell();
}

async function postBrowser(alert: NativeAlert): Promise<boolean> {
	if (!canNotify()) return false;
	let permission = Notification.permission;
	if (permission === "denied") return true;
	if (permission === "default") {
		if (document.visibilityState !== "visible") return false;
		try {
			permission = await Notification.requestPermission();
		} catch {
			return false;
		}
	}
	if (permission !== "granted") return permission !== "denied";
	try {
		const posted = new Notification(APP_NAME, { body: formatAlert(alert), tag: `${alert.kind}:${alert.sessionId}` });
		posted.onclick = () => {
			window.focus();
			posted.close();
		};
		return true;
	} catch {
		return false;
	}
}

async function deliver(alert: NativeAlert): Promise<void> {
	const posted = await postBrowser(alert);
	if (!posted && Notification.permission !== "denied") pending = enqueueNativeAlert(pending, alert);
	if (Notification.permission === "denied") pending = [];
}

export async function flushBrowserAlerts(): Promise<void> {
	const batch = pending;
	pending = [];
	for (const alert of batch) await deliver(alert);
}

export function noteBrowserVisibility(hidden: boolean): void {
	if (hidden) catchUp = true;
	else void flushBrowserAlerts();
}

export function noteBrowserAlertState(payload: unknown, visibleSessionId: string): void {
	if (!canNotify() || !payload || typeof payload !== "object") return;
	const result = diffNativeAlerts(memory, payload as AlertState);
	const seeded = memory !== null;
	memory = result.memory;
	if (!seeded) return;
	const active = document.visibilityState === "visible";
	for (const alert of result.alerts) {
		if (!shouldPostNativeAlert({ active, catchUp, kind: alert.kind, sessionId: alert.sessionId, visibleSessionId })) continue;
		void deliver(alert);
	}
	if (active) catchUp = false;
}

export function installBrowserAlertVisibility(): () => void {
	if (!canNotify()) return () => undefined;
	const onChange = () => noteBrowserVisibility(document.visibilityState === "hidden");
	document.addEventListener("visibilitychange", onChange);
	if (Notification.permission === "default" && document.visibilityState === "visible") {
		void Notification.requestPermission().catch(() => undefined);
	}
	return () => document.removeEventListener("visibilitychange", onChange);
}
