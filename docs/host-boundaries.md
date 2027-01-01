# 宿主边界与例外通道

> **Status: Current（2026-10-31 核对；以代码与测试为准）**


> 改 `src/main/pi/**`、`resources/*.mjs`、`resources/extensions/**`、MCP host、spawn 侧车或新增「宿主 ↔ pi」能力前读本文。
> 总原则：**pi 的事不要替它做，UI 的事 pi 也不要做**。二者只经既有通道通信；每一条例外只允许一种用途，**禁止扩成通用桥**。

## 例外一：认证通道（`pi-auth`，只允许认证用途）

- pi 的供应商登录只存在于交互层，RPC 没有 auth 入口。主进程以子进程运行 `resources/pi-auth-host.mjs`（import pi 的 `ModelRuntime`）完成「列供应商 / 登录 / 答问 / 取消 / 登出」。
- **凭据由 pi 写进自己的 `auth.json`，PiDeck 不碰**。代码归属：`src/main/pi/auth/piAuthHostLaunch.ts`（WSL 不支持，提示改用终端 `/login`）、`PiAuthService.ts`（NDJSON 协议）、`resources/pi-auth-host.mjs`（stdout 只放协议数据）。
- 必须列进 `extraResources`。渲染层只能经 `pi-auth:*` IPC 访问，不得直接 import pi SDK；禁止扩展成通用 pi API 桥。

## 例外二：模型请求快照端点（`pi-deck-model-trace`，只允许模型请求快照）

- `resources/extensions/pi-deck-model-trace.ts` 随包分发、`-e` 注入，在 `before_provider_request` / `after_provider_response` 把请求帧 POST 给主进程端点。
- 端点只绑 `127.0.0.1`（`src/main/pi/modelTrace/ModelTraceServer.ts`）；每个 agent 一份 token，spawn 时注入 `PIDECK_MODEL_TRACE_URL` / `PIDECK_MODEL_TRACE_TOKEN`；路径形如 `/trace/<token>`，强校验请求头 `x-pideck-model-trace-token`。
- 唯一路由只承载模型快照。完整请求体落 `userData/logs/model-traces/`，时间线只留摘要 + traceId（存储侧 `src/main/logging/ModelTrace.ts`，只读入口 IPC `rpc-logs:get-model-trace`）。
- 线格式唯一来源 `src/shared/types/modelTrace.ts`；扩展是自包含 `.ts`（只能 `import type`），契约由 `tests/modelTraceExtension.test.mjs` 兜底。
- fail-safe：端点起不来 → 不注入 env → 扩展不注册任何 handler；扩展抛错/写失败只丢追踪，不影响 pi 会话。生命周期配对：`registerModelTraceSession` ↔ `unregisterModelTraceSession`（stop/restart/删会话/退出都要注销）。

## 例外三：standby 运行时池（预热 + 只读命令预览）

- 一次 pi RPC 激活约 8.5s（2026-10 实测：node/pi boot ≈0.5s + 用户 npm 扩展 ≈5s + 内置 16 个 TS 扩展 ≈2.4s），全部发生在 spawn→握手段。池的用法只有「提前起进程」：草稿创建/激活完成后 `AgentManager.ensureStandbyAgent(projectId)` 后台起一个完成握手的进程待命。
- `src/main/pi/StandbyAgentPool.ts`：单槽位、容量 1、`STANDBY_TTL_MS = 3min` 自动回收（待命进程 RSS 数百 MB，TTL 只覆盖「打字→认领」窗口）。新会话激活经 `SessionRuntimeCoordinator.claimStandbyAgent` 认领，之后照常走 applyLatestPreferences / mergePendingPermissionSettings。
- 只服务新会话（noSession / 恢复历史会话不认领）。本机 pi 聊天开启独立工作目录（`chatPerSessionWorkspace`）时不预热、不认领共享进程；历史会话只在文件头确认原来使用本会话子目录时复用该目录，不跟随当前开关切换。spawn 输入指纹（`src/main/pi/standbyFingerprint.ts`：扩展根/内置技能根/禁用集/offline/noExt/noSkills/customPiPath/WSL/代理/launchArgs）任一变化即丢弃回退普通 spawn；信任走 `resolveTrustWithoutPrompt`，资源未决策不池化（绝不后台弹 trust 弹窗）。
- 已知限制：池化进程不带 `PIDECK_SESSION_ID`，安检门按默认档工作，per-session 安全覆盖对认领会话要重启才生效；池化 agent 对 `agents:list` / `agent:state-changed` 不可见。
- 开关 `settings.standbyRuntimeEnabled`（默认关闭；设置 → 通用 tab。待命进程约 300MB，开与否是启动耗时与深度静置内存的显式取舍）。启动耗时探针 `scripts/probePiStartup.mjs`（`JITI_DEBUG=1` 出逐模块 trace）。
- 只读借用（Issue #316）：草稿会话斜杠命令预览 `AgentManager.draftCommands` 经 `StandbyAgentPool.peek(projectId)` 查同项目池进程的 `get_commands`（不认领、不消费、进程须 idle、指纹须新鲜）；链路 `sessions:draft-commands` IPC → 渲染层优先预览、空/失败回退本地技能/提示词发现；dsh/browser/preview 模式返回 null。

## 例外四：一次性补全侧车（`pi-enhance-host.mjs`）

只允许「一次性单条补全请求」：提示词增强 + 智能体一次性调用 + 输入预测 + 记忆学习 + 技能沉淀复盘 + 自动任务草稿生成与提示词改写。

