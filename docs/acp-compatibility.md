# ACP 第三方 CLI 兼容性账本

> **Status: Current（2026-12-26 建立；以代码与测试为准）**
>
> 这是一份**兼容账本**，不是功能设计文档。它记录：PiDeck 消费了各家 ACP CLI 哪些**不受 ACP v1 规范保护的事实契约**、基于哪个版本核对、对方发新版时要重验什么、以及兼容分支何时可删。
>
> 配套审计流程：`.pi/skills/pideck-acp-sync-audit/SKILL.md`。功能与实现红线细节仍在 `docs/maintenance-domains.md` §「ACP 会话链路」；两者冲突时以代码与测试为准。

## 0. 怎么用这本账

- 对方发新版 / 用户报障 ACP 行为异常（命令菜单没了、用量不显示、档位切不动、待办不出现……）/ 新增 ACP 预设 → 加载 `pideck-acp-sync-audit`，按 §2 逐面核对，结论写回 §3 / §4 / §6。
- **ACP v1 标准协议面本身不记**：`session/new` / `session/update` / `session/prompt` / `session/cancel` / `session/request_permission` 的规范字段，只要对方保持 v1 向后兼容，PiDeck 零改动。账本只记「我们在规范之外额外消费的事实」。
- 证据分级：**实测**（本机握手 / 帧抓取 / 归档）> **源码**（上游仓库代码）> **文档**（官方文档 / 注册表）。没有证据的标「待实测」，**禁止按名字猜**。
- 行格式：`我们依赖的事实 | 基线版本 | 证据 | 代码 / 测试 | 重验触发`。

## 1. 当前基线（按工具）

| 预设 id | CLI / 包 | 已核对版本 | 取证方式 | 说明 |
|---|---|---|---|---|
| `antigravity` | `agy`（Google Antigravity） | **1.5.23**（模式/配置枚举）；**1.5.31**（`session/load` 重放） | 本机握手实测 + 归档实测；2026-12-26 探针复测 1.5.23 | 复测：modes=`default/accept-edits/plan`，configOptions=`model/thought_level/mode`，握手期推 `available_commands_update`（`availableCommands` 键）与 `usage_update` |
| `codex` | `@agentclientprotocol/codex-acp` | **2.18.0**（2026-12-26 `npm pack` 静态复核；原 2.13.0） | 本机握手实测（2.13.0）+ 静态对比 | 权限 4 档值未变；`initialize` 请求 v1 仍被接受（v2 为可选预览路由）；发 `availableCommands` |
| `codex-app-server` | Codex CLI 原生 `app-server` | **0.178.0**（2026-12-26 静态生成类型复核；原基线 0.172.0） | `codex app-server generate-ts` 对照消费面 | 原生协议走 `src/main/codex/`，不按 ACP 适配；真实会话 smoke 未跑 |
| `codebuddy` | `@tencent-ai/codebuddy-code` | **2.178.1**（mainAgentOptIn / boolean 配置项）；**2.179.2**（mcpServers env 数组）；**≥2.184**（model_calls） | 本机实测 | 多个版本点各自对应一条事实 |
| `qoder` / `qoder-cn` | `qodercli` / `qoderclicn` | **1.1.80** | 本机实测 | 运行期 `set_config_option` 拒写 |
| `mimo` | `@mimo-ai/cli` | **0.1.18** | 本机握手实测 | `mode` 是会话模式不是权限档 |
| `omp` | `omp`（独立二进制） | **19.8.6** | 本机握手实测 | protocolVersion 1 / loadSession / sessionCapabilities.list |
| `minimax` | `@minimax-ai/code` | **0.8.2** | 仅 `initialize` 实测 | `session/new` 被登录拦住，枚举未采到 |
| `cline` | `cline` | **3.0.76** | 仅 `initialize` 实测 | 同上（AUTH_REQUIRED） |
| `copilot` | `@github/copilot` | **1.0.120** | 仅 `initialize` 实测 | 同上 |
| `opencode` | `opencode-ai` | 版本未记录 | live smoke（2027-02） | 见 §3 opencode 行 |
| `claude-agent` | `@agentclientprotocol/claude-agent-acp` | **0.119.2**（2026-12-26 `npm pack` 静态复核） | 上游源码 + 官方文档 | 权限枚举 `default/acceptEdits/plan/auto/bypassPermissions` 未变；仍用 `TodoWrite`/`Task`/`TaskCreate`/`TaskUpdate` 工具名 |
| `kimi` | `@moonshot-ai/kimi-code` | 版本未记录（npm 最新 2.11.0，未核对） | 上游源码（`packages/acp-server/src/modes.ts`）+ AUTH_REQUIRED 实测 | |
| `qwen` / `cursor-agent` / `kilo` | — | 未核对 | 官方文档 / ACP registry | 只有预设命令，没有行为契约声明 |
| — | `@agentclientprotocol/sdk` | **1.4.0**（`package.json` 精确 pin；npm 最新 **2.16.1**，2026-12-26 核对） | 仓库依赖 + npm pack 对比 | `acpProtocol.ts` 类型派生来源；2.x 默认入口仍是稳定 v1，`experimental/v2` 是预览。升 SDK 本身是一次触发 |
| `gemini` | `@google/gemini-cli` | **0.74.1**（2026-12-26 上游源码静态核对） | 上游源码（`packages/cli/src/acp/acpUtils.ts` 的 `buildAvailableModes`） | 只走 `session/set_mode`；模式仍为 `default/auto_edit/yolo`（+可选 `plan`） |

