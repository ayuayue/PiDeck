import { App } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { BarcodeFormat, BarcodeScanner, LensFacing } from "@capacitor-mlkit/barcode-scanning";
import { KeychainAccess, SecureStorage } from "@aparajita/capacitor-secure-storage";
import type { MobileService } from "@renderer/mobile";
export { androidRelayFetch } from "./relayFetch";
export { nativeLanFetch } from "./lanFetch";

/** Native-only storage: never fall back to localStorage or the plugin's web implementation. */
export const secureCredentials = {
  async get(key: string): Promise<string | null> {
    requireNative();
    const value = await SecureStorage.get(key);
    if (value === null || typeof value === "string") return value;
    throw new Error("Unexpected secure credential value.");
  },
  async set(key: string, value: string): Promise<void> {
    requireNative();
    await SecureStorage.set(key, value, true, false, KeychainAccess.whenUnlockedThisDeviceOnly);
  },
  async remove(key: string): Promise<void> {
    requireNative();
    await SecureStorage.remove(key);
  },
};

function requireNative(): void {
  if (!Capacitor.isNativePlatform()) throw new Error("This operation requires a native platform.");
}

/**
 * Why a scan produced no invitation. The pairing page needs to tell a missing camera,
 * a permission the user may still grant, a permission Android will no longer prompt for,
 * and a timeout apart — they need different recovery steps.
 */
export type PairingScanFailure = "unsupported" | "permission-denied" | "permission-blocked" | "timeout" | "failed";

export class PairingScanError extends Error {
  constructor(readonly failure: PairingScanFailure, message: string) {
    super(message);
    this.name = "PairingScanError";
  }
}

const CAMERA_BLOCKED = "Camera access is blocked for this app. Enable it in Settings, then scan again.";
const CAMERA_REQUIRED = "Camera access is required to scan the pairing QR code.";
const SCAN_TIMEOUT_MS = 60_000;

let activeScan: AbortController | undefined;

/** A hardware back press cancels the running scan instead of leaving the pairing page. */
export function cancelActiveScan(): boolean {
  if (!activeScan) return false;
  activeScan.abort();
  return true;
}

/** Only reachable after Android reported "denied" (no further system prompt). */
export async function openCameraSettings(): Promise<void> {
  requireNative();
  await BarcodeScanner.openSettings();
}

async function requestCameraAccess(signal: AbortSignal): Promise<void> {
  const current = await BarcodeScanner.checkPermissions();
  if (signal.aborted || current.camera === "granted") return;
  // "denied" is Capacitor's permanently-denied state: requestPermissions() would not prompt again.
  if (current.camera === "denied") throw new PairingScanError("permission-blocked", CAMERA_BLOCKED);
  const requested = await BarcodeScanner.requestPermissions();
  if (requested.camera === "granted") return;
  if (requested.camera === "denied") throw new PairingScanError("permission-blocked", CAMERA_BLOCKED);
  throw new PairingScanError("permission-denied", CAMERA_REQUIRED);
}

type ScanOutcome = { status: "scanned"; value: string } | { status: "cancelled" } | { status: "failed"; error: Error };

function pairingCandidate(barcodes: { rawValue?: string | null }[]): string | undefined {
  // The desktop Web tab may show a browser QR next to the invitation.
  let first: string | undefined;
  for (const barcode of barcodes) {
    const value = barcode.rawValue?.trim();
    if (!value) continue;
    if (/^pideck:\/\/pair\?/i.test(value)) return value;
    first ??= value;
  }
  return first;
}

/**
 * Camera-based scan using the on-device ML Kit model that ships inside the APK.
 *
 * The plugin's `scan()` helper delegates to Google Play Services' downloadable code scanner,
 * which never becomes available on devices without a signed-in Play account. `startScan()`
 * binds CameraX and the bundled `com.google.mlkit:barcode-scanning` interpreter instead, so
 * scanning works offline. The camera preview is a native view behind the WebView, so the page
 * has to be transparent while this runs.
 *
 * Returns the raw invitation for the caller to validate; pairing is never started from here.
 */