- 主进程经常驻 sidecar 进程池：`resources/pi-enhance-host.mjs`（stdout 只放 NDJSON，载入 `PIDECK_PI_SDK_ENTRY` 指向的 pi `dist/index.js` 建 `ModelRuntime`）。宿主收口 `src/main/pi/enhance/EnhancePromptService.ts` + 共享池 `src/main/pi/enhance/EnhanceHostPool.ts`，启动参数定位复用 `piAuthHostLaunch` 的 `resolvePiAuthHostLaunch`；必须列进 `extraResources`。
- 进程共享与并发安全：6 个消费者通过同一个 `EnhanceHostPool` 按启动指纹共享 1 个常驻工作进程（Node 运行时注入 `PI_RPC_NODE_ARGS` 低内存旗标 `--optimize-for-size --max-semi-space-size=1`，bun 等非 Node 运行时不注入；空闲 PID 经 `getIdlePids()` 纳入 Windows 工作集回收）。指纹变化时，空闲旧进程立即回收，仍在跑任务的旧进程进入 `draining` 排空并在最后一个 run 结束后自退。侧车侧 `refreshLocalConfig()` 将并发 `runtime.refresh({ allowNetwork: false })` 合并为串行单飞并按等待者引用计数取消，防止重叠调用互相踩 `ModelRuntime` 状态。
- 消费者隔离：每个消费方仍拥有独立的 `EnhancePromptService` 单飞道（新 run 只打断本道旧 run、绝不打断其它命名空间）、独立的 `cancel()`（作废排队/boot 请求并核对取消代数）和独立的 `systemPrompt` 边界，事件按 `runId` 路由结算恰好一次，池子按 lane 引用计数回收（全部消费方 `dispose()` 后杀进程）。渲染层按 scopeKey 隔离，切会话作废进行中的 run，结果只回填发起方输入框。入口 `enhance:run` / `enhance:cancel` / `enhance:on-event`（`src/main/ipc/enhanceIpc.ts`；provider/modelId 只挡空白/控制字符/超长，`builtin:`、`https://`、`a/b` 形态必须放行）。
- 常驻进程的启动指纹（node / 助手脚本 / SDK 入口 / 代理 env）在**每次受理时**重新求值，任一变化即重建进程：env 在 spawn 时定格，不重建会让用户「改了代理设置却还是旧出口」。代理按 `proxyModel` 走与 pi 会话同一套名单语义（`applyPiProxyModeWithProvider` + `computeGenProxyKey`），因此名单模式下换模型会在「走代理」和「直连」之间切换进程；未传模型时跟随全局开关（pi-auth 侧车即此情形）。
- 目标模型优先级见 `src/shared/enhanceModelPreference.ts`：设置固定模型（`settings.enhanceModel`）> 会话记录 > 引导页点选 > 部署/主进程默认；默认跟随会话模型。
- 增强系统提示词默认取内置常量 `src/shared/enhanceSystemPrompt.ts`（设置页用它展示「当前生效模板」）。用户可在设置里保存自定义模板到 `settings.enhanceSystemPrompt`，由主进程在受理时读取并注入；渲染层仍**不能**经 `enhance:run` 传 systemPrompt。智能体一次性调用 / 输入预测 / 记忆学习 / 技能沉淀复盘各自带主进程角色设定，优先级高于用户自定义模板，不受该设置影响。
- **各消费者必须各用独立 `EnhancePromptService` 实例**（单飞语义是「新 run 打断本道旧 run」；底层可经 `EnhanceHostPool` 共享同指纹常驻进程，但逻辑道、取消与系统提示词严格隔离）：
  - 输入框增强：`EnhancePromptService` 主实例（logger 默认命名空间），hook `usePromptEnhance`。
  - 智能体一次性调用：`src/main/agents/AgentInvokeService.ts` 注入另一个实例（logger / 退出清理名 `agent-invoke`）。入口 `agent-profiles:invoke` / `invoke-cancel` / `invoke-event`。`systemPrompt` 与可选 `thinkingLevel` 只能由主进程按 `agentId` 从 `AgentProfileStore`（`<userData>/agent-profiles.json`）解析，**渲染层不得传**（只传短 instruction、目标语言与 provider/modelId）。侧车 `complete` 帧新增可选字段 `thinkingLevel`（仅接受规范思考档位白名单），非 `"off"` 的有效档位作为 `streamSimple` 的 `reasoning` 选项传入，`"off"` 或未设置时不传 `reasoning`。
  - 输入预测：第三个实例（logger / 退出清理名 `prompt-suggestion`）。入口 `suggest:run` / `suggest:cancel` / `suggest:event`；`systemPrompt` / `userText` 由主进程常量（`src/main/pi/enhance/promptSuggestion.ts`）注入，渲染层禁传，并带 `purpose: "suggest"`。
  - 技能沉淀复盘：`src/main/skillSediment/SkillSedimentService.ts` 注入独立实例（`createCompletionHelperService("skill-sediment")`，退出清理名 `skill-sediment`）。入口 `skill-sediment:*`（`src/main/ipc/skillSedimentIpc.ts`）。仅用于一次性无工具两阶段补全（Stage 1 轻量判别、记忆聚类 Stage 1 判别 `SKILL_SEDIMENT_MEMORY_STAGE1_SYSTEM_PROMPT` 与 Stage 2 按需草稿合成）；`systemPrompt` 只能由主进程常量（`src/main/skillSediment/sedimentPrompts.ts` / `memoryCluster.ts`）注入，渲染层禁传 `systemPrompt` 或任意文件路径；支持本机被动使用计数与仅归档不删除治理（`skillArchive.ts`）；远端 SSH `pi` 项目仅复用既有冻结 `resources.*` 与 `RemoteSessionHistoryReader`（零 helper 脚本改动）；不改写活着的会话 JSONL，fail-safe（失败仅记日志不影响会话）。
  - 自动任务草稿与提示词改写：`src/main/automation/AutomationDraftService.ts` 注入独立实例（`createCompletionHelperService("automation-draft")`，退出清理名 `automation-draft`）。入口 `automation:generate-draft` / `automation:rewrite-prompt`（`src/main/ipc/automationIpc.ts`）。仅用于把用户的一句话自然语言需求解析成结构化任务草稿（名称/项目/Cron 周期/独立 Prompt/可选智能体/静默开关）或把口语指令改写为脱离上下文也能独立运行的 Prompt；`systemPrompt` 固定为主进程常量，渲染层禁传任意 `systemPrompt`，解析结果由主进程按已登记项目、智能体目录与 `parseAutomationCron` 校验后才返回，不直接落盘。
- 边界：一次性、无工具、不碰会话文件；事件按 runId 配对，终态恰好一次；fail-safe 与 pi-auth 一致（sidecar 起不来只是按钮置灰/toast，不影响 pi 会话）。禁止扩展成通用模型 API 桥，禁止把 `agent-profiles:invoke`、`skill-sediment:*` 或 `automation:generate-draft` / `automation:rewrite-prompt` 做成任意 systemPrompt 直通。
- 输入预测只消费已完成的问答：当前会话存在用户消息，且末条为非空、`stopReason: "stop"` 的助手回复；新会话首发前、流式中、工具中间回复、失败/中断/截断或结束态未知均不调用，首轮正常回复完成后允许预测。不能把预热/激活的 `starting → idle` 当作回答完成；守卫 `tests/usePromptSuggestion.test.mjs`。
- 输入预测的展示：ghost 文案是绝对定位视觉层，**不得写进 ProseMirror 文档**（不参与撤销/发送判定）；Tab / → 采纳时整体回填草稿，Esc 忽略，失败静默。开关 `settings.promptSuggestionEnabled`（缺省开，只有字面 false 能关）。
- 智能体本身是 PiDeck 层预设：会话绑定存 `AgentMarketSettings.sessionAgentBindings`（只能经 `agent-profiles:bind-session` 改）；会话**首次**发送时 `sessionIpc` 用 `composeAgentInstruction` 把角色设定拼进本轮 prompt（pi 走隐藏 `agentMessage`；DSH/ACP 都没有该通道且会拒收整条 prompt，退化为可见前缀）。角色设定随第一条用户消息留在历史里，之后轮次不重复注入。PiDeck 不替 pi 写系统提示。

