import { isTrustedHostname, MAX_APK_BYTES, parseTrustedUrl } from "./config";
import type {
  AvailableRelease,
  IosUpdateRoute,
  ReleaseNotes,
  UpdatePlatform,
} from "./types";
import { compareVersions, isDottedVersion } from "./version";

/**
 * Why a manifest was not usable. `schema` covers malformed JSON as well as a wrong shape;
 * `downgrade`/`version`/`url`/`sha256`/`size` mean a specific release was refused.
 */
export type ManifestRejection =
  | "schema"
  | "app-id"
  | "no-release"
  | "url"
  | "sha256"
  | "size"
  | "version"
  | "downgrade";

export interface ManifestSelectionContext {
  appId: string;
  platform: UpdatePlatform;
  currentVersionName: string;
  currentVersionCode: number;
  trustedHosts: readonly string[];
}

export type ReleaseSelection =
  | { ok: true; available: false }
  | { ok: true; available: true; release: AvailableRelease }
  | { ok: false; reason: ManifestRejection };

const IOS_ROUTES: readonly IosUpdateRoute[] = ["app-store", "test-flight"];

/**
 * Apple's own listing hosts. A trusted feed may also host APKs, so being on the trusted list
 * is not enough for an iOS target: the link must be a real store listing for the chosen route.
 */
const APP_STORE_HOSTS = ["apps.apple.com", "itunes.apple.com"] as const;
const TEST_FLIGHT_HOSTS = ["testflight.apple.com"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNotes(value: unknown): ReleaseNotes | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value.slice(0, 8000);
  if (isRecord(value)) {
    const notes: Record<string, string> = {};
    for (const [locale, text] of Object.entries(value)) {
      if (typeof text !== "string") return null;
      notes[locale] = text.slice(0, 8000);
    }
    return notes;
  }
  return null;
}

function readPositiveInteger(value: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= max
    ? value
    : null;
}

/** Android caps versionCode at 2,100,000,000, which also has to stay inside a Java int. */
const MAX_VERSION_CODE = 2_100_000_000;

function reject(reason: ManifestRejection): ReleaseSelection {
  return { ok: false, reason };
}

function selectAndroid(
  entry: Record<string, unknown>,
  context: ManifestSelectionContext,
): ReleaseSelection {
  const versionName = entry.versionName;
  const versionCode = readPositiveInteger(entry.versionCode, MAX_VERSION_CODE);
  if (!isDottedVersion(versionName) || versionCode === null) return reject("version");

  const url = typeof entry.url === "string" ? parseTrustedUrl(entry.url, context.trustedHosts) : null;
  if (!url) return reject("url");

  const sha256 = typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(sha256)) return reject("sha256");

  const size = readPositiveInteger(entry.size);
  if (size === null || size > MAX_APK_BYTES) return reject("size");

  const notes = readNotes(entry.notes);
  if (notes === null) return reject("schema");

  if (versionCode < context.currentVersionCode) return reject("downgrade");
  if (compareVersions(versionName, context.currentVersionName) < 0) return reject("downgrade");
  // Same versionCode means the installer would refuse the package; there is nothing newer.
  if (versionCode === context.currentVersionCode) return { ok: true, available: false };

  return {
    ok: true,
    available: true,
    release: {
      platform: "android",
      versionName,
      versionCode,
      url: url.toString(),
      sha256,
      size,
      notes,
    },
  };
}

function selectIos(
  entry: Record<string, unknown>,
  context: ManifestSelectionContext,
): ReleaseSelection {
  const versionName = entry.versionName;
  if (!isDottedVersion(versionName)) return reject("version");

  const route = entry.route;
  if (typeof route !== "string" || !IOS_ROUTES.includes(route as IosUpdateRoute)) {
    return reject("schema");
  }
  if (typeof entry.url !== "string" || !isIosStoreUrl(entry.url, route as IosUpdateRoute)) {
    return reject("url");
  }
  const url = new URL(entry.url);

  const build = entry.build === undefined ? 0 : readPositiveInteger(entry.build, MAX_VERSION_CODE);
  if (build === null) return reject("version");

  const notes = readNotes(entry.notes);
  if (notes === null) return reject("schema");

  const compared = compareVersions(versionName, context.currentVersionName);
  if (compared < 0) return reject("downgrade");
  if (compared === 0 && build <= context.currentVersionCode) return { ok: true, available: false };

  return {
    ok: true,
    available: true,
    release: {
      platform: "ios",
      versionName,
      versionCode: build,
      url: url.toString(),
      route: route as IosUpdateRoute,
      notes,
    },
  };
}

/**
 * Validate an untrusted manifest and decide what this device may do with it.
 * Nothing here touches the network or the filesystem, so every branch is unit-testable.
 */
export function selectRelease(raw: unknown, context: ManifestSelectionContext): ReleaseSelection {
  if (!isRecord(raw) || raw.schema !== 1) return reject("schema");
  if (typeof raw.appId !== "string" || raw.appId !== context.appId) return reject("app-id");

  const entry = raw[context.platform];
  if (entry === undefined) return { ok: true, available: false };
  if (!isRecord(entry)) return reject("schema");

  return context.platform === "android"
    ? selectAndroid(entry, context)
    : selectIos(entry, context);
}

/** Pick release notes for the UI locale, falling back to English and then the first entry. */
export function releaseNotesFor(notes: ReleaseNotes | undefined, locale: string): string | null {
  if (!notes) return null;
  if (typeof notes === "string") return notes.trim() || null;
  const exact = notes[locale];
  if (typeof exact === "string" && exact.trim()) return exact.trim();
  const base = locale.split("-")[0];
  const regional = Object.keys(notes).find((key) => key.toLowerCase().startsWith(`${base}-`));
  if (regional && notes[regional].trim()) return notes[regional].trim();
  const english = notes["en-US"] ?? notes.en;
  if (typeof english === "string" && english.trim()) return english.trim();
  const first = Object.values(notes).find((text) => text.trim());
  return first?.trim() ?? null;
}

/** Store URLs handed to the browser must still belong to the trusted HTTPS set. */
export function isTrustedStoreUrl(raw: string, hosts: readonly string[]): boolean {
  const url = parseTrustedUrl(raw, hosts);
  return url !== null && isTrustedHostname(url.hostname, hosts);
}

/**
 * iOS installs only through Apple: `app-store` must point at an App Store listing and
 * `test-flight` at TestFlight. Anything else (including a trusted APK host) is refused.
 */
export function isIosStoreUrl(raw: string, route: IosUpdateRoute): boolean {
  const hosts = route === "test-flight" ? TEST_FLIGHT_HOSTS : APP_STORE_HOSTS;
  const url = parseTrustedUrl(raw, hosts);
  return url !== null && isTrustedHostname(url.hostname, hosts);
}
