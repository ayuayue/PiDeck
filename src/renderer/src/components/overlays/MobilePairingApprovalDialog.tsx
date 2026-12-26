import { useEffect, useRef, useState } from "react";
import { MonitorSmartphone } from "lucide-react";
import type { MobilePairingApprovalRequest } from "../../../../shared/types/mobilePairing";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle } from "../ui-shadcn/alert-dialog";

/**
 * 手机或远程电脑配对时的连接确认。根级挂载，设置页打开时也能看见。
 * 关闭、拒绝和超时都拒绝；只有明确点允许才放行。
 */
export function MobilePairingApprovalDialog() {
	const [request, setRequest] = useState<MobilePairingApprovalRequest | null>(null);
	const allowed = useRef(false);

	useEffect(() => {
		let active = true;
		const show = (next: MobilePairingApprovalRequest | null) => {
			if (!active) return;
			allowed.current = false;
			setRequest(next);
		};
		void desktopApi.settings
			.pendingMobilePairingApproval()
			.then(show)
			.catch(() => undefined);
		const unsubscribe = desktopApi.settings.onMobilePairingApproval(show);
		const unsubscribeDismiss = desktopApi.settings.onMobilePairingApprovalDismiss((payload) => {
			if (!active) return;
			setRequest((current) => (current?.requestId === payload.requestId ? null : current));
		});
		return () => {
			active = false;
			unsubscribe();
			unsubscribeDismiss();
		};
	}, []);

	return (
		<AlertDialog
			open={request !== null}
			onOpenChange={(open) => {
				if (open || !request) return;
				const current = request;
				setRequest(null);
				if (allowed.current) {
					allowed.current = false;
					return;
				}
				void desktopApi.settings.answerMobilePairingApproval(current.requestId, "deny");
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogMedia>
						<MonitorSmartphone aria-hidden="true" />
					</AlertDialogMedia>
					<AlertDialogTitle>{t("settings.mobile.approvalTitle")}</AlertDialogTitle>
					<AlertDialogDescription>{t("settings.mobile.approvalDetail")}</AlertDialogDescription>
				</AlertDialogHeader>
				{request ? (
					<div className="rounded-md border border-border-subtle bg-bg-muted px-3 py-2">
						<p className="text-micro text-text-tertiary">{t("settings.mobile.approvalDevice")}</p>
						<p className="mt-1 break-all text-sm font-medium text-text-primary">{request.deviceName}</p>
					</div>
				) : null}
				<AlertDialogFooter>
					<AlertDialogCancel autoFocus>{t("settings.mobile.approvalDeny")}</AlertDialogCancel>
					<AlertDialogAction
						onClick={() => {
							if (!request) return;
							allowed.current = true;
							void desktopApi.settings.answerMobilePairingApproval(request.requestId, "allow");
						}}
					>
						{t("settings.mobile.approvalAllow")}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
