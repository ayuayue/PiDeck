# PiDeck Remote · Android

独立的 Android 11+ 客户端。原生首页管理扫码、地址、最近电脑和设备锁；聊天、会话、文件和 Git 来自电脑上运行的 Rust 服务，不需要在手机打包前端、运行 Agent 或配置 API 密钥。请保持 Android System WebView 更新。

## 连接

1. 打开电脑端「设置 → 远程连接」。跨网络时两端先连接同一个 Tailscale 网络，手机应用不会代为登录。没有 Tailscale 时可在可信 Wi-Fi 下手动选择局域网。
2. 只扫你电脑上的配对二维码。扫码离线解码，不需要 Google 服务。也可粘贴电脑显示的完整地址，在网页输入 8 位码。只接受 `https://<电脑>.<网络>.ts.net:18443` 和显式带端口的私网 IPv4 HTTP 地址。局域网每次进入都需确认，HTTP 会明文传输凭据和对话。
3. 对照两端 6 位数字，在电脑选择「仅查看」或「允许」。如果码过期，请在电脑刷新配对码重新扫码。
4. 顶部「切换电脑」返回首页，最近列表最多保存 10 个地址，不保存配对码。列表中的上次打开结果只在当前界面实例保留，不代表已授权或仍在线，不会自动探测其他电脑。刷新或离开前先发送或复制草稿；已发任务不会停止。登录由系统 WebView 管理，切换同一局域网 IP 的不同端口时需重新配对。移除会清除该主机的本地登录，其他端口也受影响。若手机丢失，务必在电脑撤销设备。
5. 启用「返回应用时验证身份」需先设系统锁屏。扫码或选图返回也可能要求验证。请在支持图片的 pi 会话里通过系统文件选择器添加 JPEG、PNG 或 WebP；不需要全盘文件权限。

## 构建和测试

需要 JDK 17+（本地验证用 JDK 21）、Android SDK 36、`ANDROID_HOME`。从此目录运行，复用仓库内的 Gradle Wrapper，不构建旧客户端。首次运行需可用的 Google Maven、Maven Central 及 Robolectric SDK 缓存或下载权限。

```sh
../../../mobile-capacitor/android/gradlew -p . --project-cache-dir ../../.nsh/android-cache :assembleDebug :testDebugUnitTest
```

Windows PowerShell 使用 `..\..\..\mobile-capacitor\android\gradlew.bat`，其余参数相同。调试 APK 在 `../../.nsh/android-build/outputs/apk/debug/PiDeckRemote-debug.apk`，仅用于测试。Robolectric 截图在 `../../.nsh/android-preview/`。单测覆盖地址、同源边界、扫码结果、重连、锁屏和局域网确认，不代替设备验收。

设备验收：在已授权的设备上安装 APK，使用隔离项目检查扫码与拒绝相机后手输、配对审批、只读、发消息与停止、系统选图和取消、切换电脑、离开后解锁、断网恢复与撤销。模拟器必须能访问电脑选定的私网 IPv4，不能把二维码地址换成回环或 NAT 别名；否则服务的同源校验会拒绝请求。
