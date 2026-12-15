import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UPDATE_FEED_EXTRA_HOSTS, UPDATE_FEED_OVERRIDE } from "./buildEnv";
import { checkForUpdate } from "./client";
import { nativeFeed } from "../updateFeed";
import { buildUpdateFeed, DEFAULT_TRUSTED_HOSTS } from "./config";
import {
  detectUpdateLocale,
  updateCopy,
  updateErrorCopyKey,
  type UpdateCopy,
  type UpdateCopyKey,
  type UpdateLocale,
} from "./copy";
import { isIosStoreUrl, isTrustedStoreUrl, releaseNotesFor } from "./manifest";
import {
  downloadAndInstallUpdate,
  openInstallSettings,
  openStorePage,
  readDeviceUpdateInfo,
  subscribeDownloadProgress,
  updateErrorCode,
  updaterPlatform,
} from "./native";
import { readAutoDownload, writeAutoDownload } from "./settings";
import type { AvailableRelease, DeviceUpdateInfo, UpdateFeed } from "./types";
import "./updates.css";

function resolveFeed(): UpdateFeed | null {
  try {
    return buildUpdateFeed({
      manifestUrl: UPDATE_FEED_OVERRIDE,
      extraHosts: UPDATE_FEED_EXTRA_HOSTS,
    });
  } catch {
    return null;
  }
}

/** Built once: the feed comes from build-time env and never changes while the app runs. */
const UPDATE_FEED = resolveFeed();

type UnavailableCode =
  | "unsupported"
  | "no-source"
  | "bad-source"
  | "unpublished"
  | "unreachable"
  | "invalid";

type View =
  | { phase: "checking" }
  | { phase: "current" }
  | { phase: "available"; release: AvailableRelease }
  | { phase: "downloading"; release: AvailableRelease; received: number; total: number }
  | { phase: "installing"; release: AvailableRelease }
  | { phase: "store"; release: AvailableRelease }
  | { phase: "failed"; code: string; release?: AvailableRelease }
  | { phase: "unavailable"; code: UnavailableCode };

const UNAVAILABLE_COPY: Record<UnavailableCode, UpdateCopyKey> = {
  unsupported: "unsupported",
  "no-source": "noSource",
  "bad-source": "badSource",
  unpublished: "unpublished",
  unreachable: "unreachable",
  invalid: "invalidManifest",
};

export interface UpdateControlProps {
  /** One-line pill for tight spots such as the paired-device page. */
  compact?: boolean;
}

function formatBytes(bytes: number, locale: UpdateLocale): string {
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (bytes >= 1024 * 1024) return `${formatter.format(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${formatter.format(bytes / 1024)} KB`;
  return `${formatter.format(bytes)} B`;
}

/**
 * Mobile update panel. Checks the trusted feed on mount, offers a manual re-check, and on
 * Android can download + hand a verified APK to the system installer. iOS only opens the
 * App Store/TestFlight listing - there is no silent install path, by design.
 */