## 2. 契约面清单（按面；改前先看这里）

### 2.1 握手与能力声明

- **代码**：`src/main/acp/AcpHandshake.ts`、`acpProtocol.ts`、`AcpAgentManager.ts`
- **消费的字段 / 行为**：
  - `initialize` 响应 `protocolVersion` 必须 `=== 1`，否则握手失败（`Unsupported ACP protocolVersion`）。
  - `agentCapabilities.loadSession` 决定 `session/load` 还是 `session/new`；发现的原生历史（`resumeRequired`）没有 `loadSession` 直接拒。
  - `agentCapabilities.sessionCapabilities.list`（对象且非 null）决定是否走 `session/list`。
  - `promptCapabilities.image` → 未声明时带图直接拒收；`promptCapabilities.agentThought`（SDK 1.4 未收录，实测存在）。
  - `sessionCapabilities.additionalDirectories`（非 null）→ 才允许带 `additionalDirectories`；未声明又配了目录要发忽略提示。
  - `session/load` 响应 `{}` 合法（无 sessionId）；兼容旧 CLI 回传 sessionId；`resumeRequired` 时 sessionId 变了要拒。
  - `session/new` 必须带 `mcpServers`（可为 `[]`）：opencode zod 缺字段 -32602。
  - `mcpServers[].env` 是 `{name,value}[]` 数组不是对象：CodeBuddy 2.179.2 对象 env → -32602。
  - 出站 `clientCapabilities`：不声明 fs/terminal；声明 `elicitation.form={}`；`_meta["codebuddy.ai"] = { mainAgentSupport: true, modelCallMetrics: true }`（CodeBuddy 2.178.1 的 mainAgentOptIn 门控；≥2.184 的 model_calls opt-in）。
  - `config_option_update` 通知：按 sessionId 过滤，整表替换 `runtime.configOptions`（不进投影链）。
  - **握手期早到通知**：`session/new` 响应前 client 还不知道 sessionId；这段时间收到的 `session/update` / 顶层 `config_option_update` 先按原序缓冲（上限 256 帧），拿到 sessionId 后重放（`AcpHandshake` 的 `earlyNotifications`）。不缓冲就会因 sessionId 不匹配被整批丢弃（codex-acp 在 `session/new` 响应前异步推 `available_commands_update`）。`session/load` 路径请求前已挂旧 sessionId，不进入缓冲。
  - 取证探针 `scripts/acpHandshakeProbe.mjs` 的 `clientCapabilities` 必须与本节出站声明一致；改了握手声明同次改探针。
- **重验触发**：SDK 升级、`initialize` / `session/new` 响应字段改名或能力从对象变布尔、CodeBuddy 版本跨过 2.178.1 / 2.184 的门控键。
- **测试**：`tests/acpCompatibility.test.mjs`、`tests/acpAgentManager.test.mjs`、`tests/acpElicitation.test.mjs`、`tests/acpRuntimeLifecycle.test.mjs`、`tests/acpSessionModes.test.mjs`。

### 2.2 session/update 线格式宽容层