export async function scanPairingQr(options: { signal?: AbortSignal; ready?: Promise<void> } = {}): Promise<string | undefined> {
  requireNative();
  if (activeScan || options.signal?.aborted) return undefined;

  const session = new AbortController();
  const abortSession = (): void => session.abort();
  options.signal?.addEventListener("abort", abortSession, { once: true });
  activeScan = session;

  let settle: (outcome: ScanOutcome) => void = () => undefined;
  const outcome = new Promise<ScanOutcome>((resolve) => {
    let settled = false;
    settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
  });

  let scanned: PluginListenerHandle | undefined;
  let failed: PluginListenerHandle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  session.signal.addEventListener("abort", () => settle({ status: "cancelled" }), { once: true });

  try {
    await options.ready;
    if (session.signal.aborted) return undefined;
    const { supported } = await BarcodeScanner.isSupported();
    if (session.signal.aborted) return undefined;
    if (!supported) throw new PairingScanError("unsupported", "This device has no camera, so the pairing QR code cannot be scanned.");
    await requestCameraAccess(session.signal);
    if (session.signal.aborted) return undefined;
    scanned = await BarcodeScanner.addListener("barcodesScanned", ({ barcodes }) => {
      const value = pairingCandidate(barcodes);
      if (value) settle({ status: "scanned", value });
    });
    if (session.signal.aborted) return undefined;
    failed = await BarcodeScanner.addListener("scanError", ({ message }) => {
      settle({ status: "failed", error: new PairingScanError("failed", message || "The QR code could not be scanned.") });
    });
    if (session.signal.aborted) return undefined;
    timer = setTimeout(() => {
      settle({ status: "failed", error: new PairingScanError("timeout", "No QR code was detected. Hold the code inside the frame and try again.") });
    }, SCAN_TIMEOUT_MS);
    started = true;
    await BarcodeScanner.startScan({ formats: [BarcodeFormat.QrCode], lensFacing: LensFacing.Back });
    const result = await outcome;
    if (session.signal.aborted) return undefined;
    if (result.status === "scanned") return result.value;
    if (result.status === "cancelled") return undefined;
    throw result.error;
  } catch (error) {
    if (session.signal.aborted) return undefined;
    if (error instanceof PairingScanError) throw error;
    throw new PairingScanError("failed", error instanceof Error ? error.message : "The QR code could not be scanned.");
  } finally {
    clearTimeout(timer);
    // Release the camera and the native preview view on every path, including cancel.
    await scanned?.remove().catch(() => undefined);
    await failed?.remove().catch(() => undefined);
    if (started) await BarcodeScanner.stopScan().catch(() => undefined);
    if (activeScan === session) activeScan = undefined;
    options.signal?.removeEventListener("abort", abortSession);
  }
}

/**
 * Owns the camera while a scan runs, so it must outlive any single page: the pairing page
 * starts a scan before a service exists. Back cancels the scan instead of leaving the page,
 * and backgrounding the app releases the camera.
 */
export async function installScanGuard(onError: (error: unknown) => void): Promise<() => void> {
  if (!Capacitor.isNativePlatform()) return () => undefined;
  const appState = await App.addListener("appStateChange", ({ isActive }) => {
    // Returning requires an explicit new scan; nothing else here waits for one.
    if (!isActive) cancelActiveScan();
  });
  try {
    const back = await App.addListener("backButton", ({ canGoBack }) => {
      if (cancelActiveScan()) return;
      if (!window.dispatchEvent(new Event("pideck:mobile-back", { cancelable: true }))) return;
      if (history.state?.__pideckDismiss || (canGoBack && !history.state?.mobileRoot)) history.back();
      else void App.minimizeApp().catch(onError);
    });
    return () => {
      void appState.remove().catch(onError);
      void back.remove().catch(onError);
    };
  } catch (error) {
    await appState.remove();
    throw error;
  }
}

/** DOMException is not an Error subclass in browsers, so abort/timeout reasons need a name lookup. */
function errorName(reason: unknown): string | undefined {
  const name = (reason as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : undefined;
}

/** The shared service owns stream restarts; WebChat keeps its existing overlay/back stack. */
export async function installNativeLifecycleBridge(service: MobileService, onError: (error: unknown) => void): Promise<() => void> {
  requireNative();
  // Android may report foreground/online before DNS and the tunnel recover. Never unmount
  // an existing chat for a transient refresh failure: the composer owns unsent text.
  let generation = 0;
  let foreground = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    generation++;
    // The stale attempt may be waiting on a socket the network switch or backgrounding already
    // killed; abort it so the next refresh starts now instead of inheriting its 5 s timeout.
    service.cancelResume();
  }
  function resume() {
    if (!foreground) return;
    cancel();
    const ticket = generation;
    let delay = 750;
    let restarted = false;
    async function refresh() {
      if (ticket !== generation) return;
      try {
        // Only this burst's first attempt restarts the live subscriptions; a retry must not interrupt
        // the ones that already reconnected, and the service still merges concurrent refreshes.
        const attempt = service.resume({ streams: !restarted });
        restarted = true;
        await attempt;
        if (ticket === generation) document.dispatchEvent(new Event("visibilitychange"));
      } catch (reason) {
        if (ticket !== generation) return;
        const message = reason instanceof Error ? reason.message : "";
        // 401 is owned by the credential invalidation callback. Never retry a revoked identity.
        if (message === "Mobile authentication expired" || message === "Mobile connection unavailable") return;
        // A cancelled attempt (backgrounded, or superseded by a newer event) is not a failure.
        if (errorName(reason) === "AbortError") return;
        const status = Number(/^Mobile resume (\d{3})$/.exec(message)?.[1]);
        if (!(reason instanceof TypeError || errorName(reason) === "TimeoutError" ||
              status === 408 || status === 429 || status >= 500)) {
          onError(reason);
          return;
        }
        timer = setTimeout(refresh, delay);
        delay = Math.min(15000, delay * 2);
      }
    }
    void refresh();
  }
  const appState = await App.addListener("appStateChange", ({ isActive }) => {
    foreground = isActive;
    if (isActive) resume();
    else cancel();
  });
  window.addEventListener("online", resume);
  return () => {
    foreground = false;
    cancel();
    window.removeEventListener("online", resume);
    void appState.remove().catch(onError);
  };
}
