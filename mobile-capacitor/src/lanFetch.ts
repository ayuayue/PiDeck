import { Capacitor, registerPlugin } from "@capacitor/core";
import { isLanDirectBase, joinLanApi } from "@renderer/mobile/mobileConnection";

type Reply = { status: number; body: string; contentType: string };
interface LanHttp {
  request(data: { url: string; method: string; authorization: string; body?: string; timeoutMs: number }): Promise<Reply>;
}
let plugin: LanHttp | undefined;

function lanDestination(input: string): URL {
  const url = new URL(input);
  if (!isLanDirectBase(url.origin)) throw new Error("Invalid LAN destination");
  return joinLanApi(url.origin, `${url.pathname}${url.search}`);
}

/** Cleartext same-LAN calls stay in the native client. The WebView cannot reach http:// private addresses. */
export function nativeLanFetch(): typeof fetch | undefined {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("LanHttp")) return;
  const http = plugin ??= registerPlugin<LanHttp>("LanHttp");
  return async (input, init = {}) => {
    if (typeof input !== "string") throw new TypeError("Expected an absolute LAN URL");
    const url = lanDestination(input);
    const { signal, body } = init;
    signal?.throwIfAborted();
    const method = (init.method ?? "GET").toUpperCase();
    if (!["GET", "HEAD", "POST"].includes(method) || (body != null && typeof body !== "string")) throw new Error("Invalid LAN request");
    const authorization = new Headers(init.headers).get("authorization") ?? "";
    if (!/^Bearer pdt_[A-Za-z0-9_-]{43}$/.test(authorization)) throw new Error("Invalid LAN authorization");
    const timeoutMs = 8_000;
    try {
      const pending = http.request({ url: url.href, method, authorization, body: typeof body === "string" ? body : undefined, timeoutMs });
      const result = await new Promise<Reply>((resolve, reject) => {
        const stop = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        pending.then(resolve, reject);
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", stop, { once: true });
      });
      signal?.throwIfAborted();
      const headers = new Headers();
      if (result.contentType) headers.set("content-type", result.contentType);
      return new Response([204, 205, 304].includes(result.status) ? null : result.body, { status: result.status, headers });
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new TypeError("LAN request failed");
    }
  };
}
