# PiDeck Mobile updater acceptance (real device)

- When: 2026-12-15T08:15:32.760Z
- Emulator: emulator-5580 — sdk_gphone64_x86_64, Android 16 (SDK 36)
- Scope: Real Android WebView + native AppUpdater plugin + system package installer
- Versions: project 1.0.8 (9); temporary test baseline 1.0.9 (10) → target 1.0.10 (11) — NOT a production release
- Delivery: C:\Users\14012\pi-desktop-dev-capacitor-charlie\.alma\mobile-delivery\PiDeck-Mobile-1.0.8-debug.apk sha256=7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724 signer=05a799e6bb291afc946086645b41cc7a2db1dbb05d9fc7762d5cb4688cdcedff
- Delivery source: auto-matched to the project version
- Pre-run snapshot: build.gradle=file:2a95c0f04bb2f7b16668039f9cab7adeb902371422f85422ab02e33153bf5a8a, android-assets=directory, dist=directory, app-debug.apk=file:7bdb6e3a834ed3847d391821bc350e28e8751b15bc9573df147e22c1cd995354, android-debug-source=missing
- Test source: https://10-0-2-2.sslip.io/pideck-mobile-update.json
- Update source: local-https https://10-0-2-2.sslip.io (10-0-2-2.sslip.io)
- Tunnel: (none)
- Default public feed probe: [{"attempt":1,"status":404,"ms":711}]

**Summary: 51/52 passed**