- **代码**：`src/main/acp/acpWireTolerance.ts`、`AcpEventProjector.ts`、`AcpUpdatePipeline.ts`
- **宽容项**（唯一消费方是投影器）：
  - `usage_update`：**ACP v1 规范字段** `UsageUpdate`（`used` / `size` / 可选 `cost`）；实现间有偏差：字段可能在顶层或 `usage` 子对象、`cost` 数字或 `{amount,currency}`；`_meta.usage.model_calls` 是 CodeBuddy ≥2.184 的非标准扩展（需 initialize 声明 `modelCallMetrics`）。缺字段 last-wins，不抹旧值。
  - `available_commands_update`：规范字段 `availableCommands`（ACP v1 schema，命令名不带前导 `/`，如 `compact`/`review`）；兼容旧实现/草稿的 `commands` 键（双键同时出现规范字段优先）；个别实现带前导 `/` 时 `toAcpCommands` 归一掉。
  - `session_info_update`：规范字段 `title`；兼容 `sessionTitle`。
  - `plan`：规范字段 `entries`；兼容 `plan`。
  - 较新 SDK 的 v1 schema 还列有 `plan_update` / `plan_removed` / `notice` / `subagent_update` / `session_message*` 等 kind；PiDeck 投影器目前按未知 kind 忽略（不报错）。codex-acp 只有在 client 声明 `clientCapabilities.plan` 时才发 `plan_update`，PiDeck 不声明 → 仍走 `plan`。若将来实测某工具 v1 会主动发这些 kind 并影响展示，再按 symptom 适配。
  - content chunk 的 `messageId`（规范字段，可缺）：Antigravity 1.5.31 `session/load` 重放 `/compact` 时不给 `user_message_chunk` 填 `messageId`，靠 `canMergeAcpUserChunk` 的零输出命令守卫避免把 `/compact` 与下一条用户消息粘连。
  - `tool_call_update` 局部补丁语义：省略字段保留旧值，`content` 整表替换；`plan.entries` 整表替换 todos。
  - `session/update` 按 `params.sessionId` 过滤，跨会话 update 不进时间线。
  - `session/prompt` 响应可能先于末尾 chunk 到达（opencode 实测）——结算顺序由投影器处理。
  - `stopReason` 映射：`max_tokens`→`length`，`cancelled/aborted`→`aborted`，其余→error。
  - 未知 `sessionUpdate` kind / 未知 configOption type：忽略或原样透传，不抛错。
- **重验触发**：对方发新的 `sessionUpdate` kind、字段改名/挪进 `_meta`、命令数组键变化、`usage_update` 形状变化。
- **测试**：`tests/acpCompatibility.test.mjs`、`tests/acpEventProjector.test.mjs`、`tests/acpModelCallMetrics.test.mjs`、`tests/acpReplayChunking.test.mjs`、`tests/acpReplayWindow.test.mjs`、`tests/acpMessagePage.test.mjs`。

### 2.3 权限档位与下发通道

- **代码**：`src/shared/acpPermissionLevels.ts`、`src/main/acp/AcpConfigOptions.ts`、`AcpPermissionRequests.ts`、`acpToolConfig.ts`
- **事实**：
  - 五档轴：read-only / ask / accept-edits / auto / bypass；`permissionLevel` 为新字段，旧 `bypassPermissions:true` 读兼容并在 bypass 时继续写。
  - 每工具声明表（`ACP_PERMISSION_PROFILES`）见 §3；声明表只收文档/握手实测值，**禁止按名字猜**（codex 的 `agent` = Auto review，cursor 的 `agent` = 全工具）。
  - 通道：agent 声明 mode configOption → `session/set_config_option`（写 `configId`）；只有标准 `modes` → `session/set_mode`；**不双发**，共用 `configChain`。
  - `permissionLevelReached` 是审批兜底的唯一判据：只有会话真的停在所选档才 `true`；`bypass` 且未到位时客户端就地应答（`allow_always` 优先、`allow_once` 其次；每会话一条审计提示；只影响允许侧；无 allow 类选项回落人工；`auto` 不代答）。
  - 恢复：agent 不持久化权限档（CodeBuddy/Claude 实测回 auto），`session/load` 后只补回 bypass 记忆；非 bypass 记忆不覆盖 agent 恢复出的模式。
  - `pinnedModeOptionId`：已到位的配置档位挡住记忆重放（Qoder 只能 flag 定档）。
  - boolean configOption 写入必须带 agent 声明的 `type`（CodeBuddy 2.178.1 否则 -32602）。
  - 权限应答必须嵌套 `{outcome:{outcome:"selected",optionId}}` / `{outcome:{outcome:"cancelled"}}`。
