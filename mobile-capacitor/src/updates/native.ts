import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { releaseDownloadUrls } from "./config";
import type { AvailableRelease, DeviceUpdateInfo, IosUpdateRoute, UpdatePlatform } from "./types";

/** Rejection carrying a stable code the UI maps to localized copy. */
export class UpdateError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "UpdateError";
    this.code = code;
  }
}

/**
 * Capacitor rejects a plugin call with a plain Error that carries the native `code` in a
 * property - not as an UpdateError. Read that code back so callers keep the specific copy
 * (checksum, signature, install permission) instead of collapsing every failure to "download".
 */
const ERROR_CODE_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

export function updateErrorCode(error: unknown, fallback = "download-failed"): string {
  if (error instanceof UpdateError) return error.code;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  return typeof code === "string" && ERROR_CODE_PATTERN.test(code) ? code : fallback;
}

interface DownloadProgressPayload {
  received: number;
  total: number;
}

interface AppUpdaterNativePlugin {
  getInfo(): Promise<DeviceUpdateInfo>;
  downloadAndInstall(options: {
    url: string;
    sha256: string;
    size: number;
    versionCode: number;
    versionName: string;
  }): Promise<{ status: "installer-opened" }>;
  openStore(options: { url: string; route: IosUpdateRoute }): Promise<{ opened: boolean }>;
  openInstallSettings(): Promise<void>;
  addListener(
    eventName: "downloadProgress",
    listener: (payload: DownloadProgressPayload) => void,
  ): Promise<PluginListenerHandle>;
}

const AppUpdater = registerPlugin<AppUpdaterNativePlugin>("AppUpdater");

/** `null` on the desktop/browser preview, where in-app updates make no sense. */
export function updaterPlatform(): UpdatePlatform | null {
  const platform = Capacitor.getPlatform();
  return platform === "android" || platform === "ios" ? platform : null;
}

/**
 * Ask the native side for the installed version (and, on Android, whether PiDeck may install
 * unknown apps). Returns null rather than throwing so the component can render "unsupported"
 * instead of an error card.
 */
export async function readDeviceUpdateInfo(): Promise<DeviceUpdateInfo | null> {
  const platform = updaterPlatform();
  if (!platform || !Capacitor.isNativePlatform()) return null;
  try {
    const info = await AppUpdater.getInfo();
    if (!info || info.platform !== platform) return null;
    if (typeof info.versionName !== "string" || info.versionName.length === 0) return null;
    if (!Number.isInteger(info.versionCode) || info.versionCode < 0) return null;
    return {
      platform,
      appId: typeof info.appId === "string" ? info.appId : "",
      versionName: info.versionName,
      versionCode: info.versionCode,
      installPackagesAllowed:
        typeof info.installPackagesAllowed === "boolean" ? info.installPackagesAllowed : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Download and hand the verified APK to the system installer. The native side re-checks size,
 * SHA-256, package name, versionCode and the signing certificate before it starts a session -
 * this wrapper only forwards the manifest values.
 */
export async function downloadAndInstallUpdate(release: AvailableRelease): Promise<void> {
  if (!Capacitor.isNativePlatform() || release.platform !== "android") {
    throw new UpdateError("unsupported-platform");
  }
  if (!release.sha256 || !release.size) throw new UpdateError("download-failed");
  const urls = releaseDownloadUrls(release.url);
  let last: unknown;
  for (const url of urls) {
    try {
      await AppUpdater.downloadAndInstall({
        url,
        sha256: release.sha256,
        size: release.size,
        versionCode: release.versionCode,
        versionName: release.versionName,
      });
      return;
    } catch (error) {
      const code = updateErrorCode(error, "");
      if (code === "unsupported-platform" || code === "install-permission") throw error;
      last = error;
    }
  }
  throw last instanceof Error ? last : new UpdateError("download-failed");
}

/** iOS has no in-app install path: open the App Store/TestFlight listing instead. */
export async function openStorePage(url: string, route: IosUpdateRoute): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const result = await AppUpdater.openStore({ url, route });
  if (!result?.opened) throw new UpdateError("store-open-failed");
}

export async function openInstallSettings(): Promise<void> {
  if (!Capacitor.isNativePlatform()) throw new UpdateError("unsupported-platform");
  await AppUpdater.openInstallSettings();
}

/**
 * Subscribe to cumulative download progress. Resolves to a no-op unsubscribe when the plugin
 * is unavailable so callers never have to branch.
 */
export async function subscribeDownloadProgress(
  listener: (progress: { received: number; total: number }) => void,
): Promise<() => void> {
  if (!Capacitor.isNativePlatform()) return () => undefined;
  try {
    const handle = await AppUpdater.addListener("downloadProgress", (payload) => {
      const received = Math.max(0, Math.floor(Number(payload?.received) || 0));
      const total = Math.max(0, Math.floor(Number(payload?.total) || 0));
      listener({ received, total });
    });
    return () => {
      void handle.remove();
    };
  } catch {
    return () => undefined;
  }
}
