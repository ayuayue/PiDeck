export const PUBLIC_RELEASE_SOURCES = ["atomgit", "cnb", "github"] as const;
export type PublicReleaseSource = typeof PUBLIC_RELEASE_SOURCES[number];
export type UpdateSource = PublicReleaseSource | "custom";
export const DEFAULT_RELEASE_SOURCE = PUBLIC_RELEASE_SOURCES[0];

export interface UpdateSourcePrefs {
  updateSource?: UpdateSource;
  cnbRepo?: string;
  autoFallback?: boolean;
  customFeedUrl?: string;
}

export interface UpdateFeed {
  source: UpdateSource;
  name: string;
  url: string;
}

export function sameUpdateTarget(
  target: { kind?: string; version: string; build?: number },
  candidate: { kind?: string; version: string; build?: number } | null,
): boolean {
  return !!candidate && target.kind === candidate.kind && target.version === candidate.version
    && (target.kind !== "package" || target.build === candidate.build);
}

export const UPDATE_SOURCE_NAMES: Record<UpdateSource, string> = {
  github: "GitHub",
  atomgit: "AtomGit",
  cnb: "CNB",
  custom: "Custom",
};

export function selectedUpdateSource(prefs: UpdateSourcePrefs): UpdateSource {
  return prefs.updateSource ?? (prefs.customFeedUrl?.trim() ? "custom" : DEFAULT_RELEASE_SOURCE);
}

export function publicReleaseOrigin(source: PublicReleaseSource): string {
  return { github: "https://github.com", atomgit: "https://atomgit.com", cnb: "https://api.cnb.cool" }[source];
}

export function releaseAsset(source: PublicReleaseSource, tag: string, asset: string, cnbRepo?: string): string {
  const repo = source === "cnb" ? (cnbRepo ?? "").trim() : "ayuayue/PiDeck";
  const parts = repo.split("/");
  if (repo.length > 512 || parts.length < 2 || parts.some(part => !/^[\w.-]+$/.test(part) || part === "." || part === "..")) return "";
  return `${publicReleaseOrigin(source)}/${repo}${source === "cnb" ? "/-" : ""}/releases/download/${tag}/${asset}`;
}

export function updateFeed(source: UpdateSource, channel: "stable" | "beta", prefs: UpdateSourcePrefs): UpdateFeed {
  const tag = channel === "beta" ? "nsh-beta" : "nsh-latest";
  const url = source === "custom" ? (prefs.customFeedUrl ?? "").trim() : releaseAsset(source, tag, "latest.json", prefs.cnbRepo);
  return { source, name: UPDATE_SOURCE_NAMES[source], url };
}

export function releaseOrder<Source extends UpdateSource>(preferred: Source, sources: readonly Source[], autoFallback = true): Source[] {
  return autoFallback ? [preferred, ...sources.filter(source => source !== preferred)] : [preferred];
}

export function androidReleaseFeeds(prefs: UpdateSourcePrefs, source?: PublicReleaseSource): (UpdateFeed & { source: PublicReleaseSource })[] {
  const preferred = source ?? (prefs.updateSource && prefs.updateSource !== "custom" ? prefs.updateSource : DEFAULT_RELEASE_SOURCE);
  return releaseOrder(preferred, PUBLIC_RELEASE_SOURCES, prefs.autoFallback).map(id => ({
    source: id, name: UPDATE_SOURCE_NAMES[id], url: releaseAsset(id, "nsh-mobile-stable", "PiDeckRemote.apk", prefs.cnbRepo),
  })).filter(feed => feed.url);
}

export function updateFeeds(prefs: UpdateSourcePrefs & { channel: "stable" | "beta" }, activeUrl?: string): UpdateFeed[] {
  const preferred = selectedUpdateSource(prefs);
  const sources = releaseOrder<UpdateSource>(preferred, PUBLIC_RELEASE_SOURCES, preferred !== "custom" && prefs.autoFallback !== false);
  const feeds = sources.map((source) => updateFeed(source, prefs.channel, prefs)).filter((feed) => feed.url);
  const active = feeds.find((feed) => feed.url === activeUrl);
  return active ? [active, ...feeds.filter((feed) => feed !== active)] : feeds;
}

export function retryableUpdateError(error: unknown): boolean {
  const value = error as { message?: string; code?: string; name?: string };
  const message = `${value?.code ?? ""} ${value?.name ?? ""} ${value?.message ?? String(error)}`;
  if (/abort|cancel|signature|certificate|checksum|sha256|integrity|hash mismatch|签名|证书|校验|取消|permission|权限/i.test(message)) return false;
  return /\b(?:403|404|408|429|5\d\d)\b|rate.?limit|too many requests|timeout|timed? ?out|network|connection|connect|dns|resolve|lookup|socket|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENET|EHOST|fetch failed|error sending request|transport|ERR_NSH_UPDATE_(?:DOWNLOAD|NETWORK|HTTP)|UPDATE_SOURCE_NOT_SYNCED|限流|超时|网络|连接/i.test(message);
}

export async function tryUpdateFeeds<Result, Feed extends UpdateFeed>(
  feeds: Feed[],
  operation: (feed: Feed, index: number) => Promise<Result>,
  onFallback?: (feed: Feed) => void,
): Promise<{ result: Result; feed: Feed }> {
  const errors: string[] = [];
  for (const [index, feed] of feeds.entries()) {
    if (index > 0) onFallback?.(feed);
    try {
      return { result: await operation(feed, index), feed };
    } catch (error) {
      if (!retryableUpdateError(error)) throw error;
      errors.push(`${feed.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join("\n") || "No update source configured");
}
