import { Capacitor, registerPlugin } from "@capacitor/core";

type Reply = { status: number; body: string; contentType: string; etag?: string };
interface RelayHttp {
  request(data: { id: string; origin: string; path: string; method: string; authorization: string; body?: string }): Promise<Reply>;
  cancel(data: { id: string }): Promise<void>;
}
let plugin: RelayHttp | undefined;

// Never patch global fetch: a buffered native response cannot carry a live SSE stream.
// Restrict the bridge to finite, already authenticated chat/control calls on the paired relay.
export function androidRelayFetch(origin: string): typeof fetch | undefined {
  if (Capacitor.getPlatform() !== "android" || !Capacitor.isPluginAvailable("RelayHttp")) return;
  const http = plugin ??= registerPlugin<RelayHttp>("RelayHttp");
  return async (input, init = {}) => {
    if (typeof input !== "string") throw new TypeError("Expected an absolute API URL");
    const url = new URL(input);
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password || url.hash ||
        !url.pathname.startsWith("/api/") || url.searchParams.has("token")) throw new Error("Invalid relay destination");
    const { signal, body } = init;
    signal?.throwIfAborted();
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const authorization = headers.get("authorization");
    if (!authorization || !/^Bearer pdm_[\w-]{43}$/.test(authorization)) throw new Error("Invalid relay authorization");
    const path = url.pathname;
    const finite = /^\/api\/(?:state|events|mobile\/poll|chat(?:\/status)?|sessions\/[^/]+\/(?:stream|messages\/page|runtime\/(?:commands|state)|todo|subagents))$/.test(path);
    const stream = path === "/api/events" || path === "/api/chat" || path.endsWith("/stream");
    // Choose a transport before dispatch. Never replay an ambiguous request across transports.
    if (!finite || (stream && url.searchParams.get("transport") !== "poll") ||
        !["POST", "GET"].includes(method) || (body != null && typeof body !== "string")) return globalThis.fetch(input, init);
    const id = crypto.randomUUID();
    let stop: (() => void) | undefined;
    try {
      const pending = http.request({ id, origin, path: path + url.search, method, authorization, body: body ?? undefined });
      const result = await new Promise<Reply>((resolve, reject) => {
        stop = () => {
          reject(signal?.reason);
          void http.cancel({ id }).catch(() => undefined);
        };
        pending.then(resolve, reject);
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", stop, { once: true });
      });
      signal?.throwIfAborted();
      const responseHeaders = new Headers();
      if (result.contentType) responseHeaders.set("content-type", result.contentType);
      if (result.etag) responseHeaders.set("etag", result.etag);
      const empty = [204, 205, 304].includes(result.status);
      return new Response(empty ? null : result.body, { status: result.status, headers: responseHeaders });
    } catch {
      signal?.throwIfAborted();
      throw new TypeError("Relay request failed");
    } finally {
      if (stop) signal?.removeEventListener("abort", stop);
    }
  };
}
