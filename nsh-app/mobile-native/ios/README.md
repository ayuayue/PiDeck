# PiDeck for iOS

SwiftUI + VisionKit + LocalAuthentication + WKWebView，最低 iOS 16。只打开电脑端 Rust 服务根页（内嵌 `../../mobile-web/`），不打包第二份网页，不需要 JS 桥、第三方 SDK 或单独的移动服务。

## 在 Mac 上运行

准备 Xcode 16 或更新版本、iOS 模拟器及 XcodeGen 2.x。在本目录执行：

```sh
xcodegen generate
open PiDeckMobile.xcodeproj
```

选择 `PiDeckMobile` scheme 和 iPhone 模拟器运行。真机需在 Signing & Capabilities 选择自己的 Team 和唯一 Bundle ID；持久配置请改 `project.yml` 后重新生成。工程与生成的 Info.plist 不入库。

```sh
xcrun simctl list devices available
# 用上一步的模拟器 UDID 替换占位符
xcodebuild -project PiDeckMobile.xcodeproj -scheme PiDeckMobile \
  -destination 'platform=iOS Simulator,id=<UDID>' test
```

`Tests/ConnectionTests.swift` 使用虚构地址和临时偏好域，测试输入语法、端口、私网范围、同源导航、一次性片段、最近列表、局域网内存隔离与 iOS 17+ HTTPS 持久会话，不发网络请求。

## 使用与验收

- 在电脑「设置 → 远程连接」启用服务。用支持 VisionKit 的真机扫码；模拟器、不支持的设备或拒绝相机时手输完整地址，再在网页输入 8 位码。仅接收 `https://<node>.<tailnet>.ts.net:18443` 或 `http://<RFC1918-IPv4>:<1–65535>`，可附加 `/#pair=` 和 8 位 ASCII 数字，也可粘贴末尾带 `/` 的根地址。跨网需设备已有可用的 tailnet 网络，应用不代为登录。
- 在可信测试局域网核对明文警告：扫码、手输、最近列表每次进入都需先确认；取消不访问、不新增记录。配对时核对两端 6 位数。测试只读与允许两种权限。使用支持图片的模型点网页添加图片，验证 WebKit 系统选图、取消、多选和大小限制。
- 顶部电脑按钮返回最近列表，点另一台切换，左滑移除。最近记录最多 10 个，只记 origin。上次页面打开结果仅在当前窗口内存中保留，不代表已授权或仍在线，不会自动探测其他电脑。iOS 17+ 在 HTTPS 下为每台电脑分配独立的 WebKit 持久数据区，授权有效期内可跨启动重连。局域网和 iOS 16 只用独立的内存会话，退出进程需重新配对。移除或超出最近列表上限后不复用该数据区；移除不撤销电脑端授权。配对片段只用于首次加载，由网页读取并清除。失败重试不复用片段。
- 用网页收藏尝试跳往其他电脑，应留在当前页；新窗、子框架、重定向和非根文档均不放行。证书由系统验证。API 与图片等子资源遵循 Rust 下发的 CSP，导航策略不是网络防火墙。
- 开关设备锁，检查冷启动、切后台、系统任务预览、取消解锁、重试及选图中切后台。锁关闭时预览仍应遮挡。检查浅/深色、长域名、大字体、软键盘、安全区和旋转；在可用设备或预览中覆盖 320×640、390×844、760/761 宽，截图只用虚构数据。
