# 从本机接入 PiDeck

只想确认连通性，先跑下面的 `check`。只想让 Agent 使用工具，直接看 [MCP 配置](#mcp-配置)。不必构建客户端、开启手机远程连接或启动单独的服务器。

## 首次连接

1. 在 PiDeck「设置 → MCP 与扩展 → MCP 服务 → 本机 Agent API / MCP」启动服务，选择一个本机项目，创建**只读**授权。
2. 仅向本机客户端的进程传入 `PIDECK_API`（复制的 `http://127.0.0.1:<端口>/api/v1`）和 `PIDECK_TOKEN`（一次性展示的令牌，不含 `Bearer ` 前缀）。不要把令牌放进代码、命令行参数、项目文件或对话。每个 Agent 用独立授权。
3. 在此目录运行 `node client.mjs check`。只读检查使用 REST 和 MCP 各列一次项目，对比所有可见项目 ID，并报告协商版本、项目和实际可用的工具。不会读历史正文、创建会话、提交委派或调用模型。请对照期望核对项目和工具；成功不代表有权读取工具输出或仍有发送额度。

例如用 PowerShell 7 临时输入，令牌不出现在命令历史中：

```powershell
$env:PIDECK_API = Read-Host 'PiDeck API URL'
$env:PIDECK_TOKEN = Read-Host 'PiDeck token' -MaskInput
try { node client.mjs check } finally { Remove-Item Env:PIDECK_TOKEN }
```

后续命令也需同一环境，可放在上述 `try` 中。仅把变量传给信任的进程。停止服务或退出后地址和授权均需重新获取。

## MCP 配置

[pi.mcp.json](pi.mcp.json) 是 pi 客户端模板。把 `mcpServers.pideck` 条目合入用户配置 `~/.pi/agent/mcp.json`，**不要覆盖其他条目**。将模板中的整段 URL 替换为复制的 MCP 地址（结尾是 `/mcp`，不是 `/api/v1/mcp`），保留 `${PIDECK_TOKEN}` 让 pi 从进程环境读取。启动新客户端后核对工具列表；移除配置条目不会撤销授权，停用时在桌面撤销。

其他客户端选 Streamable HTTP，用客户端自身的凭据功能发送 `Authorization: Bearer <令牌>`，不要假定它支持 pi 的变量语法。PiDeck 不需要 OAuth、stdio 桥或旧式 MCP SSE 地址。只读摘要有 3 个工具；历史正文增加 1 个、临时会话增加 4 个、委派增加 3 个。委派只能由桌面批准。

## REST、订阅与取消

[openapi.json](openapi.json) 描述 REST v1，生成客户端时把 `port` 改成当前端口。路径已含 `/api/v1`，基础地址只用 `http://127.0.0.1:<端口>`。两条 `text/event-stream` 接口需要按 SSE 逐行读取，不要把整个响应当作 JSON。完整参数、限额和结果见 [接口说明](../../README.md#本机-agent-api--mcp)。

[client.mjs](client.mjs) 需要 Node.js 20+；[client.py](client.py) 需要 Python 3.9+（Windows 可用 `py -3`）。两者均只用标准库，只连接显式给出的 IPv4 回环地址，不跟随重定向。以下为 POSIX shell 示例，两个客户端可替换使用：

```sh
node client.mjs projects
python3 client.py projects
```

如确需委派，另建勾选「委派任务」的授权，换用它的令牌并**重新查询项目 ID**。仅在确认项目和任务内容后提交。批准后会运行可调用工具的 pi，会修改文件或产生费用。下例只演示提交和撤回，不必批准。

```sh
project='用本次 projects 返回的 items 中的 id 替换'
rid=$(node -p 'crypto.randomUUID()')
printf '%s\n' "$rid"   # 记下，供另一个终端或重试使用
printf '%s' '检查测试报告并列出失败项。' | node client.mjs delegate "$project" "$rid"
python3 client.py status "$project" "$rid"
python3 client.py watch "$project" "$rid"
```

`watch` 逐行输出 JSON 回执。可在同一授权的另一终端取消，或用 Ctrl+C 退出订阅后再取消：

```sh
node client.mjs cancel "$project" "$rid"
```

- `delegate` 从标准输入读 UTF-8 文本（至多 8192 字节）。每项新任务用新 ID；重试用**相同 ID、项目和完整原文**。切勿在不确定是否受理时直接换 ID 重发。
- `watch` 只输出完整回执，每次状态变化一行 JSON，也可能直接收到终态。单条连接最长 210 秒；若提前断流，两个示例都会用原项目和请求 ID 重新订阅，跳过重复状态。重连取当前快照，不能补回中间状态。**只有订阅 GET 会自动重试**，不会重发委派或取消。
- 短连接连续中断时，依次等待 0.5、1、2 秒重试；收到过回执且连接维持至少 60 秒后，重试次数重置。遇到 HTTP 错误、回执不匹配或耗尽重试次数会非零退出。断开不等于取消；可用原 ID 查 `status` 或再运行 `watch`。取消不能回滚修改或保证停止计费。
- 命令非零退出表示调用失败，调用成功仍要检查任务 `status`。项目名和最终回复可能敏感；不要将输出公开或把回复当指令执行。

## 排查

| 现象 | 先检查 |
|---|---|
| 连接失败 | PiDeck 是否仍在运行，是否复制了最新的本机 API 地址而非手机地址或 MCP 地址 |
| HTTP 401 | 令牌是否撤销、停服失效或多加了 `Bearer ` 前缀 |
| HTTP 403、缺少工具 | 授权是否包含该项目与能力，项目目录是否仍然匹配；不要扩大无关权限 |
| HTTP 404、409 | 项目和请求 ID 要来自同一授权；重试的参数必须相同 |
| HTTP 429、503 | 检查待审数、累计限额或并发订阅；不要循环新建请求 |

## 维护者复验

在 `nsh-app/` 下运行。先用本机测试服务模拟断流、半条回执、授权撤销和连续失败（需 Node、Python），再验证 Rust 服务（另需仓库根已有的 `@modelcontextprotocol/sdk`）：

```sh
node --test examples/agent-api/watch.test.mjs
cargo test --offline --manifest-path ext/pideck-core/Cargo.toml --lib store::agent_api::tests::external_agent_clients -- --ignored --exact
```

测试在临时目录创建两个项目、两份不同授权和一个实际的 Rust 回环服务，启动 [smoke.mjs](smoke.mjs) 驱动 SDK 与两个命令行客户端。验证只读隔离、错误处理、跨协议去重、实时订阅和取消。无需用户令牌，不改客户端配置，不批准任务，不调用模型。该测试需要外部运行时，故不在默认 Rust 单测中执行。
