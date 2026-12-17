# App 更新（Android / iOS）

PiDeck Mobile 通过一份公开的 JSON 清单检查新版本。Android 在 App 内下载 APK 并交给系统安装器；iOS 只跳转 App Store / TestFlight，不在 App 内安装。

- 客户端默认清单地址（新构建）：`https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json`
- 旧客户端兼容地址（已安装的 1.0.4 仍读取）：`https://github.com/ayuayue/PiDeck/releases/latest/download/pideck-mobile-update.json`；两个发布 workflow 会把同一份 `mobile-stable` 清单字节镜像到这里
- `mobile-stable` 发布通道：清单固定在该 tag；桌面与移动发布节奏互不阻塞
- 版本 APK 固定地址：`https://github.com/ayuayue/PiDeck/releases/download/mobile-v<version>/PiDeck-Mobile-<version>.apk`
- 清单与 APK 分开发布：`mobile-stable` Release 只放清单，APK 放在不可变的 `mobile-v<version>` Release；两者都 `--latest=false`
- 当前测试版本：Android `1.0.8 (9)` Debug，已在 API 36 模拟器上从 1.0.7(8) 同签名覆盖升级；iOS 工程版本同步为 1.0.8(9)，尚未编译。未通过 `mobile-stable` 发布。

## 发布通道与旧客户端兼容

桌面 Release 的 `latest` 会随桌面版本移动，而 GitHub Release 资产不跨版本继承。如果移动发布只写 `mobile-stable`，已安装的 1.0.4 读旧 `/releases/latest/...` 时就会在桌面发版后 404。为同时保证「移动发布独立」和「旧客户端立即可更新」，采用双通道兼容桥：

- 新构建默认读 `mobile-stable` 固定清单（`src/updates/config.ts` 已改）。
- Mobile Release 在 stable 清单发布并验证后，通过 GitHub API 解析真正的 `/releases/latest`，确认它是已发布的桌面 `vX.Y.Z` Release（拒绝 `mobile-stable` / `mobile-v*`，不创建或替换 Release），再把同一份清单字节以 `--clobber` 挂到该 Release。如果上传期间 latest 被并发桌面发布切走，最多复查 3 轮并同步到新的 latest。
- 桌面 Release 的 Windows stable job 在资产上传完成后抓取 `mobile-stable` 清单：HTTP 404 表示移动稳定通道尚未首次发布，明确跳过；其他非 200 失败；200 则严格校验后把同一份字节上传到当前 `$TAG`，并在移动清单并发更新时复查重传。这样每个未来成为 latest 的桌面 Release 都自带旧客户端兼容资产。

当前状态：

- 生产仍未发布：`mobile-stable` 尚无清单，新地址与旧 latest 别名在生产上仍是 404。
- 本次没有创建 tag/Release、没有上传资产，也未在 GitHub Actions 实际运行；需要人工准备签名 secrets 后从 `main` 手动 dispatch，不能自动发布。
- 已安装的 1.0.4(5) 继续读旧 `releases/latest/...`；首次移动 stable 发布把清单镜像到最新桌面 Release 后可发现新版本；安装仍须同签名。新版本升级后改读 `mobile-stable`。
- 已安装的 1.0.4(5) 是 debug 签名；它与正式签名包不能互相覆盖安装。
- 支持 `VITE_PIDECK_UPDATE_FEED` 的构建可以先把清单指到 `mobile-stable` 地址做验证。

## 运行时流程

1. `UpdateControl` 在挂载时检查；Android 从安装权限设置返回、App 重新可见时重新读取安装状态。
2. 客户端校验清单 schema、`appId`、平台、版本、大小与 SHA-256，选出严格高于当前版本的发布项。
3. Android：用户确认后由原生插件下载 APK，逐跳校验重定向与 HTTPS，校验大小、SHA-256、包名、`versionCode` 和签名证书，再通过 FileProvider 交给系统安装器。
4. 安装完成后回到 App，版本与更新状态重新读取；若缺少「安装未知应用」权限，面板提供打开设置和重试。
5. iOS：只校验清单中的商店地址，并打开系统浏览器。是否可更新由 App Store 决定。

