# PiDeck 公共手机中继（独立服务）

已部署入口：`https://pideck-relay.caoayu.eu.org`

Worker：`pideck-mobile-relay`。现有旧 Worker `pideck-relay` / `relay.caoayu.top` 保留不动。

## 当前范围

这是 Workers + SQLite Durable Objects 的 API-only 公共同域中继及 Node 参考桌面连接器。正式 PiDeck 桌面/手机尚未接入；现有 1.0.15 APK 不能直接使用 `/h/<hostId>`。合成双租户测试通过不等于真实手机配对或模型推理通过。

## 本地命令

要求 Node 22+：

```sh
npm ci
npm test
npm run dev
```

Windows PowerShell 公网合成验收（不调用真实会话/模型，不保存测试凭据）：

```powershell
$env:RELAY_ORIGIN = "https://pideck-relay.caoayu.eu.org"
node scripts/smoke.mjs
```

本地测试是真实 `wrangler dev --local` / workerd，不是单纯 Node mock。已完成的回归为 18 tests / 18 pass / 0 fail / exit 0；公网合成检查为 11 项通过。逐次运行证据不入库。

## 协议

- `GET /health`：仅版本及协议号。
- `GET /v1/hosts/<64位hex hostId>/connect`：桌面 WebSocket。Authorization bearer 是独立32字节随机host secret（43字符base64url），hostId 为secret字符串SHA-256；在进入DO前验证，DO不持久化secret。
- `/h/<hostId>/api/...`：手机 HTTP API。Worker剥离租户前缀，参考连接器仅转发到明确配置的 `http://127.0.0.1:<port>/api/...`。帧不能指定upstream地址。
- 手机设备凭据仍须由桌面MobileHost校验。hostId是路由标识不是授权；配对exchange无bearer，其余需要设备bearer。当前参考smoke使用独立合成下游，不是真实配对。
- 仅有限响应及poll传输，不支持无限SSE、HTML/JS托管、Cookie授权或跨目标重定向。精确允许 `http://localhost` 与 `capacitor://localhost` 两个WebView Origin。
- 单请求/响应最大8MiB，8并发槽，48MiB每DO聚合预留预算；body读取前占槽并支持超时/取消；断线失败，不重放POST。
- Cloudflare自动传输头被忽略剥离，不用作路由；host/upstream/target伪造头仍拒绝。

参考连接器CLI使用 `--relay-origin`、`--credentials <本机私有文件>`、`--local-port <端口>`。不要在命令行传host secret。凭据初始化命令是 `node scripts/init-host.mjs --out <仓库外的私有文件路径>`；该文件含host secret，不能提交或分享。参考连接器必须指向隔离的手机API监听器，不要误接桌面管理端口。

## 部署与回滚

使用本机 Wrangler OAuth，不能提交任何token：

```sh
npx wrangler deploy --config wrangler.jsonc
```

配置有意不放域名routes。绑定新域前用 `node scripts/cloudflare-ops.mjs preflight` 检查，再用 `node scripts/cloudflare-ops.mjs bind` 显式禁止覆盖旧origin/DNS。部署保护脚本位于 `scripts/cloudflare-ops.mjs`。不要用非交互域名deploy自动覆盖资源。回滚只能针对新Worker，例如 `npx wrangler rollback <新服务的历史versionId> --name pideck-mobile-relay`；不得回滚/删除旧Worker。首次部署基线版本有已知握手问题，不应作为推荐回退版本。

## 生产开放前限制

- 当前无账户级全局防滥用/配额。isolate和每host限流不等于全球限流，随机host API仍会消耗DO激活/计算。广泛默认开放前必须增加受控接入/全局限额及费用告警。
- HTTPS在Cloudflare终止，中继能接触API内容；不是端到端加密。不记录聊天体、设备token、邀请码或host secret。
- 服务部署本身会产生实际Cloudflare资源消耗；本轮没有切换或开通付费套餐。
- 还需要桌面生产adapter、手机完整(origin,hostId)凭据绑定与原生pin支持、双端真实配对/撤销/恢复验收，不能只把公共域名填进原Named Tunnel设置。