- **重验触发**：对方改 modes/configOptions 枚举值、改下发通道、改选项类型、恢复后默认档变化。
- **测试**：`tests/acpPermissionLevels.test.mjs`、`tests/acpToolConfig.test.mjs`、`tests/acpAgentManager.test.mjs`、`tests/acpSessionModeMemory.test.mjs`、`tests/acpSessionModes.test.mjs`、`tests/acpConfigSelect.test.mjs`、`tests/acpBypassUnavailable.test.mjs`、`tests/acpConfigOptionRejectedNotice.test.mjs`、`tests/acpPermissionLevelSettings.test.mjs`。

### 2.4 工具调用 → 待办 / 子代理推导

- **代码**：`src/shared/toolActivityDerivation.ts` → `useToolDerivedActivity.ts`（仅 backend=acp）→ `SessionTodoStrip` / `SessionSubagentsStrip`
- **依赖事实**：CLI 把待办/子代理当普通工具调用上报（CodeBuddy `TaskCreate`/`TaskUpdate`；Claude `TodoWrite`/`Task`；Codex `update_plan`）；工具名归一（小写 + 去分隔符）；**同名不同义按参数形状区分**（`TaskCreate`/`TaskUpdate` camelCase `taskId`+`subject` 是待办；`TaskOutput`/`TaskStop` snake_case `task_id` 是后台 shell 任务）。
- `plan` 帧优先，缺失时回落推导；解析不出就隐藏（best-effort）；pi/DSH 不走这条。
- **重验触发**：对方改工具名/参数键/参数形状，或新增 CLI 的工具命名。
- **测试**：`tests/toolActivityDerivation.test.mjs`。

### 2.5 会话发现

- **代码**：`AcpSessionDiscovery.ts`、`codeBuddySessionDiscovery.ts`、`codexSessionDiscovery.ts`
- **事实**：
  - 普通 ACP：必须同时有 `loadSession` + `sessionCapabilities.list`；`session/list` 分页游标（无效/重复游标→抛错）；条目读 `sessionId/cwd/title/createdAt/updatedAt`；`cwd` 精确过滤 → 枚举元数据以覆盖子目录。
  - CodeBuddy 旧版：缺 `session/list` 时仅对默认数据目录 `~/.codebuddy/projects` 的已知预设、且声明可恢复的工具，读有界头部 session-meta + cwd 信封；ID/cwd/工作区须全匹配；超预算放弃该批。
  - Codex：原生 `thread/list`（不扫 archived/内部子代理），磁盘头 `~/.codex/sessions` 兜底。
  - 发现子进程带 `PIDECK_ACP_DISCOVERY_ONLY=1`，前台会话剔除。
- **重验触发**：`session/list` 字段/分页形状变化、数据目录布局变化、Codex `thread/list` 参数变化。
- **测试**：`tests/acpSessionDiscovery.test.mjs`、`tests/acpSessionImport.test.mjs`、`tests/codexNativeDiscovery.test.mjs`、`tests/codexSessionImporterScan.test.mjs`。

### 2.6 预设与启动形态

- **代码**：`src/shared/acpToolPresets.ts`（18 个预设；命令 / 参数 / 安装来源 / `versionArgs`）
- **事实**：`agy acp`（manual，检测 `agy --version`）；`qodercli --acp --permission-mode bypass_permissions`（qoder-cn 同）；`omp --mode acp`；`codex app-server`（`protocol=codex-app-server`）；npx 形态 `claude-agent` / `codex` / `codebuddy` 走 `LOCAL_ADAPTERS` 映射。
- **重验触发**：CLI 改子命令/flag、安装包改名、默认启动形态变化。
- **测试**：`tests/acpToolPresets.test.mjs`、`tests/acpToolBrand.test.mjs`、`tests/acpModelRates.test.mjs`（倍率只对 WorkBuddy/CodeBuddy 系）。

### 2.7 Codex App Server 原生协议

