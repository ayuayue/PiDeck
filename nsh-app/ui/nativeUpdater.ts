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

export const GITHUB_STABLE_FEED_URL =
  "https://github.com/ayuayue/PiDeck/releases/download/nsh-latest/latest.json";
export const GITHUB_BETA_FEED_URL =
  "https://github.com/ayuayue/PiDeck/releases/download/nsh-beta/latest.json";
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

export function resolveFeedUrl(channel: "stable" | "beta", customFeedUrl?: string): string {
  const custom = (customFeedUrl ?? "").trim();
  if (custom) return custom;
  return channel === "beta" ? GITHUB_BETA_FEED_URL : GITHUB_STABLE_FEED_URL;
}

export function splitReleaseNotes(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s+/, "").trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : [raw.trim()];
}
