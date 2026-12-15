# PiDeck 公共手机中继候选复核报告

日期：2026-12-15
候选目录：`public-mobile-relay/`
状态：**主控已部署修复版 `fc362ca6-bafa-43ed-b344-f3bbf7464c5d` 并安全绑定 `https://pideck-relay.caoayu.eu.org`；公网合成 smoke 11 项检查全部通过（exit 0，20.251s）。本轮本地真实 workerd 全量测试复跑实际 exit 0、18 passed / 0 failed，未由本任务重新部署。**

## 安全审查三项修复

1. **CORS 预检头**
   - `src/http.js` 的 `preflightResponse(origin, { exchange })` 现在返回：
     - 普通 API：`Access-Control-Allow-Methods: GET, POST`、`Access-Control-Allow-Headers: Authorization, Content-Type`
     - 配对请求 `/api/pair/exchange`：`Access-Control-Allow-Methods: POST`、`Access-Control-Allow-Headers: Content-Type`
   - Worker 依据已校验的 `parsed.exchange` 传入选项；预检仍不分配 Durable Object。
   - 真实 workerd HTTP 断言覆盖普通预检与配对预检。

2. **DO 不在构造器写 SQL；未认证/未知 host API 不写持久状态**
   - `RelayHost` 构造器已移除 `CREATE TABLE`。
   - 新增 `ensureSchema()` 仅在通过鉴权的 host connect 路径调用（`nextGeneration()` 也保险调用）；未知 host API / 格式合法的随机 pdm bearer 在无桌面连接时直接返回 `502 relayDesktopOffline`，不执行 SQL、不创建 schema。
   - 连接断线/替换/协议违规会通过连接的 `AbortController` 中断仍在读取的上传。
   - 新增直接 `RelayHost` 单测断言：构造器与未知 host API 的 SQL 调用数为 0，`schemaReady` 保持 false，槽位/内存均归零。

3. **请求槽与聚合内存预算前置，并支持取消/超时**
   - 在读取请求 body 之前完成 desktop 在线检查、请求槽预留与聚合内存预算预留；满载立即返回 `503 relayBusy` 并取消上游 body。
   - 单请求上限从 16 MiB 调整为 8 MiB（保留 8 MiB 请求能力）；并发请求槽上限从 32 调整为 8；每 DO 聚合内存预算 48 MiB：
     - 每个请求固定开销 512 KiB（覆盖响应流分帧/临时拷贝）
     - POST body 按 2 倍计入（读取缓冲与合并拷贝）
   - 二进制 body 在已知 `content-length` 时预分配并直接填充，长度不符或超限会取消读取；超限/截断不会转发到桌面。
   - body 读取可被三种事件中断：客户端 `request.signal` abort、desktop 断开信号、独立 body 超时（`RELAY_BODY_TIMEOUT_MS`，默认 30s，测试设为 3s）。
   - WebSocket 请求体发送改为带背压等待（`bufferedAmount` 高水位 2 MiB），避免 8 MiB 上传因同步灌帧被误判为桌面断线。
   - 响应头到达后清除请求超时定时器，流式响应不再被请求首包超时误杀；客户端取消/断开仍会发 `req-cancel`。

## 边缘请求头兼容修复

- 线上合成 smoke 在桌面握手返回 400 `relayHeaderForbidden`。根因为旧版 `FORBIDDEN_FORWARD_HEADERS` 拒绝 `x-forwarded-proto` / `x-forwarded-for` / `x-real-ip`，而 Cloudflare 真实边缘请求必然注入这些头；workerd 本地不注入因此测试未暴露。
- 修复：上述边缘传输元数据（及 `cf-connecting-ip`、`cf-ray` 等）不再拒绝且一律忽略。它们不参与路由、Origin/CORS 或信任判断，也不会转发下游；Worker/DO 与桌面连接器均以显式白名单重建转发请求头，路由只来自精确路径，桌面只连接 `127.0.0.1:<显式端口>`。
- 保留对 `x-forwarded-host`、`forwarded`、`x-original-host`、`x-original-url`、`x-rewrite-url`、`x-host`、`x-upstream`、`x-target-host`、方法覆盖、代理认证、`cookie` 与 `x-pideck-*` 的拒绝，避免 host/upstream/target 伪造与内部标记注入。
- 不依赖可伪造 header 或仅真实边缘提供的 `request.cf` 判定信任。
- 新增回归：模拟 Cloudflare 自动注入头的公网 API GET/OPTIONS/POST、配对请求与桌面 WebSocket 握手均成功，且上游确认未收到这些头；伪造路由/upstream/host 头仍返回 `relayHeaderForbidden`；合成 smoke 脚本新增边缘头 HTTP/配对/连接兼容断言（仅合成，不代表真机适配）。

