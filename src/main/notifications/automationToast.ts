/**
 * 定时任务完成通知。门控与会话完成通知相同，弹出走进程外宿主。
 * 放在这里是为了不让 src/main/index.ts 再涨（行数只准降）。
 */
import { Notification } from "electron";
import { APP_DISPLAY_NAME } from "../utils/appBrand";
import { shouldAlertNow } from "./alertFocusGate";
import { shouldSuppressDesktopAlerts } from "./agentToast";
import { buildToastXml, notificationLaunchUrl } from "./notificationToast";
import { clampNotificationBody } from "./notificationText";
import { deliverSystemToast, isSystemToastSupported } from "./systemToastHost";

export function notifyAutomationRunFinished(input: {
	run: { status: string; error?: string; sessionId?: string };
	taskName: string;
	enabled: boolean;
	alertOnlyWhenUnfocused: boolean;
	windowFocused: boolean;
	logoUri: string | null;
	bodyFor: (success: boolean) => string;
	actionLabel?: string;
	onClick: () => void;
	logger?: { warn: (scope: string, message: string, detail?: unknown) => void };
}): void {
	// 测试态静默：与会话完成通知同一道门禁（见 notifications/agentToast.ts）。
	if (shouldSuppressDesktopAlerts()) return;
	if (!input.enabled || !isSystemToastSupported({ electronSupported: () => Notification.isSupported() })) return;
	if (!shouldAlertNow(input.alertOnlyWhenUnfocused, input.windowFocused)) return;
	const isSuccess = input.run.status === "succeeded";
	const title = APP_DISPLAY_NAME;
	const body = clampNotificationBody(input.bodyFor(isSuccess));
	const toastXml = buildToastXml({
		title,
		body,
		launch: notificationLaunchUrl(input.run.sessionId),
		logoUri: input.logoUri,
	});
	const activate = () => input.onClick();
	deliverSystemToast({
		xml: toastXml,
		title,
		body,
		...(input.actionLabel ? { actionLabel: input.actionLabel } : {}),
		onClick: activate,
		onFailed: (error) => {
			void input.logger?.warn("automation", "Automation notification failed to show", { error });
		},
		fallbackShow: () => {
			const notification = new Notification({ title, body, silent: false, toastXml });
			notification.on("click", activate);
			notification.show();
		},
	});
}
