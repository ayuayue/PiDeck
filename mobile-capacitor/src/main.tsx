import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { bindMobileWeb, type MobileService } from "@renderer/mobile";
import { WebChatApp } from "@renderer/web/WebChatApp";
import { resolveLocale, setI18nLocale } from "@renderer/i18n";
import { bootstrapWebTheme } from "@renderer/web/webTheme";
import "@renderer/styles.css";
import "@renderer/web/web.css";
import { installNativeLifecycleBridge, scanPairingQr } from "./native";
import { connectService } from "./pairing";

type PairingProps = { service: MobileService; origin: string; onPaired: () => void };

function PairingPage({ service, origin, onPaired }: PairingProps) {
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState(`${Capacitor.getPlatform()} device`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pair(invitation: string) {
    setBusy(true);
    setError(null);
    try {
      await service.pair(invitation, deviceName.trim() || "PiDeck Mobile");
      onPaired();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pairing failed.");
    } finally {
      setBusy(false);
    }
  }

  async function scan() {
    setBusy(true);
    setError(null);
    try {
      const invitation = await scanPairingQr();
      if (!invitation) return;
      await service.pair(invitation, deviceName.trim() || "PiDeck Mobile");
      onPaired();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "QR scan failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Connect PiDeck Mobile</h1>
        <p className="mt-2 text-sm text-muted-foreground">Scan the invitation shown in PiDeck desktop, or enter its eight-digit code.</p>
        <p className="mt-3 break-all rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{origin}</p>
        <label className="mt-5 block text-sm font-medium" htmlFor="device-name">Device name</label>
        <input id="device-name" className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2" value={deviceName} onChange={(event) => setDeviceName(event.target.value)} disabled={busy} />
        <label className="mt-4 block text-sm font-medium" htmlFor="pair-code">Pairing code</label>
        <input id="pair-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} pattern="[0-9]{8}" className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 tracking-[0.35em]" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 8))} disabled={busy} />
        <div className="mt-5 flex gap-3">
          <button type="button" className="flex-1 rounded-md bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" disabled={busy || code.length !== 8} onClick={() => void pair(code)}>Pair device</button>
          <button type="button" className="flex-1 rounded-md border border-input px-4 py-2 disabled:opacity-50" disabled={busy} onClick={() => void scan()}>Scan QR</button>
        </div>
        {error ? <p role="alert" className="mt-4 text-sm text-destructive">{error}</p> : null}
      </section>
    </main>
  );
}

function MobileShell({ origin }: { origin: string }) {
  const [generation, setGeneration] = useState(0);
  const [service, setService] = useState<MobileService>();
  const [paired, setPaired] = useState(false);
  const [bound, setBound] = useState(false);
  const [error, setError] = useState<string>();

  function reset(message?: string) {
    setError(message);
    setBound(false);
    setPaired(false);
    setService(undefined);
    setGeneration((value) => value + 1);
  }

  useEffect(() => {
    let active = true;
    const current = connectService(origin, () => {
      if (active) reset("Mobile authorization expired. Pair this device again.");
    });
    void current.restore().then((restored) => {
      if (!active) return;
      setService(current);
      setPaired(restored);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load secure mobile credentials.");
    });
    return () => { active = false; current.dispose(); };
  }, [origin, generation]);

  useEffect(() => {
    if (!paired || !service) return;
    const release = bindMobileWeb(service);
    let active = true;
    const report = (reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Mobile lifecycle recovery failed.");
    };
    const cleanup = installNativeLifecycleBridge(service, report);
    void cleanup.catch(report);
    setBound(true);
    return () => {
      active = false;
      void cleanup.then((remove) => remove(), () => undefined);
      release();
    };
  }, [paired, service]);

  return <>
    {error && <div role="alert" className="fixed bottom-4 left-4 right-4 z-[1001] bg-card p-3 text-destructive">{error} <button onClick={() => reset()}>Retry</button></div>}
    {service && !paired && <PairingPage service={service} origin={origin} onPaired={() => { setError(undefined); setPaired(true); }} />}
    {service && bound && <>
      <button type="button" className="fixed right-3 top-3 z-[1000] rounded-md border border-border bg-card px-3 py-2 text-sm shadow" onClick={() => void service.revoke().then(() => reset()).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not revoke this device."))}>Revoke device</button>
      <WebChatApp />
    </>}
  </>;
}

async function start(): Promise<void> {
  const initialLocale = resolveLocale("system");
  setI18nLocale(initialLocale);
  document.documentElement.lang = initialLocale === "pseudo" ? "en-US" : initialLocale;
  bootstrapWebTheme();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing application root.");

  if (!Capacitor.isNativePlatform()) throw new Error("The connected mobile client runs only on a native Capacitor platform.");
  const origin = import.meta.env.VITE_PIDECK_SERVER_ORIGIN;
  if (!origin) throw new Error("VITE_PIDECK_SERVER_ORIGIN must be set to the desktop HTTPS origin.");
  createRoot(root).render(<MobileShell origin={origin} />);
}

void start().catch((error: unknown) => {
  const root = document.getElementById("root");
  if (root) root.textContent = error instanceof Error ? error.message : "PiDeck Mobile could not start.";
});