- **代码**：`src/main/codex/`（`CodexAppServerConnection.ts`、`CodexServerRequests.ts`、`CodexEventProjection.ts`、`CodexTurnWait.ts`、`codexAppServerConfig.ts`）
- **基线**：Codex CLI **0.178.0**（2026-12-26 用 `codex app-server generate-ts --out <临时目录>` 生成 842 个类型文件，逐项对照消费面；原基线 0.172.0）。
- **消费的方法**：`initialize` / `initialized`、`model/list`、`thread/list`、`thread/start`、`thread/resume`、`thread/items/list`、`turn/start`、`turn/interrupt`；服务端请求 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`mcpServer/elicitation/request`；线上 JSON 省略 `jsonrpc` 字段（`omitJsonRpcVersion`）。
- **消费的通知**：`item/started`、`item/completed`、`item/agentMessage/delta`、`item/reasoning/summaryTextDelta`、`item/reasoning/textDelta`、`item/commandExecution/outputDelta`、`turn/plan/updated`、`thread/name/updated`、`thread/tokenUsage/updated`、`turn/started`、`turn/completed`、`error`、`serverRequest/resolved`、`hook/*`。
- **0.178.0 复核结论**：上述方法/通知/参数/响应字段全部仍在；仅新增（如 `ThreadItemsListCursor` 增加对象锚点变体，仍接受 string；`ThreadStartResponse` 无 backwards cursor，PiDeck 只在 resume 分支读取）→ 无需改动。
- **重验触发**：Codex CLI 发新版（重新 `generate-ts` 对照消费的方法与字段）。
- **测试**：`tests/codexAppServer.test.mjs`、`tests/codexAppServerManager.test.mjs`、`tests/codexTurnWatchdog.test.mjs`、`tests/codexToolNormalize.test.mjs`、`tests/codexSessionTitles.test.mjs`、`tests/codexSessionMeta.test.mjs`。

### 2.8 SDK 与协议类型

- `@agentclientprotocol/sdk` 精确 pin **1.4.0**（`package.json`）；`acpProtocol.ts` 三层类型：SDK 派生 / SDK+实测扩展（如 `promptCapabilities.agentThought`、`agentThoughtSeries`）/ 本地宽容保留（diff 字段 `oldValue/newValue` 代差、扁平 configOption、plan entries 可缺 priority）。
- **重验触发**：升 SDK 时逐项对照 §2.1–2.3；新 SDK 收录的扩展字段仍以真实流量为准。
- **测试**：`tests/acpCompatibility.test.mjs`。

## 3. 按工具的事实矩阵