| # | Case | Result | Evidence |
|---|---|---|---|
| 1 | delivery APK auto-matches the current project version | PASS |  |
| 2 | delivery APK is byte-identical to the project's existing debug build output | FAIL |  |
| 3 | delivery build installed as a fresh install on the isolated emulator | PASS |  |
| 4 | fresh install starts without the unknown-source install permission | PASS |  |
| 5 | emulator resolves 10-0-2-2.sslip.io to the host alias 10.0.2.2 | PASS |  |
| 6 | short-lived HTTPS listener bound to 0.0.0.0:443 under the sslip.io name | PASS |  |
| 7 | loopback TLS handshake verifies against the generated CA and proxies /health.txt | PASS |  |
| 8 | temporary test CA trust exists only in the debug source set | PASS |  |
| 9 | temporary 1.0.8 rebuild carries the test CA trust and the delivery signer | PASS |  |
| 10 | the isolated emulator runs the trusted rebuild for the download matrix | PASS |  |
| 11 | native AppUpdater bridge is present in the real WebView (first-run permission state) | PASS | `evidence\01-bridge-getinfo.png` |
| 12 | plugin refuses a valid download while unknown-source installs are not allowed | PASS |  |
| 13 | permission rejection happened before any APK byte was transferred | PASS |  |
| 14 | installed app is untouched after install-permission rejection | PASS |  |
| 15 | download-matrix setup: the plugin sees the temporary install grant | PASS |  |
| 16 | plugin rejects a malformed SHA-256 parameter | PASS |  |
| 17 | plugin rejects a zero package size | PASS |  |
| 18 | plugin refuses a plain-HTTP download URL | PASS |  |
| 19 | plugin rejects a truncated download (server Content-Length mismatch) | PASS |  |
| 20 | installed app is untouched after download-size rejection | PASS |  |
| 21 | plugin rejects a corrupted download with the pinned SHA-256 | PASS |  |
| 22 | corrupted download really transferred every byte before hashing | PASS |  |
| 23 | installed app is untouched after checksum rejection | PASS |  |
| 24 | plugin rejects an APK signed by a different certificate | PASS |  |
| 25 | installed app is untouched after signature rejection | PASS |  |
| 26 | plugin refuses a package that is not newer than the installed build | PASS |  |
| 27 | plugin refuses a package whose versionCode differs from the pinned one | PASS |  |
| 28 | plugin downloads the valid 1.0.10 test APK over HTTPS, verifies it, and opens the system installer | PASS |  |
| 29 | valid download reported cumulative byte progress equal to the pinned size | PASS |  |
| 30 | the downloaded APK reached the fixture through the local TLS listener | PASS |  |
| 31 | Android package installer is actually in the foreground after the download | PASS | `evidence\02-system-installer-direct.png` |
| 32 | cancelling the system installer leaves the installed version unchanged | PASS |  |
| 33 | baseline 1.0.9 test-feed build installed as a fresh install (same debug signer) | PASS |  |
| 34 | real UI fed the test manifest through the native feed bridge and offers 1.0.10 | PASS | `evidence\03-ui-update-available.png` |
| 35 | first unknown-source install is refused with a real Settings action and a Retry path | PASS | `evidence\04-ui-install-permission-blocked.png` |
| 36 | primary action opened the real Android unknown-sources settings screen | PASS | `evidence\05-ui-install-permission-settings.png` |
| 37 | real Settings switch grants PiDeck unknown-source installs | PASS | `evidence\06-ui-install-permission-granted.png` |
| 38 | returning from Settings resumes the panel with the refreshed permission state | PASS | `evidence\07-ui-back-from-settings.png` |
| 39 | Retry after the real permission grant starts the download without reinstalling | PASS |  |
| 40 | UI renders live download progress after the user taps Download and install | PASS | `evidence\08-ui-download-progress.png` |
| 41 | UI reaches the system-installer handoff state | PASS | `evidence\09-ui-installer-opened.png` |
| 42 | UI download opened the real Android package installer | PASS | `evidence\10-ui-system-installer.png` |
| 43 | tapping Update/Install in the system installer applies the verified 1.0.10 test APK | PASS | `evidence\11-system-installer-before-confirm.png`, `evidence\12-system-installer-after-confirm.png` |
| 44 | installed versionCode changed only after the system confirmation | PASS |  |
| 45 | relaunched app reports the upgraded version in the update panel | PASS | `evidence\13-ui-after-upgrade.png` |
| 46 | temporary product-version changes were restored to the original bytes | PASS |  |
| 47 | restored web assets/dist no longer reference the temporary tunnel | PASS |  |
| 48 | temporary test CA trust is gone from the source tree | PASS |  |
| 49 | restored web bundle still points at the production mobile-stable feed | PASS |  |
| 50 | emulator is left on the delivery build 1.0.8 (9) | PASS |  |
| 51 | delivery package was not modified by the test | PASS |  |
| 52 | temporary test CA and server private keys were removed with the workspace | PASS |  |

## Rejection evidence
### 2. delivery APK is byte-identical to the project's existing debug build output

- expected: 7bdb6e3a834ed3847d391821bc350e28e8751b15bc9573df147e22c1cd995354
- actual: 7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724

## Builds
- target: 1.0.10 (11) sha256=3f7dc0419b99970e0808e88ce09fa187c201ff789b2d8f8f9f44d8ac15d10b00 size=33762497 signer=05a799e6bb291afc946086645b41cc7a2db1dbb05d9fc7762d5cb4688cdcedff
- baseline: 1.0.9 (10) sha256=355762b543ca0eb3e00c48030bb6bb3d80a75ee76cab3547b4d601fd1b082994 size=33762593 signer=05a799e6bb291afc946086645b41cc7a2db1dbb05d9fc7762d5cb4688cdcedff
- trusted-delivery-rebuild: 1.0.8 (9) sha256=0f04d788f7821a39d67e209d57eaa8d5991e9406dc404b2fdabb783895d9d8fc size=33762593 signer=05a799e6bb291afc946086645b41cc7a2db1dbb05d9fc7762d5cb4688cdcedff

