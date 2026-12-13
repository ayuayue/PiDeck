# PiDeck Mobile（Echo）

PiDeck 桌面端的手机客户端。Go + [NSGo](https://github.com/nsgo-dev/nsgo) 一套源码编译 Android / iOS，
复用 PiDeck 现有的 HTTP 接口；数据只走用户自己的地址（推荐 Tailscale Serve 的 HTTPS 内网入口）。

## 目录

```
mobile/
  main.go            入口：nsgo.Run(Root)
  app.go             mobileApp 状态机：安全存储、配对、健康检查、会话操作
  ui.go              根视图、三标签、导航栈
  screens.go         连接页、工作台、项目页、会话列表、设置页
  chat.go            会话页：消息流、思考/工具折叠、审批、输入区、底部操作面板
  internal/app/      纯数据契约（Session/Message/Tool/Approval/Model…）
  internal/model/    邀请解析、筛选、折叠、相对时间等纯函数
  internal/transport HTTP 客户端（配对、快照、消息、发送、中止、审批、模型、Agent、会话管理）
  nsgo.yaml          NSGo 构建配置（包名 com.pideck.mobile，权限 CAMERA/INTERNET）
  assets/Icon.png    应用图标
```

## 工具链

| 组件 | 版本 / 说明 |
|---|---|
| Go | 1.27.5（`go.mod` 为 `go 1.27.5`） |
| NSGo | `go install github.com/nsgo-dev/nsgo/cmd/nsgo@v0.6.0`，本次实测 v0.6.0 |
| Android NDK | 27.2.12479018；Windows 上 Android 构建只需要 NDK，不需要单独安装 JDK / Android SDK |
| adb / 设备 | 真机或模拟器；模拟器用 `android_x64` 目标构建 |

```bash
cd mobile
go test ./...
nsgo build -target android_arm64   # 真机 APK
nsgo build -target android_x64     # x86_64 模拟器
```

产物在 `dist/releases/pideck-0.1.0-android-*.apk`（`dist/` 已在 `.gitignore` 中，作为交付输出）。
本地未配置发布签名时 NSGo 用 debug key 签名，可直接安装；上架需在 `nsgo.yaml` 增加
`sign.keystore` / `sign.key_alias`，并从 `NSGO_KEYSTORE_PASSWORD`、`NSGO_KEY_PASSWORD` 注入口令。
当前环境没有真机签名条件，发布签名与 iOS 真机构建均未验证。

## 配对契约

连接页支持两条路径，最终都调用同一个配对函数：

1. 扫二维码或粘贴单串邀请：
   `pideck://pair?url=<percent 编码的 https 入口>&code=<8 位数字>`
2. 手输入口地址 + 8 位短码（地址可带或不带 scheme，默认 https）。

```
POST {baseURL}/api/pair
{"code":"12345678","deviceName":"Pixel 9"}

200 {"deviceId":"...","token":"...","hostName":"工作室 Mac mini"}
401/403/404  → 短码无效或过期
```

凭据（BaseURL / DeviceID / Token / HostName）写入系统安全存储（Android Keystore / iOS Keychain），
重启免配对；设置页可撤销设备（`POST /api/devices/{id}/revoke`）或解绑本地凭据。
除 `localhost`/`127.0.0.1` 外只接受 `https://`，避免明文传输令牌。

其余接口按 PiDeck Web API：`GET /api/state`、`GET /api/sessions/:id/messages`、`POST /api/chat`、
`POST /api/sessions/:id/runtime/{activate,abort,restart,compact,model,thinking,permission,models}`、
`POST /api/ui-response`、`GET /api/agents`、`POST /api/sessions`、`POST /api/sessions/:id/runtime/clone`
等；鉴权头为 `Authorization: Bearer <Token>`。

> 截至本次开发，`pi-desktop-dev` 的 dev 分支上尚未合并 `/api/pair` 服务端路由（桌面 Web 服务目前是
> 单令牌鉴权），Delta 分支也还没有 `mobile/internal/client`。手机端已按上述契约实现并接入
> `transport.Pair / transport.New`，桌面配对路由落地后即可端到端联调；联调前用 mock 验证了 UI 流程。

## 已实现

- 连接页：扫码（NSGo `base.ScanQR`）、邀请链接解析、地址+短码、Tailscale 使用提示、连接中反馈、错误提示。
- 工作台：运行中任务卡片（接手 / 中止）、待审批标记、项目与会话搜索、按项目分组、下拉刷新、断线横幅。
- 会话：消息流（用户气泡、助手回合、思考折叠、工具调用折叠与输出、代码块、图片）、审批卡片、
  发送/中止、长按或底部面板切换模型、思考级别、权限、Agent，更多菜单支持改名、复制、重启、压缩、删除。
- 会话列表：全部会话搜索、运行状态、一键进入。
- 设置：宿主信息、在线状态、撤销设备、解绑、Tailscale/安全说明、版本。
- 断线/前后台：健康检查轮询 + 前台恢复主动探测，横幅与状态徽标提示重连。
- 深浅色跟随系统、窄屏自适应、输入法类型（URL/数字）与安全区处理。

## 未验证 / 待接入

- 桌面端 `/api/pair`、设备撤销与 SSE/轮询事件流尚未在该分支提供，配对链路只对 mock 验证过。
- iOS 需要 macOS + Xcode 构建，本机未验证；共用代码已按 NSGo 跨平台 API 编写。
- 发布签名、真机安装包、Tailscale 真实网络下的扫码配对未验证。
- Agent 预设的创建/编辑/删除依赖桌面接口语义，当前只覆盖会话级 Agent 切换与会话创建。