| 工具 | 我们依赖的事实 | 基线版本 | 证据 | 代码 / 测试 | 重验触发 |
|---|---|---|---|---|---|
| `antigravity`（agy） | 权限枚举 `default/accept-edits/plan`，无全放行档 → bypass 走 flag `acp --dangerously-skip-permissions`；`session/load` 重放 `/compact` 时 `user_message_chunk` 不带 `messageId`；握手期推 `available_commands_update`（`availableCommands` 键）与 `usage_update` | 1.5.23（枚举 / 帧键）；1.5.31（重放） | 本机握手实测（2026-12-04）；归档实测；探针复测（2026-12-26） | `acpPermissionLevels.ts`、`acpWireTolerance.ts`、`acpEventProjector.ts`；`tests/acpPermissionLevels.test.mjs`、`tests/acpEventProjector.test.mjs` | 枚举值/通道变化、命令键变化、重放不再缺 messageId |
| `codex`（codex-acp） | 权限枚举 `read-only/workspace-write/agent/agent-full-access`，`agent` = Auto review（不是 bypass）；运行期走 `set_config_option`；`initialize` 接受 protocolVersion 1；`available_commands_update` 用规范键 `availableCommands` | 2.18.0（原 2.13.0 实测；2.18.0 静态复核） | 本机握手实测（2.13.0）+ npm pack 静态对比（2.18.0） | `acpPermissionLevels.ts`；`tests/acpPermissionLevels.test.mjs` | 枚举值/语义变化 |
| `codex-app-server` | 见 §2.7 | 0.178.0 | `generate-ts` 对照 | `src/main/codex/`；`tests/codex*.test.mjs` | Codex CLI 发新版 |
| `codebuddy` | 权限枚举 `default/bypassPermissions/acceptEdits/auto/plan/delegate`（`fullAccess` 仅 IDE 协议传入）；`initialize` 的 `_meta["codebuddy.ai"].mainAgentSupport=true` 是 mainAgentOptIn 门控（≥2.178.1，缺了 toolMode/PTC/Main Agent 配置项无声消失）；boolean configOption 写入必须带 `type`（2.178.1 否则 -32602）；`mcpServers[].env` 必须是数组（2.179.2 对象 env → -32602）；`_meta.usage.model_calls` 需在 initialize 声明 `modelCallMetrics:true` 才下发（≥2.184）；旧版缺 `session/list` → 默认数据目录 `~/.codebuddy/projects` 有界头读（仅已知预设 + 声明可恢复）；恢复后默认档回 auto | 2.178.1 / 2.179.2 / ≥2.184 | 本机实测 | `AcpHandshake.ts`、`acpPermissionLevels.ts`、`AcpConfigOptions.ts`、`acpWireTolerance.ts`、`codeBuddySessionDiscovery.ts`；`tests/acpCompatibility.test.mjs`、`tests/acpAgentManager.test.mjs`、`tests/acpModelCallMetrics.test.mjs` | 门控键/配置项类型/usage 位置/发现方式变化 |
| `qoder` / `qoder-cn` | 枚举里有 `bypass_permissions`(yolo) 但运行期 `set_config_option` 一律 `-32603 unknown permission_mode: yolo` → 只能启动参数 `--permission-mode bypass_permissions` 定档；恢复后默认档回 auto | 1.1.80 | 本机实测 | `acpPermissionLevels.ts`、`acpToolPresets.ts`、`AcpConfigOptions.ts`；`tests/acpPermissionLevels.test.mjs`、`tests/acpToolPresets.test.mjs`、`tests/acpAgentManager.test.mjs` | 运行期接受 bypass 后删 flag 路径 |
| `gemini` | 只经标准 `modes` + `session/set_mode` 暴露权限档（无 mode configOption）；枚举 `default/auto_edit/yolo/plan` | 0.74.1 | 上游源码（`acpUtils.ts` `buildAvailableModes`；原 `acpSession.ts`/`acpUtils.ts` 核对） | `acpPermissionLevels.ts`、`AcpConfigOptions.ts`；`tests/acpAgentManager.test.mjs`、`tests/acpSessionModes.test.mjs` | 出现 mode configOption 或枚举变化 |
| `kimi` | 枚举 `default/plan/auto/yolo`；未登录时 AUTH_REQUIRED(-32000) | 未记录 | 上游源码（`packages/acp-server/src/modes.ts`）+ 实测 | `acpPermissionLevels.ts`、`acpFailureDescriptors.ts`；`tests/acpPermissionLevels.test.mjs` | 枚举/错误码变化 |
| `claude-agent` | 枚举 `default/acceptEdits/plan/auto/bypassPermissions`；工具名 `TodoWrite`/`Task`（及 `TaskCreate`/`TaskUpdate`）；恢复后默认档回 auto | 0.119.2 | 上游源码 + 实测 | `acpPermissionLevels.ts`、`toolActivityDerivation.ts`；`tests/acpPermissionLevels.test.mjs`、`tests/toolActivityDerivation.test.mjs` | 枚举值/工具名变化 |
| `opencode` | `available_commands_update` 用 `availableCommands`；`session/new` 缺 `mcpServers` → -32602；`session/prompt` 响应可能先于末尾 chunk | 未记录 | live smoke（2027-02） | `acpWireTolerance.ts`、`AcpHandshake.ts`、`AcpEventProjector.ts`；`tests/acpCompatibility.test.mjs`、`tests/acpEventProjector.test.mjs` | 命令键/mcpServers/响应时序变化 |
| `mimo` | `mode` 是会话模式（build/plan），不是权限档；不声明权限 profile | 0.1.18 | 本机握手实测 | `acpPermissionLevels.ts`；`tests/acpPermissionLevels.test.mjs` | 新增权限枚举 |
| `omp` | initialize 返回 protocolVersion 1 / loadSession / sessionCapabilities.list | 19.8.6 | 本机握手实测 | `acpToolPresets.ts`；`tests/acpToolPresets.test.mjs` | 能力声明变化 |
| `minimax` / `cline` / `copilot` | 只拿到 `initialize` 版本号；`session/new` 被登录拦（AUTH_REQUIRED）→ 档位未采，不声明 profile | 0.8.2 / 3.0.76 / 1.0.120 | 仅 initialize 实测 | 不声明 profile（走语义识别兜底） | 登录后重采 `session/new` |
| `cursor-agent` | 本机没有；档位仅文档（`agent`/`plan`/`ask`），不声明 profile | 未核对 | 官方文档 | 仅预设命令 | 安装后采握手 |
| `qwen` / `kilo` | 未采到行为契约 → 仅预设命令 | 未核对 | 官方文档 / ACP registry | `acpToolPresets.ts` | 首次握手采集 |

## 4. 待真实回归 / 未采全

