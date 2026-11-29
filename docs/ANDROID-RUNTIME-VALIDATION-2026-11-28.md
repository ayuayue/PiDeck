# Android 本机运行器验证记录（2026-11-28，续验至 2026-11-29）

本记录区分源码/构建检查与设备验收。当前为实验性侧载方案，未公开发布；清单中的 Release URL 只是计划地址。

## 已验证

- 主应用 Android arm64 单目标构建成功：`dist/android-runtime/main-app/releases/pideck-2.0.0-android-arm64.apk`，包名 `dev.nsgo.pideckv2`，目标 SDK 36。
- 运行器完成 aapt2、javac、D8、zipalign、签名与 apksigner 校验，目标/min SDK 28。使用固定于本次输出目录的调试密钥，不适合作为正式发布签名。
- Go 宿主、客户端入口及架构针对性测试：19 项通过。
- Node 手机扩展测试：6 项通过。
- 初轮 Python 归档/构建测试、设备运行脚本及产物汇总回归：67 项通过，包含实际 Java 源码及 instrumentation 编译，并在 JVM 上执行请求取消归属契约，验证旧请求不能中断被复用的 worker。
- 11 月 29 日续验：运行脚本及报告绑定相关 17 项回归通过；更新后的生产/测试 Java 源码编译和 JVM 取消归属契约通过，新增真实确认面板七项及新版 APK 基础八项均通过。
- 真实 pi 1.6.1 CLI 的无模型启动检查通过：保留指定会话 ID 与路径，成功注册 `phone` 扩展；隔离用户配置和凭据，没有发送模型请求。结果在 `dist/android-runtime/pi-smoke.json`。
- 真实 Ubuntu/Node/Termux 环境包已完成首次官方输入获取及后续离线重组。离线重组重新校验实际使用的输入归档和对应源码。
- 已核对 219 条产物校验和，并直接检查 ZIP 内宿主/扩展与当前输入相同，APK 资产清单与 ZIP 哈希及大小一致。打包校验和只覆盖明确的公开产物，不收录私钥或残留 APK；APK 构建后更新其条目。

## 本地产物

目录：`dist/android-runtime/artifacts/`。

| 内容 | 文件 |
| --- | --- |
| 配套运行器 | `PiDeck-Runtime-android-arm64.apk` |
| Linux arm64 环境 | `PiDeck-Runtime-linux-arm64.zip` |
| APK 固定环境清单 | `runtime.json` |
| 来源、输入版本与哈希 | `runtime-build-info.json`、`runtime-sources.json` |
| 精确对应源码与构建配方 | `sources/` |
| 通知和校验和 | `LICENSES.md`、`SHA256SUMS`、APK 的 `.sha256` |

环境 ZIP 为 98,977,015 字节，SHA-256：

```text
72d099c61de35cceda5fd1d9751094728582d80aaef86680fcccec8fd63e11f2
```

本次核对的运行器 APK 为 102,947 字节，SHA-256：

```text
1cd6be4416d944b162c0c51f325510af9570b007ffa41ff12853ba39c1129808
```

主应用 APK 为 13,315,870 字节，SHA-256 为 `4e089d9fbc8ae518c1b26fd5ce5c19bb9e1e51a65fddd5277c0db67fb1984b1d`。完整一致性汇总见 `dist/android-runtime/verification.json`。11 月 29 日刷新后，219 条校验仍全部一致，`androidInstrumentation` 与 `androidPhoneUi` 均为 `passed`；ARM64、关闭电脑文件任务和真实用户确认手机操作仍明确记录为 `not_run`。

后续重建以输出目录内 `.apk.sha256` 和 `SHA256SUMS` 为准。调试 keystore 只保留在本机，不在工作流上传列表中。

## 设备检查状态

更新后的运行器已在专用 Android 36 x86_64 模拟器重新取得八项原生检查的完整成功报告，受控运行退出码为 0。原始报告同时包含：