自动下载默认关闭，用户可选择在检查到更新时自动开始下载。

## 安全边界

| 环节 | 约束 |
| --- | --- |
| 清单地址 | 仅 `https`；运行时默认是 `.../releases/download/mobile-stable/...`，旧客户端兼容路径是 `.../releases/latest/...`（由发布 workflow 镜像同一份字节）；主机必须命中 `src/updates/config.ts` 的 `DEFAULT_TRUSTED_HOSTS`，或构建时用 `VITE_PIDECK_UPDATE_HOSTS` 追加；可用 `VITE_PIDECK_UPDATE_FEED` 换清单地址。Android 原生插件的下载白名单同样在构建时固定：默认 `github.com` / `release-assets.githubusercontent.com` / `objects.githubusercontent.com` / `github-releases.githubusercontent.com` / `atomgit.com` / `gitcode.com` / `file.atomgit.com` / `file.gitcode.com`，构建环境可用 `PIDECK_UPDATE_HOSTS`（或 `VITE_PIDECK_UPDATE_HOSTS`）追加，编译进 `BuildConfig.UPDATE_FEED_HOSTS`；运行时 JS 参数不能追加主机。默认清单与安装包都先走 AtomGit，再走 gitcode，GitHub 只作备用；一个镜像 404 不会被当成「没有更新」 |
| WebView 网络 | 设备上清单与 APK 都不走 WebView CORS：清单经原生 `CapacitorHttp`（`disableRedirects: true`），APK 经原生 `HttpURLConnection`；仅桌面浏览器预览回落到 `fetch` |
| 重定向 | 清单：最多 4 跳，每跳都必须是 `https`、无 userinfo、主机在白名单内；APK：最多 4 跳，每跳都必须是 `https`、443 端口、无 userinfo、主机命中编译进 APK 的固定白名单（见上），主机按字面精确匹配（`github.com.evil.test`、`github.com.` 均拒绝）。只接受 301/302/303/307/308 |
| 清单大小 | 最大 96 KB；坏 JSON 直接报 `invalid` |
| APK 大小 | 最大 300 MB，且必须与清单 `size` 完全一致 |
| APK 完整性 | 下载后校验 SHA-256；`sha256` 必须是 64 位小写十六进制 |
| APK 身份 | 包名必须等于当前应用；`versionCode` 必须等于清单值且高于已安装版本；签名证书必须与已安装应用一致 |
| 文件共享 | `file_paths.xml` 只暴露 `cache/updates/`，不暴露外部存储 |
| iOS 商店 | `app-store` 只接受 `apps.apple.com` / `itunes.apple.com`，`test-flight` 只接受 `testflight.apple.com`；不允许 userinfo、非 443 端口 |
| 版本号 | `versionCode` / iOS `build` 为正整数且不超过 `2,100,000,000`（Android `int` 上限） |

清单来自 `mobile-stable` Release，APK 来自不可变 `mobile-v<version>` Release；两者在同一仓库、使用同一签名密钥，但 SHA-256 仍不构成独立信任根。APK 的最终信任来自 Android 的签名校验和应用包身份检查。不要从第三方镜像发布 APK。

## 发布 Android

### 1. 提升版本

在 `mobile-capacitor/android/app/build.gradle` 同时提升：

```gradle
versionCode 9        // 当前测试版；下一次发布必须严格递增，不能复用
versionName "1.0.8"  // 展示版本
```

`versionCode` 是安装与升级的唯一依据；只改 `versionName` 不会让设备认为有新版本。

### 2. 手动运行 Mobile Release workflow

发布入口：`.github/workflows/mobile-release.yml`。它没有 push/tag/release 触发器，只能在 Actions 页面手动 `workflow_dispatch`，并且只接受 `main` 分支。

