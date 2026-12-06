# DSH Typert Remote 集成契约

> **Status: Current（2026-10-31 核对；以代码与测试为准）**


本文用到的缩写先说明一次：DSH（PiDeck 内置的会话后端）、RPC（远程过程调用）、BFF（后端聚合层，把多个服务的接口拼成前端要的形状）、MCP（模型上下文协议）。

> 本文是**仍生效的集成契约**，原提取自 0.1.5 迁移文档（`dsh-0.1.5-typert-migration.md`，迁移叙事部分已删，需要考古看 git 历史）。
> 0.2.0 的增量变化（PTC 后端、预设 registry、V3→V4 会话格式、事件投影 V4 等）见 `dsh-0.2.0-migration.md`；两文叠加 = 当前完整契约。

## 架构分层（HTTP ApiProxy → Typert Remote）

0.1.5 起 `dsh-host-apiproxy` 止步废弃，传输改成与传输通道无关的 Typert Remote：

- **RPC 注册表**（`dsh-client-connection`，node 半）：与传输通道无关的 RPC。
  `ctx.connection: HostConnectionHandle`，`createSharedFetchHandler('/api')` 产出 fetch handler；
  `RpcId` / `ClientRequest` / `ServerResponse` / `ConnectionRpcResult` 四个契约都在这个包里。
- **传输挂载**（`dsh-host-webserver`，可选）：/api 的 HTTP 挂载。不用 webserver 也能跑，这是官方设计。
- **网关**（`dsh-api-gateway`）：`ctx.typertGateway.invoke({namespace,method,args})`、
  `.stream()` 与 `wireStream.open(endpoint,payload,signal)`；WebSocket 多路复用与本地 Host 传输共用的通道适配层。
- **BFF 组装**（`dsh-api-remotes`）：把应用选定的 Host 能力装配成 Remote；`API_REMOTE_FORWARDED_EVENTS`。
- **领域控制器**：
  `dsh-api-session-controller`、`dsh-api-settings-controller`、`dsh-api-workspace-controller`、`dsh-api-workspace-files`；
  端点实现加 zod 校验描述符（typert.host.js）。
- **客户端**（`dsh-client-connection/client`）：`createWebConnectionRpc(doFetch?, openStream?)` 产出
  `ClientConnectionRpc.call(channel, endpoint, payload, signal): Promise<ConnectionRpcResult<T>>`；
  `ClientTransportHooks` 给物理传输方式不同的 shell（例如 worker postMessage 隧道）提供 fetch 与 openStream 两半。

返回值统一为 `RemoteResult<T> = {ok:true,value}|{ok:false,error}`。PiDeck 的 MessagePort fetch 桥（dshHostBridge 协议）与官方 `RpcFetch` 形态一致，unary 直接复用；流式走 Gateway 的 wireStream 通道。

## 端点映射（channel 统一 `/api`，payload 为描述符命名参数）

| 领域方法 | endpoint | 备注 |
|---|---|---|
| sessions.list | `session/list` | |
| sessions.history | `session/page` | **分页语义**，见下节 throughSeq 契约 |
| sessions.prompt / selectModel / create / cancel / rename / fork / attachment / search | `session/*` | |
| events.mux | `session/follow`（流）/ `session/control`（流） | 流经 Gateway wireStream |
| respond(client-response) | approval 域端点 | `approval/request`/`asked`/`decided` |
| subagents.list/history | ~~`subagent/catalog` / `subagent/descriptor`~~ | **0.2.0 起 `subagents/list` 端点删除**，改从 `session/projections` + `session/list` 读目录/状态 |
| skills.list | `skills/list` | |
| goals.* | `goals/*` | |
| settings.* | `settings/describe` / `update` / `mutate` / `openSettingsDocument` | |
| llm.providers/models/discoverModels | `llm/listProviders` / `llm/discoverModels` / `llm/listConfigurableProviders` | 0.2.0：host 目录不再携带会话当前模型选择，从会话投影冷读 next/lastUsed |
| credentials.set/unset/describe | `credentials/*` | |
| agentPresets.list/remove | `agentPresets/list` / `agentPresets/deletePreset` | 0.2.0：PiDeck 已移除 deletePreset 的 UI/preload/IPC/host/remote 入口，不代写文件删除 |

## throughSeq 契约（session/page）

`session/page` 的 `throughSeq` 是**包含式日志切点**：

- 必须 ≤ 该会话当前 cursor，超出直接 `gateway/bad-request`；
- PiDeck 实现经 pideck-session-bridge 的 `sessionQuery.observeSession` **冷读** observation cursor（不激活冷会话；语义同为最后事件 seq），
- 任何对 throughSeq 语义的误用（`MAX_SAFE_INTEGER`、负数等）会让历史读取**静默变空**——守卫见 `tests/dshSessionBridge.test.mjs` 与 `DshAgentManager.historyPage` 注释。

## PiDeck 传输设计

### host 侧（utilityProcess / hostEntry.ts）

- fetch handler：`ctx.connection.createSharedFetchHandler('/api')`（不再是 toFetchHandler(ctx.apiProxy)）。
- 流式传输：父端口收到 `{type:"stream-open", endpoint, payload, streamId}`，
  再调 `ctx.typertGateway.wireStream.open(endpoint, payload, signal)` → 逐值以 `{type:"stream-chunk", streamId, data}` 回传，
  结束或出错回 `stream-end` / `stream-error`（协议在 dshHostBridge.ts）。
  结束或出错回 `stream-end`/`stream-error`（协议在 dshHostBridge.ts）。
- 挂载行（0.1.5 落地时的差异）：组合行含 file-upload（提供 fileUploads 服务，排在 session-controller 之前）；
  base 自带 storage 四行，hostEntry 不得重复 insert；agent-presets 行不配 roots；
  shippedPresetRoot 指向 `dsh-agent-presets/presets`。

### client 侧（主进程）

- unary：bridgedFetch（fetch 帧桥原样），对 handler fetch 后解 ConnectionRpcResult 信封。
- stream：stream-open 帧桥产出 AsyncIterable。
- `DshRemoteClient` 实现旧 AbstractApiClient 的领域方法签名（内部转成 endpoint 调用），
  `DshAgentManager` 的调用面改动最小。类型 `RpcId` 从 `@deepseek-ai/dsh-client-connection` 取，
  `SessionId` 从 `dsh-session/types` 取。

## 打包入口清单（pack-dsh-runtime.mjs / check-dsh-asar.mjs）

`manifest.requiredPackages`：`@deepseek-ai/dsh-base` / `dsh-app-boot` / `dsh-cmdline` / `dsh-client-connection` / `dsh-api-gateway` / `dsh-api-remotes`。

以 hostEntry 实际 resolve 的包为准；闭包收集按整个 `@deepseek-ai` scope 做，新加进来的包天然被覆盖。

## 长期限制：老日志 v2 descriptor 无法迁移

0.1.1-rc.1 及更早写出的 `subagent/descriptor` **v2** 事件无法迁移：0.1.5+ 的迁移要求 descriptor v3，拒绝时抛下面这个错，原始日志保持不变：

`SessionFormatUnsupportedError: subagent/descriptor N uses unsupported descriptor version 2`

受影响会话 `session/list` 仍能列出（只读 header 与投影缓存），但 `session/page` 读不到——PiDeck 侧显示明确错误，不静默返回空。
修复需上游补 v2 迁移；2026-09 实测 79 个会话中有 7 个命中（都是 0.1.1-rc.1 时代写入）。