```text
INSTRUMENTATION_RESULT: stream=PIDECK_RUNTIME_TESTS_PASSED=8
INSTRUMENTATION_CODE: -1
```

通过项为目标 SDK、私有目录执行及停止、后代进程和取消回收、安全解包与 usr-merge、路径穿越拒绝、桥认证及禁用状态、请求取消归属，以及无静默启动的权限门。这里的私有目录执行使用 x86_64 设备自身的 toybox，不是 ARM64 PRoot/Node 的运行证明；权限门和请求归属检查也不代表已操作真实前台应用。

历史失败与后续隔离修改分开记录：

- 原 `5580/5581` 端口实际绑定失败，Windows 返回 `WinError 10013`；系统排除范围包含 `5558–5657`。证据为 `dist/android-runtime/device-diagnostic/port-check.json`。脚本已在启动前预检端口，后续使用 `5660/5661`。
- 独立启动观察记录模拟器在 26.8 秒完成启动，但 ADB 状态为 `unauthorized`；启动后的 TCP 连接也返回认证失败。证据为 `dist/android-runtime/device-diagnostic/diagnostic.json`。该结果不是 APK 测试失败，因为尚未安装到测试阶段。
- 独立 ADB 首次启动因 Windows 不支持指定数字监听主机名而退出。改用 `-L tcp:端口` 且不启用 `-a` 后，真实 SDK 的独立服务启动、查询和临时密钥清理检查已通过。
- 隔离服务和临时密钥本身没有解决旧设备数据中的认证状态；相关设备尝试仍以 120 秒不可达退出。脚本现为每轮分配临时数据目录，并显式传入临时 `-data`、`-cache` 文件。只传 `-datadir` 的尝试仍观察到源 AVD 的 userdata 路径，不能视为隔离已生效。显式指定临时 `-data`、`-cache` 后，八项检查均实际执行并输出 PASS。
- 首次执行完八项后，`am instrument` 的默认格式省略了结束状态码，严格检查仍报失败。回归先复现该格式差异，再改用 `-r` 原始输出；随后重跑取得了上述两个完整成功标记，没有放宽成功条件。

测试脚本要求托管的 `--avd`、`--avd-home`，并核验 `ro.boot.qemu=1` 及 AVD 名称后才允许安装。已有模拟器不会被替换，全局 ADB 不会重启；身份不匹配时不得向该设备发送关闭命令。回归还检查独立服务范围、临时密钥清理及每轮临时磁盘路径隔离。

`dist/android-runtime/verification.json` 是产物一致性汇总。设备报告带邻接 `instrumentation.json`，绑定运行器 APK、测试 APK 和报告哈希，已与本次运行器及测试包核对一致。汇总仍保留严格判定：没有报告记为 `not_run`，缺少绑定或内容不匹配记为 `unbound`、`stale`，不会将旧报告提升为当前设备验收。

新版 APK 的八项报告及日志位于 `dist/android-runtime/device-tests/revocation-fix/`，七项 UI 报告位于 `dist/android-runtime/phone-ui-tests/stable-snapshot/`。两份邻接 JSON 均绑定当前运行器、各自测试 APK 和报告字节哈希；汇总已读回并核对两个成功状态。原八项及中间失败报告保留在原目录，修正前 APK 另存为 `dist/android-runtime/device-tests/pre-revocation-runtime.apk`，不进入公开校验和列表。

## 已知的无关检查失败

先前运行中，`TestVisibleStringsTranslated` 通过；`TestTranslationCallsCovered` 因 `internal/workbench/ui_translation.go:118` 的“选中文字或整条回复，翻译成目标语言”缺少多种语言翻译而失败。本轮未重跑该检查，未将该历史失败归为当前通过，也未修改该桌面文案或借此扩大范围。

## 追加确认面板集成验证（2026-11-29：7/7 通过）