需要预先配置的 repository secrets（缺一项 workflow 直接失败，不会回退 debug 或自签名）：

| Secret | 用途 |
| --- | --- |
| `MOBILE_SIGNING_KEYSTORE_BASE64` | release keystore 的 base64 |
| `MOBILE_STORE_PASSWORD` | keystore 密码 |
| `MOBILE_KEY_ALIAS` | release key 别名 |
| `MOBILE_KEY_PASSWORD` | key 密码 |
| `MOBILE_EXPECTED_CERT_SHA256` | 期望的证书 SHA-256（可带冒号） |

workflow 使用 `mobile-capacitor/android` 现有配置（AGP 9.4.1 / Gradle 9.8.2 / compileSdk 37 / JDK 21）执行 `:app:assembleRelease`，再用 `zipalign` + `apksigner` 签 release APK。它不会上传未签名 APK，也不会发布 debug 包。

输入：

- `version_name`：必须与 `build.gradle` 的 `versionName` 完全一致。
- `version_code`：必须与 `build.gradle` 的 `versionCode` 完全一致，且严格大于 `mobile-stable` 当前清单的值。
- `notes`：可选，写入清单。

建议先在 PR 中完成 `build.gradle` 版本提升和审阅，合并到 `main` 后再 dispatch；workflow 校验的是 `main` 上检出的文件。

### 3. workflow 内部顺序

1. 校验输入、`applicationId`（`com.pideck.mobile`）、签名 secrets 和 stable 当前版本。
2. 构建、签名 APK；用 `keytool` 和 `apksigner` 校验证书 SHA-256，用 `aapt` 校验包名/版本，并确认 APK 有 v2 签名。
3. 用 `makeUpdateManifest.mjs` 生成清单，再以 `--verify --apk` 复核大小、SHA-256、URL 和 schema。
4. 先创建不可变 tag `mobile-v<version>` 和只含 APK 的 Release；tag/Release 已存在则失败。
5. 下载刚上传的 APK 比对字节，确认公开 APK URL 返回 200。
6. 最后创建或更新 `mobile-stable` Release 的 `pideck-mobile-update.json`，再下载并比对公开清单 URL。
7. 通过 GitHub API 解析当前 `/releases/latest`，确认是正式桌面 `vX.Y.Z` Release 后，把同一份清单字节同步过去（只更新资产，不创建/替换 Release，供旧客户端立即更新）。

任何一步失败都会停止；已经发布的不可变版本 Release 不会回滚或覆盖，修复后必须提升版本重跑。

### 4. 发布前本地校验

```sh
node --test tests/mobileReleaseWorkflow.test.mjs
node --test tests/mobileLegacyUpdateCompat.test.mjs
node --test tests/mobileCapacitorUpdate.test.mjs
```

workflow 已内置 `--verify`；如果手工生成清单，仍应执行：

```sh
node mobile-capacitor/src/updates/tools/makeUpdateManifest.mjs \
  --verify pideck-mobile-update.json \
  --apk <已签名 APK 路径>
```

### 5. 上传与不可变规则

不要手工覆盖 `mobile-v<version>` 的 APK 资产。workflow 用 `gh release create "$TAG" "$APK" --verify-tag --latest=false` 发布 APK；stable 清单是唯一允许 `--clobber` 的资产。tag 已存在时 workflow 在发布前就会失败，防止重复 tag 指向不同 APK。

`mobile-stable` Release 只放 `pideck-mobile-update.json`，不放 APK；APK 的 URL 由清单指向不可变版本 Release。两个 Release 都 `--latest=false`，不会抢桌面 Release 的 `latest`。

### 6. 真机验证

从 workflow 产出的 `mobile-v<version>` Release 下载 `PiDeck-Mobile-<version>.apk`，然后执行：

```sh
adb install -r PiDeck-Mobile-<version>.apk
```

