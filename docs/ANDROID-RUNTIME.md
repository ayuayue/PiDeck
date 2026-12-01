# Android 本机运行环境（实验性）

Android ARM64 APK 将**本机运行**和**远程连接**放在同一应用中。APK 只包含界面和管理服务；选择安装本机环境后，才下载 Linux / Node.js 环境、初始化 pi、启动服务并自动连接。远程模式仍连接电脑上的 PiDeck，无需下载运行时。两种模式可随时切换，切回远程时恢复原来的项目和连接信息。本机进程的临时令牌不会写入远程连接历史。iOS、Web 和 x86_64 远程客户端不包含运行环境入口。

该 APK 是侧载构建，尚未完成 ARM64 真机的完整验收。测试和打包成功不能代替“关闭电脑后完成真实模型任务”的验收。常规 ARM64 构建和发布入口均生成按需下载版；手动 Android runtime 工作流另行准备运行时 ZIP、下载清单及对应源码。运行时尚未发布时，远程模式可用，本机安装会报告下载错误。

## 安装与使用

1. 安装 `dist/releases/pideck-<版本>-android-arm64.apk`，打开应用并选择“本机运行”。不需要另外寻找或安装运行器 APK。
2. 选择“安装本机环境”。应用优先从 AtomGit 的 `android-runtime-v1` 镜像下载有大小上限的 `runtime.json` 和约 95 MiB 的运行时 ZIP，镜像不可用或 ZIP 校验失败时回退 GitHub；下载时显示进度，大小及 SHA-256 都匹配后才解包、初始化并启动。ZIP 已包含 Ubuntu 基础系统、PRoot 和 Node.js 24.22.3（含 npm 11.19.1），尚未预装 pi。首次初始化还需联网，通过 Ubuntu 的包管理器准备证书、Git、curl 等工具，再通过 npm 安装固定版本 pi 1.6.1（不自动跟随 npm latest）；成功才写完成标记。失败可重试，安装进度、状态及进程日志在当前页显示。
3. 启动成功后自动连接本机服务。再次点击顶部“本机运行”返回管理页，可停止、重新安装环境；停止后可以导入 `auth.json` 或 `models.json`。文件须为不超过 1 MiB 的 JSON 对象，覆盖前需要确认。导入后选择“启动并连接”。
4. 选择手机工作区并新建会话。云端模型仍需网络及有效模型凭据；本机执行不等于离线模型。
5. 选择顶部“远程连接”返回电脑连接页。原来的地址、凭据和项目会恢复；切换主机不会自动停止本机进程，前台通知仍可停止它。

应用记住上次使用的模式。上次为本机模式且环境已安装时，再次打开应用会启动并连接；未安装时等待手动安装。不会开机自启。停止后旧进程及其令牌失效，下一次启动使用新令牌。

原有独立的 `PiDeck-Runtime-android-arm64.apk` 仍保留给组件测试和手机控制实验；它通过明确指定主应用包名的链接返回客户端，并要求用户确认连接。单 APK 预览目前不提供无障碍手机控制入口。

## 手机控制

以下能力仅适用于独立 PiDeck Runtime APK，默认关闭。先在系统无障碍设置中启用 PiDeck Runtime 的服务，再回到运行器显式打开手机控制开关。

`phone` 工具提供屏幕节点读取、点击、输入、滚动、返回和主页。每次写操作都会在目标应用上方显示确认面板，注明动作、目标包名及输入预览；拒绝或 15 秒超时不会执行。运行器自身的窗口不能成为操作目标。

节点只对当前快照有效。确认期间拒绝新的读取和并发写请求；窗口、节点、快照变化及成功操作都会撤销旧节点。密码输入框不能编辑。停止、禁用控制、无障碍断开或当前 HTTP 请求断开时，撤销待确认操作并清空节点缓存。超时或拒绝后也必须重新读取屏幕，旧请求的断开事件不会中断后续请求。

屏幕内容经工具返回给当前模型，应按敏感信息处理。PRoot 是兼容运行环境，不是针对恶意代码的安全沙箱；手机本机宿主没有桌面端完整的工具安全门与扩展能力。