## Notes
- repo C:\Users\14012\pi-desktop-dev-capacitor-charlie
- serial emulator-5580
- workspace C:\Users\14012\pi-desktop-dev-capacitor-charlie\.alma\updater-e2e-2026-12-15T08-13-43
- project version 1.0.8 (9)
- temporary test versions: baseline 1.0.9 (10), target 1.0.10 (11); neither is a production release
- delivery C:\Users\14012\pi-desktop-dev-capacitor-charlie\.alma\mobile-delivery\PiDeck-Mobile-1.0.8-debug.apk (auto-matched to project)
- pre-run snapshot: build.gradle=file:2a95c0f04bb2f7b16668039f9cab7adeb902371422f85422ab02e33153bf5a8a, android-assets=directory, dist=directory, app-debug.apk=file:7bdb6e3a834ed3847d391821bc350e28e8751b15bc9573df147e22c1cd995354, android-debug-source=missing
- installed before: {"versionCode":9,"versionName":"1.0.8","lastUpdateTime":"2026-12-15 08:12:10"}
- install permission before any grant: No operations.
Default mode: default
- default public feed probe: [{"attempt":1,"status":404,"ms":711}]
- device ping 10-0-2-2.sslip.io: PING 10-0-2-2.sslip.io (10.0.2.2) 56(84) bytes of data.
- test CA C:\Users\14012\pi-desktop-dev-capacitor-charlie\.alma\updater-e2e-2026-12-15T08-13-43\tmp\local-https\local-https-ca.pem (DNS:10-0-2-2.sslip.io, openssl C:\Program Files\Git\usr\bin\openssl.exe)
- update source: {"mode":"local-https","url":"https://10-0-2-2.sslip.io","host":"10-0-2-2.sslip.io","port":443}
- fixtures: {"corrupt":{"path":"C:\\Users\\14012\\pi-desktop-dev-capacitor-charlie\\.alma\\updater-e2e-2026-12-15T08-13-43\\server\\app\\target-corrupt.apk","size":33762497,"sha256":"626b0c3c350e19a002835d5c641c6aba94f512e9edd20edd2e83b320579e2505"},"truncated":{"path":"C:\\Users\\14012\\pi-desktop-dev-capacitor-charlie\\.alma\\updater-e2e-2026-12-15T08-13-43\\server\\app\\target-truncated.apk","size":33752669,"sha256":"43e9af4da7a7742d59113a8cdd551f07064d557a165193ff83e9370e742bde7d"},"old":{"path":"C:\\Users\\14012\\pi-desktop-dev-capacitor-charlie\\.alma\\updater-e2e-2026-12-15T08-13-43\\server\\app\\old.apk","size":36211802,"sha256":"7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724","packageName":"com.pideck.mobile","versionCode":9,"versionName":"1.0.8","signerSha256":"05a799e6bb291afc946086645b41cc7a2db1dbb05d9fc7762d5cb4688cdcedff"},"wrongSigner":{"path":"C:\\Users\\14012\\pi-desktop-dev-capacitor-charlie\\.alma\\updater-e2e-2026-12-15T08-13-43\\tmp\\target-wrong-signer.apk","size":33840429,"sha256":"37efe9ae60f3c6a913fef89ebd91552e15c766fe236893b42374d4dc087e03e0","packageName":"com.pideck.mobile","versionCode":11,"versionName":"1.0.10","signerSha256":"939934dc3db989f9efcc5a8dd2ee310225dab65f108014ff9ca29efa0f9f2ccf"}}
- download-matrix setup appops: REQUEST_INSTALL_PACKAGES: allow
- server bytes: [{"path":"/app/target-truncated.apk","bytes":33752669,"status":200},{"path":"/app/target-corrupt.apk","bytes":33762497,"status":200},{"path":"/app/wrong-signer.apk","bytes":33840429,"status":200},{"path":"/app/old.apk","bytes":36211802,"status":200},{"path":"/app/old.apk","bytes":36211802,"status":200},{"path":"/app/target.apk","bytes":33762497,"status":200},{"path":"/app/target.apk","bytes":33762497,"status":200}]
