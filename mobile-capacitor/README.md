# PiDeck Capacitor mobile shell

An isolated React + Capacitor host for PiDeck's existing WebChat UI. It deliberately does not modify the desktop package manifest, Electron Vite config, WebChat implementation, or tests.

## Reuse boundary

The Vite entry imports the existing `WebChatApp`, `web.css`, `styles.css`, i18n bootstrap, theme bootstrap, shared contracts, and component/library dependencies by aliasing the repository renderer source. No UI or REST/SSE business implementation is copied. The mobile Vite plugin binds the existing WebChat API, chat POST and SSE consumers to `createMobileService`; pairing selects the HTTPS origin at runtime, and authenticated requests use the Capacitor WebView's original fetch/ReadableStream implementation (CapacitorHttp's buffered fetch patch remains disabled).

## Pairing

1. Open **Settings → Connect a phone** on the computer and turn on the switch. The default starts a dedicated Cloudflare Quick Tunnel using the installed `cloudflared` executable. No Cloudflare account, phone VPN, port entry or Web settings are required. This creates a public HTTPS endpoint for the phone API. Cloudflare terminates TLS; this is **not end-to-end encryption**.
   If Cloudflare limits tunnel creation (HTTP 429), wait before retrying. **Retry with local proxy** uses the saved loopback proxy only for this tunnel, without changing desktop or OS proxy settings. Normal startup uses the proxy resolved by the desktop for Cloudflare.
2. Scan the one-use QR in PiDeck Mobile, review the address and tap **Pair device**. Check that the device and six-digit number on the computer match the phone before allowing access. Deny unexpected requests. The QR expires after two minutes; the approval window is at most one minute. A browser-access QR cannot pair a phone.
3. Remove a phone to revoke access. Turning off the switch, quitting or losing the tunnel invalidates all Quick Tunnel credentials. Scan a fresh QR after restarting. If the old desktop is unreachable, retry or forget the connection locally and scan again. Forgetting alone cannot revoke credentials on a still-running desktop.

**Advanced options → Tailscale** keeps a private address and remembers authorized devices across restarts. Both devices must be on the same tailnet. Native SSE is retained for private connections. Quick Tunnel uses authenticated, device-bound long polling for state, sessions and chat, reassembling frames in the WebView. No device token is put in a URL.

The mobile app follows the phone language (Simplified Chinese, Traditional Chinese or English). The paired origin is stored in OS secure storage. The local asset origins `http://localhost` (Android) and `capacitor://localhost` (iOS) are the only WebView origins allowed for device requests. Use matching desktop and mobile builds. The build does not contact the desktop.

## Install and build

Run from the repository root:

```sh
npm ci
npm --prefix mobile-capacitor ci
```

Build assets without binding a host URL:

```sh
./mobile-capacitor/node_modules/.bin/tsc -p mobile-capacitor/tsconfig.json --noEmit
npm --prefix mobile-capacitor run build
```

The Vite build output is `mobile-capacitor/dist/`, configured as Capacitor's `webDir`.

The update manifest, release flow and security checks are documented in [UPDATES.md](./UPDATES.md).

## Native projects

After building the web assets, sync the checked-in native projects on their respective platforms.

```sh
cd mobile-capacitor
npx cap sync android
npx cap sync ios
npx cap open android
npx cap open ios
# Device/emulator builds (requires the platform toolchain):
npm run cap:build:android
npm run cap:build:ios
```

Android currently targets SDK 37 and uses Gradle 9.8.2. The repository pins Java 21 in `.mise.toml`; on a new checkout, run `mise trust .mise.toml` and then `mise install` once to trust the project config and install the pinned JDK. The APK scripts prefer the JDK pinned by `.mise.toml`: they query it, then launch the Gradle wrapper directly with that `JAVA_HOME`. This avoids the Windows `mise exec gradlew.bat` binary lookup failure while still keeping the project JDK separate from the global Java environment. If mise is not installed, the scripts fall back to the Gradle wrapper and the existing `JAVA_HOME`. iOS builds require macOS and Xcode. Verify scanning, secure storage and long-lived streaming on hardware before release.

From the repository root, build an APK with either shortcut:

```sh
npm run apk:debug
npm run apk:release
```

Both commands build the web assets, sync Android, then run Gradle. The debug APK is `mobile-capacitor/android/app/build/outputs/apk/debug/app-debug.apk`; the local release APK is `mobile-capacitor/android/app/build/outputs/apk/release/app-release-unsigned.apk` unless local signing is configured. Local release is not store-ready: official distribution must use the protected signed release workflow. Requires Node 24 and the Android SDK. With mise, the scripts use the pinned JDK 21; without mise, `JAVA_HOME` must already point at a compatible JDK. Commands support Windows, macOS and Linux.

## iOS compile check (GitHub Actions)

`.github/workflows/mobile-ios-ci.yml` builds the iOS project for every pull request or push to `main`/`dev` that touches `mobile-capacitor/**`, and can also be started with **Run workflow**. It runs on the GitHub-hosted `macos-15` image with its default stable Xcode (the `macos-14` image was retired on 2026-11-02). It is read-only (`permissions: contents: read`), needs no secrets, and never signs, archives or publishes an app.

The job uses Node 24 (required by `@capacitor/cli` 9), installs the repository and mobile dependencies, builds the mobile web assets, runs `npx cap sync ios` (which runs `pod install`), then builds the shared `App` scheme for `generic/platform=iOS Simulator` with `CODE_SIGNING_ALLOWED=NO`.

The App target links Capacitor and its plugins through CocoaPods, so the build uses `App.xcworkspace`; building `App.xcodeproj` alone cannot resolve `Pods_App.framework`. `App.xcodeproj/xcshareddata/xcschemes/App.xcscheme` is committed so `xcodebuild -scheme App` works on a fresh checkout — Xcode only auto-creates user schemes when the project is opened in the IDE.

A green run only proves that the Swift sources compile and link for the iOS Simulator. It does not cover a real device, camera/QR scanning, Keychain, or App Store signing.

## Native adapters

`src/native.ts` defines the native integration seam:

- App foreground restores WebChat's visibility refresh path; Android system back delegates to the existing history/popstate dismiss behavior.
- The pairing page uses ML Kit QR scanning to read the desktop invitation, displays the HTTPS address read-only for review, then calls the actual `createMobileService.pair()` exchange only after explicit confirmation. The device name is generated from the localized `mobile.pairing.device` label; credentials are stored only through native Keychain/Keystore.
- `secureCredentials` is a native-only Keychain/Keystore adapter with device-local accessibility. It refuses web fallback storage. The shared service implementation must own token injection for API and SSE, including the server's device-level revoke semantics.
- WebChat mounts only after `createMobileService.restore()` confirms a secure stored device credential. A 401 discards the service binding and returns to pairing; server revoke remains available through the service API.

The service origin must use HTTPS and the `pdm_` bearer token remains in OS secure storage / process memory. Native operations refuse web fallback storage.

## UX notes

The reused WebChat already supplies its mobile drawer, compact chat layout, mobile composer behavior, theme preference, and layered dismiss-on-back history. `viewport-fit=cover` is enabled for safe areas. Native back events flow into that existing history contract rather than introducing a second overlay stack.