## 例外五：运行时控制扩展（`pi-deck-runtime.ts`，只允许 `/reload`）

- RPC 模式不执行 pi 的 builtin `/reload`，也没有原生 reload RPC；pi 只把 `ctx.reload()` 暴露给扩展命令。内部扩展 `resources/extensions/pi-deck-runtime.ts` 只注册一个 `reload` 命令：`ctx.isIdle()` 时调用 `ctx.reload()`，不注册工具、不提供其他宿主控制。
- 注入走 `INTERNAL_BUILT_IN_EXTENSIONS`（当前含 `pi-deck-runtime.ts` 与 `pi-deck-shell-proxy.ts`；始终随 RPC 注入，`piRpcNoExtensions` 除外；不上设置页、不参与用户移除）。写入 `extensions-manifest.json`，热更新覆盖层按整份快照分发。
- 宿主唯一入口：`sessions:runtime-reload-resources` → `SessionRuntimeCoordinator.reloadResources` → `AgentManager.reloadResources`。后者先 `get_state` / 挂起 UI 请求校验 idle，再按 `sourceInfo.path` 确认命令来自 `pi-deck-runtime.ts`，最后直接发 RPC prompt；**禁止复用 `sendPrompt`**（它会在 RPC 前写乐观用户消息）。重载后重新 `get_commands` 返回新命令表，渲染层刷新 `/` 菜单与时间线命令 chip。
- 只对 pi 提供：running / compacting / 有排队消息 / 挂起 Ask 时拒绝热重载；DSH 与 ACP 没有会话级 reload，头部工具条与重载菜单项一律不渲染，操作只走 Tab ⋯ / 右键菜单。扩展缺失、重载失败、命令未被 `handled` 都返回结构化错误 + toast，不影响会话本身。禁止扩展成通用命令执行桥。

## 例外六：本地 MCP 工具端点（`pideck-cua` host）

- 主进程内 StreamableHTTP MCP Server（127.0.0.1、每次启动随机 bearer token、写 `~/.pi/agent/mcp.json` 的 `pideck-cua` 条目）把宿主能力以工具形式暴露给 pi：CUA 桌面输入注入（`cua_*`）与内置浏览器操作（`browser_*`，`src/main/browser/`）。工具调用走 pi 标准 tool_call → tool_result JSON-RPC，不构成第二条 pi↔PiDeck 通道；审批经进程内 IPC（`cua:approval-*`）。
- 能力各自有独立开关（`cuaEnabled` / `browserAgentEnabled`，默认都关）、独立 gate 与独立 autoApprove（默认自动放行，可关闭改为逐次确认）。host 只在任一能力启用时监听并写 mcp.json，两者都关时停监听并注销。工具按开关条件注册：**host 存活 ≠ 能力启用**。
- 只读工具免审批；写工具 fail-closed（无 approval handler / 超时 / 拒绝即不执行）。页面与屏幕内容是不可信输入；工具输出不得包含凭据，日志不得写页面文本或截图内容。
- 禁止扩展成通用宿主控制通道：不得暴露任意 JS 执行、文件系统、shell、任意 HTTP 代理、会话/模型控制。内置浏览器工具不得绕过 `isAllowedBrowserPanelUrl`、不得注入 preload / 放开 allowpopups、不得改 webview 安全档位。
- 与 `pideck`（对外 MCP 服务，见 `docs/pideck-mcp.md`）是两个独立端点：CUA/浏览器工具只服务 pi；ACP 调用（`acp_tools_list` / `sessions_create` / `sessions_send` / `sessions_wait` / `sessions_messages` / `sessions_stop`）与技能沉淀提议工具（`allowSkillSedimentPropose`，默认关：`skill_sediment_list` 只读元数据且不含路径，`skill_sediment_propose` 仅写入待审提案不落盘技能文件）只存在于 `pideck`，各自受独立开关约束，**不在本端点扩展**。
- 详见 `docs/archive/plans/browser-agent-plan.md`（工具面、快照契约、风险与合并门禁）。

## 例外七：会话分组宿主数据（`sessionGroups.*`，只允许分组读写）

- 会话分组是 PiDeck 自己的本地数据（`<userData>/session-groups.json`，主进程 `SessionGroupStore` 持有与原子落盘），消费方两处：侧栏「分组」树（读写：新建分组、新建会话入组、拖入会话）与会话分组插件页（读写）。插件经专属 preload 的 `pideck.sessionGroups.list/save/delete/reorder` 访问，需 manifest 声明 `sessionGroups.manage`；请求走 `hostPluginRequest` 同一条通道，broker 逐方法验权，不做前缀推断。侧栏只经 `session-groups:*` 桌面 IPC 经同一 store 写入（每次写前 list 取最新，只改本组成员与目录范围），不放开任何通用写接口。
- **写入是整体替换式**（按 group id upsert），不做字段级合并；保存/删除/排序成功后 store 广播 `session-groups:changed`，桌面帧据此刷新侧栏。插件不是唯一写入方时的竞态由「启动时一次性迁移 + 单写方约定」收敛：v2 插件私有 storage 只在首次启动被导入一次（只读不删），之后一律以宿主 store 为准。
- 禁止扩成通用存储桥：不得在此通道上夹带任意键值、会话正文、文件路径或设置读写；会话 id 只是引用，失效引用由消费方按 catalog 过滤，宿主不追删、不校验会话存在性。

## 例外八：本地 stdio MCP 记忆服务器（`pideck-agent-memory`）

