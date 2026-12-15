/**
 * The update UI reads the build-time feed settings here. Kept apart from config.ts so the
 * pure update modules stay loadable in Node tests (no `import.meta.env` there).
 */
const env = import.meta.env as Record<string, string | undefined>;

/** Point this build at another manifest; empty means DEFAULT_UPDATE_MANIFEST. */
export const UPDATE_FEED_OVERRIDE = (env.VITE_PIDECK_UPDATE_FEED ?? "").trim();

/** Extra trusted hosts for a self-hosted feed, comma separated. */
export const UPDATE_FEED_EXTRA_HOSTS = (env.VITE_PIDECK_UPDATE_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter((host) => host.length > 0);
