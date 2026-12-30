import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, LoaderCircle, LogOut, Monitor, QrCode, ScanLine, Wifi, WifiOff } from "lucide-react";
import { mobileManagement } from "@renderer/mobile/mobileManagement";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { bindMobileWeb, type MobileConnectionRoute, type MobileService } from "@renderer/mobile";
import { BuiltinLogoMark } from "@renderer/components/app/LogoMark";
import { WebChatApp } from "@renderer/web/WebChatApp";
import { clearWebViewCache, hasWebViewCache } from "@renderer/web/webViewCache";
import { ensureI18nLocale, resolveLocale, setI18nLocale, t } from "@renderer/i18n";
import { bootstrapWebTheme } from "@renderer/web/webTheme";
import "@renderer/styles.css";
import "@renderer/web/web.css";
import "./shell.css";
import "./chat.css";
import { UpdatePanel, UpdatesButton } from "./UpdatePanel";
import { installNativeLifecycleBridge, installScanGuard, openCameraSettings, PairingScanError, scanPairingQr } from "./native";
import { installNativeAgentAlerts, installNotificationOpen } from "./nativeNotifications";
import type { SavedConnection } from "@renderer/mobile/connectionRecords";
import { activateConnection, clearSavedOrigin, connectService, forgetConnection, loadConnections, loadSavedOrigin, pairDesktop, removeConnection, scannedInvitation, touchConnection } from "./pairing";

function ConnectionList({ records, active, busy, onReconnect, onForget }: {
  records: SavedConnection[];
  active?: string | null;
  busy: boolean;
  onReconnect: (origin: string) => void;
  onForget: (origin: string) => void;
}) {
  if (!records.length) return null;
  return <section className="mobile-connections" aria-label={t("mobile.connections.title")}>
    <p>{t("mobile.connections.title")}</p>
    {records.map((row) => {
      const current = row.origin === active;
      return <div className="connection-row" key={row.origin}>
        <button type="button" disabled={busy || current} aria-label={`${t("mobile.connections.reconnect")} ${row.label} ${row.origin}`} onClick={() => onReconnect(row.origin)}>
          <Monitor size={18} aria-hidden="true" />
          <span className="connection-text">
            <span className="connection-label">{row.label}{current ? ` \u00b7 ${t("mobile.connections.current")}` : ""}</span>
            <span className="connection-origin" dir="ltr">{row.origin}</span>
          </span>
        </button>
        <button type="button" className="forget" disabled={busy} onClick={() => onForget(row.origin)}>{t("mobile.connections.forget")}</button>
      </div>;
    })}
  </section>;
}

function connectionError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : "";
  const status = Number(/^Mobile (?:exchange|resume) (\d{3})$/.exec(message)?.[1]);
  if ([401, 410].includes(status)) return "mobile.pairing.rejected";
  if (status === 429) return "mobile.pairing.limited";
  if (status >= 502 && status < 600) return "mobile.pairing.gateway";
  if (!navigator.onLine) return "mobile.pairing.offline";
  if (reason instanceof Error && reason.name === "TimeoutError") return "mobile.pairing.timedOut";
  return "mobile.pairing.unreachable";
}