- 与例外六/七不同：**服务器不在主进程内**，是 `resources/agent-memory/server.mjs`（随包进 `extraResources`）由各后端以 `ELECTRON_RUN_AS_NODE=1 <electron> server.mjs` 拉起，stdin/stdout 跑 MCP 2024-11-05。挂载三处：pi 写 `~/.pi/agent/mcp.json` 的 `pideck-agent-memory` 条目；ACP 经 `AcpHandshakeDeps.mcpServers(cwd)` 填 `session/new` / `session/load` 的 `mcpServers`；DSH 未接。
- `protocol=codex-app-server` 是外部 CLI 的原生协议入口，不接受 ACP `mcpServers` 注入；MCP 由用户自己的 Codex 配置管理，宿主不改写其全局配置，也不为此增加 pi↔PiDeck 通道。
- 用途只有两件：读写 Markdown 记忆文件（`<userData>/agent-memory/`），以及检索**已落盘的**会话历史。不提供会话控制、模型调用、任意文件系统、shell、任意 HTTP。
- 数据真值是 Markdown（用户可编辑），`memory.db` 是可用重建的索引；索引不可用时读写与检索退化为子串匹配，不报错。
- 采集只读：只读已落盘的响应文件，跳过 system 消息与工具结果，单文件 64MB / 单会话 2000 条上限，不跟随符号链接、不访问网络。
- 写入必须过注入扫描（不可见字符 / 指令覆盖句式 / 疑似凭据），命中即拒绝；项目作用域缺 `projectId` 时拒绝而不是静默写全局。
- 禁止扩成通用宿主控制通道：不得暴露会话控制、设置读写、任意 JS/FS/shell。会话来源只能由宿主通过 `PIDECK_AGENT_MEMORY_SOURCES` 注入，服务器不得自行扫描用户目录。
- 注册失败不影响启动（记忆是增强项）；`mcp.json` 形状不对时跳过写入而不是覆盖用户配置。详见 `docs/agent-memory.md`；守卫测试 `tests/agentMemoryMounts.test.mjs`、`tests/agentMemoryServer.test.mjs`。

## 例外九：关联会话端点（`pi-deck-linked-sessions`，只允许关联会话的开、发、列）

- 用途：让一个 pi 会话的 agent 开出**完整的**子会话（用户能在侧栏点开、直接对话、停掉），给关联会话追发消息、列出子会话状态；子会话每轮结束由宿主把回报送回父会话。对标 Claude Code 桌面版的子对话管理。
- 链路：随包扩展 `resources/extensions/pi-deck-linked-sessions.ts`（`-e` 注入，用户可在设置里移除）注册 `start_session` / `send_to_session` / `list_linked_sessions` 三个工具，POST 给主进程回环端点 `src/main/linkedSessions/LinkedSessionServer.ts`（只绑 `127.0.0.1`，路径 `/linked/<token>`，强校验头 `x-pideck-linked-token`）。token 每 agent 一份，spawn 时注入 `PIDECK_LINKED_SESSIONS_URL` / `PIDECK_LINKED_SESSIONS_TOKEN`，与模型快照同一套生命周期（`AgentManager` 注册/注销）。**调用方身份只认 token → agentId → 会话绑定**，不信请求体里的任何会话 id 作为调用方。
- 宿主侧 `LinkedSessionService` 只做三件事：建草稿并发首条 prompt（`SessionCatalog.createDraft` → `SessionRuntimeCoordinator.send`，与自动化同链路）、向关联会话发消息（同一 `send`，忙时 `followUp`）、读 `agents:state` / `agents:runtime-state` 判子会话回合结束并把回报以 `followUp` 发给父会话。关联关系存 `<userData>/linked-sessions.json`（原子落盘），键是 `SessionRecord.id`。
- 发起方式：`user_asked` 立即开；`offer` 在父会话时间线出卡片，工具调用挂起到用户点「新会话 / 在此做」或 10 分钟超时；`own_initiative` 只登记提议卡片（7 天过期），用户点开才建会话。卡片按钮走 `linked-sessions:*` IPC。
- 会话生命周期：子会话就是普通会话，删除 / 归档走侧栏原有菜单。清理挂在 `SessionCatalog.onRowsRemoved` 这一个集中点上（`remove` / `removeWithDescendants` / `removeByProjectId` / `mergeScanned` 的外部删除清理都会触发），不在 IPC 里逐条打补丁：会话行一消失就清掉它的全部关系和它作父会话挂着的提议，另一端回到普通会话。归档后恢复出来是新 id 的普通会话，所以归档与删除同样处理，不留孤儿。
- **删除必须同时收敛两边的状态**：关系表（上一条）与渲染层运行时快照（`SessionRuntimeCoordinator.releaseRuntimeForDelete` 的 detach 推送）。只清一边会留下「运行时还在、catalog 记录已无」的行——它的删除项解析不到记录（点了静默无反应），关闭 Agent 被回 `SESSION_NOT_FOUND`、让用户刷新，而目录刷新只重拉记录、不碰运行时表，于是永远清不掉。侧栏删除路径自己清了渲染层状态，所以这个缺口只在 Web API / 自动化 / 扫描清理等入口暴露（现场：删掉父会话后，它开出的关联子会话看起来「删不掉也关不掉」）。渲染层另有目录对账兜底（`pruneVanishedSessionRuntimesAtom` 挂在项目会话重拉上），detach 丢了也能靠刷新收敛。守卫测试：`tests/sessionRuntimeCoordinator.test.mjs`（`releaseRuntimeForDelete` 推 detach）、`tests/runtimeAtoms.test.mjs`（目录对账收敛残留运行时）、`e2e/linked-sessions-parent-delete.spec.ts`（按非侧栏入口删父会话，断言无幽灵行且子会话仍可删 / 可关）。
- **同一会话只能有一个身份（不能两行）**：开子会话先有草稿 ID，首条 prompt 后 catalog 按 `originKey` 把草稿条目归并吸收进带会话文件的那条，旧 ID 进 `mergedSessionIds`。**绑定关系不会跟着改**（归并发生在绑定之后），所以旧 ID 与存活 ID 会同时出现在运行时表里、指向同一个会话文件——渲染层按 key 一行就画成了两行（现场：子会话在父行下嵌套显示一个，父同级又并列一个；池化认领会放大这个窗口）。两侧各自堵：主进程 `getRuntimeBinding` / `listRuntimes` 用 catalog 别名表（`resolveSessionId`）归一化，事件信封、detach 与运行时快照一次修好；渲染层 `agentInventorySourceAtom` 用 `runtimeEntryOwnsRow` 丢掉「已归并旧 ID」的条目（匿名会话 / 尚未登记的草稿不受影响）。同时 `listRuntimes` 换成无副作用的 `buildRuntimeInfo`：以前它走 `getTarget` → `getAgentId`，遍历到终态绑定会自己触发惰性解绑再抛 `SESSION_RUNTIME_CHANGED`，**整份运行时快照失败**，渲染层只能靠事件流累积（旧 ID 更容易滞留）。守卫测试：`tests/sessionRuntimeCoordinator.test.mjs`（`listRuntimes` 跳过终态、归并后只吐存活 ID）、`tests/runtimeAtoms.test.mjs`（旧 ID 不占行）、`e2e/linked-sessions-dedup.spec.ts`（池化开 / 关两种模式都断言不重复）。
- 防空转：父会话被回报自动续跑的连续轮数有上限（`MAX_AUTO_CONTINUE`）；被父会话拒绝的投递不占额度；清零挂在 `SessionRuntimeCoordinator.onPromptSubmitted`（所有入口的消息都经 `send`，requestId 带 `linked-` 前缀的是本服务自己的回报 / 转发，其余都算用户侧输入）。超限后回报只记在关联表里（`list_linked_sessions` 可读），不再自动续跑。父会话没有活着的运行时也不会被回报拉起。
- 禁止项：只能对**与调用方直接关联**的会话（自己的子会话或自己的父会话）发消息；不暴露删除会话、改设置、读任意会话正文、跨项目建会话；不用于 DSH / ACP / 远端 SSH 会话（远端快照标 `local-only`，端点未就绪或 env 缺失时扩展不注册任何工具）。回报文本是不可信数据，原样转交、不解析成指令。
- 守卫测试：`tests/linkedSessionsExtension.test.mjs`（env 缺失不注册、帧字段与共享类型对齐）、`tests/linkedSessionStore.test.mjs`（提议状态机、防空转计数、落盘可重入）、`tests/linkedSessionReview.test.mjs`（回合文本基线、额度退还、每回合只报一次、回滚）、`tests/sessionCatalogRowsRemoved.test.mjs`（会话行移除的集中通知）。

