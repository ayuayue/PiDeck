# 自有域名中继（固定地址）

PiDeck Mobile 默认用 Cloudflare Quick Tunnel 生成临时地址，进程重启或隧道断开后地址失效，所有凭据作废。**自有域名中继**（设置 → 连接手机 → 连接方式 → 自有域名）让用户用自己的域名和 Cloudflare 命名隧道（Named Tunnel）暴露手机 API，地址固定，配对设备在 PiDeck 重启后仍然有效。

中继只负责把公网 HTTPS 请求转到本机固定端口；会话、配对、令牌校验仍由 PiDeck 的本地服务处理。

## 组成

| 部分 | 说明 |
|---|---|
| 公开地址 | 用户域名下的一个 HTTPS 主机名，例如 `phone.example.com`。只接受 HTTPS 裸域名（可带 443），不接受路径、查询串、端口或占位域名。 |
| 本机端口 | PiDeck 监听的中继端口，1024–65535，默认 `18444`。Cloudflare Public Hostname 必须指向 `http://127.0.0.1:<端口>`。 |
| 隧道令牌 | Cloudflare Zero Trust 命名隧道的 token，只在托管模式下使用，只保存在主进程和本机 `0600` 配置文件里。 |
| 配对绑定 | 已配对设备绑定公开地址；修改公开地址会让旧设备全部失效，需要重新扫码。 |

修改公开地址或端口后，需要同步更新 Cloudflare 侧的 Public Hostname，然后重新打开开关。

## 两种运行方式

### 1. 托管隧道（PiDeck 启动 cloudflared）

1. 在 Cloudflare Zero Trust 创建命名隧道，添加 Public Hostname，指向 `http://127.0.0.1:<端口>`。
2. 在设置里填写公开地址、本机端口和隧道 token，保存。
3. 打开「连接手机」开关。PiDeck 用安装的 `cloudflared` 启动：
   `cloudflared tunnel --no-autoupdate run --protocol http2 --edge-ip-version 4`
   token 只通过环境变量 `TUNNEL_TOKEN` 传给子进程，不写入命令行参数、日志或 renderer。
4. 等 `cloudflared` 输出 `Registered tunnel connection` 后，接口才进入 ready 并生成邀请二维码。

token 保存在 Electron `userData` 目录下的 `mobile-relay.json`，权限 `0600`。状态接口只返回 `hasToken`，从不回传 token。保存时令牌留空表示沿用已保存的 token；勾选外部模式会删除已保存的 token。

### 2. 外部隧道（用户自己运行 cloudflared / 反向代理）

适合已有机队、系统服务或容器里已经在跑 `cloudflared` 的用户：

1. 用户自己启动 `cloudflared`（或其他反向代理），把 Public Hostname 指向 `http://127.0.0.1:<端口>`。
2. 设置里填写公开地址和相同的本机端口，勾选「cloudflared 已由 PiDeck 之外的进程运行」，保存。
3. 打开开关。PiDeck **不检测也不启动** `cloudflared`，只监听固定端口；配置里不保存 token。

外部模式的配置只有 `origin` 和 `port`。切回托管模式时，取消勾选并重新填写 token。外部隧道是否在线、TLS 与转发是否正确由用户自己的进程负责；PiDeck 无法从本机判断公网链路是否可达，失败通常表现为手机连不上而桌面显示 ready。

## 私有部署默认值

部署方可以用环境变量预置公开地址和端口，首次在界面保存后以本机保存的配置为准：

| 环境变量 | 是否可作公共默认 | 说明 |
|---|---|---|
| `PIDECK_MOBILE_RELAY_ORIGIN` | 可以 | 用户自有域名，例如 `phone.example.com`。 |
| `PIDECK_MOBILE_RELAY_PORT` | 可以 | 本机回环端口；只给 origin 时默认 `18444`。 |
| `PIDECK_MOBILE_RELAY_TOKEN` | **禁止** | 只允许私有配置（本机环境或私有部署注入）。 |

只设置 origin（不设置 token）时，预置配置按**外部隧道**处理。token 必须是私有的：不得写进仓库、打包资源、示例配置、安装器、文档或任何会随发行版分发的默认值。需要托管隧道时优先让用户在界面里粘贴 token，由本地 `0600` 文件保存；环境变量只用于用户自己的私有部署。

## 安全边界

- Cloudflare 终止 TLS，这是**传输加密，不是端到端加密**；Cloudflare 能看到明文 HTTP 内容。
- token 只用于 `cloudflared` 连接 Cloudflare，与手机配对令牌无关。泄露 token 应立刻在 Zero Trust 轮换。
- 手机访问仍需配对：邀请码一次性、短时有效；已配对设备令牌只保存在手机安全存储和 PiDeck 设备记录里。
- Quick Tunnel 和自有域名中继都使用设备认证的 JSON 长轮询（`transport=poll`），避免边缘节点缓存 SSE；私有直连继续用 SSE。设备令牌不放进 URL。
- 公开地址变化会立即解除旧地址上的设备授权，防止域名被换绑后旧设备继续访问。

## 排障

| 状态 | 含义与处理 |
|---|---|
| `relayUnconfigured` | 尚未保存配置。先保存公开地址与端口。 |
| `relayInvalid` | 地址、端口或 token 格式无效。地址必须是 HTTPS 裸域名，端口 1024–65535，token 完整。 |
| `relayTokenRequired` | 未勾选外部隧道，也没有可用的已保存 token。粘贴 token 或勾选外部模式。 |
| `relayMissing` | 托管模式下找不到 `cloudflared`。安装后重试，或改用外部模式。 |
| `relayAuth` | Cloudflare 拒绝 token。在 Zero Trust 重新复制 token 并保存。 |
| `relayFailed` | 隧道未能在 30 秒内注册。检查网络、Public Hostname 与端口。 |
| `relayPortBusy` | 本机端口被占用。换端口并同步修改 Public Hostname。外部模式下同样会报这个错。 |
| 手机能配对但请求失败 | 检查外部 `cloudflared` 的 ingress 是否指向正确的回环端口；确认代理没有改写 `Host` 和 `X-Forwarded-Proto`。 |

配置通过界面保存后立即写入；如果中继正在使用，保存新配置会先关闭当前中继，重新打开开关后生效。如果直接编辑了 `mobile-relay.json`，重启 PiDeck。删除该文件会回到未配置状态；若部署方设置了环境变量预置，则回到预置默认值。已配对设备仍保留在设备文件里。

## 测试

针对性回归（不要用全量测试代替）：

```bash
node --test tests/mobileRelay.test.mjs
```

覆盖配置校验、默认值、私有落盘、托管隧道全链路（模拟 Cloudflare 边缘、配对、长轮询、换域名重配）、外部隧道只监听本机端口、端口占用、缺少 `cloudflared` 与 token 被拒。
