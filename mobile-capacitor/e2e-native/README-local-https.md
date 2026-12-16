# Local HTTPS update source (no public tunnel)

`updater-acceptance.mjs` defaults to serving the update fixture from **this machine over
real TLS on the loopback interface only**, so an Android updater acceptance run no longer
depends on a Cloudflare quick tunnel (which answers HTTP 429 after a few requests) and never
exposes the throw-away CA to the local network.

```
AVD ──https://10-0-2-2.sslip.io/…──▶ host 127.0.0.1:443 ──http──▶ 127.0.0.1:<ephemeral>
      (sslip.io → 10.0.2.2, the AVD's   (test CA, loopback only)   fixture server
       alias for the host loopback)                               (/health.txt, feed, APKs)
```

## Why each piece exists

| Requirement | Reason |
|---|---|
| Listener bound to `127.0.0.1:443` **only** | The AVD's `10.0.2.2` is an alias for the **host loopback**, so a loopback bind is reachable from the emulator. A `0.0.0.0` bind would additionally answer every LAN interface, which is exactly what a throw-away CA must not do. `UpdateDownloadPolicy.java` accepts HTTPS only on the default port (`HTTPS_PORT = 443`), hence 443 rather than an ephemeral listener for the device-facing leg. |
| Bind address asserted, not requested | `startLocalHttps` reads `server.address()` after `listen()` and throws `LocalHttpsBindError(expected, actual)` unless the bound address is literally `127.0.0.1`. A wildcard bind that still works for the device can no longer slip through silently. |
| Host name `10-0-2-2.sslip.io` | `10.0.2.2` cannot appear in a certificate SAN, and the policy compares the exact host. sslip.io resolves that name to `10.0.2.2` inside the emulator. |
| SAN `DNS:10-0-2-2.sslip.io` only, 2-day validity | The certificate is worthless outside this run and for any other origin. |
| Second name `10.0.2.2.sslip.io` (same AVD loopback, **never** in the SAN or the allow-list) | Used as the adversarial redirect target. Because it is absent from both the certificate and the compiled-in allow-list, a correct implementation must reject it in the native policy *before* opening a socket — the run also proves TLS cannot accept that name at all, so a TLS error would be a different failure. |
| Test CA trusted through `src/debug` only | Android's system store does not trust a generated CA, and neither WebView nor OkHttp reads user-installed CAs by default. An app-level `networkSecurityConfig` is the only way to make the download real; keeping it in a debug source set means release builds never inherit it. |
| `PathSnapshot` over `android/app/src/debug` | The debug source set normally does not exist, so the restore removes the whole directory and the run proves the main manifest and release trust are untouched. |
| Free-port probe before binding | Windows accepts a second bind on a port that is already listening (libuv sets `SO_REUSEADDR`; Node's `exclusive` only affects cluster handle sharing). A listener on 443 is detected by connecting first, so the run fails immediately instead of hijacking the port. |

## Redirect matrix

`fixture-server.mjs` serves three 302 fixtures so the run exercises the native redirect
policy against real responses instead of unit-level fakes:

| Fixture path | `Location` | Expected outcome |
|---|---|---|
| `/app/redirect-relative.apk` | `target.apk` (relative) | Followed; `/app/target.apk` is fetched once, checksum/size verified, installer opened, UI shows the install handoff with the exact byte count. |
| `/app/redirect-unlisted-host.apk` | `https://10.0.2.2.sslip.io/app/target.apk` | Rejected with `download-failed` / `Untrusted update host: 10.0.2.2.sslip.io`. The TLS log shows the 302 and nothing else; the fixture log shows the 302 and no target request. |
| `/app/redirect-http-downgrade.apk` | `http://10-0-2-2.sslip.io/app/target.apk` | Rejected with `download-failed` / `Update redirect must use HTTPS`; no plain-HTTP request ever reaches the fixture (a downgrade hit would add a second fixture entry). |

The benign feed manifest points at the relative-302 fixture, so the **default** download
path in both the plugin matrix and the WebView UI goes through a real 302.

## Trust ordering and APK proof

The temporary debug trust must not contaminate the artifact under test:

1. `assertPristineSourceTree()` refuses to start if `android/app/src/debug` already exists.
2. The target APK is built from the clean source tree **before** `installDebugTrust()` runs;
   a case records that the debug source set did not exist at build time.
3. Every built APK is scanned with `scanApkForNeedles` (central-directory names + inflated
   entry bodies, zip64/unknown compression reported instead of guessed). The target and the
   delivered APK must contain neither the test CA PEM body, nor the
   `pideck_local_https_ca` resource name, nor any local test host. The positive control is
   the temporary baseline build, which must contain the CA resource, the PEM body and the
   allowed host — proving the scanner actually finds them when they are present.

## Request ledger

At the end of a local run the script asserts that **every** TLS request is on an
allow-listed path (`/health.txt`, the feed manifest, the three 302 fixtures, and the APKs),
that the allowed host is the only host ever requested, that the unlisted host is never
contacted, and that exact counts hold for the paths whose count is deterministic
(`/app/target.apk` = 3: direct plugin call, relative-302 call, UI; each adversarial 302 = 1;
relative-302 = 2). A second
case compares the fixture log's target hits with the TLS log's target hits, so a plain-HTTP
download — which would bypass the proxy — cannot hide.

## Obstacles found on this machine

- Binding `127.0.0.1:443` works **without** administrator rights here. If a machine needs
  elevation the listener fails with `LocalHttpsPortError` and the run stops; nothing
  escalates, no firewall rule is changed.
- The host itself cannot resolve `10-0-2-2.sslip.io` to anything reachable (that address is
  only meaningful inside an AVD), so the pre-build probe dials `127.0.0.1:443` with
  `servername` set to the AVD-facing name and `ca` set to the generated CA.
- The emulator's DNS must resolve both sslip.io names; the run checks `ping` from the device
  for each and records the results as cases.
- An existing listener on 443 is never reused, replaced or killed: the run fails, restores
  the snapshot (no source file was rewritten yet) and removes the generated keys.

## Usage

```bash
# default: local HTTPS source, isolated emulator required
node mobile-capacitor/e2e-native/updater-acceptance.mjs --serial emulator-5580

# explicit
node mobile-capacitor/e2e-native/updater-acceptance.mjs --local-https

# old behaviour, only when a public tunnel is wanted
node mobile-capacitor/e2e-native/updater-acceptance.mjs --quick-tunnel
# or reuse a healthy one
node mobile-capacitor/e2e-native/updater-acceptance.mjs --tunnel-url https://<name>.trycloudflare.com
```

`--local-https` is the default and never retries the quick tunnel on failure.

## What is written and restored

Written (all restored by `PathSnapshot`, verified by hash):

- `android/app/build.gradle` (temporary test versions),
- `android/app/src/main/assets/public` and `mobile-capacitor/dist` (feed bake),
- `android/app/build/outputs/apk/debug/app-debug.apk`,
- `android/app/src/debug/**` (manifest fragment, `res/xml/network_security_config.xml`,
  `res/raw/pideck_local_https_ca.pem`) — restored to *absent*.

Removed at the end of the run: test APKs, the fixture server tree, the run workspace
including the CA and server private keys. Deletion is ownership-scoped: only directories
that **did not exist when the run started** are removed, and the pre-existing `backup/` root
is kept even after a verified restore. The delivery APK under `.alma/mobile-delivery`, the
user's own tunnel and any emulator on another port are never touched.

## Tests

```bash
node --test tests/mobileLocalHttps.test.mjs tests/mobileUpdaterAcceptanceConfig.test.mjs
```

`tests/mobileLocalHttps.test.mjs` binds ephemeral ports only (never 443) and covers the
loopback-only bind plus the bound-address assertion (including a refused `0.0.0.0`
request), the certificate SAN/chain and the missing SAN for the adversarial host, the TLS
proxy (health, 302 fixtures with exact `Location`, request log ordering), and the redirect
classifier. `tests/mobileUpdaterAcceptanceConfig.test.mjs` pins the CLI surface, the build
hygiene checks and the debug-trust prune rules. No test needs an emulator, Gradle or a real
build.