## 例外十：会话内原地树回退命令（`pi-deck-tree-rewind.ts`，只允许原地 `navigateTree`）

- 用途：用户消息操作栏「撤销」需要像 pi TUI `/tree` / 反重力「仅回退对话」那样在**同一个会话文件内原地退回**到某条用户消息之前（不新建 JSONL、不换 `sessionId`、侧栏不多会话、原话回填输入框）。pi RPC 顶层只有会新建分支文件的 `fork`/`clone`，但 RPC 的 `commandContextActions.navigateTree` 已把扩展 `ctx.navigateTree` 接到 `AgentSession.navigateTree`（实测 pi 1.12.0：回退后 `get_messages` 只剩新 leaf 前缀、`sessionId`/`sessionFile` 不变、JSONL 只追加 pi 自己的 leaf 记录且原行不删）。
- 扩展只注册一个命令（建议名 `pideck-tree-rewind`）：参数只接受 `/^[A-Za-z0-9_-]{1,128}$/` 的单个 `entryId`；`ctx.isIdle()` 为 false 直接抛错拒绝；固定调用 `ctx.navigateTree(entryId, { summarize: false })`（不做 AI 摘要），未取消时立即调官方 `pi.appendEntry("pi-deck-tree-rewind", { targetUserId: entryId })` 往当前新 leaf 追加一条 `custom` 标记。不注册工具、不注册 renderer。
- **为什么必须追加这条 `custom` 标记**（实测 pi 1.12 源码对拍结论）：`navigateTree` 内部 `sessionManager.branch()` 只改内存 `leafId` 不写指针记录，而 pi `_buildIndex` 重开 JSONL 时把 `leafId` 设为**文件最后一个非 session 条目**——不追加标记时重启/重开会回弹到旧文件末尾，PiDeck `SessionHistoryReader` 也会把被撤轮次读回来。追加这条 `custom` 条目后它成为文件末尾且 `parentId` 指向回退位置：① `custom` 不进 LLM 上下文（官方 `pi.appendEntry` 定位就是 "durable data that should not reach the model"）；② 未注册 renderer 且 `pi-deck-` 前缀命中 `INTERNAL_CUSTOM_TYPE_PREFIXES`，不显示为卡片；③ 原 JSONL 行一字不删（append-only，旧分支完整保留在同文件树里）。
- 宿主权威判据（不发全量 `get_entries` RPC，与 `runtimeHistoryLoader` 防大卡 JSON 卡主进程纪律一致）：主进程发送前用本地 `SessionHistoryReader.getSessionDisplayIndex` 索引核对目标是当前活动分支的 user 消息并取 `expectedParentId = parentId`；发送后**有界读取会话 JSONL 末尾 64KB**，按 pi `_buildIndex` 同口径取「最后一个非 session 条目」，断言它正是 `customType === "pi-deck-tree-rewind"`、`data.targetUserId === entryId` 且 `parentId === expectedParentId`；同时用 `get_state` 核对 `sessionId`/`sessionFile` 未变。任一不符均报失败且不刷新缓存。
- 宿主入口：专用 IPC `sessions:runtime-tree-rewind` → `sessionRunIpc` → `AgentManager.treeRewindToUserEntry` → `src/main/pi/treeRewindCommand.ts`：校验 target（`sessionRuntimeCoordinator.validateTarget`）、仅本机 pi（拒绝 DSH/ACP/远端 SSH runtime）、idle 与无挂起 UI 请求、`get_state` 非流式/非压缩；按 `get_commands` 的 `sourceInfo.path` basename 核对命令来自 `pi-deck-tree-rewind.ts` 并用 pi 分配的 `name` 发送（防同名扩展冒充）；发**裸 RPC `prompt`**（**禁止复用 `sendPrompt`**，避免写入乐观用户消息），发前 `get_entries` 验证目标是当前活动分支上的 user 消息并记录其 `parentId` 为 `expectedLeafId`，发后核对 `leafId === expectedLeafId` 且 `sessionId`/`sessionFile` 未变（否则报取消/未完成，不谎报成功）；最后调 `loadMessages` 刷新主进程消息缓存并走标准 flush 下发渲染层。渲染层在同一 `sessionId` 下把原话回填当前输入框。
- 代码文件回滚（方案 A+ 确认框可选项）不在扩展内：用户勾选时由渲染层先调现有 `restoreRewindCheckpoint(target, checkpointId, "files")`（自带 `before-restore` 备份与分支守卫），**成功后再**调对话原地回退；文件回滚失败直接中止不动对话。因 `sessionId` 不变，检查点过滤不受换分支影响。无可用检查点时确认框与 toast 如实说明仅回退对话。
- 运行中撤销/重发（方案 1，点击先弹确认）：由用户确认后传 `stopIfRunning: true`，主进程先发原生 RPC `clear_queue` + `abort`（pi 官方 `abort` 响应会等会话 idle 才返回）并轮询 `get_state` 确认 `!isStreaming && !isCompacting`、清除挂起 UI 门后才继续原地回退；未传该参数时保持非空闲拒绝。
- **AI 栏「独立分叉」（`sessions:runtime-fork-independent`，标准会话管理 IPC，单进程路线 B）**：不复用 pi `fork` RPC 的同进程换绑语义（那会中止原会话正在跑的任务并抢走原 runtime）。流程：`sessionCatalog.createDraft` 建独立新会话草稿（`initialForkFrom` 不进会话身份 key，不会命中原 runtime）→ `SessionRuntimeCoordinator.activateIndependentFork` 启动**该新会话自己的长期 pi 进程**（仅这一次启动；`CreateAgentInput.initialForkFrom` 让 `PiProcess.start` 以原生 CLI `--fork <原文件>` 启动——pi 原生生成新分支文件并打开它，原会话进程与原文件零触碰）→ 非末轮直接在这同一个新 runtime 内调 `this.agents.treeRewindToUserEntry`（本例外扩展命令）把它的活动分支定位到下一条 user 之前（落持久 marker），`set_session_name` 写 `(fork)` → 返回新 `targetSessionId`，渲染层经 `services.openReplacedRuntimeSession`（源码核实仅为渲染层 `refreshProjectSessions` + `registerOpenSession` + `selectSessionCommand` 导航，不调主进程换绑、不停原 runtime）切到新会话（原会话 runtime 后台保留）。仅本机非 SSH pi 会话开放。
- 用户栏「重发」也复用同一 `treeRewind` 原地回退链路（`runInPlaceResend`）：退回该用户消息之前后直接调标准 `submitPromptSnapshot` 自动投递原文（`requireAppliedModel: true`），与「撤销」只差「自动发 vs 回填输入框手动发」，同样不新建文件、不换 `sessionId`；仅本机持久化 pi 走此分支（匿名/生图/远端 SSH 保持各自原有分支）。
- 注入与覆盖层：加入 `INTERNAL_BUILT_IN_EXTENSIONS`（始终随 RPC 注入，除 `piRpcNoExtensions`；不进设置页、不受用户移除列表影响），同步进 `resources/extensions/extensions-manifest.json`；旧覆盖层缺该文件时 `resolveBuiltInExtensionPath` 按既有规则回落随包文件。
- 禁止项：禁止把此扩展扩成任意 `ctx` 调用桥；禁止开启 `summarize: true`（禁止后台静默触发 LLM 摘要计费）；禁止改写/删除会话 JSONL 原有行；禁止对非本机 pi 后端开放入口。
- 守卫测试：`tests/piDeckTreeRewind.test.mjs`（扩展参数/idle 门控、主进程 `executeTreeRewindRpc` 的 leafId 校验与来源校验、渲染层 `runUserTurnUndo` 先文件后对话顺序与失败中止）+ 内置扩展清单/manifest 门禁。