1.0.4(5) 与 1.0.7(8) 的同签名 Debug 包可覆盖升级。正式证书与 Debug 证书不同，即使提高版本也不能覆盖。切换前先确认数据备份、撤销旧设备；卸载会清除本机凭据，需要重新配对。

确认：设置页显示 workflow 输入的版本；检查更新能发现新版本；下载进度正常；系统安装器弹出；覆盖安装后数据保留；缺少安装权限时能打开设置并在返回后重试。

## 发布 iOS

iOS 包只通过 App Store 或 TestFlight 分发，清单中的 `ios` 字段只用于展示版本和跳转商店。

1. 在 Xcode 提升 `MARKETING_VERSION`（如 `1.0.4`）和 `CURRENT_PROJECT_VERSION`（如 `5`，每次上传必须递增）。
2. Archive → 上传 App Store Connect → TestFlight 验证 → 提交审核。
3. 生成带商店入口的清单：

```sh
node mobile-capacitor/src/updates/tools/makeUpdateManifest.mjs \
  --ios-version 1.0.4 \
  --ios-build 5 \
  --ios-route app-store \
  --store-url https://apps.apple.com/app/id123456789 \
  --notes "修复更新检查与安装流程。" \
  --out pideck-mobile-update.json
```

TestFlight 使用 `--ios-route test-flight --store-url https://testflight.apple.com/join/<code>`。工具会校验地址与 route 匹配，不匹配时直接失败。

## 清单示例

```json
{
  "schema": 1,
  "appId": "com.pideck.mobile",
  "channel": "stable",
  "generatedAt": "2026-01-02T03:04:05.000Z",
  "android": {
    "versionName": "1.0.4",
    "versionCode": 5,
    "url": "https://github.com/ayuayue/PiDeck/releases/download/mobile-v1.0.4/PiDeck-Mobile-1.0.4.apk",
    "size": 12345678,
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "notes": { "zh-CN": "修复更新检查与安装流程。" }
  },
  "ios": {
    "versionName": "1.0.4",
    "build": 5,
    "route": "app-store",
    "url": "https://apps.apple.com/app/id123456789",
    "notes": { "zh-CN": "修复更新检查与安装流程。" }
  }
}
```

`ios` 字段可省略；`android` 字段可省略但不能两者都省略。`schema` 目前固定为 `1`。

## 常见状态

| 状态 | 含义 | 处理 |
| --- | --- | --- |
| `unpublished` | 清单 404/410 | 还没有发布；先发布 `mobile-stable` 清单（新通道首次发布前也会 404） |
| `invalid` | 清单 JSON/schema/字段不合法 | 用 `--verify` 重新生成 |
| `bad-source` | 构建时注入的更新源 URL/host 没通过校验 | 检查 `VITE_PIDECK_UPDATE_FEED` / `VITE_PIDECK_UPDATE_HOSTS` |
| `unreachable` | 网络失败或 5xx，已重试 | 检查 Release 是否公开、设备网络 |
| `available: false` | 版本不高于当前版本 | 提升 `versionCode` / iOS build |
| `signature-mismatch` | APK 与已安装应用签名不同 | 用同一 keystore 重新签名 |
| `package-mismatch` | APK 包名不是当前应用 | 检查构建变体 |
| `version-not-newer` | APK 的 `versionCode` 不高于已安装版本 | 提升 `versionCode` 后重新构建 |
| `install-permission` | 未授予「安装未知应用」 | 打开设置授权，返回后重试 |

## 验证

更新链路的针对性测试：

```sh
node --test tests/mobileCapacitorUpdate.test.mjs
node --test tests/mobileReleaseWorkflow.test.mjs
```

测试覆盖清单选择、错误码透传、原生桥重定向逐跳校验、iOS 商店地址、FileProvider 路径和发布工具的清单生成/校验；发布 workflow 测试锁定手动触发、fail-closed secrets、不可变 tag、先 APK 后 stable 清单的顺序和固定 APK URL。
