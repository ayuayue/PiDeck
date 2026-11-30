# 开发与发布

[返回首页](../README.md) · [贡献指南](../CONTRIBUTING.md) · [架构说明](../ARCHITECTURE.md)

本文面向从源码运行、调试或打包 PiDeck 的开发者。日常使用和安装入口见[首页](../README.md#下载)，远程连接见[手机与 Web](REMOTE.md)。

## 环境准备

- 使用 [go.mod](../go.mod) 声明的 Go 工具链和 NSGo 版本。
- 使用 pi 后端时，运行目标上的 `PATH` 需要能找到 `pi`。应用以 `pi --mode rpc` 启动后端，会话放在应用自己的目录。
- ACP 使用对应外部 CLI；基于 `npx` 的预设需要 Node.js 和首次下载依赖的网络。DSH 使用外部 `dsh --profile acp`（npm 包 `@deepseek-ai/dsh`），不内嵌 host。
- Android、iOS 与桌面原生依赖可先用 `go tool nsgo doctor` 检查。iOS 开发需要 macOS 与 Xcode。

## 桌面开发

```sh
go run ./scripts                         # 交互入口
go run ./scripts dev                     # 热重载开发
go run ./scripts build windows_x64       # 构建一个目标
```

同一应用 ID 只运行一个桌面实例；重复启动会将已有窗口带到前台。开发版和已安装包需要同时运行时，为开发版指定独立实例：

```sh
PIDECK_V2_INSTANCE=dev go tool nsgo dev
```

PowerShell 对应先设置 `$env:PIDECK_V2_INSTANCE = "dev"`，再运行 `go tool nsgo dev`。开发过程也可用 `PIDECK_V2_HOME` 指向独立数据目录。

真实界面自动化使用 `go tool nsgo dev -automation` 配合 `go tool nsgo mcp`，启动方式、数据边界与内置工具见[贡献指南](../CONTRIBUTING.md#driving-the-real-app-optional)。

## Android 与 iOS

Android / iOS 目标显示远程客户端连接页，后端仍运行在电脑上。

```sh
go tool nsgo doctor
go tool nsgo dev -target android
go tool nsgo dev -target ios_simulator
go run ./scripts android arm64
go run ./scripts build android_x64
```

`android_arm64` 用于真机，`android_x64` 用于 x86_64 模拟器，后者额外需要 NDK。Android 打包需要 Python 3.10+、JDK 17+，以及 Android SDK 的 `platforms;android-36`、`build-tools;36.0.0`。SDK 可通过 `ANDROID_HOME` / `ANDROID_SDK_ROOT` 指定；JDK 优先使用有效的 `JAVA_HOME` 或 PATH 中的 `javac`，Windows 也会识别已安装的 Android Studio / IntelliJ IDEA 自带 JBR。

菜单里的 Android 构建、`scripts android arm64` 和 `scripts build android_arm64/android_x64` 都通过 `scripts/nsgo_android.py`，按当前 `go.mod` 选择的 NSGo 源码重编 Java 运行时，再生成 APK。这样开发提交新增 Go 协议字段时，不会继续打入旧的预编译 `classes.dex`。首次需要下载 NSGo 锁定并校验 SHA-256 的 Google SDK 输入；后续复用 `.nsgo/android-runtime/` 中按源码、依赖和工具链生成的缓存，失败会停止构建并返回非零状态。

构建使用临时源码副本，保留仓库依赖和模块缓存原样；无需诊断用的 `-modfile`。CI 与 Release 的 Android 作业也使用同一脚本。需要额外的版本、签名或输出参数时，例如：

```sh
python3 scripts/nsgo_android.py build -target android_arm64 -version 2.0.0 -output dist/android-release
```

Windows 将 `python3` 换成 `py -3`。直接执行 `go tool nsgo build -target android_arm64` 会绕过这一步；当前开发提交仍可能因 Java / Go 协议不匹配而无法加载界面。

可用 `PIDECK_V2_MOBILE=1 go tool nsgo dev` 在桌面窗口预览手机界面；PowerShell 先设置同名环境变量再运行命令。

### Windows Android 模拟器

首次安装命令行工具与创建模拟器：

```powershell
winget install Google.AndroidCLI Google.PlatformTools
android emulator create medium_phone
android emulator start medium_phone
```

模拟器会下载系统镜像；NDK 与 SDK 是否就绪以 `go tool nsgo doctor` 的检查结果为准。仓库脚本可启动模拟器、构建并安装客户端：

```sh
go run ./scripts android up
go run ./scripts android app
go run ./scripts android link
go run ./scripts android status
```

连接前先在桌面端「设置 → 远程」启用服务。模拟器用 `10.0.2.2` 访问宿主机，端口以设置页为准；`android link` 复制带令牌的链接，粘贴到模拟器连接页即可。`android status` 显示 SDK、设备、AVD 与桌面连接状态。

## Web 构建与嵌入

WebAssembly 使用与手机相同的客户端界面。pi、文件、Git 和进程都由桌面端提供，桌面能力不进入 Web 产物。

```sh
go run ./scripts dev web                 # Web 热重载预览
go run ./scripts web                     # 构建并压缩 Web，再构建带页面的桌面程序
go run ./scripts build windows_x64       # 自动生成最新 Web 资源并嵌入桌面程序
```

- `webassets/site/` 是生成目录，不手改、不提交；`scripts build` 的六个桌面目标和 `scripts pack` 都先构建、压缩最新 Web 资源，再带 `webassets` 标签构建桌面程序。Web 构建失败会停止打包，已有资源也会重新生成。
- 菜单选项 5（构建当前平台）和 8（打包当前平台）均自动包含 Web，无需先选 9；`scripts build all` 只生成一次 Web 资源，供六个桌面目标共用。Android、iOS 和单独的 Web 构建不嵌入站点。直接调用 `go tool nsgo build` 时仍需自行生成资源并设置 `GOFLAGS=-tags=webassets`。
- 页面从桌面远程端口提供，常见形式为 `http://<电脑地址>:<端口>/?token=<访问令牌>`；连接成功后从地址栏移除令牌查询参数。
- 自行托管可使用发布中的 Web 压缩包。浏览器仍需能访问桌面服务；跨网络连接和反向代理见[自托管说明](remote-self-host.md)。
- CI 对 brotli 压缩后的 Web 产物执行 **12 MB** 预算门禁。桌面依赖与客户端的边界见[架构说明](../ARCHITECTURE.md)。

## 验证

按修改范围选择检查和测试，具体分级见[工程规范](../AGENTS.md#33-验证分级只跑能证明本次改动的那一档)与[贡献指南](../CONTRIBUTING.md#workflow)。例如，单包逻辑使用指定测试：

```sh
go test ./internal/<包名> -run <测试名> -count=1
```

工作台 UI 按需使用 `go tool nsgo test -- -run <测试名> -count=1`；结构和跨包变更按贡献指南补充检查。文档改动核对事实、链接与 `git diff --check`，无需触发应用构建。

Git 变更数跟随当前项目：启动或切换项目时立即读取状态，之后每 4 秒检查一次，即使右侧面板收起或切到其他标签也继续检查。应用内提交完成后立即刷新；终端或其他工具产生的变更、提交由定时检查更新。针对这条路径的回归验证：

```sh
go test ./internal/workbench -run '^TestGitCount' -count=1
```

同一工作区内的 NSGo build / check / test 必须串行：Windows 构建会临时写入并删除模块根的 `.syso`，并发执行会互相干扰。只构建本次涉及的目标；不要为局部改动运行全仓库或全平台构建。

## 打包与发布

### 本地打包

```sh
go tool nsgo build -target windows_x64 -version <版本>
go run ./scripts pack
```

产物位于 `dist/`。`pack` 构建当前平台并生成 `<slug>-<版本>-<目标>-portable.zip` 及 `.sha256`；Windows 安装程序位于 `dist/releases/*-setup.exe`，需要 NSIS。未装 NSIS 时会保留 `.nsi` 并给出后续编译命令。

`go run ./scripts build` 和 `go run ./scripts pack` 会自动生成并嵌入 Web 资源，桌面包可在「设置 → 远程」启用服务后向浏览器提供页面。正式分发由 CI 统一构建，六个桌面目标均嵌入同次构建的 Web 资源。

本地生成自动更新清单还需现有更新公钥对应的私钥。NSGo 从当前进程的 `NSGO_UPDATES_KEY` 读取私钥内容，不会自动读取仓库旁的 `updates.key` 文件，也不能从 GitHub Actions Secret 下载私钥。维护者已有原私钥文件时，可将它放在被 Git 忽略的 `updates.key`，在当前 PowerShell 会话中加载后构建：

```powershell
$env:NSGO_UPDATES_KEY = (Get-Content -Raw -LiteralPath ./updates.key).Trim()
go tool nsgo build -target windows_x64
```

未提供私钥时，桌面包仍可构建，但会提示未生成已签名的 appcast；这是本地未签名构建的预期结果。不要为消除提示重新生成密钥或替换发布公钥，现有安装包会拒绝其他密钥签名的更新。

### 发布工作流

[`release.yml`](../.github/workflows/release.yml) 由 `nsgo-v*` 标签触发；稳定标签形式为 `nsgo-v<版本>`，Dev 标签形式为 `nsgo-v<版本>-dev.<序号>`。标签推送会创建 Release；手动工作流也支持只构建、不发布。

| 平台 | 产物 |
| --- | --- |
| Windows x64 / arm64 | NSIS 安装程序 |
| macOS x64 / arm64 | DMG |
| Linux x64 / arm64 | DEB、Arch 包、AppImage |
| Android arm64 | APK 与 Android appcast |
| iOS | 真机 IPA、模拟器 `.app` 压缩包 |
| Web | 可单独部署的 Web 压缩包；桌面安装包同时嵌入页面 |

CI 的三平台桌面构建、六目标交叉编译和 Release 的六个桌面目标均下载同次工作流生成的 Web 资源并启用 `webassets` 标签。CI 与 Release 通过 `go test ./webassets -tags webassets -count=1` 校验实际嵌入的 HTML、Brotli WASM、JavaScript 和 CSS；Android、iOS 不依赖 Web 资源作业。

Release 的 `SHA256SUMS` 覆盖发布产物。更新签名使用仓库 Secret `NSGO_UPDATES_KEY`。

macOS 构建复用 Electron / `dev` 分支的同名仓库 Secrets，不需要另外配置 `MACOS_DEVELOPER_ID_*` 或 `MACOS_NOTARY_*`：

| Secret / Variable | 用途 |
| --- | --- |
| `MAC_CSC_LINK` | 必需；包含私钥的 Developer ID Application `.p12` 文件的 Base64 内容，不接受下载 URL |
| `MAC_CSC_KEY_PASSWORD` | `.p12` 的密码；仅无密码的证书可留空 |
| `MAC_CSC_NAME` | 可选；在证书名称或 SHA-1 指纹中选择签名身份；同一 Team 存在多个有效身份时必须指定 |
| `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` | 必需；Apple 公证账号、App 专用密码与 10 位 Team ID |
| `MAC_TEAM_ID`（Repository Variable） | 可选；固定预期 Team，配置时必须与 `APPLE_TEAM_ID` 一致 |

`scripts/macos_release.py` 在临时钥匙串导入证书并选择指定 Team 的唯一有效 Developer ID 身份，再交给 NSGo 签名与公证。构建结束后校验 `.app` 和 DMG 的 Developer ID 证书链、Team、签名完整性、公证票据及 Gatekeeper，并核对应用标识和 hardened runtime；失败会阻断产物上传及发布。所有 macOS 工作流构建（包括手动构建）都执行这些门禁，缺少凭据时不会降级为未签名包。脚本退出时恢复原默认钥匙串和搜索列表，并删除临时签名材料。

凭据配置入口为 GitHub 仓库的 **Settings → Secrets and variables → Actions**。已有同名 Repository Secrets 可直接使用；Environment Secrets 则须先在工作流 job 上关联对应 environment。代码检查不能证明凭据当前有效，首次发布仍需在 macOS runner 上完成签名、公证，并在 Mac 实机验收安装与 Sparkle 覆盖升级。

移动端签名凭据可选：

| Secret | 未配置时的行为 |
| --- | --- |
| `ANDROID_KEYSTORE_B64`、`NSGO_KEYSTORE_PASSWORD`、`NSGO_KEY_PASSWORD` | 使用 NSGo 调试密钥；正式签名与调试签名的包不能直接覆盖升级 |
| `IOS_PROFILE_B64`、`IOS_CERT_P12_B64`、`IOS_CERT_PASSWORD`、`IOS_KEYCHAIN_PASSWORD`、`IOS_TEAM` | 生成未签名 IPA，需要自行重签；模拟器产物不受影响 |

### 通道与自动更新

- 稳定版读取 `releases/download/nsgo-stable/appcast-<目标>.xml`，Dev 版读取 `nsgo-dev` 通道；两者使用独立的应用标识与数据目录。
- 原生版的 Release 使用 `make_latest: false`，共享仓库的全局 Latest 留给 Electron。下载入口应明确指向原生版通道。
- 更新公钥位于 `nsgo.yaml` 的 `updates.key`（另存 `updates.pub`）；私钥 `updates.key` 不入库。`go tool nsgo keygen updates` 仅用于首次建立更新通道；已有通道必须继续使用与现有公钥配对的私钥。
- macOS / Windows 由 Sparkle / WinSparkle 安装更新，Linux / Android 由应用下载并验证签名后交给系统安装器。应用入口是「设置 → 关于 → 检查更新」或同名命令。
- 本地没有更新私钥时，不生成 macOS / Windows appcast；开发构建不检查更新。发布工作流会核对各目标的 appcast，避免更新地址缺失。
- Web 通过刷新页面更新；桌面版本与页面版本不一致时，会提示刷新。

### 其他自动化

| 文件 | 职责 |
| --- | --- |
| [`ci.yml`](../.github/workflows/ci.yml) | `nsgo` push / PR 的桌面测试、交叉构建、移动端与 Web 预算检查 |
| [`sync-atomgit.yml`](../.github/workflows/sync-atomgit.yml) | 将原生版的 `nsgo` 同步到 AtomGit `ayuayue/PiDeck-V2` 的 `main`；同步原生版稳定标签、发布正文与附件 |
| [`deploy-relay.yml`](../.github/workflows/deploy-relay.yml) | 手动部署 Cloudflare 中继，配置方法见[中继说明](../infra/relay-worker/README.md) |
| [`.github/dependabot.yml`](../.github/dependabot.yml) | 依赖更新检查；非默认分支需在默认分支设置 `target-branch: nsgo` |

AtomGit 同步使用 `ATOMGIT_TOKEN`，发布完成后由工作流显式触发；同版本重新构建可使用 `force_resync`。工作流入口与实际附件清单以仓库配置为准。