## 例外十一：自动任务端点（`pi-deck-automation`，只允许在当前会话所属项目内创建与管理自动任务）

- 用途：让普通本机 pi 会话里的 agent 在对话中直接替用户创建、列出、更新、立即试跑或删除当前项目的自动任务（对标 Antigravity `/automation` 与 Claude `/schedule` 的对话式创建体验），无需用户先去设置页手动配置对外 `pideck` MCP 服务。
- 链路：随包扩展 `resources/extensions/pi-deck-automation.ts`（加入 `BUILT_IN_EXTENSIONS`，`-e` 注入，用户可在设置里移除）注册 `create_automation_task` / `list_automation_tasks` / `manage_automation_task` 三个工具，POST 给主进程回环端点 `src/main/automation/AutomationAgentServer.ts`（只绑 `127.0.0.1`，路径 `/automation/<token>`，强校验头 `x-pideck-automation-token`）。token 每 agent 一份，spawn 时注入 `PIDECK_AUTOMATION_URL` / `PIDECK_AUTOMATION_TOKEN`，与模型快照、关联会话同一套生命周期（`AgentManager` 注册/注销）。**调用方身份与项目归属只认 token → agentId → `SessionRuntimeCoordinator` → `SessionCatalog` 绑定的当前会话 `projectId`**，不信请求体声称的任意 `projectId`。
- 宿主侧 `src/main/automation/AutomationAgentService.ts` 只做当前项目内的三件事：① 创建任务（写 `AutomationStore.createTask`，立即 `AutomationScheduler.tick()`，可选 `run_now` 立即入队试跑；校验 Cron 合法性与 `agentId` 存在性）；② 列出当前项目任务（含 id、名称、调度、启停态、下次运行时间、最近一次运行状态与摘要）；③ 管理当前项目已有任务（`update` / `run_now` / `delete`，先校验任务必须属于调用方当前项目，跨项目一律报 `automation-task-not-found`）。
- 禁止项：禁止跨项目读写/迁移其他项目的自动任务；不暴露设置读写、任意路径、shell、凭据或会话正文读取；不修改活着的会话 JSONL；不用于 DSH / ACP / 远端 SSH 会话（`remoteExtensionDisposition` 标 `local-only`，端点未就绪或 env 缺失时扩展不注册任何工具）。
- 守卫测试：`tests/automationAgentExtension.test.mjs`（env 缺失不注册、回环 token 鉴权、跨项目隔离、真实创建/列表/更新/试跑/删除、草稿解析与容错）+ 内置扩展清单/manifest 门禁。

## 侧车通用规则

### Linux 系统通知侧车（`linux-notification-host.mjs`）

- **定位**：仅操作系统桌面通知宿主，与 Windows `windowsToastHost` 同级；**不是 pi↔PiDeck 通道**，不承载 pi 事件、prompt、工具、模型快照或任何会话 JSONL 读写，也不新增 IPC。统一入口为 `src/main/notifications/systemToastHost.ts`（Windows → `windowsToastHost`，Linux → `linuxToastHost`，其它平台 → 原 Electron `fallbackShow`）。
- **为什么不能用 Electron `Notification.show()`**：Electron 在 Linux 的 `LibnotifyNotification::Show()` 同步调用 libnotify `notify_notification_show`，libnotify 经 D-Bus `org.freedesktop.Notifications` 同步等待服务返回（GDBus 默认超时 25s），期间主进程 UI 线程冻结（实测慢 3.5s 的通知服务每次卡 3.5s）。因此 **Linux 分支禁止回退 Electron `Notification`**，失败只回调 `onFailed` 记日志并走熔断，由应用内提醒兜底。
- **实现**：侧车作为独立 Node 进程（`process.execPath` + `ELECTRON_RUN_AS_NODE=1`，随包脚本走 `extraResources`）运行，使用 Node 原生 `net` 直连会话 D-Bus（`DBUS_SESSION_BUS_ADDRESS` 的 `unix:path=` / `unix:abstract=`，缺省回退 `$XDG_RUNTIME_DIR/bus`），自包含 D-Bus 二进制帧编解码，**不依赖 libnotify、`gdbus`、`notify-send` 等外部程序**，也不 spawn 任何孙进程。
- **协议（stdin/stdout NDJSON，`protocolVersion: 1`）**：
  - 主进程 → 侧车只接受 `{ type: "show", id, title, body, actionLabel }` 与 `{ type: "stop" }`；D-Bus destination/interface/path/member 全部在侧车内写死为 `org.freedesktop.Notifications`（与连接总线的 `Hello` / `AddMatch` / 能力探测 `GetCapabilities` 走总线接口），**拒绝任何调用方指定 D-Bus 目标或方法名**，禁止扩成通用 D-Bus 桥。标题/正文在入口与侧车双重截断，单行上限 64 KiB。
  - 侧车 → 主进程只输出 `ready` / `shown` / `failed` / `activated`（default action 点击）/ `closed`（通知关闭清理点击回调）/ `fatal`；stdout 之外不写业务数据。
