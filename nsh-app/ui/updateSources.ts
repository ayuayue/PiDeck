export type UpdateSource = "github" | "atomgit" | "cnb" | "custom";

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
  return prefs.updateSource ?? (prefs.customFeedUrl?.trim() ? "custom" : "github");
}

export function updateFeed(source: UpdateSource, channel: "stable" | "beta", prefs: UpdateSourcePrefs): UpdateFeed {
  const tag = channel === "beta" ? "nsh-beta" : "nsh-latest";
  const repo = (prefs.cnbRepo ?? "").trim();
  const urls = {
    github: `https://github.com/ayuayue/PiDeck/releases/download/${tag}/latest.json`,
    atomgit: `https://atomgit.com/ayuayue/PiDeck/releases/download/${tag}/latest.json`,
    cnb: repo ? `https://api.cnb.cool/${repo}/-/releases/download/${tag}/latest.json` : "",
    custom: (prefs.customFeedUrl ?? "").trim(),
  };
  return { source, name: UPDATE_SOURCE_NAMES[source], url: urls[source] };
}

export function updateFeeds(prefs: UpdateSourcePrefs & { channel: "stable" | "beta" }, activeUrl?: string): UpdateFeed[] {
  const preferred = selectedUpdateSource(prefs);
  const sources: UpdateSource[] = preferred === "custom" || prefs.autoFallback === false
    ? [preferred]
    : [preferred, ...(["github", "atomgit", "cnb"] as const).filter((source) => source !== preferred)];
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

export async function tryUpdateFeeds<Result>(
  feeds: UpdateFeed[],
  operation: (feed: UpdateFeed, index: number) => Promise<Result>,
  onFallback: (feed: UpdateFeed) => void,
): Promise<{ result: Result; feed: UpdateFeed }> {
  const errors: string[] = [];
  for (const [index, feed] of feeds.entries()) {
    if (index > 0) onFallback(feed);
    try {
      return { result: await operation(feed, index), feed };
    } catch (error) {
      if (!retryableUpdateError(error)) throw error;
      errors.push(`${feed.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join("\n") || "No update source configured");
}