## 数据与更新

| 内容 | Android 应用私有目录 | Linux 内位置 |
| --- | --- | --- |
| 可替换的环境 | `files/runtime/` | `/` |
| pi 配置及会话 | `files/data/` | `/home/pideck/.local/share/pideck` |
| 工作区文件 | `files/workspace/` | `/home/pideck/workspace` |
| 临时 PRoot 数据 | `files/proot-tmp/` | 宿主私有临时目录 |

环境先下载到临时文件、校验后解包到 staging，最后通过重命名替换旧环境。更新不覆盖独立的数据和工作区目录。更新环境会重新安装 pi；不要在可替换的系统目录保存项目。

卸载承载环境的 APK 会由 Android 删除其私有数据。独立运行器的数据不会自动迁入单 APK；需要先导出工作区及配置再导入。发布版本必须保持相同包名及签名，才能覆盖升级并保留数据。构建脚本默认使用本地产生的调试签名，只适合开发验证；不要用每次 CI 重新生成的调试密钥分发长期升级版。

本机宿主实现会话、消息、停止、模型、思考档位、审批及工作区文本文件接口。不支持的远程功能明确返回错误；它不包含桌面终端、Git、ACP、定时任务等全部能力。切回电脑服务仍使用原有 HTTP 客户端。

## 从源码构建

需要仓库指定的 Go 工具链、Python 3.10+、JDK 17+，以及 Android SDK 的 `platforms;android-36` 和 `build-tools;36.0.0`。Android min/target SDK 均为 28：当前 PRoot 需要从应用私有目录执行文件，因此使用与 DSH Go 同类的侧载执行方案。此构建不适用于要求 target SDK 36 的商店渠道，商店门禁仍会拒绝它。

日常只修改应用时，无需在电脑上准备运行时 ZIP：

```sh
go run ./scripts android arm64
```

