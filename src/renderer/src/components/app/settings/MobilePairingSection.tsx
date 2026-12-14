import { useCallback, useEffect, useRef, useState } from "react";
import type { MobileAction, MobileStatus } from "../../../../../shared/types/mobilePairing";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { Switch } from "../../ui-shadcn/switch";
import { useQrDataUrl } from "./useQrDataUrl";

export function MobilePairingSection() {
	const [status, setStatus] = useState<MobileStatus>();
	const [pending, setPending] = useState<MobileAction["action"]>();
	const [failed, setFailed] = useState(false);
	const [now, setNow] = useState(Date.now);
	const [confirm, setConfirm] = useState("");
	const sequence = useRef(0);
	const run = useCallback(async (input: MobileAction) => {
		const request = ++sequence.current;
		if (input.action !== "status") setPending(input.action);
		try {
			const next = await desktopApi.settings.mobilePairing(input);
			if (request !== sequence.current) return;
			setStatus(next);
			setNow(Date.now());
			setFailed(false);
		} catch {
			if (request === sequence.current) setFailed(true);
		} finally {
			if (request === sequence.current) setPending(undefined);
		}
	}, []);
	const enabled = status?.state === "ready";
	useEffect(() => {
		void run({ action: "status" });
	}, [run]);
	useEffect(() => {
		if (!enabled || pending) return;
		const poll = window.setInterval(() => void run({ action: "status" }), 3000);
		return () => window.clearInterval(poll);
	}, [enabled, pending, run]);
	const expiresAt = status?.invite?.expiresAt;
	useEffect(() => {
		if (!expiresAt) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [expiresAt]);
	const invite = status?.invite && status.invite.expiresAt > now ? status.invite : undefined;
	const qr = useQrDataUrl(invite?.uri ?? "");
	const disabled = Boolean(pending);
	return (
		<section className="grid gap-4">
			<div className="flex items-center justify-between gap-4">
				<div className="grid gap-1">
					<h2 className="text-sm font-semibold">{t("settings.tabs.phone")}</h2>
					<p className="text-caption text-text-secondary" role="status">
						{t(pending === "enable" ? "settings.mobile.starting" : enabled ? "settings.mobile.ready" : "settings.mobile.disabled")}
					</p>
				</div>
				<Switch aria-label={t("settings.tabs.phone")} disabled={disabled || (!status && !failed)} checked={enabled} onCheckedChange={(on) => void run({ action: on ? "enable" : "disable" })} />
			</div>
			{!pending && (failed || status?.issue) && (
				<p role="alert" className="text-caption text-warning">
					{status?.issue && !failed ? t(`settings.mobile.${status.issue}`) : t("settings.mobile.error")}
				</p>
			)}
			{enabled && !invite && (
				<Button size="sm" className="justify-self-start" disabled={disabled} onClick={() => void run({ action: "invite" })}>
					{t(status.devices.length ? "settings.mobile.add" : "settings.mobile.create")}
				</Button>
			)}
			{invite && (
				<div className="flex flex-col items-center gap-3 border-t border-border-subtle py-5 text-center">
					<p className="text-sm font-medium">{t("settings.mobile.scan")}</p>
					{qr && <img className="rounded-md bg-white p-3" src={qr} width={216} height={216} alt={t("settings.tabs.phone")} />}
					<p className="text-caption tabular-nums text-text-secondary">{t("settings.mobile.invite", { seconds: String(Math.ceil((invite.expiresAt - now) / 1000)) })}</p>
					<Button variant="ghost" size="sm" disabled={disabled} onClick={() => void run({ action: "cancel" })}>
						{t("common.cancel")}
					</Button>
				</div>
			)}
			{Boolean(status?.devices.length) && <h3 className="text-caption text-text-secondary">{t("settings.mobile.paired")}</h3>}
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
