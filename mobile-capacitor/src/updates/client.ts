import { MAX_MANIFEST_BYTES } from "./config";
import { selectRelease, type ManifestRejection } from "./manifest";
import type { AvailableRelease, DeviceUpdateInfo, UpdateFeed } from "./types";

/** The minimal slice of `Response` the client needs, so tests can inject a stub. */
export interface UpdateFetchResponse {
  status: number;
  ok: boolean;
  text(): Promise<string>;
}

export type UpdateFetch = (
  url: string,
  init: { signal: AbortSignal; cache: "no-store"; headers: Record<string, string> },
) => Promise<UpdateFetchResponse>;

export interface CheckForUpdateOptions {
  feed: UpdateFeed;
  info: DeviceUpdateInfo;
  /** Defaults to the global fetch. */
  fetchImpl?: UpdateFetch;
  /** Defaults to a real timer; tests inject an immediate resolver. */
  sleep?: (ms: number) => Promise<void>;
  /** Total network attempts for transient failures. Defaults to 3. */
  attempts?: number;
  /** Per-attempt timeout in milliseconds. Defaults to 15 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Timestamp recorded on the result; tests pin it for determinism. */
  now?: number;
}

export type CheckOutcome =
  | { kind: "unsupported" }
  | { kind: "no-source" }
  | { kind: "unpublished"; checkedAt: number }
  | { kind: "current"; checkedAt: number }
  | { kind: "available"; checkedAt: number; release: AvailableRelease }
  | { kind: "invalid"; checkedAt: number; reason: ManifestRejection }
  | { kind: "unreachable"; checkedAt: number; message: string };

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_BACKOFF_MS = 600;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Check the trusted feed for a release this device may install.
 *
 * 404/410 on one mirror is not retried and is not "unpublished" until every mirror says so.
 * Network failures and 5xx responses are retried on that same URL before the next mirror.
 * A manifest that parses but fails validation is skipped for the next mirror; it is reported
 * only when no mirror produced a usable release.
 */
export async function checkForUpdate(options: CheckForUpdateOptions): Promise<CheckOutcome> {
  const { feed, info } = options;
  if (info.platform !== "android" && info.platform !== "ios") return { kind: "unsupported" };
  const urls = (feed.manifestUrls?.length ? feed.manifestUrls : [feed.manifestUrl]).filter((url) => url.length > 0);
  if (urls.length === 0) return { kind: "no-source" };

  const checkedAt = options.now ?? Date.now();
  const attempts = Math.max(1, Math.floor(options.attempts ?? DEFAULT_ATTEMPTS));
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const sleep = options.sleep ?? defaultSleep;
  const fetchImpl: UpdateFetch = options.fetchImpl ?? ((url, init) => fetch(url, init));

  let lastFailure = "network";
  let sawUnpublished = false;
  let lastInvalid: ManifestRejection | null = null;
  let lastUnreachable: string | null = null;

  for (const url of urls) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (options.signal?.aborted) {
        return { kind: "unreachable", checkedAt, message: "aborted" };
      }
      try {
        const response = await readWithinTimeout(fetchImpl, url, timeoutMs, options.signal);
        if (response.status === 404 || response.status === 410) {
          sawUnpublished = true;
          break;
        }
        if (!response.ok) {
          lastFailure = `http-${response.status}`;
          lastUnreachable = lastFailure;
          if (attempt < attempts) {
            await sleep(DEFAULT_BACKOFF_MS * attempt);
            continue;
          }
          break;
        }
        if (response.text.length > MAX_MANIFEST_BYTES) {
          lastInvalid = "schema";
          break;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(response.text);
        } catch {
          lastInvalid = "schema";
          break;
        }

        const selection = selectRelease(parsed, {
          appId: info.appId,
          platform: info.platform,
          currentVersionName: info.versionName,
          currentVersionCode: info.versionCode,
          trustedHosts: feed.trustedHosts,
        });
        if (!selection.ok) {
          lastInvalid = selection.reason;
          break;
        }
        return selection.available
          ? { kind: "available", checkedAt, release: selection.release }
          : { kind: "current", checkedAt };
      } catch (error) {
        if (options.signal?.aborted) {
          return { kind: "unreachable", checkedAt, message: "aborted" };
        }
        lastFailure = error instanceof Error ? error.message : String(error);
        lastUnreachable = lastFailure;
        if (attempt < attempts) {
          await sleep(DEFAULT_BACKOFF_MS * attempt);
          continue;
        }
      }
    }
  }

  if (lastUnreachable) return { kind: "unreachable", checkedAt, message: lastUnreachable };
  if (lastInvalid) return { kind: "invalid", checkedAt, reason: lastInvalid };
  if (sawUnpublished) return { kind: "unpublished", checkedAt };
  return { kind: "unreachable", checkedAt, message: lastFailure };
}

async function readWithinTimeout(
  fetchImpl: UpdateFetch,
  url: string,
  timeoutMs: number,
  external: AbortSignal | undefined,
): Promise<{ status: number; ok: boolean; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = () => controller.abort();
  external?.addEventListener("abort", forwardAbort, { once: true });
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    const text = await response.text();
    return { status: response.status, ok: response.ok, text };
  } finally {
    clearTimeout(timer);
    external?.removeEventListener("abort", forwardAbort);
  }
}
