# iOS functional CI (isolated)

CI-only harness for the Simulator. It is not part of `mobile-capacitor/dist`, not referenced by the app, and only runs from `.github/workflows/mobile-ios-functional.yml` on the isolated CI branch.

- `main.ts` — real WKWebView driver. Imports the real `mobile-capacitor/src/pairing.ts`, the real secure-storage wrapper, and the real renderer mobile service.
- `desktop-entry.ts` — bundled with esbuild into the fixture; re-exports the unmodified production `MobilePairing` and `MobileWebOrigin` modules.
- `fixture-server.mjs` — runner-local HTTPS endpoint. Pairing, revoke, token digests, CORS and mobile-origin gating are the production implementations; `/api/state` and `/api/chat` are fixture data (no model, no public network).
- `run-ios.mjs` — native `simctl` orchestration: launch, screenshot, terminate, verify the process is gone, relaunch.

Boundary: Simulator only, unsigned build, synthetic invite, no camera, no real PiDeck desktop, no real device. Keychain access is never mocked: the probe uses the real `@aparajita/capacitor-secure-storage` plugin on the real iOS Keychain.