- **生命周期与降级**：侧车异步收发 D-Bus，`Notify` 单请求超时 2s（迟到回执按 serial 忽略，不牵连并发请求；超时后迟到的通知若随后出现在桌面上，其点击不路由）；主进程 boot 超时 5s、请求结算兜底 3.5s（兜底超时杀侧车并结算未决请求，下一条重建），连续失败 3 次冷却 30s（冷却内不 spawn、直接回调 `onFailed`，不延长冷却）。每个请求回调恰好一次；已 `shown` 的通知只保留有界点击回调（上限 64），收到 `closed` / `activated` / 进程退出即清除（已 `shown` 的通知在宿主退出时不重弹、不报失败）。侧车带父进程 ppid 看门狗、stdin 断开即退；应用退出经 `quitCleanup` 的 `system-toast-host` 项调用 `stopSystemToastHost()` 清理 Windows 与 Linux 两侧宿主（会话结束不销毁应用级宿主，与 Windows toast host 一致）。Linux 门控不再用 `Notification.isSupported()` 绑定 libnotify 是否加载成功（`isSystemToastSupported` 在 Linux 返回 true，无总线/无守护进程时由侧车快速失败 + 熔断）。
- **守卫测试**：`tests/linuxToastHost.test.mjs`（主进程协议、超时、熔断、点击/关闭清理、禁止 fallbackShow、路径与 env 消毒）、`tests/linuxNotificationHostScript.test.mjs`（D-Bus 编解码、地址解析、真实脚本与模拟守护进程端到端、超时迟到回执与点击信号）。Linux 真机验证使用真实 `dbus-daemon` + PyGObject 模拟 `org.freedesktop.Notifications` 服务 + Electron 43 对照基线。

### DSH 私有 runner 的 Node 模式

DSH host 的 `utilityProcess` fork 继续剔除父进程的 `ELECTRON_*` 和 `NODE_OPTIONS`；host 启动后、加载 DSH 模块前，只在 Windows/Linux 主动设置自己的 `ELECTRON_RUN_AS_NODE=1`。DSH 0.2.1-rc.5 的私有 runner 使用 `process.execPath`，Linux 的 systemd scope 启动环境也从 host 环境派生；Electron 可执行文件缺少该标记会按 GUI 模式启动。该标记经 DSH 环境清理保留，允许私有 runner 以 Node 模式引导；它也会被目标命令继承，目标命令若启动 Electron GUI 需显式移除。不得为此转发其他 Electron/Node 注入变量、修改 DSH runtime 包或绕过 systemd scope/沙箱。守卫：`tests/hideChildConsoles.test.mjs` 的 Windows/Linux 设置、还原与真实 `scrubbedParentEnv()` 透传测试。

### SSH helper 的文件正文通道（SFTP spool）

项目文件正文只走 SFTP 暂存（`<deployRoot>/upload-spool/<uploadId>.part`），不放进任何 SSH 命令行：单条远端命令上限仍是 8192 字符，正文膨胀不应靠拆命令解决。helper 的 `fs.uploadPrepare` / `fs.uploadCommit` 只承担两种发布语义：`policy: "create"` 只新建（`FILE_UPLOAD_TARGET_EXISTS` 拒绝覆盖），`policy: "replace"` 是**调用方读到的 revision 的比较交换**（`expected` 带 mode/size/dev/ino/uid/gid/mtimeNs/ctimeNs/digest，不符或目标消失即 `FILE_UPLOAD_SOURCE_CHANGED`，一个字节都不改）。rename 之后才发生的失败一律 `FILE_UPLOAD_COMMIT_UNCONFIRMED`，**不自动重放**，调用方重新读回核对。暂存目录名与 `.pideck-put` 临时名是同用户保留命名，不当用户文件处理。当前 helper 版本 1.39.0；新增写语义必须先改本文档并同步版本与 artifact 摘要 pin。

#### SSH helper 的 `git.discard` 与 intent-to-add

`git.discard` 的入参（`path` + `group` + `expectedRevision`）与回执形状不变。`group: "workingTree"` 且目标条目 porcelain `xy === " A"`（intent-to-add，即面板里的 `GitStatus.INTENT_TO_ADD`）时，语义从「恢复工作区文件到 index 版本」改为「放弃这个新文件及其 index 占位」，返回 `mode: "removed"` 与非空 `recoveryRef`：

- 先沿用原路径把文件原始字节（`hash-object --no-filters`）写入 `refs/pideck/recovery/<stamp>` 并回读校验，快照未确认前不动 index 或工作区；
- 在同一个已持有的 `.git/index.lock` 内，把真实 index 复制到私有 index 文件并只移除该路径，逐条核对其余 index 条目（含其他 ITA 占位与已暂存内容）完全不变，核对 `.git/index` 快照未变后写入 `index.lock` 并原子 rename 到 `.git/index`；
- 然后核对目标文件 inode 身份未变再 `unlink`，最后复查真实 index 不含该路径、其余条目与私有副本一致、HEAD 与配置 gates 不变。

普通 tracked 工作区修改（非 `" A"`）仍按原语义恢复到 index 版本并返回 `mode: "restored"`，不改动 index 内容。helper 写程序改动必须同批提升 `REMOTE_HELPER_ENTRY_VERSION`（inline `VERSION` 同步）、更新 `REMOTE_HELPER_ENTRY_SHA256` 与变更文件的 artifact SHA pin、同步测试中的冻结 SHA/版本断言，bundle 内容寻址会在下一次连接时自动部署新 bundle。守卫测试：`tests/remoteGitDiscard.test.mjs`（Linux 真实部署 helper 进程 + 真实 Git，跑 `remoteGitDiscard` 全套）。

### SSH 会话历史就地维护（`session.maintain`）

远端会话 JSONL 的编辑 / 删除 / 重发**不再整文件下载再上传**（旧链路每 4 KiB 一条命令、整文件上界 256 KiB）。主进程只发一次宿主级请求 `session.maintain`：会话路径、操作、有序 id 候选（≤3）、新正文、`allowedRoots`（只有目标文件自己的目录）、读到的 revision 与限额。约束与禁止项：

