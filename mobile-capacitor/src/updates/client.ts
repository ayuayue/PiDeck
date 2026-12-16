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
 * 404/410 is reported as `unpublished` (the feed exists but no mobile release is published) and
 * is not retried. Network failures and 5xx responses are retried with linear backoff; anything
 * that downloads and parses but fails validation is reported as `invalid` without retrying,
 * because a bad manifest will not fix itself within one check.
 */
export async function checkForUpdate(options: CheckForUpdateOptions): Promise<CheckOutcome> {
  const { feed, info } = options;
  if (info.platform !== "android" && info.platform !== "ios") return { kind: "unsupported" };
  if (!feed.manifestUrl) return { kind: "no-source" };

  const checkedAt = options.now ?? Date.now();
  const attempts = Math.max(1, Math.floor(options.attempts ?? DEFAULT_ATTEMPTS));
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const sleep = options.sleep ?? defaultSleep;
  const fetchImpl: UpdateFetch = options.fetchImpl ?? ((url, init) => fetch(url, init));

  let lastFailure = "network";

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (options.signal?.aborted) {
      return { kind: "unreachable", checkedAt, message: "aborted" };
    }
    try {
      const response = await readWithinTimeout(fetchImpl, feed.manifestUrl, timeoutMs, options.signal);
      if (response.status === 404 || response.status === 410) {
        return { kind: "unpublished", checkedAt };
      }
      if (!response.ok) {
        lastFailure = `http-${response.status}`;
        if (attempt < attempts) {
          await sleep(DEFAULT_BACKOFF_MS * attempt);
          continue;
        }
        return { kind: "unreachable", checkedAt, message: lastFailure };
      }
      if (response.text.length > MAX_MANIFEST_BYTES) {
        return { kind: "invalid", checkedAt, reason: "schema" };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(response.text);
      } catch {
        return { kind: "invalid", checkedAt, reason: "schema" };
      }

      const selection = selectRelease(parsed, {
        appId: info.appId,
        platform: info.platform,
        currentVersionName: info.versionName,
        currentVersionCode: info.versionCode,
        trustedHosts: feed.trustedHosts,
      });
      if (!selection.ok) return { kind: "invalid", checkedAt, reason: selection.reason };
      return selection.available
        ? { kind: "available", checkedAt, release: selection.release }
        : { kind: "current", checkedAt };
    } catch (error) {
      if (options.signal?.aborted) {
        return { kind: "unreachable", checkedAt, message: "aborted" };
      }
      lastFailure = error instanceof Error ? error.message : String(error);
      if (attempt < attempts) {
        await sleep(DEFAULT_BACKOFF_MS * attempt);
        continue;
      }
    }
  }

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
