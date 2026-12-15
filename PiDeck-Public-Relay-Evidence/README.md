# PiDeck 公共手机中继部署记录

目标域名：`pideck-relay.caoayu.eu.org`
新 Worker 名称：`pideck-mobile-relay`

## 最终结果

- 已上线入口：`https://pideck-relay.caoayu.eu.org`；`/health` 为 HTTPS 200，返回 `{"version":"0.1.0","protocol":1}`。
- 最终公网合成验证：11 项通过，exit 0，17.940s。结构化结果：[online-result.json](./online-result.json)。
- 最终本机真实运行时回归：18 项通过，exit 0，0 skipped；日志：[relay-test-output.txt](./relay-test-output.txt)。
- 旧服务版本和域名绑定与部署前基线一致。没有开通或切换付费套餐。
- **桌面与手机生产接入未完成，1.0.15 APK 不兼容此公共协议；尚不可宣布所有用户默认可用。**

## 过程记录（早期结果不代表当前状态）

- 已确认本机 Wrangler OAuth 授权有效。未在聊天、仓库或报告中保存任何授权令牌。
- 已确认 `caoayu.eu.org` zone 为 active，属于当前授权账户。
- 已有 Worker `pideck-relay` 绑定旧域 `relay.caoayu.top`，必须保留，不覆盖。
- 目标新域未出现在现有 Worker custom domains 中；目标 zone 当前 Worker routes 为空。
- DNS records 读取返回 403；未换身份重试或扩大权限。新域 DNS 可解析，探测 `/health` 返回 Cloudflare 526；这不能证明精确 DNS 记录不存在（可能为泛域记录）。
- 新服务候选修复已完成：CORS 允许头/方法按普通/配对区分、DO SQL 推迟到鉴权 connect、请求槽与聚合内存预算在读取 body 前预留并支持取消/超时。
- 主控已部署版本 `ca660e91-45ff-4332-b090-b779cc593a18` 并完成新域安全绑定，`/health` 返回 200。
- 线上合成 smoke 暴露桌面握手 400 `relayHeaderForbidden`：Cloudflare 自动注入的 `x-forwarded-proto` / `x-forwarded-for` / `x-real-ip` 被旧版一律拒绝，导致所有真实边缘请求不可用。
- 已在 `public-mobile-relay/` 修复请求头边界、测试拒绝 upgrade 清理与 smoke 兼容性；主控已部署修复版 `fc362ca6-bafa-43ed-b344-f3bbf7464c5d` 并安全绑定目标域，公网合成 smoke 11 项检查全部通过（exit 0，20.251s）。
- 本地最终真实 `wrangler dev --local`（workerd 4.173.1）全量测试实际 **exit 0 / 18 passed / 0 failed**，无异步残留错误与 `MaxListenersExceededWarning`；此前仅看 18 个子测试 pass 的旧输出不代表最后复跑通过（文件级曾 exit 1），详见 `REPORT.md` 与已更新的 `relay-test-output.txt`。

## 请求头边界（修复后）

- 边缘/客户端传入的传输元数据（`x-forwarded-proto`、`x-forwarded-for`、`x-real-ip`、`cf-connecting-ip`、`cf-ray`、`cf-visitor`、`cdn-loop` 等）**不拒绝但一律忽略**：不用于路由、Origin/CORS 或信任判断，也不会转发给 Durable Object 或桌面本地 API；下游请求头均由显式白名单重建。
- 仍严格拒绝可伪造 host/upstream/target、代理凭据、方法覆盖或中继内部标记的头：`x-forwarded-host`、`forwarded`、`x-original-host`、`x-original-url`、`x-rewrite-url`、`x-host`、`x-upstream`、`x-target-host`、`x-http-method-override`、`x-method-override`、`proxy-authorization`、`proxy-authenticate`、`x-pideck-*`（返回 400 `relayHeaderForbidden`）；`cookie` 返回 403 `relayCookieForbidden`。
- 不依赖可被客户端伪造的 header 或仅真实边缘存在的 `request.cf` 判定信任；路由只来自精确的 `/h/<hostId>/api/...` 与 `/v1/hosts/<hostId>/connect` 路径，桌面连接只拨号 `http://127.0.0.1:<显式端口>`。
- 上线初期仍需限制自助接入，isolate limiter 不是全球限流。

## 发布保护

Wrangler 4.173.1 的自定义域名部署在非交互环境可能自动开启 `override_existing_origin` 与 `override_existing_dns_record`。本次不要用带域名 routes 的无交互 deploy 自动覆盖：先部署独立新 Worker，再做 domain changeset 冲突预检，实际绑定必须显式禁止覆盖旧 origin/DNS；发现冲突则停止并报告。

不得自动开通付费套餐、修改旧 Worker、修改旧域、调用用户真实模型或读取用户真实会话。

## 验收边界

当前手机候选 1.0.15 不支持公共同域 `/h/<hostId>` 租户路由。Worker 上线、域名 HTTPS 成功和合成双租户转发测试均不等于现有 APK 已兼容；正式用户接入还需手机及桌面生产适配与完整配对验收。
