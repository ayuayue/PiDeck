import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  restartToPackage,
  runningPackage,
  shellInfo,
  type AppUpdate,
  type PackageUpdate,
  type RunningPackage,
  type ShellInfo,
  type UpdateProgress,
} from "nsh/updater";
import type { UpdateRelease } from "./api";

export const DEFAULT_LOCAL_FEED_URL = "http://127.0.0.1:4173/latest.json";

export interface NativeUpdaterDriver {
  shellInfo(): ShellInfo;
  runningPackage(): RunningPackage | null;
  checkForPackage(options?: { locale?: string; url?: string }): Promise<PackageUpdate | null>;
  downloadPackage(onProgress?: (progress: UpdateProgress) => void): Promise<void>;
  restartToPackage(): Promise<void>;
  checkForUpdate(options?: { url?: string; channel?: string; locale?: string }): Promise<AppUpdate | null>;
  downloadUpdate(
    onProgress?: (progress: UpdateProgress) => void,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  installAndRestart(): Promise<void>;
  installOnQuit(): Promise<void>;
}

export const defaultNativeUpdaterDriver: NativeUpdaterDriver = {
  shellInfo,
  runningPackage,
  checkForPackage,
  downloadPackage,
  restartToPackage,
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
};

export function splitReleaseNotes(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s+/, "").trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : [raw.trim()];
}

export async function checkNativeRelease(
  driver: NativeUpdaterDriver,
  url: string | undefined,
  packagesSupported: boolean,
  kind?: "package" | "shell",
): Promise<UpdateRelease | null> {
  if (packagesSupported && kind !== "shell") {
    const pkg = await driver.checkForPackage(url ? { url } : undefined);
    if (pkg) return {
      kind: "package", version: pkg.version, build: pkg.build,
      notes: splitReleaseNotes(pkg.notes), size: pkg.size ?? 0, releasedAt: Date.now(),
      phase: "available", progress: 0, canInstall: true, shellOnly: false,
    };
  }
  if (kind === "package") return null;
  const app = await driver.checkForUpdate(url ? { url } : { channel: "stable" });
  return app ? {
    kind: "shell", version: app.version, notes: splitReleaseNotes(app.notes),
    size: 0, releasedAt: Date.now(), phase: "available", progress: 0,
    canInstall: app.canInstall, shellOnly: app.shell,
  } : null;
}
