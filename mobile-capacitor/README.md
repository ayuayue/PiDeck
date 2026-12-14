# PiDeck Capacitor mobile shell

An isolated React + Capacitor host for PiDeck's existing WebChat UI. It deliberately does not modify the desktop package manifest, Electron Vite config, WebChat implementation, or tests.

## Reuse boundary

The Vite entry imports the existing `WebChatApp`, `web.css`, `styles.css`, i18n bootstrap, theme bootstrap, shared contracts, and component/library dependencies by aliasing the repository renderer source. No UI or REST/SSE business implementation is copied. The mobile Vite plugin binds the existing WebChat API, chat POST and SSE consumers to `createMobileService`; pairing selects the HTTPS origin at runtime, and authenticated requests use the Capacitor WebView's original fetch/ReadableStream implementation (CapacitorHttp's buffered fetch patch remains disabled).

In the desktop app, open **Settings → Connect a phone** and turn on the switch. PiDeck checks Tailscale and creates a private HTTPS connection with an ephemeral eight-digit invitation QR. Scan it with PiDeck Mobile and confirm pairing; no address, port, code entry or browser/Web setting is needed. Turning the switch off stops the listener and expires any outstanding invitation, while retaining paired devices. Both devices must be online in the same Tailscale network. The QR code for browser access is separate and opens PiDeck Web; scanning it shows the localized web-access-code error. The mobile app follows the phone language (Simplified Chinese, Traditional Chinese or English). The paired origin is stored in OS secure storage and may be changed after revoking the current device. The local asset origins `http://localhost` (Android) and `capacitor://localhost` (iOS) are the only WebView origins allowed for device requests. The desktop must run the matching mobile CORS gate and authenticated loopback service behind HTTPS. The build does not contact the desktop.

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

Android currently targets SDK 37 and uses Gradle 9.8.2. Set `JAVA_HOME` to a JDK 21 installation for the build. iOS builds require macOS and Xcode. Verify scanning, secure storage and long-lived streaming on hardware before release.

## Native adapters

`src/native.ts` defines the native integration seam:

- App foreground restores WebChat's visibility refresh path; Android system back delegates to the existing history/popstate dismiss behavior.
- The pairing page uses ML Kit QR scanning to read the desktop invitation, displays the HTTPS address read-only for review, then calls the actual `createMobileService.pair()` exchange only after explicit confirmation. The device name is generated from the localized `mobile.pairing.device` label; credentials are stored only through native Keychain/Keystore.
- `secureCredentials` is a native-only Keychain/Keystore adapter with device-local accessibility. It refuses web fallback storage. The shared service implementation must own token injection for API and SSE, including the server's device-level revoke semantics.
- WebChat mounts only after `createMobileService.restore()` confirms a secure stored device credential. A 401 discards the service binding and returns to pairing; server revoke remains available through the service API.

The service origin must use HTTPS and the `pdm_` bearer token remains in OS secure storage / process memory. Native operations refuse web fallback storage.

## UX notes

The reused WebChat already supplies its mobile drawer, compact chat layout, mobile composer behavior, theme preference, and layered dismiss-on-back history. `viewport-fit=cover` is enabled for safe areas. Native back events flow into that existing history contract rather than introducing a second overlay stack.