新增独立 `--phone-ui` 套件，以真实 UiAutomation、无障碍服务和 HTTP 桥测试批准点击/输入、拒绝与 15 秒超时、窗口与节点变化撤销、HTTP 断开及禁用/停止。测试使用专用应用和注入的宿主就绪状态，不启动 PRoot、Node 或模型；不能计为真实用户的手机操作验收。

首轮报告在 `dist/android-runtime/phone-ui-tests/phone-ui.txt`，确认面板截图为同目录 `phone-ui-approval.png`。首项并发检查错过待确认状态，随后因 fixture 按钮全大写而恢复定位失败，余下六项未能进入实际检查；不能把它们记为独立的生产功能失败。已关闭 fixture 的文字自动大写、限定目标窗口并改用原生文本检索，维持原有断言和超时；修正后的运行在独立 `locator-fix/` 目录记录。

第二轮 `locator-fix/phone-ui-failure.png` 显示系统级 “System UI isn't responding” 对话框，业务检查尚未进入。未将该环境失败归为七项独立的生产逻辑失败。UI 模式现独立使用 4096 MiB/4 核，基础模式仍为 2560 MiB/2 核，并保存有界 logcat、lastanr 及截图；即使 instrumentation 命令超时也保留失败记录，不补写成功标记。`resource-diagnostics/` 这次尝试在 `5661` 端口预检即以 `WinError 10013` 退出，未启动模拟器、未运行新增资源配置或业务检查。后续重新实际绑定核验可用端口后，改用 `5664/5665`；该轮报告及诊断独立保存在 `port5664/`，不复用旧的失败报告。

`port5664/` 首次实际跑通业务断言并取得 4/7：批准输入、拒绝/超时、HTTP 断开、禁用/停止通过。它同时复现窗口或目标节点变化后确认面板未及时撤销的两个生产缺陷。修正后，快照失效会同步取消待确认动作；窗口与内容事件会复核待确认目标，目标变化或不可用时立即撤销，批准/拒绝/失败均清除目标引用。`revocation-fix/` 随后确认这两个撤销场景通过。

首个点击的诊断进一步记录到初始服务快照边界 `[16,713,1064,845]` 与实时节点 `[16,659,1064,791]` 不一致。测试现在在写入前要求服务快照和刷新后的实时节点一致、连续稳定 300 ms，前置检查仍限 4 秒；随后两者均为 `[16,658,1064,790]`，批准点击成功。生产 `node_changed` 校验保持严格，未改成允许旧节点。停止服务关闭连接产生的未完整 HTTP 头在测试解码器中按 EOF 分类，停止断言仍禁止成功执行和迟到点击。

最终 `stable-snapshot/phone-ui.txt` 的七项全部 PASS，命令退出码为 0，并同时具有：

```text
INSTRUMENTATION_RESULT: stream=PIDECK_PHONE_UI_TESTS_PASSED=7
INSTRUMENTATION_CODE: -1
```

测试同时检查确认前状态未改变、确认期间 screen/并发写返回 409、拒绝后旧节点不可重用，以及撤销后计数不变。原 15 秒确认超时和 4 秒撤销上限未放宽。当前运行器已重新构建、v3 签名及验签；基础八项也已针对这个新 APK 重跑通过。环境 ZIP、主应用 APK 和原始失败证据均保留。

## 尚未完成的验收

- ARM64 Android 上完整的 PRoot、Node、pi 首次初始化和模型回合。
- 关闭电脑后，由手机独立完成真实工作区文件任务。
- ARM64 真机上由真实用户在实际业务应用中确认一次手机操作，并验收系统授权、拒绝和撤销。专用 x86_64 fixture 的七项自动化通过不代替该验收。
- 主应用实际连接确认、切回电脑的远程模式、同签名覆盖升级和数据保留。
- 公开下载地址、固定发布签名及对应源码的长期分发。

工作区存在其他并行改动，本轮不将其纳入提交，也不把构建成功视为整个功能已完成验收。安装与构建步骤见 [Android 本机运行环境](ANDROID-RUNTIME.md)。
