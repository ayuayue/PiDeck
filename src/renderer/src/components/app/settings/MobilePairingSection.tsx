import { useCallback, useEffect, useRef, useState } from "react";
import type { MobileAction, MobileStatus } from "../../../../../shared/types/mobilePairing";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { Input } from "../../ui-shadcn/input";
import { useQrDataUrl } from "./useQrDataUrl";

export function MobilePairingSection({ port, changing }: { port: number; changing: boolean }) {
	const [status, setStatus] = useState<MobileStatus>();
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [now, setNow] = useState(Date.now);
	const [confirm, setConfirm] = useState("");
	const sequence = useRef(0);
	const run = useCallback(async (input: MobileAction) => {
		const request = ++sequence.current;
		setBusy(true);
		try {
			const next = await desktopApi.settings.mobilePairing(input);
			if (request !== sequence.current) return;
			setStatus(next);
			setNow(Date.now());
			setFailed(false);
		} catch {
			if (request === sequence.current) setFailed(true);
		} finally {
			if (request === sequence.current) setBusy(false);
		}
	}, []);
	useEffect(() => {
		if (!changing) void run({ action: "status" });
	}, [port, changing, run]);
	useEffect(() => {
		if (!status?.invite) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		const poll = window.setInterval(() => {
			if (!busy) void run({ action: "status" });
		}, 5000);
		return () => {
			window.clearInterval(timer);
			window.clearInterval(poll);
		};
	}, [status?.invite, busy, run]);
	const invite = status?.invite && status.invite.expiresAt > now ? status.invite : undefined;
	const qr = useQrDataUrl(invite?.uri ?? "");
	const disabled = busy || changing;
	return (
		<section className="mt-3 grid gap-3 rounded-lg border border-border-subtle p-3">
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-sm font-semibold">{t("settings.mobile.title")}</h3>
				<Button variant="outline" size="sm" disabled={disabled} onClick={() => void run({ action: "status" })}>
					{t("common.refresh")}
				</Button>
			</div>
			{failed && (
				<p role="alert" className="text-xs text-warning">
					{t("settings.mobile.error")}
				</p>
			)}
			{status && <p className="text-xs text-text-secondary">{t(`settings.mobile.${status.state}`)}</p>}
			{status?.state === "unconfigured" && <code className="select-text break-all text-xs">{`tailscale serve --bg http://127.0.0.1:${port}`}</code>}
			{status?.baseURL && <code className="select-text break-all text-xs">{status.baseURL}</code>}
			{status?.state === "ready" && !invite && (
				<Button size="sm" className="justify-self-start" disabled={disabled} onClick={() => void run({ action: "invite" })}>
					{t("settings.mobile.create")}
				</Button>
			)}
			{invite && (
				<div className="flex flex-wrap items-center gap-4">
					{qr && <img src={qr} width={192} height={192} alt={t("settings.mobile.title")} />}
					<div className="grid min-w-0 flex-1 gap-2">
						<strong className="select-text font-mono text-xl tracking-widest">{invite.code}</strong>
						<p className="text-xs">{t("settings.mobile.invite", { seconds: String(Math.ceil((invite.expiresAt - now) / 1000)) })}</p>
						<Input readOnly aria-label={t("settings.mobile.title")} value={invite.uri} onFocus={(event) => event.target.select()} />
						<Button variant="outline" size="sm" disabled={disabled} onClick={() => void run({ action: "cancel" })}>
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			)}
			{status?.devices.map((device) => (
				<div key={device.deviceId} className="flex items-center gap-2 border-t border-border-subtle pt-2">
					<div className="min-w-0 flex-1">
						<p className="truncate text-sm">{device.deviceName}</p>
						<p className="text-xs text-text-tertiary">
							{new Date(device.createdAt).toLocaleString()} · {device.deviceId.slice(0, 8)}
						</p>
					</div>
					{confirm === device.deviceId && (
						<Button size="sm" variant="ghost" onClick={() => setConfirm("")}>
							{t("common.cancel")}
						</Button>
					)}
					<Button
						variant="outline"
						size="sm"
						disabled={disabled}
						onClick={() => {
							if (confirm !== device.deviceId) setConfirm(device.deviceId);
							else {
								setConfirm("");
								void run({ action: "revoke", deviceId: device.deviceId });
							}
						}}
					>
						{confirm === device.deviceId ? t("settings.mobile.confirm") : t("settings.mobile.revoke")}
					</Button>
				</div>
			))}
		</section>
	);
}
