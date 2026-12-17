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
  await service.pair(invitationOrCode, deviceName);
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

`mobile-capacitor/src/pairing.ts` supplies the WebView's original `fetch` as `nativeFetch(input, init): Promise<Response>`. The transport contract follows.

- Support the absolute HTTPS string URL and RequestInit used here: method, Headers, string JSON body, AbortSignal, `credentials: "omit"`, `redirect: "error"`, `cache: "no-store"`, and `referrerPolicy: "no-referrer"`.
- The WebView supplies its own Origin. Omit cookies and ambient authentication, verify HTTPS normally, and reject redirects without forwarding the Bearer token.
- Resolve at response headers, preserving status and headers. Expose raw incremental bytes through `Response.body: ReadableStream<Uint8Array>`. This is required for both GET SSE routes and POST `/api/chat` streaming, not just completed JSON requests.
- Reject network/TLS failures; return HTTP error responses with their real status. Do not add automatic retries or SSE reconnections: the TypeScript layer owns those policies.
- Honor AbortSignal before headers and throughout body consumption. Cancelling the body must close native I/O and remove native listeners. Do not buffer the entire stream or leave native work running after cancellation.

Scanning the desktop invitation supplies its HTTPS origin. The shell stores that origin in secure storage. Changing desktops normally revokes the previous device. If the desktop is unreachable, explicitly forgetting the local credential does not revoke it remotely. Buffered `CapacitorHttp.request()` alone is insufficient. A browser EventSource adapter alone is insufficient. Required Web APIs include ReadableStream, TransformStream, TextDecoder, AbortSignal.timeout and abort reasons, and crypto.randomUUID; the supported WebView must provide them or the shell must supply compatible polyfills.

## Concrete service

- `pair(invitation: string, deviceName: string): Promise<void>` accepts a 43-character base64url code (legacy: eight digits) or `pideck://pair?url=<encoded HTTPS origin>&code=<code>`. POST `/api/pair/exchange` uses `{code, deviceName}` and consumes the actual `{deviceId, token, hostName}` response after explicit desktop approval. A successful secure write is required; a failed write attempts server-side revoke and propagates failure.
- `restore(): Promise<boolean>` loads and validates the origin-scoped secure credential without a network request. It invalidates previous requests/streams; call it before mounting WebChat. It does not prove that a persisted token is still valid server-side.
- `fetch: typeof fetch` accepts only relative `/api/...` string inputs. It injects the configured HTTPS origin and device Bearer token; foreign origins, URL query tokens, and direct pairing-route calls are rejected. It preserves HTTP statuses. A 401 invalidates the generation, removes the matching stored credential, invokes `onUnauthorized`, and rejects.
- `openStream(path)` supports only `/api/events` and `/api/sessions/:id/stream`. Its EventSource-like interface provides `onopen`, `onmessage`, `onerror`, EventTarget listeners, `restart()`, and `close()`. It has no Last-Event-ID replay contract: Web history catch-up reconciles reconnects. Delay starts at 500 ms and doubles to 30 s, with 20 s header / 45 s inactivity watchdogs.
- `resume(): Promise<void>` restarts active GET streams and fetches state. The bound Web external-stream hook loads session history on every stream open. Wire this method to Charlie's existing native lifecycle bridge. Resolution of resume does not mean asynchronous stream/history reconciliation has finished.
- `revoke(): Promise<void>` aborts active requests/streams, POSTs `/api/pair/revoke`, and deletes the matching secure credential after success. A failed server revoke preserves the credential for explicit retry; closed streams must be remounted afterward.
- `forget(): Promise<void>` removes the credential locally and aborts streams without contacting the server.
- `dispose(): void` aborts the connection without deleting or revoking the stored credential. The disposer returned by `bindMobileWeb` calls it. Unmount before unbinding/replacing a service; only one binding is active per module instance.

For \*.trycloudflare.com the service opens state, session and chat streams with `?transport=poll`, then drains finite responses via authenticated `POST /api/mobile/poll` with JSON `{stream}`. The opaque stream ID is device-bound. The adapter reassembles `{wire, done}` as an incremental stream for WebChat. Quick Tunnel credentials last only for the lifetime of the tunnel. Tailscale uses native SSE and persistent device authorization.

Generation changes guard both delayed response headers and body consumption after headers have arrived. Chat retains explicit `messageId`, otherwise the last user message's ID, otherwise one generated UUID. On failure before response headers, the single same-body retry requires a desktop `missing` result and a successful history check without that user ID. An interrupted response (including EOF without `[DONE]`) is reconciled, never automatically posted again. This is not a durable offline queue.

`service.delivery` tracks only the current device's latest attempt per session. `POST /api/chat/status` uses the existing device Bearer and JSON `{ id, messageId, cancel?: true }`. The only reply field is `status`: `missing`, `pending`, `trust`, `accepted`, `rejected`, `cancelled` or `unknown`. Other devices see `missing`. `cancel` only withdraws this device's pending prompt during runtime activation; it cannot resolve a desktop trust dialog or undo a dispatch. `accepted` means prompt acceptance, not completion. Desktop trust decisions and the 60-second default remain local.

Device credentials are stored under `pideck.mobile.v1.${encodeURIComponent(origin)}`. Device tokens must match the actual `pdm_` format and never use localStorage or query strings. The older `createMobileReactBridge` and `MobileSecureStorage` exports remain low-level dependency-injection helpers; their read/write credential interface differs from the concrete service's get/set/remove storage and they do not connect WebChat themselves.

## Desktop evidence and reuse

The integration test uses the current checkout's `src/main/web` by default. `PIDECK_MOBILE_HOST_ROOT` can select a matching host checkout. Older hosts without `MobileWebOrigin.ts` cannot serve the WebView transport.

The host requires an authenticated loopback service behind HTTPS. Native requests without Origin remain supported. For device pairing and Bearer requests with an Origin, only `http://localhost` (Android) and `capacitor://localhost` (iOS) are accepted. Preflight checks method and header names. The Origin alone never grants device access.

Reused modules:

- `web/webTypes.ts` and `web/webApi.ts`: real Agent/session/model/permission/approval routes, message history conversion, and shared types.
- `web/webChatFetch.ts`: replayable chat network retry.
- `web/webHistoryLoad.ts` and `web/webStreamRecovery.ts`: history calibration and recovery decisions.
- `web/webExternalStream.ts`: replay-safe message merger and session history catch-up hook.
- `web/webStateEvents.ts` and `web/WebChatApp.tsx`: existing React state stream and AI SDK chat flow.

`tests/mobileReactRoutes.test.mjs` covers actual dispatcher state/model/Agent/session/approval/model-permission routes. `tests/mobileReactConnection.test.mjs` runs the actual WebServiceManager over loopback HTTP and a verified, ephemeral-certificate HTTPS proxy, exercising pairing replay rejection, Bearer/Origin/CORS, secure-write rollback, redirect/foreign-host rejection, chat request IDs, revoke, delayed headers/body generation isolation, both SSE streams, disconnect/reconnect, replay deduplication, and history catch-up. It uses the real WebChat AI SDK transport and transformed Web modules.

The loopback tests supply WebView Origin headers through Node fetch. Device WebView behavior, native QR scanning, Keychain/Keystore, real Tailscale deployment and full UI coverage remain unverified.