export function UpdateControl({ compact = false }: UpdateControlProps) {
  const locale = useMemo<UpdateLocale>(
    () => detectUpdateLocale(document.documentElement.lang, navigator.language),
    [],
  );
  const copy = useMemo<UpdateCopy>(() => updateCopy(locale), [locale]);
  const [view, setView] = useState<View>({ phase: "checking" });
  const [info, setInfo] = useState<DeviceUpdateInfo | null>(null);
  const [lastChecked, setLastChecked] = useState<number | null>(null);
  const [autoDownload, setAutoDownload] = useState<boolean>(() => readAutoDownload());
  const checkAbort = useRef<AbortController | null>(null);
  const autoTriggered = useRef(false);

  const runCheck = useCallback(async () => {
    checkAbort.current?.abort();
    const controller = new AbortController();
    checkAbort.current = controller;
    autoTriggered.current = false;
    setView({ phase: "checking" });

    const platform = updaterPlatform();
    if (!platform) {
      setView({ phase: "unavailable", code: "unsupported" });
      return;
    }
    if (!UPDATE_FEED) {
      setView({ phase: "unavailable", code: "bad-source" });
      return;
    }

    const device = await readDeviceUpdateInfo();
    if (controller.signal.aborted) return;
    if (!device) {
      setView({ phase: "unavailable", code: "unsupported" });
      return;
    }
    setInfo(device);

    const outcome = await checkForUpdate({
      feed: UPDATE_FEED,
      fetchImpl: nativeFeed(UPDATE_FEED.trustedHosts),
      info: device,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    setLastChecked(Date.now());

    switch (outcome.kind) {
      case "available":
        setView({ phase: "available", release: outcome.release });
        return;
      case "current":
        setView({ phase: "current" });
        return;
      case "unpublished":
        setView({ phase: "unavailable", code: "unpublished" });
        return;
      case "unreachable":
        setView({ phase: "unavailable", code: "unreachable" });
        return;
      case "invalid":
        setView({ phase: "unavailable", code: "invalid" });
        return;
      case "no-source":
        setView({ phase: "unavailable", code: "no-source" });
        return;
      case "unsupported":
        setView({ phase: "unavailable", code: "unsupported" });
        return;
    }
  }, []);

  const download = useCallback(async (release: AvailableRelease) => {
    const fresh = await readDeviceUpdateInfo();
    if (fresh) setInfo(fresh);
    if (release.platform === "android" && fresh?.installPackagesAllowed === false) {
      setView({ phase: "failed", code: "install-permission", release });
      return;
    }

    const unsubscribe = await subscribeDownloadProgress(({ received, total }) => {
      setView((current) =>
        current.phase === "downloading"
          ? { ...current, received, total: total > 0 ? total : current.total }
          : current,
      );
    });
    setView({ phase: "downloading", release, received: 0, total: release.size ?? 0 });
    try {
      await downloadAndInstallUpdate(release);
      setView({ phase: "installing", release });
    } catch (error) {
      const code = updateErrorCode(error);
      setView({ phase: "failed", code, release });
    } finally {
      unsubscribe();
    }
  }, []);

  const openStore = useCallback(async (release: AvailableRelease) => {
    const hosts = UPDATE_FEED?.trustedHosts ?? DEFAULT_TRUSTED_HOSTS;
    const trusted =
      release.platform === "ios"
        ? isIosStoreUrl(release.url, release.route ?? "app-store")
        : isTrustedStoreUrl(release.url, hosts);
    if (!trusted) {
      setView({ phase: "failed", code: "store-url", release });
      return;
    }
    try {
      await openStorePage(release.url, release.route ?? "app-store");
      setView({ phase: "store", release });
    } catch (error) {
      setView({ phase: "failed", code: updateErrorCode(error, "store-open-failed"), release });
    }
  }, []);

  const advance = useCallback(
    async (release: AvailableRelease) => {
      if (release.platform === "ios") {
        await openStore(release);
        return;
      }
      await download(release);
    },
    [download, openStore],
  );

  const openSettings = useCallback(() => {
    void openInstallSettings().catch(() => undefined);
  }, []);

  const toggleAutoDownload = useCallback((next: boolean) => {
    setAutoDownload(next);
    writeAutoDownload(next);
  }, []);

  // Startup check: the component is mounted once per app open (and again on the paired page).
  useEffect(() => {
    void runCheck();
    return () => {
      checkAbort.current?.abort();
    };
  }, [runCheck]);

  // Opt-in auto download. Only when the user turned it on and the device is Android.
  useEffect(() => {
    if (!autoDownload || view.phase !== "available") return;
    if (view.release.platform !== "android" || autoTriggered.current) return;
    autoTriggered.current = true;
    void download(view.release);
  }, [autoDownload, download, view]);

  // Returning from the install-permission settings must re-read the live grant: the retry
  // action re-checks it, and the stale "open settings" button should not linger.
  useEffect(() => {
    if (info?.platform !== "android") return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void readDeviceUpdateInfo().then((next) => {
        if (next) setInfo(next);
      });
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [info?.platform]);

  let tone: "busy" | "ok" | "alert" | "error" | "muted" = "ok";
  let statusText = copy("checking");
  let primary: { label: string; run: () => void } | null = null;
  let secondary: { label: string; run: () => void } | null = null;
  let primaryIsSettings = false;
  let detail: string | null = null;
  let percent: number | null = null;
  let notes: string | null = null;
  let showCheck = false;

  switch (view.phase) {
    case "checking":
      tone = "busy";
      statusText = copy("checking");
      break;
    case "current":
      tone = "ok";
      statusText = copy("upToDate");
      primary = { label: copy("checkNow"), run: () => void runCheck() };
      break;
    case "available":
      tone = "alert";
      statusText = copy("available", { version: view.release.versionName });
      notes = releaseNotesFor(view.release.notes, locale);
      primary = {
        label:
          view.release.platform === "ios"
            ? copy("openStore")
            : compact
              ? copy("compactUpdate")
              : copy("downloadInstall"),
        run: () => void advance(view.release),
      };
      showCheck = true;
      break;
    case "downloading": {
      tone = "busy";
      percent =
        view.total > 0 ? Math.min(100, Math.round((view.received / view.total) * 100)) : 0;
      statusText = copy("downloadingProgress", {
        percent,
        size: formatBytes(view.received, locale),
        total: view.total > 0 ? formatBytes(view.total, locale) : "?",
      });
      break;
    }
    case "installing":
      tone = "ok";
      statusText = copy("installing");
      detail = copy("installHint");
      showCheck = true;
      break;
    case "store":
      tone = "ok";
      statusText = copy("storeOpened");
      detail = copy("storeHint");
      showCheck = true;
      break;
    case "failed":
      tone = "error";
      statusText = copy(updateErrorCopyKey(view.code));
      if (view.code === "install-permission") {
        primary = { label: copy("openInstallSettings"), run: openSettings };
        primaryIsSettings = true;
        // After the user returns from settings the same release can be retried directly;
        // download() re-reads installPackagesAllowed before doing any network work.
        if (view.release) {
          const retryRelease = view.release;
          secondary = { label: copy("retry"), run: () => void advance(retryRelease) };
        }
      } else if (view.release) {
        const retryRelease = view.release;
        primary = {
          label: copy("retry"),
          run: () => void advance(retryRelease),
        };
      } else {
        primary = { label: copy("retry"), run: () => void runCheck() };
      }
      showCheck = true;
      break;
    case "unavailable":
      tone = view.code === "unpublished" || view.code === "no-source" ? "muted" : "error";
      statusText = copy(UNAVAILABLE_COPY[view.code]);
      showCheck = view.code !== "unsupported";
      break;
  }

  const formatCheckedAt = (timestamp: number): string =>
    Date.now() - timestamp < 60_000
      ? copy("justNow")
      : new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(timestamp);

  if (compact) {
    return (
      <div className={`pideck-update pideck-update--compact pideck-update--${tone}`}>
        <span className={`pideck-update__dot pideck-update__dot--${tone}`} aria-hidden="true" />
        <span className="pideck-update__status" role="status" aria-live="polite">
          {statusText}
        </span>
        {primary ? (
          <button
            type="button"
            className="pideck-update__button pideck-update__button--primary"
            onClick={primary.run}
          >
            {primary.label}
          </button>
        ) : null}
        {secondary ? (
          <button type="button" className="pideck-update__button" onClick={secondary.run}>
            {secondary.label}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <section className={`pideck-update pideck-update--${tone}`} aria-label={copy("title")}>
      <header className="pideck-update__header">
        <span className="pideck-update__title">{copy("title")}</span>
        {info ? (
          <span className="pideck-update__version">
            {copy("currentVersion", { version: info.versionName, code: info.versionCode })}
          </span>
        ) : null}
      </header>

      <p className="pideck-update__status" role="status" aria-live="polite">
        {statusText}
      </p>

      {percent !== null ? (
        <div
          className="pideck-update__progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span className="pideck-update__progress-bar" style={{ width: `${percent}%` }} />
        </div>
      ) : null}

      {detail ? <p className="pideck-update__detail">{detail}</p> : null}

      {notes ? (
        <div className="pideck-update__notes">
          <span className="pideck-update__notes-title">{copy("releaseNotes")}</span>
          <p className="pideck-update__notes-body">{notes}</p>
        </div>
      ) : null}

      <div className="pideck-update__actions">
        {primary ? (
          <button
            type="button"
            className="pideck-update__button pideck-update__button--primary"
            onClick={primary.run}
          >
            {primary.label}
          </button>
        ) : null}
        {secondary ? (
          <button type="button" className="pideck-update__button" onClick={secondary.run}>
            {secondary.label}
          </button>
        ) : null}
        {showCheck ? (
          <button
            type="button"
            className="pideck-update__button"
            onClick={() => void runCheck()}
            disabled={view.phase === "downloading"}
          >
            {copy("checkNow")}
          </button>
        ) : null}
        {info?.installPackagesAllowed === false && !primaryIsSettings ? (
          <button type="button" className="pideck-update__button" onClick={openSettings}>
            {copy("openInstallSettings")}
          </button>
        ) : null}
      </div>

      {info?.platform === "android" && <>
      <label className="pideck-update__toggle">
        <input
          type="checkbox"
          checked={autoDownload}
          onChange={(event) => toggleAutoDownload(event.target.checked)}
        />
        <span>{copy("autoDownload")}</span>
      </label>
      <p className="pideck-update__hint">{copy("autoDownloadHint")}</p>
      </>}

      {lastChecked !== null ? (
        <p className="pideck-update__meta">
          {copy("lastChecked", { time: formatCheckedAt(lastChecked) })}
        </p>
      ) : null}
    </section>
  );
}
