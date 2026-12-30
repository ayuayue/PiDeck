import { useCallback, useEffect, useRef, useState } from "react";
import { MOBILE_RELAY_PORT, type MobileAction, type MobileChannel, type MobileStatus } from "../../../../../shared/types/mobilePairing";
import type { TranslationKey } from "../../../i18n";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { Checkbox } from "../../ui-shadcn/checkbox";
import { Input } from "../../ui-shadcn/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { Switch } from "../../ui-shadcn/switch";
import { ComputerPairingDetails } from "./ComputerPairingDetails";
import { MobileApkInstall } from "./MobileApkInstall";
import type { WebTabProps } from "./WebTab";
import { useQrDataUrl } from "./useQrDataUrl";

function mobileChannelName(channel: MobileChannel): TranslationKey {
	switch (channel) {
		case "cloudflare":
			return "settings.mobile.quick";
		case "cloudflareRelay":
			return "settings.mobile.relay";
		case "publicRelay":
			return "settings.mobile.publicRelay";
		case "tailscale":
			return "settings.mobile.channelTailscale";
	}
}

type PairingProps = { mode: "phone"; webSettings: WebTabProps } | { mode: "computer"; webSettings?: never };

// 两个入口共用同一条通道和一次性邀请，切换页面只读状态，不重新签发。
export function MobilePairingSection({ mode, webSettings }: PairingProps) {
	const computer = mode === "computer";
	const title = t(computer ? "settings.connections.computers.allow" : "settings.tabs.phone");
	const [status, setStatus] = useState<MobileStatus>();
	const [pending, setPending] = useState<MobileAction["action"]>();
	const [channel, setChannel] = useState<MobileChannel>("cloudflare");
	const [failed, setFailed] = useState(false);
	const [now, setNow] = useState(Date.now);
	const [confirm, setConfirm] = useState("");
	const [editing, setEditing] = useState("");
	const [draft, setDraft] = useState("");
	const [relayOrigin, setRelayOrigin] = useState("");
	const [relayPort, setRelayPort] = useState(String(MOBILE_RELAY_PORT));
	const [relayToken, setRelayToken] = useState("");
	const [relayExternal, setRelayExternal] = useState(false);
	const sequence = useRef(0);
	const run = useCallback(async (input: MobileAction) => {
		const request = ++sequence.current;
		if (input.action !== "status") setPending(input.action);
		try {
			const next = await desktopApi.settings.mobilePairing(input);
			if (request !== sequence.current) return;
			setStatus(next);
			if ((input.action === "enable" || next.state === "ready") && next.channel) setChannel(next.channel);
			if (input.action === "relay-save" && !next.issue) setRelayToken("");
			setNow(Date.now());
			setFailed(false);
		} catch {
			if (request === sequence.current) setFailed(true);
		} finally {
			if (request === sequence.current) setPending(undefined);
		}
	}, []);
	const enabled = status?.state === "ready";
	const relay = channel === "cloudflareRelay";
	const official = channel === "publicRelay";
	const relayConfigured = status?.relay?.configured === true;
	const saved = status?.relay;
	useEffect(() => {
		void run({ action: "status" });
	}, [run]);
	useEffect(() => {
		if (!saved) return;
		if (saved.origin) setRelayOrigin(saved.origin);
		if (saved.port) setRelayPort(String(saved.port));
		if (saved.configured) setRelayExternal(!saved.hasToken);
	}, [saved?.origin, saved?.port, saved?.configured, saved?.hasToken]);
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
	const invite = enabled && status.invite && status.invite.baseURL === status.baseURL && status.invite.expiresAt > now ? status.invite : undefined;
	const qr = useQrDataUrl(computer ? "" : (invite?.uri ?? ""));
	const disabled = Boolean(pending);
	const statusText = (() => {
		if (!status && !failed) return t("common.loading");
		if (pending === "enable") return t("settings.mobile.starting");
		if (computer && enabled) return t("settings.connections.computers.instructions");
		if (computer && official) return t("settings.connections.computers.official");
		if (channel === "tailscale") return t(enabled ? "settings.mobile.ready" : "settings.mobile.private");
		if (relay) return t(enabled ? "settings.mobile.ready" : "settings.mobile.relayHint");
		if (official) return t(enabled ? "settings.mobile.ready" : "settings.mobile.publicRelayHint");
		return t("settings.mobile.disabled");
	})();
	const relayFailure = relay && status?.issue?.startsWith("relay");
	const issue = !pending && (failed || relayFailure || (channel === status?.channel && status?.issue));
	const serveSetupUrl = !pending && !failed && channel === "tailscale" && status?.issue === "serveDisabled" ? status.serveSetupUrl : undefined;
	const saveRelay = () => {
		const port = Number(relayPort);
		void run({ action: "relay-save", relay: { origin: relayOrigin, port, external: relayExternal, token: relayExternal ? undefined : relayToken.trim() || undefined } });
	};
	return (
		<section className="grid min-w-0 grid-cols-1 gap-4">
			{!computer && <MobileApkInstall remoteBaseUrl={status?.baseURL} webSettings={webSettings} />}
			<div className="flex items-center justify-between gap-4">
				<div className="grid gap-1">
					<h2 className="text-sm font-semibold">{title}</h2>
					<p className="text-caption text-text-secondary" role="status">
						{statusText}
					</p>
					{computer && status && !enabled && !pending && <p className="text-caption text-text-secondary">{t("settings.connections.computers.off")}</p>}
					{enabled && status?.channel && <p className="text-caption text-text-tertiary">{t("settings.mobile.connectedVia", { channel: t(mobileChannelName(status.channel)) })}</p>}
				</div>
				<Switch aria-label={title} disabled={disabled || (!status && !failed) || (!enabled && relay && !relayConfigured)} checked={enabled} onCheckedChange={(on) => void run(on ? { action: "enable", channel } : { action: "disable" })} />
			</div>
			{!enabled && (
				<label className="grid gap-1">
					<span className="text-caption text-text-secondary">{t("settings.mobile.channel")}</span>
					<Select value={channel} onValueChange={(value) => setChannel(value as MobileChannel)} disabled={disabled}>
						<SelectTrigger size="default" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="cloudflare">{t("settings.mobile.quick")}</SelectItem>
							<SelectItem value="publicRelay">{t("settings.mobile.publicRelay")}</SelectItem>
							<SelectItem value="cloudflareRelay">{t("settings.mobile.relay")}</SelectItem>
							<SelectItem value="tailscale">{t("settings.mobile.tailscale")}</SelectItem>
						</SelectContent>
					</Select>
				</label>
			)}
			{!enabled && relay && (
				<div className="grid gap-3 rounded-md border border-border-subtle p-3">
					<p className="text-caption text-text-secondary">{t("settings.mobile.relaySetup", { port: relayPort || String(MOBILE_RELAY_PORT) })}</p>
					{relayConfigured && saved?.origin && saved.port && (
						<p className="text-caption text-text-secondary">
							{t("settings.mobile.relaySaved", { origin: saved.origin, port: String(saved.port) })}
							{saved.source === "default" ? ` ${t("settings.mobile.relayDefault")}` : ""}
						</p>
					)}
					<label className="grid gap-1">
						<span className="text-caption text-text-secondary">{t("settings.mobile.relayOrigin")}</span>
						<Input value={relayOrigin} placeholder="https://phone.example.dev" disabled={disabled} onChange={(event) => setRelayOrigin(event.target.value)} />
					</label>
					<label className="grid gap-1">
						<span className="text-caption text-text-secondary">{t("settings.mobile.relayPort")}</span>
						<Input value={relayPort} inputMode="numeric" disabled={disabled} onChange={(event) => setRelayPort(event.target.value)} />
					</label>
					<label className="flex items-start gap-2">
						<Checkbox className="mt-1" checked={relayExternal} disabled={disabled} onCheckedChange={(value) => setRelayExternal(value === true)} />
						<span className="text-caption text-text-secondary">{t("settings.mobile.relayExternal")}</span>
					</label>
					{relayExternal ? (
						<p className="text-caption text-text-tertiary">{t("settings.mobile.relayExternalHint", { port: relayPort || String(MOBILE_RELAY_PORT) })}</p>
					) : (
						<label className="grid gap-1">
							<span className="text-caption text-text-secondary">{t("settings.mobile.relayToken")}</span>
							<Input type="password" autoComplete="off" value={relayToken} disabled={disabled} placeholder={t(saved?.hasToken ? "settings.mobile.relayTokenSaved" : "settings.mobile.relayTokenPlaceholder")} onChange={(event) => setRelayToken(event.target.value)} />
						</label>
					)}
					<p className="text-caption text-text-tertiary">{t("settings.mobile.relaySecurity")}</p>
					<Button size="sm" className="justify-self-start" disabled={disabled || !relayOrigin.trim()} onClick={saveRelay}>
						{t("settings.mobile.relaySave")}
					</Button>
				</div>
			)}
			{issue && (
				<p role="alert" className="text-caption text-warning">
					{status?.issue && !failed ? t(`settings.mobile.${status.issue}`) : t("settings.mobile.error")}
				</p>
			)}
			{!pending && !failed && channel === "cloudflare" && status?.issue === "cloudLimitedLocal" && (
				<Button size="sm" className="justify-self-start" onClick={() => void run({ action: "enable", channel, retryLocalProxy: true })}>
					{t("settings.mobile.retryLocalProxy")}
				</Button>
			)}
			{serveSetupUrl && (
				<Button size="sm" variant="outline" className="justify-self-start" onClick={() => void desktopApi.app.openExternal(serveSetupUrl, true).catch(() => undefined)}>
					{t("settings.mobile.openServeSetup")}
				</Button>
			)}
			{computer && failed && (
				<Button size="sm" variant="outline" className="justify-self-start" disabled={disabled} onClick={() => void run({ action: "status" })}>
					{t("common.retry")}
				</Button>
			)}
			{computer && !failed && enabled && status.baseURL && <ComputerPairingDetails address={status.baseURL} invite={invite} now={now} disabled={disabled} onAction={run} />}
			{!computer && enabled && !invite && (
				<Button size="sm" className="justify-self-start" disabled={disabled} onClick={() => void run({ action: "invite" })}>
					{t(status.devices.length ? "settings.mobile.add" : "settings.mobile.create")}
				</Button>
			)}
			{!computer && invite && (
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
					{editing === device.deviceId ? (
						<form
							className="flex min-w-0 flex-1 items-center gap-2"
							onSubmit={(event) => {
								event.preventDefault();
								const deviceName = draft.trim();
								if (!deviceName || deviceName.length > 100) return;
								setEditing("");
								if (deviceName !== device.deviceName) void run({ action: "rename", deviceId: device.deviceId, deviceName });
							}}
						>
							<Input className="min-w-0 flex-1" value={draft} maxLength={100} disabled={disabled} autoFocus aria-label={t("settings.mobile.rename")} onChange={(event) => setDraft(event.target.value)} />
							<Button size="sm" type="submit" disabled={disabled || !draft.trim()}>
								{t("common.save")}
							</Button>
							<Button size="sm" type="button" variant="ghost" onClick={() => setEditing("")}>
								{t("common.cancel")}
							</Button>
						</form>
					) : (
						<div className="min-w-0 flex-1">
							<p className="truncate text-sm">{device.deviceName}</p>
							<p className="text-xs text-text-tertiary">
								{t("settings.mobile.connectedVia", { channel: t(mobileChannelName(device.channel)) })} · {new Date(device.createdAt).toLocaleString()} · {device.deviceId.slice(0, 8)}
							</p>
						</div>
					)}
					{editing !== device.deviceId && (
						<Button
							variant="outline"
							size="sm"
							disabled={disabled}
							onClick={() => {
								setConfirm("");
								setEditing(device.deviceId);
								setDraft(device.deviceName);
							}}
						>
							{t("settings.mobile.rename")}
						</Button>
					)}
					{editing !== device.deviceId && confirm === device.deviceId && (
						<Button size="sm" variant="ghost" onClick={() => setConfirm("")}>
							{t("common.cancel")}
						</Button>
					)}
					{editing !== device.deviceId && (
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
					)}
				</div>
			))}
		</section>
	);
}
