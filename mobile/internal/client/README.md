# PiDeck 手机客户端接线

`pideck/mobile/internal/client` 只依赖标准库。`ParseInvite(raw)` 接受二维码原文或以空白分隔的 HTTPS 地址和八位短码。两个输入框可以直接调用 `Pair(ctx, baseURL, code, deviceName)`。UI 将 `Credentials{BaseURL, DeviceID, Token, HostName}` 存入系统安全存储，恢复时调用 `New(credentials)`。不要记录邀请码、请求体、响应或凭据。

- 在后台 goroutine 运行 `Watch(ctx, sessionID, func(Event))`。空 ID 只订阅全局状态。切换会话、退到后台时取消并等待返回，回前台用新 context 重开。`ErrBusy` 表示已有订阅或同会话在发送。`ErrRevoked` 表示 401，停止使用该实例并清除凭据，重新配对。
- `state` 携带完整 `Data`（包括 sessions、runtimes、pendingUiRequests、acpTools）。`connected` 按 SessionID 区分全局和会话流，会话重连时重置临时气泡，避免把宿主回放叠到旧增量上。会话事件沿用 AI SDK type，`done` 是单轮边界。`history` 为尾页快照，`Page.Unavailable` 有值时保留旧消息。按稳定消息 ID 合并，保留已加载的早期页。`History(ctx,id,page.NextBefore,40)` 拉前页，nil 游标即结束。
- `Send(ctx,id,messageID,text,[]Image,nil)` 每轮分配唯一 messageID，同轮重试复用。Watch 已接收相同流，避免再渲染 Send 的回调。无 Watch 时可给 Send 单独传回调。图片传原始字节，最多四张，每张编码后最多 2 MiB。断流不会自动重发写操作。
- `State`、`Agents`、`UseAgent`、`Models`、`Sessions`、`CreateSession`、`UpdateSession`、`CopySession`、`Search`、`Activate`、`Runtime`、`SecurityLevel`、`Todo`、`Subagents` 返回原始 JSON 对象和 error。`DeleteSession`、`Respond` 返回 error。`Search` 搜会话内消息，目录搜索在 state.sessions 本地过滤。改名用 `UpdateSession(ctx,id,client.Object{"title":title})`，ACP 草稿透传 `backend` 和 `acpToolId`，切出时清空工具 ID。
- 使用最新 `Target{SessionID, AgentID, RuntimeGeneration}` 调 `Runtime(ctx,target,action,params)`。动作包括 `model`（provider/modelId）、`thinking`（level）、`permission`（preset）、`compact`（prompt）、`stop`、`abort`、`restart`、`commands`、`state`、`clone`、`fork`。命令结果保留 result 层，失败返回 `ErrRejected`。重启后从新 state 取 target。审批用 `Respond(ctx,target,requestID,response)`。扩展路由可用 `Get(ctx,"/api/...")` 和 `Post(ctx,"/api/...",body)`。

基线 e89aaffcb 未实现配对交换、主动撤销、归档和 Agent 增删改路由。配对遵循约定，其他新增动作需与宿主确认路径后接入。宿主联测在仓库根运行 `node --test tests/mobileClientHost.test.mjs`。
