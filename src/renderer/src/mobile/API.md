# Mobile React / Capacitor integration API

Runtime imports: `src/renderer/src/mobile/index.ts`. Build-only import: `src/renderer/src/mobile/mobileWebPlugin.ts`. This connects the existing React WebChat to device-authenticated desktop routes; it does not implement a complete mobile UI or a native network plugin.

## Charlie integration

Add `mobileWebPlugin()` to the mobile Vite build's plugins. It injects mobile transport into the existing `webApi.ts`, `WebChatApp.tsx`, `webStateEvents.ts`, and `webExternalStream.ts` at build time. Desktop files and global fetch/EventSource are unchanged. Changed source anchors cause a build error rather than silently falling back to desktop transport.

```ts
import { bindMobileWeb, createMobileService } from "../../src/renderer/src/mobile";

const service = createMobileService({
  origin: "https://desktop.example",
  storage: secureCredentials,
  nativeFetch,
  onUnauthorized: showPairingScreen,
});
if (!(await service.restore())) {
  await service.pair(invitationOrEightDigitCode, deviceName);
}
const release = bindMobileWeb(service);
// Mount the existing WebChatApp after binding.
// On teardown: unmount WebChatApp, then call release().
```

`secureCredentials` is compatible with Charlie's existing `src/native.ts` adapter:

```ts
type Storage = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};
type NativeFetch = typeof fetch;
```

Charlie must supply `nativeFetch(input, init): Promise<Response>` with these exact behaviors:

- Support the absolute HTTPS string URL and RequestInit used here: method, Headers, string JSON body, AbortSignal, `credentials: "omit"`, `redirect: "error"`, `cache: "no-store"`, and `referrerPolicy: "no-referrer"`.
- Use native HTTP without browser Origin, cookies, or ambient authentication. Verify the server certificate and hostname normally. Reject redirects without following them or forwarding the Bearer token.
- Resolve at response headers, preserving status and headers. Expose raw incremental bytes through `Response.body: ReadableStream<Uint8Array>`. This is required for both GET SSE routes and POST `/api/chat` streaming, not just completed JSON requests.
- Reject network/TLS failures; return HTTP error responses with their real status. Do not add automatic retries or SSE reconnections: the TypeScript layer owns those policies.
- Honor AbortSignal before headers and throughout body consumption. Cancelling the body must close native I/O and remove native listeners. Do not buffer the entire stream or leave native work running after cancellation.

The native bridge's internal plugin/event method names are Charlie's implementation choice; only this fetch-compatible API is consumed. Buffered `CapacitorHttp.request()` alone is insufficient. A browser EventSource adapter alone is insufficient. Required Web APIs include ReadableStream, TransformStream, TextDecoder, AbortSignal.any/timeout, and crypto.randomUUID; the supported WebView must provide them or the shell must supply compatible polyfills.

## Concrete service

- `pair(invitation: string, deviceName: string): Promise<void>` accepts an eight-digit code or `pideck://pair?url=<encoded HTTPS origin>&code=<code>`. POST `/api/pair/exchange` uses `{code, deviceName}` and consumes the actual `{deviceId, token, hostName}` response. A successful secure write is required; a failed write attempts server-side revoke and propagates failure.
- `restore(): Promise<boolean>` loads and validates the origin-scoped secure credential without a network request. It invalidates previous requests/streams; call it before mounting WebChat. It does not prove that a persisted token is still valid server-side.
- `fetch: typeof fetch` accepts only relative `/api/...` string inputs. It injects the configured HTTPS origin and device Bearer token; foreign origins, URL query tokens, and direct pairing-route calls are rejected. It preserves HTTP statuses. A 401 invalidates the generation, removes the matching stored credential, invokes `onUnauthorized`, and rejects.
- `openStream(path)` supports only `/api/events` and `/api/sessions/:id/stream`. Its EventSource-like interface provides `onopen`, `onmessage`, `onerror`, EventTarget listeners, `restart()`, and `close()`. It has no Last-Event-ID replay contract: Web history catch-up reconciles reconnects. Delay starts at 500 ms and doubles to 30 s, with 20 s header / 45 s inactivity watchdogs.
- `resume(): Promise<void>` restarts active GET streams and fetches state. The bound Web external-stream hook loads session history on every stream open. Wire this method to Charlie's existing native lifecycle bridge. Resolution of resume does not mean asynchronous stream/history reconciliation has finished.
- `revoke(): Promise<void>` aborts active requests/streams, POSTs `/api/pair/revoke`, and deletes the matching secure credential after success. A failed server revoke preserves the credential for explicit retry; closed streams must be remounted afterward.
- `dispose(): void` aborts the connection without deleting or revoking the stored credential. The disposer returned by `bindMobileWeb` calls it. Unmount before unbinding/replacing a service; only one binding is active per module instance.

Generation changes guard both delayed response headers and body consumption after headers have arrived. Chat retains explicit `messageId`, otherwise the last user message's ID, otherwise one generated UUID; `webChatFetch.ts` retries a replayable network failure once with the same serialized body. This preserves the desktop's request-ID deduplication contract; it is not a durable offline send queue.

Device credentials are stored under `pideck.mobile.v1.${encodeURIComponent(origin)}`. Device tokens must match the actual `pdm_` format and never use localStorage or query strings. The older `createMobileReactBridge` and `MobileSecureStorage` exports remain low-level dependency-injection helpers; their read/write credential interface differs from the concrete service's get/set/remove storage and they do not connect WebChat themselves.

## Desktop evidence and reuse

The integration test loads actual `src/main/web` from host commit `fd4f0f87ae7246c4e556044d96bd65ec8e7ed2fc` when those files are absent locally (pairing introduced in `564a47bfd`). `legion/mobile-final` at `152a6ef9d` has the same web host sources. `PIDECK_MOBILE_HOST_ROOT` can select a host fixture checkout. No desktop commit is cherry-picked into this branch.

The host accepts device Bearer authentication through its native/no-Origin, loopback-upstream path. Browser Origin device calls are rejected even though preflight is supported. Production HTTPS termination must preserve that topology (for example, the host's Tailscale serve setup); the TS layer does not change host CORS or authentication.

Reused modules:

- `web/webTypes.ts` and `web/webApi.ts`: real Agent/session/model/permission/approval routes, message history conversion, and shared types.
- `web/webChatFetch.ts`: replayable chat network retry.
- `web/webHistoryLoad.ts` and `web/webStreamRecovery.ts`: history calibration and recovery decisions.
- `web/webExternalStream.ts`: replay-safe message merger and session history catch-up hook.
- `web/webStateEvents.ts` and `web/WebChatApp.tsx`: existing React state stream and AI SDK chat flow.

`tests/mobileReactRoutes.test.mjs` covers actual dispatcher state/model/Agent/session/approval/model-permission routes. `tests/mobileReactConnection.test.mjs` runs the actual WebServiceManager over loopback HTTP and a verified, ephemeral-certificate HTTPS proxy, exercising pairing replay rejection, Bearer/Origin/CORS, secure-write rollback, redirect/foreign-host rejection, chat request IDs, revoke, delayed headers/body generation isolation, both SSE streams, disconnect/reconnect, replay deduplication, and history catch-up. It uses the real WebChat AI SDK transport and transformed Web modules.

Not verified: native Android/iOS transport, device WebView compatibility, Keychain/Keystore behavior on hardware, real Tailscale deployment, and every WebChat UI action. Charlie still owns native streaming fetch and shell wiring/build integration. These loopback tests establish the TS/desktop contract, not completion of the whole mobile client.