交互菜单为 `go run ./scripts` → `10` → `3`。产物在 `dist/releases/pideck-<版本>-android-arm64.apk`；构建时不下载或内置 Linux ZIP。手机首次安装优先使用已发布的 [AtomGit 环境镜像](https://atomgit.com/ayuayue/PiDeck/releases/tag/android-runtime-v1)，[GitHub 原包](https://github.com/ayuayue/PiDeck/releases/tag/android-runtime-v1) 作为回退，无需每次构建应用都重新组装环境。

只有更新运行时本身时，才构建无界面的 Linux arm64 宿主：

```sh
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build \
  -o dist/android-runtime/pideck-mobile-host ./cmd/pideck-mobile-host
```

组装环境。`RUNTIME_RELEASE` 是计划发布标签，`RUNTIME_URL` 必须是该标签下 ZIP 的 HTTPS 地址；该参数不会创建发布，也不能证明附件已经可下载。

```sh
python3 scripts/package_android_runtime.py \
  --fetch --node-version 24.22.3 \
  --host dist/android-runtime/pideck-mobile-host \
  --phone-extension extensions/mobile_phone.mjs \
  --release "$RUNTIME_RELEASE" --url "$RUNTIME_URL" \
  --output dist/android-runtime/artifacts \
  --cache-dir dist/android-runtime/cache

python3 scripts/build_android_runtime.py \
  --runtime-manifest dist/android-runtime/artifacts/runtime.json \
  --sdk "$ANDROID_SDK_ROOT" --java-home "$JAVA_HOME" \
  --output dist/android-runtime/artifacts/PiDeck-Runtime-android-arm64.apk

# 按需下载版 APK；可选清单只用于选择该运行时的下载地址，不打入 ZIP。
python3 scripts/build_android_local.py \
  --runtime-manifest dist/android-runtime/artifacts/runtime.json \
  --sdk "$ANDROID_SDK_ROOT" --java-home "$JAVA_HOME"
```

只修改宿主或手机扩展时，可用自己上次构建的 `--input-lock dist/android-runtime/artifacts/runtime-build-info.json --cache-dir dist/android-runtime/cache` 代替 `--fetch`，离线复用并重新校验所有实际使用的归档及对应源码；不要导入不可信的锁定记录。

Windows 使用 `py -3` 替代 `python3`，并在 PowerShell 设置相应环境变量。下载可用 `--proxy` 指定本次构建的代理，不修改系统代理。

打包器从官方来源取得 Ubuntu、Node 和 Termux 输入并核对 SHA-256，检查 AArch64 ELF、PRoot 的传递库依赖、链接与归档边界。ZIP 最大 1 GiB、展开最大 2 GiB、归档成员最大 100000、链接元数据最大 2 MiB。Ubuntu 中合法的多架构冒号文件名保留；不接受路径穿越、盘符路径、重复条目及越界链接。

`--fetch` 同时保留 Node、精确 Ubuntu 源包、Termux 上游源码及对应构建配方/补丁。分发时须同时提供 `sources/`、许可证及来源记录，见 [第三方说明](../runtime/android/NOTICES.md)。显式本地输入模式不会替发布者补齐缺失的对应源码。

手动工作流 `.github/workflows/android-runtime.yml` 默认只构建并上传七天保留的预览 artifacts。明确勾选 `publish` 后，独立发布作业才获得写权限，将 ZIP、`runtime.json`、SHA-256 清单及对应源码发布到指定标签，已有标签会失败，不覆盖附件。默认标签 `android-runtime-v1` 对应日常 ARM64 APK 的下载地址。发布后使用 `ATOMGIT_TOKEN` 将同一组附件同步到 AtomGit 的 `ayuayue/PiDeck`，供应用优先下载；同一份清单及 SHA-256 同时适用于镜像和 GitHub。运行时镜像不覆盖首次初始化使用的 APT / npm 源。该发布不分发调试签名的 APK；应用的长期升级仍须使用固定签名。构建或填写 URL 本身不会让附件可下载。

## 验证

```sh
go test ./internal/mobilehost ./internal/client \
  -run 'TestLocalRuntime|TestMobileRuntime' -count=1 -timeout=120s
node --test extensions/mobile_phone.test.mjs
python3 -B -m unittest discover -s scripts -p test_package_android_runtime.py
python3 -B -m unittest discover -s scripts -p test_build_android_runtime.py
python3 -B -m unittest discover -s scripts -p test_android_runtime_device_runner.py
python3 -B -m unittest discover -s scripts -p test_verify_android_runtime.py

python3 -B scripts/verify_android_runtime.py \
  --artifacts dist/android-runtime/artifacts \
  --host dist/android-runtime/pideck-mobile-host \
  --phone-extension extensions/mobile_phone.mjs \
  --main-apk dist/android-runtime/main-app/releases/pideck-2.0.0-android-arm64.apk \
  --device-report dist/android-runtime/device-tests/instrumentation.txt \
  --output dist/android-runtime/verification.json
```

SDK 原生测试只安装到专用的可丢弃模拟器，测试源码在 `android/runtime/tests/`。启动、测试、关闭模拟器必须在同一受控进程内完成；不要替换用户已有的 AVD 或连接到真实账号的设备。

```sh
python3 scripts/test_android_runtime_device.py \
  --apk dist/android-runtime/artifacts/PiDeck-Runtime-android-arm64.apk \
  --sdk "$ANDROID_SDK_ROOT" --java-home "$JAVA_HOME" \
  --device emulator-5660 \
  --avd pideck-runtime-test --avd-home dist/android-runtime/avd-home \
  --output dist/android-runtime/device-tests
```

端口号为示例。启动前会实际绑定 console/ADB 相邻端口进行预检；Windows 上若出现 `WinError 10013`，可只读运行 `netsh interface ipv4 show excludedportrange protocol=tcp`，选择范围外且未占用的偶数 console 端口（5554–5682），无须关闭 Hyper-V 或修改系统保留。

测试要求指定 `--avd` 和 `--avd-home`，不接受直接安装到未托管模拟器。它为本次测试生成临时密钥，在独立 loopback 端口运行自有 ADB 服务，将同一套配置交给指定 AVD，并显式用 `-data`、`-cache` 指向本轮临时磁盘文件；通过 `ro.boot.qemu` 与 AVD 名称核验后才安装。Windows 的监听参数使用 `-L tcp:端口`，不指定数字监听主机名，也不启用 `-a`。结束时只清理本次服务、模拟器、临时磁盘和密钥，不重启用户已有的 ADB。临时密钥须配合全新 userdata：AOSP 的 [ADB 初始信任脚本](https://android.googlesource.com/device/generic/goldfish/+/main/init.ranchu.adb.setup.sh) 在信任文件已存在时会跳过初始化；复用旧数据可能保留旧密钥。

`verification.json` 记录校验和、ZIP 内当前宿主/扩展与 APK 固定清单的一致性。没有 instrumentation 报告时记录 `not_run`；有报告时还须由邻接的 `instrumentation.json` 绑定运行器 APK、测试 APK 和报告的 SHA-256，缺少绑定或内容变化分别记为 `unbound`、`stale`。只有匹配当前产物且含全部成功标记的报告才记为 `passed`。环境包一致不等于 ARM64、模型或用户确认的手机操作已验收。

该套件的八项检查覆盖 SDK、私有目录执行、停止与取消时的进程回收、安全解包、桥认证、请求取消归属及默认权限门。它不代表 ARM64 PRoot、真实模型回合或手机操作确认已经完成验收。

确认面板另有独立的集成套件。在上述设备命令中加 `--phone-ui`，并将输出改为 `--output dist/android-runtime/phone-ui-tests`，只运行该套件，保存 `PiDeck-Runtime-phone-ui.apk`、`phone-ui.txt`、`phone-ui.json` 和可用的截图，不覆盖基础八项报告。它使用真实无障碍服务、loopback 桥和专用测试应用，通过 UiAutomation 触摸实际确认按钮，验证批准、拒绝/超时、窗口/节点变化、请求断开及禁用/停止。测试只注入宿主已就绪的前置状态，不启动 Linux 或调用模型；自动化确认不代表真实用户已完成手机操作验收。

UiAutomation 按[官方接口要求](https://developer.android.com/reference/android/app/UiAutomation)保留其他无障碍服务，不使用其默认的抑制行为。权限设置仅作用于身份已核验、数据目录独立的可丢弃模拟器。UI 模式独立分配 4096 MiB/4 核，基础模式仍为 2560 MiB/2 核，并收集有界系统日志及 ANR 诊断。

正常写入用例先确认服务快照与刷新后的实时节点在文字、描述、类型及边界上一致、连续稳定 300 ms，前置检查限 4 秒；目标变化用例仍要求及时撤销，生产节点校验和 15 秒逐次确认超时保持严格。

产物汇总可另加 `--phone-ui-report dist/android-runtime/phone-ui-tests/phone-ui.txt`。`androidPhoneUi` 单独记录该报告及对应 APK 的绑定状态，不能提升 ARM64 或真实用户操作的验收状态。

2026-11-29 已针对更新后的运行器取得基础 8/8 和确认面板 7/7：当前报告分别在 `dist/android-runtime/device-tests/revocation-fix/instrumentation.txt` 与 `dist/android-runtime/phone-ui-tests/stable-snapshot/phone-ui.txt`，汇总为 `dist/android-runtime/verification.json`。使用这些已有报告复核时，应将两个报告参数指向这两个具体路径。它们只证明相应 x86_64 组件及专用应用中的自动化行为。

当前构建结果与未完成事项见 [验证记录](ANDROID-RUNTIME-VALIDATION-2026-11-28.md)。

ARM64 真机验收须记录：安装/更新失败回退、首次初始化、启动和停止、重启后会话与文件保留；关闭电脑后让 pi 新建并修改手机工作区文件；打开手机控制并确认一次操作；拒绝、超时、切换窗口和停止均不得产生迟到操作；最后切回电脑连接回归远程模式。未完成前保持实验性状态。
