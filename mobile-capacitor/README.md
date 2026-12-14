# PiDeck Capacitor mobile shell

An isolated React + Capacitor host for PiDeck's existing WebChat UI. It deliberately does not modify the desktop package manifest, Electron Vite config, WebChat implementation, or tests.

## Reuse boundary

The Vite entry imports the existing `WebChatApp`, `web.css`, `styles.css`, i18n bootstrap, theme bootstrap, shared contracts, and component/library dependencies by aliasing the repository renderer source. No UI or REST/SSE business implementation is copied. The native shell rewrites only same-origin relative API requests to a build-configured PiDeck Web service origin.

The mobile shell requires a separately running PiDeck desktop Web service reachable from the device. Set its HTTPS origin at build time; no Tailscale configuration is read or changed, and this project does not send requests during build. For local development only, `http://localhost` and `http://127.0.0.1` are accepted. Remote HTTP origins are rejected.

## Install and build

Run from the repository root:

```sh
npm --prefix mobile-capacitor install
```

Set the service origin for the build (PowerShell example):

```powershell
$env:VITE_PIDECK_SERVER_ORIGIN = 'https://your-authorized-pideck-web-host'
# Only needed when this isolated worktree has no root node_modules:
$env:PIDECK_SHARED_NODE_MODULES = 'C:\\path\\to\\PiDeck\\node_modules'
npm --prefix mobile-capacitor run build
```

The Vite build output is `mobile-capacitor/dist/`, configured as Capacitor's `webDir`.

## Native projects

After installing dependencies and building the web assets, generate the platform shells:

```sh
cd mobile-capacitor
npx cap add android
npx cap add ios
npx cap sync
npx cap open android
npx cap open ios
# Device/emulator builds (requires the platform toolchain):
npm run cap:build:android
npm run cap:build:ios
```

Android builds require Android Studio/SDK, a JDK, and an emulator or device. iOS builds require macOS and Xcode. Generated `android/` and `ios/` projects are intentionally not checked in; generate them locally after reviewing plugin requirements. The ML Kit scanner needs the documented Android camera permission / barcode model metadata in the generated manifest where required by the selected scanner flow. On iOS, review the generated camera usage description before enabling scanning in a release build.

## Native adapters

`src/native.ts` defines the native integration seam:

- App foreground restores WebChat's visibility refresh path; Android system back delegates to the existing history/popstate dismiss behavior.
- The scanner adapter validates the candidate's `pideck://pair?url=...&code=...` invitation and delegates exchange to `MobilePairingService`. It does not pretend that browser `fetch` can satisfy the service's native-only exchange boundary.
- `secureCredentials` is a native-only Keychain/Keystore adapter with device-local accessibility. It refuses web fallback storage. The shared service implementation must own token injection for API and SSE, including the server's device-level revoke semantics.
- The shell's `main.tsx` intentionally fails closed until a shared `MobilePairingService` implementation is supplied. This prevents a native build from silently mounting WebChat with unauthenticated relative requests.

Keep the service origin on HTTPS and do not put credentials in the build-time origin. The `pdm_` bearer token must be accepted only after the same-origin invitation exchange and remain in OS secure storage / process memory. On web preview, native operations intentionally refuse instead of using an insecure storage fallback.

## UX notes

The reused WebChat already supplies its mobile drawer, compact chat layout, mobile composer behavior, theme preference, and layered dismiss-on-back history. `viewport-fit=cover` is enabled for safe areas. Native back events flow into that existing history contract rather than introducing a second overlay stack.