- **W4（`docs/acp-permission-levels-plan.md`）**：Cline / MiniMax / Copilot 登录后重采 `session/new` 的 `modes` / `configOptions`；Cursor 安装后采；`qwen` / `kilo` / `qoder-cn` 未采。未采到之前声明表**不写 `unsupported` 之外的值**，走语义识别兜底。
- **真实 CLI smoke**：`scripts/acpLiveSmoke.mjs` 需要真实 agent + 模型调用，不进 CI；改 wire 宽容/投影后至少对受影响工具手动跑一次（命令见 skill `references/evidence-gathering.md`）。
- **Codex App Server**：0.178.0 只做了生成类型静态对照，未跑真实会话。
- **SDK**：`@agentclientprotocol/sdk` 1.4.0 之后的字段以真实流量为准，升级时对照 §2.1–2.3。
- **已知未做（不是兼容项，勿宣称完整支持）**：ACP 归档无 GC/删除语义；全局跨会话正文搜索不覆盖 ACP；Web 端不显示 ACP `configOptions`、无编辑/重发/fork；工具卡图片渲染；`authenticate` RPC（AUTH_REQUIRED 只引导去终端登录）。

## 5. 兼容分支的移除条件

| 分支 | 位置 | 移除条件 |
|---|---|---|
| `availableCommands` 主读 + `commands` 兼容读 | `acpWireTolerance.ts` | 所有已核对工具都只发 `availableCommands` 且确认无需支持旧实现/草稿后，删掉 `commands` 回退 |
| `usage_update` 宽容解析（嵌套/裸数字 cost） | `acpWireTolerance.ts` | 所有已核对工具都统一按规范顶层 `used/size/cost{amount,currency}` 发后再收紧 |
| `title \| sessionTitle` 双读 | `acpWireTolerance.ts` | 所有已核对工具只用 `title` |
| `entries \| plan` 双读 | `acpWireTolerance.ts` | 所有已核对工具只用 `entries` |
| `/compact` 无 `messageId` 守卫 | `acpWireTolerance.ts` | Antigravity 在 `user_message_chunk` 填 `messageId` 且旧版本不再需要支持 |
| Qoder bypass flag | `acpPermissionLevels.ts`、`acpToolPresets.ts` | Qoder 运行期 `set_config_option` 接受 `bypass_permissions` 后 |
| agy bypass flag | `acpPermissionLevels.ts` | agy 枚举出现全放行档后 |
| CodeBuddy `mainAgentSupport` / `modelCallMetrics` `_meta` | `AcpHandshake.ts` | 对方不再用该门控（或改标准字段） |
| CodeBuddy 旧版发现回退 | `codeBuddySessionDiscovery.ts` | 支持的最低 CodeBuddy 版本已带 `session/list` |
| `session/load` 回传 sessionId 兼容 | `AcpHandshake.ts` | 所有工具按规范回 `{}` 且旧版不再支持 |

> 注：`mcpServers` 必填、`env` 必须是数组、权限应答嵌套 `outcome`、配置写入用 `configId` 是 **ACP 规范要求**，不是宽容分支，不设移除条件。

## 6. 审计记录

