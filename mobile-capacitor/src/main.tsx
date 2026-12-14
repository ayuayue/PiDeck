import { useEffect, useMemo, useRef, useState } from "react";
import { mobileManagement } from "@renderer/mobile/mobileManagement";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { bindMobileWeb, type MobileService } from "@renderer/mobile";
import { WebChatApp } from "@renderer/web/WebChatApp";
import { ensureI18nLocale, resolveLocale, setI18nLocale } from "@renderer/i18n";
import { bootstrapWebTheme } from "@renderer/web/webTheme";
import "@renderer/styles.css";
import "@renderer/web/web.css";
import { installNativeLifecycleBridge, installScanGuard, openCameraSettings, PairingScanError, scanPairingQr } from "./native";
import { clearSavedOrigin, connectService, invitationCode, invitationOrigin, loadSavedOrigin, pairDesktop } from "./pairing";

type PairingProps = { initialOrigin?: string; onPaired: () => void };

/** The native camera preview is a view behind the WebView; paint the transparent overlay before attaching it. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function PairingPage({ initialOrigin, onPaired }: PairingProps) {
  const [origin, setOrigin] = useState(initialOrigin ?? "");
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState(`${Capacitor.getPlatform()} device`);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scanAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("qr-scanning", scanning);
    return () => document.documentElement.classList.remove("qr-scanning");
  }, [scanning]);

  useEffect(() => () => scanAbort.current?.abort(), []);

  async function pair(invitation: string, targetOrigin: string) {
    setBusy(true);
    setError(null);
    try {
      await pairDesktop(targetOrigin, invitation, deviceName.trim() || "PiDeck Mobile");
      onPaired();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pairing failed.");
    } finally {
      setBusy(false);
    }
  }

  // A scan only fills the candidate address and code. Nothing is sent to the desktop until
  // the user reviews them and presses Pair device, so a wrong QR cannot reach an unconfirmed host.
  async function scan() {
    if (scanning) return;
    const controller = new AbortController();
    scanAbort.current = controller;
    setError(null);
    setNotice(null);
    setCameraBlocked(false);
    setScanning(true);
    try {
      const invitation = await scanPairingQr({ signal: controller.signal, ready: afterPaint() });
      if (!invitation) return;
      const targetOrigin = invitationOrigin(invitation);
      const scannedCode = invitationCode(invitation);
      setOrigin(targetOrigin);
      setCode(scannedCode);
      setNotice("Invitation scanned. Check the desktop address and code, then confirm with Pair device.");
    } catch (reason) {
      if (reason instanceof PairingScanError) setCameraBlocked(reason.failure === "permission-blocked");
      setError(reason instanceof Error ? reason.message : "QR scan failed.");
    } finally {
      scanAbort.current = null;
      setScanning(false);
    }
  }

  function cancelScan(): void {
    scanAbort.current?.abort();
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <section className="pairing-card w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Connect PiDeck Mobile</h1>
        <p className="mt-2 text-sm text-muted-foreground">Scan the invitation shown in PiDeck desktop, or enter its eight-digit code.</p>
        <label className="mt-4 block text-sm font-medium" htmlFor="server-origin">Desktop HTTPS address</label>
        <input id="server-origin" type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} required placeholder="https://desktop.example" className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2" value={origin} onChange={(event) => setOrigin(event.target.value)} disabled={busy} />
        <label className="mt-5 block text-sm font-medium" htmlFor="device-name">Device name</label>
        <input id="device-name" className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2" value={deviceName} onChange={(event) => setDeviceName(event.target.value)} disabled={busy} />
        <label className="mt-4 block text-sm font-medium" htmlFor="pair-code">Pairing code</label>
        <input id="pair-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} pattern="[0-9]{8}" className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 tracking-[0.35em]" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 8))} disabled={busy} />
        <div className="mt-5 flex gap-3">
          <button type="button" className="flex-1 rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" disabled={busy || scanning || code.length !== 8 || !origin.trim()} onClick={() => void pair(code, origin)}>Pair device</button>
          <button type="button" className="flex-1 rounded-md border border-input px-4 py-2 disabled:opacity-50" disabled={busy || scanning} onClick={() => void scan()}>Scan QR</button>
        </div>
        {notice ? <p className="mt-4 text-sm text-muted-foreground">{notice}</p> : null}
        {error ? <p role="alert" className="mt-4 text-sm text-destructive">{error}</p> : null}
        {cameraBlocked ? <button type="button" className="mt-3 rounded-md border border-input px-4 py-2 text-sm" onClick={() => void openCameraSettings()}>Open settings</button> : null}
      </section>
      {scanning ? (
        <div className="qr-scan-overlay">
          <div className="qr-scan-frame" aria-hidden="true" />
          <p className="qr-scan-hint">Hold the invitation QR code inside the frame.</p>
          <button type="button" className="qr-scan-cancel" onClick={cancelScan}>Cancel</button>
        </div>
      ) : null}
    </main>
  );
}

function MobileShell() {
  const [service, setService] = useState<MobileService>();
  const management = useMemo(() => service && mobileManagement(service), [service]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string>();
  const [savedOrigin, setSavedOrigin] = useState<string>();

  useEffect(() => {
    let active = true;
    const report = () => {
      if (active) setError("Mobile navigation unavailable.");
    };
    const guard = installScanGuard(report);
    void guard.catch(report);
    return () => {
      active = false;
      void guard.then((remove) => remove(), () => undefined);
    };
  }, []);

  function reload() {
    setError(undefined);
    setLoading(true);
    setService(undefined);
    setAttempt((previous) => previous + 1);
  }

  function resetNavigation() {
    history.replaceState({ mobileRoot: true }, "", "/");
  }

  useEffect(() => {
    let active = true;
    let current: MobileService | undefined;
    let release: (() => void) | undefined;
    let cleanup: Promise<() => void> | undefined;
    const report = (reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Mobile recovery failed.");
    };
    async function restore() {
      const origin = await loadSavedOrigin();
      if (!active) return;
      resetNavigation();
      if (!origin) return setLoading(false);
      setSavedOrigin(origin);
      current = connectService(origin, () => {
        if (!active) return;
        setService(undefined);
        setLoading(true);
        void clearSavedOrigin().then(() => {
          if (active) reload();
        }, report);
      });
      const restored = await current.restore();
      if (!active) return;
      if (restored) {
        release = bindMobileWeb(current);
        cleanup = installNativeLifecycleBridge(current, report);
        void cleanup.catch(report);
        setService(current);
      }
      setLoading(false);
    }
    void restore().catch(report);
    return () => {
      active = false;
      void cleanup?.then((remove) => remove(), () => undefined);
      if (release) release();
      else current?.dispose();
    };
  }, [attempt]);

  async function changeDesktop() {
    if (!service || revoking) return;
    setRevoking(true);
    setError(undefined);
    try {
      await service.revoke();
      await clearSavedOrigin();
      setSavedOrigin(undefined);
      reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not revoke this device.");
    } finally {
      setRevoking(false);
    }
  }

  return <>
    {error && <div role="alert" className="fixed bottom-4 left-4 right-4 z-[1001] bg-card p-3 text-destructive">{error} <button onClick={reload}>Retry</button></div>}
    {!loading && !service && <PairingPage initialOrigin={savedOrigin} onPaired={reload} />}
    {management && <WebChatApp management={management} onChangeDesktop={changeDesktop} revoking={revoking} />}
  </>;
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
  createRoot(root).render(<MobileShell />);
}

void start().catch((error: unknown) => {
  const root = document.getElementById("root");
  if (root) root.textContent = error instanceof Error ? error.message : "PiDeck Mobile could not start.";
});
