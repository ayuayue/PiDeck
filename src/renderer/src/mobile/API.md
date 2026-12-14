# Mobile React bridge API

This package is a TypeScript integration boundary for the React + Capacitor client. It intentionally has no React Native or Go networking runtime. Import from `src/renderer/src/mobile/index.ts`.

## Pairing and credential storage

`createMobileReactBridge({ routes, pairing, storage })` is the integration entry point. `routes` implements `MobileDesktopRoutes`, a `Pick` of the existing `webApi.ts` functions for state, models, agents, sessions, history, approvals, model/thinking/permission changes, security level, and runtime activation. Implement that adapter with the paired device credential; do not directly use `webApi.ts`'s current global Web-token singleton. `MobilePairingInput` accepts a one-time QR payload or a manually entered code. `pairing` implements `MobilePairingExchange` against the desktop pairing route and `storage` implements platform-backed `MobileSecureStorage` (Capacitor Secure Storage / Keychain / Keystore). `pairMobileDevice()` validates and stores only the server-issued device credential. `loadMobileCredential()` validates stored data again; `forgetMobileDevice()` deletes local access.

The pairing exchange must return `{ serverOrigin, deviceId, deviceToken, expiresAt }`. The origin must be HTTPS, and the token must be scoped to this device and revocable independently from the desktop Web token. Do not persist it in `localStorage`, place it in a URL, or report pairing success before the exchange and secure write both succeed. Expiry is an epoch millisecond timestamp or `null` when the server explicitly issues a non-expiring token. For SSE, use the Capacitor EventSource implementation that supports an Authorization header; the existing browser Web route accepts query tokens for EventSource, but that transport is not suitable for this credential.

**Desktop route dependency:** the current desktop API has no one-time QR/manual pairing endpoint or device-token issuance/revocation contract. The existing Web token is a persistent shared service token. Therefore no concrete exchange implementation is exported yet; callers must fail closed until the desktop route implements this contract.

## Reused React/Web behavior

`index.ts` re-exports the existing retrying chat fetch, historical message conversion, history snapshot calibration, stream recovery decision, and replay-safe external SSE message merger. State/session/model/agent/approval shapes are the actual `/api/state`, `/api/models`, `/api/agents`, and `/api/ui-response` contracts in `webTypes.ts` and `webApi.ts`. Session, model, permission, and approval actions must call those existing Web routes so their desktop Agent/runtime validation remains authoritative.

The SSE routes are `/api/events` and `/api/sessions/:id/stream`; reconnect is EventSource-managed, while `decideStreamRecovery()` and `ExternalReplyMerger` retain the Web client’s catch-up and duplicate-frame behavior. Prompt retries must preserve the original `messageId` used by `/api/chat`; the existing `createRetryingChatFetch()` only retries replayable bodies and never regenerates that ID.

## Desktop route evidence

The route dispatcher is `src/main/web/WebApiRoutes.ts` and is composed by `WebServiceManager`. `tests/mobileReactRoutes.test.mjs` exercises that live dispatcher with in-memory dependencies and asserts state, model, agent, approval, and session/runtime route responses. No network listener is started by those tests.