| 日期 | 触发 | 对象 / 版本 | 结论 | 验证 |
|---|---|---|---|---|
| 2026-12-26 | 账本建立 | agy 1.5.23（本机探针复测） | 与账本一致；新增实测：握手期推 `available_commands_update`（`availableCommands` 键）与 `usage_update` | `node scripts/acpHandshakeProbe.mjs agy acp` |
| 2026-12-26 | 账本建立（真实漂移演练） | codex-app-server 0.172.0 → 本机 0.178.0 | 消费的 7 个请求方法 + `initialized` 通知 + 3 个服务端请求、13 个具名通知 + `hook/*`、参数/响应字段全部仍在；仅新增类型（`ThreadItemsListCursor` 增对象变体仍接受 string）→ 无需改动；基线更新 0.178.0（静态） | `codex app-server generate-ts --out <tmp>`（842 文件）对照 `src/main/codex/` |
| 2026-12-26 | 账本建立 | ACP 回归集 + Codex 原生链路 | 331 通过 / 0 失败（113 + 218），Codex 92 通过 / 0 失败；typecheck、check:format 通过 | `node --test tests/acpCompatibility.test.mjs tests/acpPermissionLevels.test.mjs tests/acpToolConfig.test.mjs tests/acpEventProjector.test.mjs tests/acpToolPresets.test.mjs tests/toolActivityDerivation.test.mjs`；`node --test tests/acpAgentManager.test.mjs tests/acpSessionDiscovery.test.mjs tests/acpSessionModes.test.mjs tests/acpSessionModeMemory.test.mjs tests/acpModelCallMetrics.test.mjs tests/acpElicitation.test.mjs tests/acpRuntimeLifecycle.test.mjs tests/acpConnection.test.mjs tests/acpModelRates.test.mjs tests/acpPermissionLevelSettings.test.mjs`；`node --test tests/codex*.test.mjs` |
| 2026-12-26 | 后续审计（npm 最新版本核对） | codex-acp 2.13.0 → **2.18.0** | `npm pack` 静态对比：4 个 mode id（read-only/workspace-write/agent/agent-full-access）与语义未变；`selectProtocol` 仍接受 protocolVersion 1（v2 为可选）；发 `availableCommands` → 无需改动；基线更新 2.18.0（未跑真实握手） | `npm pack @agentclientprotocol/codex-acp@2.18.0` 对照 `2.13.0` dist |
| 2026-12-26 | 后续审计（npm 最新版本核对） | claude-agent-acp 0.119.2 | `npm pack` 静态核对：`buildAvailableModes` 仍为 default/acceptEdits/plan/auto/bypassPermissions；`sdk-to-acp` 仍认 `TodoWrite`/`TaskCreate`/`TaskUpdate` → 无需改动；基线记为 0.119.2（静态） | `npm pack @agentclientprotocol/claude-agent-acp@0.119.2` 查 `session-mode.js`/`sdk-to-acp.js` |
| 2026-12-26 | 后续审计（规范核对） | ACP SDK：仓库 pin **1.4.0** vs npm 最新 **2.16.1** | 2.x 默认入口仍是稳定 v1（`experimental/v2` 为预览），我们固定请求 protocolVersion 1 仍被 codex-acp 支持；**发现账本/注释把规范字段写反**：`available_commands_update` 规范字段是 `availableCommands`（非 `commands`），`usage_update` 是规范字段（非社区非标准）→ 已改 `acpProtocol.ts` / `acpWireTolerance.ts` / `acpAgentRuntime.ts` 注释与类型、`maintenance-domains.md`、本账本；`readAcpCommandsUpdate` 改为规范字段优先；`toAcpCommands` 去前导 `/`。未升 SDK 依赖 | `npm pack @agentclientprotocol/sdk@1.4.0` 与 `2.16.1` 查 stable schema `types.gen.d.ts`；测试更新 |
| 2026-12-26 | 后续审计（真实 bug 修复） | 握手期早到 `session/update` 被丢 | `session/update` / 顶层 `config_option_update` 在 `session/new` 响应前到达时，`runtime.acpSessionId` 仍为空 → 被 sessionId 过滤丢弃（codex-acp 会异步先推 `available_commands_update`）。已在 `AcpHandshake` 缓冲并在拿到 sessionId 后重放；新增回归 `tests/acpRuntimeLifecycle.test.mjs`「session/update arriving before the session/new response is buffered and replayed」 | `node --test tests/acpRuntimeLifecycle.test.mjs tests/acpEventProjector.test.mjs tests/acpCompatibility.test.mjs`；修复前同用例失败（命令 0 条） |
| 2026-12-26 | 后续审计（全量 ACP 并行跑出的不稳） | `tests/acpRuntimeLifecycle.test.mjs` 超时类用例在 47 个测试文件并行时偶发假红 | 80ms 超时 vs 30ms 间隔被调度拖长 → 调成 400ms vs 100ms（仍验证「连续产出活过原截止」） | `node --test tests/acp*.test.mjs`（全量） |
| 2026-12-26 | 后续审计（npm 最新版本核对） | gemini-cli 0.74.1 | 上游源码 `buildAvailableModes` 仍为 `default/auto_edit/yolo`（+可选 `plan`）→ 无需改动；基线记为 0.74.1（静态） | `raw.githubusercontent.com/google-gemini/gemini-cli/v0.74.1/packages/cli/src/acp/acpUtils.ts` |
| 2026-12-26 | 修复后验证 | ACP 全家族 + 关联夹具 | 全量 `tests/acp*.test.mjs` **502 通过 / 0 失败**（含新增早到通知回归）；`tests/toolActivityDerivation.test.mjs` + `tests/webAcp*.test.mjs` 38 通过；`typecheck` / `check:format` / `check:file-size` 通过 | 见上两行命令 |