/** Paint the transparent view before attaching the camera behind it. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function visibleFailure(summary: string, reason: unknown): string {
  const detail = reason instanceof Error ? reason.message.trim() : "";
  return detail && !summary.includes(detail) ? `${summary} — ${detail}` : summary;
}

function PairingPage({ expired, onPaired }: { expired: boolean; onPaired: () => void }) {
  const [candidate, setCandidate] = useState<ReturnType<typeof scannedInvitation>>();
  const [records, setRecords] = useState<SavedConnection[]>([]);
  const [deviceName, setDeviceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const [error, setError] = useState<string | null>(expired ? t("mobile.pairing.expired") : null);
  const scanAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void loadConnections().then((rows) => { if (active) setRecords(rows); }, () => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("qr-scanning", scanning);
    return () => document.documentElement.classList.remove("qr-scanning");
  }, [scanning]);
  useEffect(() => () => scanAbort.current?.abort(), []);
  useEffect(() => {
    const onNative = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail.trim()) setError(detail);
      scanAbort.current?.abort();
      setScanning(false);
    };
    window.addEventListener("pideck:native-error", onNative);
    return () => window.removeEventListener("pideck:native-error", onNative);
  }, []);

  function reset() {
    setCandidate(undefined);
    setError(null);
  }
  useEffect(() => {
    if (!candidate || busy || scanning) return;
    const back = (event: Event) => { event.preventDefault(); reset(); };
    window.addEventListener("pideck:mobile-back", back);
    return () => window.removeEventListener("pideck:mobile-back", back);
  }, [candidate, busy, scanning]);

  async function pair() {
    if (!candidate || busy || scanning) return;
    const number = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const name = t("mobile.pairing.device", { platform: Capacitor.getPlatform() === "ios" ? "iOS" : "Android" }) + " · " + number;
    setDeviceName(name);
    setBusy(true);
    setError(null);
    try {
      await pairDesktop(candidate.origin, candidate.code, name);
      onPaired();
    } catch (reason) {
      const key = connectionError(reason);
      if (key === "mobile.pairing.rejected" || key === "mobile.pairing.timedOut") setCandidate(undefined);
      setError(t(key));
    } finally {
      setBusy(false);
    }
  }

  // Scanning never initiates traffic. A new scan also invalidates the last selection on cancel.
  async function scan() {
    if (scanAbort.current || busy) return;
    const controller = new AbortController();
    scanAbort.current = controller;
    reset();
    setCameraBlocked(false);
    setScanning(true);
    try {
      const invitation = await scanPairingQr({ signal: controller.signal, ready: afterPaint() });
      if (!invitation) return;
      try {
        setCandidate(scannedInvitation(invitation));
      } catch (reason) {
        setError(/^https?:\/\//i.test(invitation) ? t("mobile.pairing.web") : visibleFailure(t("mobile.pairing.invalid"), reason));
      }
    } catch (reason) {
      if (reason instanceof PairingScanError) setCameraBlocked(reason.failure === "permission-blocked");
      setError(visibleFailure(t(reason instanceof PairingScanError ? `mobile.pairing.${reason.failure}` : "mobile.pairing.failed"), reason));
    } finally {
      scanAbort.current = null;
      setScanning(false);
    }
  }

  async function reconnect(origin: string) {
    if (busy || scanning) return;
    setBusy(true);
    setError(null);
    try {
      await activateConnection(origin);
      onPaired();
    } catch (reason) {
      setError(t(connectionError(reason)));
    } finally {
      setBusy(false);
    }
  }

  async function forget(origin: string) {
    if (busy || scanning) return;
    setBusy(true);
    setError(null);
    try {
      await forgetConnection(origin);
      setRecords(await loadConnections());
    } catch {
      setError(t("mobile.pairing.revoke"));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <main className="pairing-card" inert={scanning}>
      <section>
        <header>
          {candidate && !busy && <button type="button" aria-label={t("common.back")} onClick={reset}><ChevronLeft size={28} /></button>}
          PiDeck
        </header>
        <article>
          <figure aria-hidden="true">
            <span><BuiltinLogoMark style="pi-tui" size={64} /></span>
          </figure>
          <h1>{t(busy ? "mobile.pairing.waiting" : candidate ? "mobile.pairing.review" : "mobile.pairing.title")}</h1>
          {busy ? <div role="status">
            <strong>{deviceName.slice(0, -9)}<span className="sr-only"> · </span><b>{deviceName.slice(-6)}</b></strong>
            <p className="mt-3">{t("mobile.pairing.approve")}</p>
          </div> : <p>{t(candidate ? "mobile.pairing.scanned" : "mobile.pairing.hint")}</p>}
          {!candidate && !busy && <ConnectionList records={records} busy={busy || scanning} onReconnect={(origin) => void reconnect(origin)} onForget={(origin) => void forget(origin)} />}
          {candidate && <aside>
            <Monitor size={26} aria-hidden="true" />
            <div><label htmlFor="server-origin">{t("mobile.pairing.address")}</label>
              <output id="server-origin" dir="ltr">{candidate.origin}</output></div>
          </aside>}
        </article>
        {error && <p role="alert" className="whitespace-pre-wrap">{error}</p>}
        <footer>
          {busy ? <p className="text-center"><LoaderCircle aria-hidden="true" className="mx-auto animate-spin" /></p> : <>
            {cameraBlocked && <button type="button" data-primary onClick={() => void openCameraSettings().catch(() => setError(t("mobile.pairing.failed")))}>{t("mobile.pairing.settings")}</button>}
            {candidate && <button type="button" data-primary onClick={() => void pair()}>{t(error ? "common.retry" : "mobile.pairing.pair")}</button>}
            <button type="button" data-primary={!candidate && !cameraBlocked ? "" : undefined} aria-label={t("mobile.pairing.scan")} disabled={scanning} onClick={() => void scan()}>
              {candidate ? <QrCode size={20} /> : <ScanLine size={22} />}{t(candidate ? "mobile.pairing.retryScan" : "mobile.pairing.scan")}
            </button>
            {!candidate && <UpdatesButton />}
          </>}
        </footer>
      </section>
    </main>
    {scanning && <div className="qr-scan-overlay" role="dialog" aria-label={t("mobile.pairing.scan")}>
      <div className="qr-scan-frame" aria-hidden="true" />
      <p className="qr-scan-hint">{t("mobile.pairing.frame")}</p>
      <button type="button" className="qr-scan-cancel" onClick={() => scanAbort.current?.abort()}>{t("common.cancel")}</button>
    </div>}
  </>;
}

type Recovery = ReturnType<typeof connectionError> | "mobile.pairing.navigation" | "mobile.pairing.recovery" | "mobile.pairing.revoke";

function MobileShell() {
  const [service, setService] = useState<MobileService>();
  const management = useMemo(() => service && mobileManagement(service), [service]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<Recovery>();
  const [expired, setExpired] = useState(false);
  const [records, setRecords] = useState<SavedConnection[]>([]);
  const [activeOrigin, setActiveOrigin] = useState<string | null>(null);
  const [connectionRoute, setConnectionRoute] = useState<MobileConnectionRoute>("remote");

  function reload() {
    setError(undefined);
    setLoading(true);
    setService(undefined);
    setAttempt((previous) => previous + 1);
  }

  useEffect(() => {
    let active = true;
    const report = () => { if (active) setError("mobile.pairing.navigation"); };
    const guard = installScanGuard(report);
    void guard.catch(report);
    return () => {
      active = false;
      void guard.then((remove) => remove(), () => undefined);
    };
  }, [attempt]);

  useEffect(() => {
    let active = true;
    let unauthorized = false;
    installNotificationOpen();
    let current: MobileService | undefined;
    let release: (() => void) | undefined;
    let cleanup: Promise<() => void> | undefined;
    let stopAlerts: () => void = () => undefined;
    const report = () => { if (active) setError("mobile.pairing.recovery"); };
    async function restore() {
      const origin = await loadSavedOrigin();
      if (!active) return;
      history.replaceState({ mobileRoot: true }, "", "/");
      if (!origin) return setLoading(false);
      setConnectionRoute("remote");
      current = connectService(origin, () => {
        if (!active || unauthorized) return;
        unauthorized = true;
        clearWebViewCache();
        setExpired(true);
        setService(undefined);
        setLoading(true);
        void removeConnection(origin).then(() => { if (active) reload(); }, report);
      }, (route) => {
        if (active) setConnectionRoute(route);
      });
      const restored = await current.restore();
      if (!active) return;
      if (restored) {
        release = bindMobileWeb(current);
        cleanup = installNativeLifecycleBridge(current, report);
        stopAlerts = installNativeAgentAlerts(current);
        void cleanup.catch(report);
        setExpired(false);
        setService(current);
        void touchConnection(origin).catch(() => undefined);
        if (hasWebViewCache()) setLoading(false);
        try {
          await current.resume({ initial: true });
        } catch (reason) {
          if (active && !unauthorized) {
            const recovery = connectionError(reason);
            if (!hasWebViewCache() || recovery === "mobile.pairing.rejected") setError(recovery);
          }
          return;
        }
        if (!active || unauthorized) return;
      }
      setLoading(false);
    }
    void restore().catch(report);
    return () => {
      active = false;
      stopAlerts();
      void cleanup?.then((remove) => remove(), () => undefined);
      if (release) release();
      else current?.dispose();
    };
  }, [attempt]);

  useEffect(() => {
    let active = true;
    void Promise.all([loadConnections(), loadSavedOrigin()]).then(([rows, origin]) => {
      if (!active) return;
      setRecords(rows);
      setActiveOrigin(origin);
    }, () => undefined);
    return () => { active = false; };
  }, [attempt, service]);

  useEffect(() => {
    if (!loading || !error || !service || revoking) return;
    window.addEventListener("online", reload, { once: true });
    return () => window.removeEventListener("online", reload);
  }, [loading, error, service, revoking]);

  async function disconnectDesktop() {
    if (revoking) return;
    setRevoking(true);
    setError(undefined);
    try {
      clearWebViewCache();
      await clearSavedOrigin();
      setExpired(false);
      reload();
    } catch {
      setError("mobile.pairing.revoke");
    } finally {
      setRevoking(false);
    }
  }

  async function forgetSaved(origin: string, localOnly = false) {
    if (revoking) return;
    setRevoking(true);
    setError(undefined);
    const current = service && activeOrigin === origin ? service : undefined;
    try {
      await forgetConnection(origin, current, localOnly);
      clearWebViewCache();
      if (current || activeOrigin === origin) {
        setExpired(false);
        reload();
      } else {
        setRecords((rows) => rows.filter((row) => row.origin !== origin));
      }
    } catch {
      setError("mobile.pairing.revoke");
    } finally {
      setRevoking(false);
    }
  }

  async function reconnectSaved(origin: string) {
    if (revoking || origin === activeOrigin) return;
    setRevoking(true);
    setError(undefined);
    try {
      await activateConnection(origin);
      clearWebViewCache();
      setExpired(false);
      reload();
    } catch {
      setError("mobile.pairing.revoke");
    } finally {
      setRevoking(false);
    }
  }

  if (error || (loading && (!service || !hasWebViewCache()))) return <main className="pairing-card"><section>
    <header>PiDeck</header>
    {error ? <>
      <article>
        <figure><span><WifiOff size={36} aria-hidden="true" /></span></figure>
        <h1>{t("mobile.pairing.title")}</h1>
        <p role="alert">{t(error)}</p>
        {service && error !== "mobile.pairing.revoke" && <p>{t("mobile.pairing.revoke")}</p>}
        <ConnectionList records={records} active={activeOrigin} busy={revoking} onReconnect={(origin) => void reconnectSaved(origin)} onForget={(origin) => void forgetSaved(origin, origin === activeOrigin)} />
      </article>
      <footer>
        <button type="button" data-primary disabled={revoking} onClick={reload}>{t("common.retry")}</button>
        {service && activeOrigin && <button type="button" disabled={revoking} onClick={() => void forgetSaved(activeOrigin, true)}>{t("mobile.pairing.forget")}</button>}
        {!service && activeOrigin && <button type="button" disabled={revoking} onClick={() => void disconnectDesktop()}>{t("web.mobileChangeDesktop")}</button>}
      </footer>
    </> : <article role="status">
      <figure><LoaderCircle className="animate-spin" aria-hidden="true" /></figure>
      <p className="mt-4">{t("mobile.pairing.restoring")}</p>
    </article>}
  </section></main>;
  return management ? <WebChatApp mobileAccessory={<><ConnectionList records={records} active={activeOrigin} busy={revoking} onReconnect={(origin) => void reconnectSaved(origin)} onForget={(origin) => void forgetSaved(origin)} /><p className="mobile-connections-hint" role="status">{connectionRoute === "lan" ? <><Wifi size={15} aria-hidden="true" />{t("mobile.connection.lan")}</> : <>{t("mobile.connection.remote")}</>}</p><p className="mobile-connections-hint">{t("mobile.connections.kept")}</p><button type="button" data-testid="mobile-disconnect" disabled={revoking} onClick={() => void disconnectDesktop()}><LogOut size={19} aria-hidden="true" />{t("web.mobileChangeDesktop")}</button><UpdatesButton /></>} management={management} onChangeDesktop={() => void disconnectDesktop()} revoking={revoking} /> : <PairingPage expired={expired} onPaired={reload} />;
}

async function start(): Promise<void> {
  const initialLocale = resolveLocale("system");
  await ensureI18nLocale(initialLocale);
  setI18nLocale(initialLocale);
  document.documentElement.lang = initialLocale === "pseudo" ? "en-US" : initialLocale;
  bootstrapWebTheme();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing application root.");
  if (!Capacitor.isNativePlatform()) throw new Error("The connected mobile client runs only on a native Capacitor platform.");
  createRoot(root).render(<><MobileShell /><UpdatePanel /></>);
}

void start().catch(() => {
  const root = document.getElementById("root");
  if (!root) return;
  const retry = document.createElement("button");
  retry.textContent = t("common.retry");
  retry.onclick = () => location.reload();
  root.replaceChildren(t("mobile.pairing.start"), retry);
});
