import { CapacitorHttp } from "@capacitor/core";
import type { UpdateFetch } from "./updates/client";
import { MAX_MANIFEST_BYTES, parseTrustedUrl } from "./updates/config";

/** Release downloads redirect across hosts and often omit CORS. Use the native bridge only for
 * this small, public document. Never patch window.fetch or attach a desktop credential here. */
export function nativeFeed(hosts: readonly string[]): UpdateFetch {
  return async (url, { signal, headers }) => {
    for (let hop = 0; hop <= 4; hop++) {
      if (signal.aborted || !parseTrustedUrl(url, hosts)) throw new Error("Invalid update source");
      const response = await CapacitorHttp.get({
        url, headers: { ...headers, "Cache-Control": "no-cache" }, disableRedirects: true,
        connectTimeout: 7000, readTimeout: 10000, responseType: "text", shouldEncodeUrlParams: false,
      });
      if (signal.aborted || (response.url && !parseTrustedUrl(response.url, hosts))) throw new Error("Invalid update response");
      const { status, data } = response;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = Object.entries(response.headers).find(([key]) => key.toLowerCase() === "location")?.[1];
        if (!location) throw new Error("Missing update location");
        url = new URL(location, url).href;
        continue;
      }
      const ok = status >= 200 && status < 300;
      const raw = !ok ? "" : typeof data === "string" ? data : JSON.stringify(data);
      const text = typeof raw === "string" && new TextEncoder().encode(raw).length <= MAX_MANIFEST_BYTES ? raw : "";
      return { ok, status, text: async () => text };
    }
    throw new Error("Too many redirects");
  };
}