## 拒绝 upgrade 清理修复

- 旧结果中的 18 个子测试 pass 不代表最后复跑通过：文件级实际 `fail 1` / exit 1，测试结束后出现异步 `read ECONNRESET` 未捕获活动（来自 `connect rejects...` 与 `Cloudflare edge...` 两条测试），并伴随 `ServerResponse` 11 个 `close` listeners 的 `MaxListenersExceededWarning`。
- 测试 helper 新增 `cleanupRejectedUpgrade()`：被拒绝的 WebSocket upgrade 响应会观察 `error` / `aborted` / `close` / `end`，销毁 response / request / ws，并等待响应与 socket 关闭后再 resolve/reject；`wsStatus()` 与 `openReadyWs()` 共用该清理。
- mock phone 的背压等待改为 `waitForDrainOrClose()`，`drain`/`close` 任一先触发即移除另一个 listener，避免同一 `ServerResponse` 累积 close listeners（未使用 `setMaxListeners`）。
- `DesktopConnector.connect()` 的 `unexpected-response` 路径现在观察响应结束/错误事件并销毁 `res` / `req` / `ws` 后再持续拒绝；新增本地拒绝 upgrade 回归断言（等待 connector 触发 `closed` 且 `ws === null`）。
- `scripts/smoke.mjs` 的拒绝 upgrade 路径复用同样的响应/请求/ws 清理；主控对 smoke 的修复保持不变（仅在 loopback 合成 Cloudflare headers、`unexpected-response`/ready 测试 `ws.terminate()`，避免线上注入保留地址 IP 触发 CF error 1000 与 `SMOKE_OK` 后进程残留超时）。
- 未吞全局异常、未删除或弱化断言、未使用 `setMaxListeners` 掩盖。

## 验证结果

工作目录：`public-mobile-relay/`

命令：

```text
node --test tests/relay.test.mjs
```

最终复跑结果（真实 `wrangler dev --local` / workerd 4.173.1 进程）：

- 实际退出码 **exit 0**，子测试 **18 passed / 0 failed**，无 `asynchronous activity`、无 `ECONNRESET` 未捕获活动、无 `MaxListenersExceededWarning`
- 总耗时约 16.8s
- 覆盖：CORS 预检与真实 workerd HTTP、Cloudflare 边缘自动头模拟与下游剥离、伪造 host/upstream 头拒绝、未知 host 零 SQL、请求槽满载不读 body、聚合内存预算拒绝第三个慢上传、慢上传超时取消、8 MiB POST/8 MiB 响应、两租户隔离、设备 token 隔离、重定向/SSE/HTML 拒绝、配对审批窗口、客户端 abort/流取消、DO 持久化不含 host secret/device token、smoke harness
- 原始复跑输出已覆盖更新：`PiDeck-Public-Relay-Evidence/relay-test-output.txt`

测试适配说明（未弱化安全门槛，按真实运行时契约调整）：

- workerd 的 URL 解析器会在 Worker 执行前规范化字面量/编码的点段（`../`、`%2e%2e`），这些路径实际得到 JSON 404；测试改为断言该运行时行为且额外断言上游 `/api/ping` 命中数不变，其余穿越形式仍断言 400 `relayInvalidPath`。
- `Node fetch` 的 `reader.cancel()` 不会关闭到 workerd 的底层连接；流式客户端取消改用真实 HTTP 连接中途销毁来验证 `req-cancel` 与上游中断；`AbortController` 取消仍由另一段测试覆盖。

## 残余风险（上线前须知）

- 格式合法的随机 `pdm_` bearer + 随机 hostId 仍会在 Worker 层通过格式校验并路由到一个 Durable Object；虽然不写持久 SQL 状态，但仍会消耗 DO 激活/计算资源。当前 `isolate` limiter 只是单 isolate 尽力而为的内存计数，**不是全局或持久限流**。
- 上线初期应限制自助接入（仅受控发号/白名单 host 接入，限制额外 host 开通），不能把 isolate limiter 当成全球防滥用背书。
- 当前手机候选 1.0.15 不兼容公共同域 `/h/<hostId>` 路由；合成验收通过不等于真机产品兼容。正式接入仍需手机/桌面生产适配与完整配对验收。
- 本轮仅修改新项目与证据，未由本任务部署、未改旧 Worker/旧域、未调用真实用户模型/会话；主控已部署 `fc362ca6-bafa-43ed-b344-f3bbf7464c5d` 且公网合成 smoke 11 项通过。公网合成 smoke 成功仅证明边缘头兼容与合成链路可用，不等同于现有手机 APK 真机产品兼容。