- **路径**：renderer 不提交路径也不提交代码；主进程按已登记 locator + 既有 `resolveRemoteSessionPath` 解析，远端再校验「父目录 realpath 等于自身、文件是 no-follow 普通文件、realpath 位于 allowedRoots 内」，且要求调用方就是文件所有者（否则 `PERMISSION_DENIED`）。
- **并发**：revision（身份 + 摘要）是 compare-and-swap，在发布前再验一次；不符即 `SESSION_MAINTAIN_FILE_CHANGED`，目标文件一个字节不改。rename 之后的任何失败是 `SESSION_MAINTAIN_COMMIT_UNCONFIRMED`，必须重新读回核对，**禁止自动重试**。
- **语义**：edit/delete 追加 pi 原生 `context_edit`，resend 改写为同形状 `deleted` 墓碑，把目标子树移出上下文并回传有界草稿；未改动的行逐字节保留（含原行尾）。重发草稿超过单次回传上限时历史**不改**，报 `SESSION_DRAFT_TOO_LARGE`，不得谎报成功。
- **边界**：这是受约束的文件域，不是通用桥；不允许调用方指定任意路径、其他用户文件或把 `allowedRoots` 扩成 `$HOME`。能力在非 Linux 远端不上报。守卫测试：`remoteSessionMaintainScope` / `remoteSessionHistoryWrite` / `remoteSessionWriteGuard` / `remoteHelperEntry`。

### SSH 配置 helper 的固定文件域

配置编辑只走既有 SSH helper 控制连接：`config.read` / `config.patch` / `config.replace` 仅接受 models/settings/trust/mcp 文件键，不接受路径或代码。`config.replace` 与 patch 使用同一版本检查、脱敏、大小上限、原子替换及读回确认；源文件编辑的密钥保留/同文件位置复制在远端完成，密钥原值不回传。`config.readAuth` 只回派生认证状态；专属 `config.replaceAuth` 按版本提交条目集合，允许新 API key、主机内保留/复制和删除，禁止返回原凭据或录入 OAuth token，auth 不加入通用文件白名单。模型清单复用 pinned SSH 的固定 `pi --list-models` 命令，不增加 pi 宿主桥。守卫见 `remoteConfigDocument`、`remotePiConfigBackend`、`remoteConfigContract`、`remoteConfigEditor` 与 `remoteAuthEditing` 测试。

### SSH 用户资源管理

技能、提示词和扩展管理复用既有 SSH 控制连接的专属 `resources.*` 域，每一层只管理自己的固定根：

- **全局层**（默认，`scope` 缺省）：`~/.pi/agent/skills`、`~/.agents/skills`、`~/.pi/agent/prompts`、`~/.pi/agent/extensions`（该主机本身）。
- **项目层**（`scope: "project"` + 已登记 `projectId`）：`<项目根>/.pi/skills`、`<项目根>/.agents/skills`、`<项目根>/.pi/prompts`、`<项目根>/.pi/extensions`，项目根就是该 helper 进程启动时的 `--root`。

- **作用域必须显式**：`scope` 是请求字段而不是从路径推断；漏传即全局层。同一 `{ root, path }` 引用在两层指向不同文件，因此「项目页误写全局文件」是不成立的（2026-11 项目管理弹窗曾把远端项目送进本机项目资源管理器，四个页签均报 UNSUPPORTED_PROJECT_LOCATION）。
- **项目 id 不是路径**：主进程只接受已登记项目 id，经项目 catalog 解析出 host + canonical root，并复核 host 与 locator 一致；路径、兄弟项目、主机全局层都不能由渲染层指定。项目层请求走 `withProjectSession`（整段持主机锁），两个项目不会在帧之间串根。
- **项目设置同源**：项目层读写 `<项目根>/.pi/settings.json`，复用同一份 config scope（同一套版本校验、原子替换、密钥脱敏）；`resources.toggleInherited` 只写该项目的 `±<绝对路径>` 原生规则，不碰主机全局设置。内置扩展启停（`resources.builtin`）与 Pi 包操作（`packages` / `skillsInstall`）是主机级动作，项目层直接拒绝。
- 资源正文读写、创建、改名、删除与启停均校验资源引用、链接、大小和版本；删除移入该主机受控回收目录。Pi 包操作只能由主进程构造固定的 list/install/remove/update argv，使用已探测的主机 Node/Pi 与 pinned SSH，带时限、脱敏和结果核验；用户点击安装/卸载/更新即授权该次动作，禁止后台安装或自动重放不确定写入。远端失败不得转向本机资源管理器。远端扩展页另行呈现可注入 SSH 的 PiDeck 内置扩展，其开关明确标示为本机与全部远端会话共享：它们复用宿主的 `removedBuiltInExtensions`，不是远端主机配置；只允许全局页调用既有内置扩展开关，项目页只读，不暴露宿主文件路径或更新器。pi 原生内置扩展使用远端主机自己的 `resources.builtin` 设置，远端项目页不冒充支持项目层写入。
- 远端内置面板核对：本机 pi 1.6.0 的 `DefaultPackageManager.resolve()` 与远端摘要在默认、`!` 通配、精确 `+`/`-` 冲突等六组全局规则下结果一致；远端写入与项目层拒绝由 `tests/remotePiManagement.test.mjs` 覆盖。此证据不代表所有 pi 版本或远端 UI 已实机验收。
- **远端 MCP 也分两层**：主机层管理 `~/.pi/agent/mcp.json`，项目层管理 `<项目根>/.pi/mcp.json`。config 域在项目层**只**接受 `mcp` 这一个文件键（models/settings/trust/auth 是主机文件，项目层返回 `CONFIG_PATH_UNSUPPORTED`）；`pi mcp list/login/logout` 以项目根为 cwd 执行，凭据仍落主机 `~/.pi/agent`；项目 id 未知、跨主机或与当前页不符一律拒绝并给可读引导（`REMOTE_MCP_PROJECT_SCOPE_UNSUPPORTED`），不回退主机全局层。配置页与项目管理页共用同一套 MCP 表单（本机 / SSH 主机 / 远端项目三种作用域），只有 WSL 仍按文件编辑——发行版里的 `pi mcp` 只能在该发行版内运行。
- 范围与门禁见 `ssh-config-management-plan.md`，守卫为冻结资源 helper、主进程路由和远端资源编辑行为测试（项目层见 `tests/remoteProjectResources.test.mjs`）。

- 所有随包 sidecar 必须列进 `extraResources`，stdout 只放协议数据（日志走 stderr 或主进程 logger）。
- 宿主侧必须结算：boot 超时、单 run 超时、进程意外退出、显式 cancel——每个请求的回调恰好一次。
- 每个 sidecar 在退出清单里登记清理名；stop / restart / 删会话 / 应用退出都要有对应注销路径。
- 新增例外通道或新增 `pideck-cua` 工具，必须**先改本文档**（用途、审批归属、禁止项、守卫测试），再改代码。
