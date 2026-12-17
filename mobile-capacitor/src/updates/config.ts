import type { UpdateFeed } from "./types";

/**
 * Where mobile builds look for their release manifest.
 *
 * Desktop releases and mobile releases move independently: the desktop release pipeline
 * owns `latest`, while the Mobile Release workflow publishes this manifest under its own
 * `mobile-stable` tag. Reading the fixed tag means a desktop release can never hide the
 * mobile update (or the reverse). Installed 1.0.4 builds still read the old `/latest`
 * alias; both workflows mirror the `mobile-stable` manifest byte-for-byte onto the latest
 * desktop release so those clients keep working until they update. If this file is not
 * published the endpoint answers 404 and the UI says so instead of inventing an update.
 * Operators can point a build elsewhere with VITE_PIDECK_UPDATE_FEED at build time.
 */
export const DEFAULT_UPDATE_MANIFEST =
  "https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json";

/**
 * Same manifest, more places to read it. AtomGit is tried first, then gitcode, then GitHub.
 * GitHub `latest` uses `/releases/latest/download/`; AtomGit and gitcode use `/releases/download/latest/`.
 * A 404 on one mirror is not "unpublished" until every mirror says so.
 */
export const DEFAULT_UPDATE_MANIFEST_URLS = Object.freeze([
  "https://atomgit.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json",
  "https://atomgit.com/ayuayue/PiDeck/releases/download/latest/pideck-mobile-update.json",
  "https://gitcode.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json",
  "https://gitcode.com/ayuayue/PiDeck/releases/download/latest/pideck-mobile-update.json",
  DEFAULT_UPDATE_MANIFEST,
  "https://github.com/ayuayue/PiDeck/releases/latest/download/pideck-mobile-update.json",
]);

/**
 * Hosts a build trusts for the manifest and its assets. GitHub serves release assets through
 * a couple of redirect hosts; Apple's hosts are here for the iOS store route. Custom feeds
 * must extend this list via VITE_PIDECK_UPDATE_HOSTS (comma separated) - the build never
 * accepts a plain-http or user-info URL, and never a host outside this allow-list.
 */
export const DEFAULT_TRUSTED_HOSTS = Object.freeze([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
  "atomgit.com",
  "gitcode.com",
  "file.atomgit.com",
  "file.gitcode.com",
  "apps.apple.com",
  "itunes.apple.com",
  "testflight.apple.com",
]);

/** Hard ceiling for an APK we are willing to download (PiDeck's debug APK is ~33 MB). */
export const MAX_APK_BYTES = 300 * 1024 * 1024;

/** A manifest is a few hundred bytes; 96 KB leaves room for long release notes. */
export const MAX_MANIFEST_BYTES = 96 * 1024;

export class UpdateFeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdateFeedError";
  }
}

/**
 * Normalise an operator-supplied URL. Returns null when the URL cannot be trusted as an
 * update source: HTTPS only, no embedded credentials, explicit port 443 if any.
 */
export function parseTrustedUrl(raw: string, hosts: readonly string[]): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase();
  if (!hosts.some((allowed) => host === allowed.toLowerCase())) return null;
  return url;
}

/** Host allow-list check without parsing, for URLs already known to be valid. */
export function isTrustedHostname(hostname: string, hosts: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return hosts.some((allowed) => host === allowed.toLowerCase());
}

/**
 * Official APK URLs stay on the immutable GitHub `mobile-v` path inside the manifest.
 * Download tries the same path on AtomGit, then gitcode, and only then the GitHub URL. SHA-256 still has to match.
 */
export function releaseDownloadUrls(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [url];
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) {
    return [url];
  }
  if (parsed.hostname !== "github.com" || !parsed.pathname.includes("/releases/download/")) return [url];
  const mirrors = ["atomgit.com", "gitcode.com"].map((host) => {
    const next = new URL(parsed.toString());
    next.hostname = host;
    return next.toString();
  });
  return [...mirrors, url];
}

export interface BuildUpdateFeedOptions {
  /** Override the manifest location (build-time setting, already operator-vetted). */
  manifestUrl?: string;
  /** Extra hosts appended to the default allow-list. */
  extraHosts?: readonly string[];
}

/**
 * Resolve the feed a build should use. An empty/absent override keeps the default; an
 * override that fails validation throws so a broken build config is loud, not silently
 * downgraded to the public feed.
 */
export function buildUpdateFeed(options: BuildUpdateFeedOptions = {}): UpdateFeed {
  const extraHosts = (options.extraHosts ?? [])
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0 && !host.includes("/") && !host.includes(" "));
  const trustedHosts = [...new Set([...DEFAULT_TRUSTED_HOSTS, ...extraHosts])];
  const override = (options.manifestUrl ?? "").trim();
  const manifestUrl = override || DEFAULT_UPDATE_MANIFEST;
  const manifestUrls = override ? [manifestUrl] : [...DEFAULT_UPDATE_MANIFEST_URLS];
  if (manifestUrls.some((url) => !parseTrustedUrl(url, trustedHosts))) {
    throw new UpdateFeedError(
      "更新源必须是可信主机的 HTTPS 地址（可用 VITE_PIDECK_UPDATE_HOSTS 扩展白名单）。",
    );
  }
  return { manifestUrl, manifestUrls, trustedHosts };
}
