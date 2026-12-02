# PiDeck 多 Agent 编排：技术选型与完整实现方案

> 调研日期：2026-12-02。状态：待实施设计，不代表下文模块、API、数据库或界面已经存在。
> 适用范围：当前 Go / NSGo 桌面宿主，以现有 pi RPC 和 ACP 后端执行 agent；Web、Android、iOS 继续通过宿主 HTTP API 使用能力。
> 决策目标：充分利用 Go 的并发、类型、进程和测试能力，以及 NSGo 的响应式状态、原生控件、流程图和跨端复用能力，同时保留现有会话、权限和存储边界。

## 1. 结论与交付边界

推荐技术栈：**Go 宿主内嵌编排内核 + 现有 pi RPC / ACP 会话适配器 + SQLite 事务存储 + Git worktree + NSGo 原生工作流界面 + MCP 协调者工具**。

编排内核负责依赖、派工、资源限额、状态转换、持久化、验收和恢复；agent 继续通过自身后端调用模型和工具。协调者 agent 可以提出任务图、请求派工和提交结果，但实际执行必须经过内核的类型校验、权限检查与事务。

基础 MVP（P0–P2）采用预定义 DAG；编码阶段 P3 增加预定义、有限次数的修复回路。动态拆解、嵌套任务、MCP 自主派工在 P5 接入。首版不建立通用分布式工作流平台，也不重新实现 agent 的模型调用循环。

关键决策：

| 领域 | 选择 | 原因 |
| --- | --- | --- |
| 编排运行时 | Go 内嵌、持久化状态机、单一状态修改者 | 直接接入现有会话和应用生命周期，控制并发与副作用 |
| Agent 执行 | 原生 pi RPC 优先；通用 ACP 并列接入 | 保留 pi 能力，同时兼容外部 agent；按能力协商，不强行统一所有行为 |
| 状态存储 | 复用已锁定的 `modernc.org/sqlite`，新增独立数据库 | 需要跨任务、尝试、消息、审批和事件的原子事务；不扩写旧 `tasks.json` |
| 工作区 | 每次写入尝试独立 worktree，依赖间显式物化代码快照 | 避免并行覆盖，并保证后继任务确实看到前驱产物 |
| 结果判定 | 协议结束、产物提交、验收通过分别记录 | agent 的完成声明不是验收证据 |
| 界面 | NSGo 列表、详情、`ui/flow`、现有聊天与 diff 入口 | 利用已存在的原生能力，不新增 WebView 流程图应用 |
| 协调者接入 | 现有 MCP Go SDK；按 run / attempt 授权 | 复用工具传输和权限边界，避免另造 agent 间通信协议 |
| 远程控制 | 扩展现有 HTTP API，首版复用轮询 | 客户端不拥有进程、SQLite、Git 或调度器 |
| 定义格式 | 版本化 YAML，经严格编译生成不可变执行计划 | 适合审阅、导入和复用；不执行任意脚本表达式 |

本次交付是方案文档。真正实施时，新增存储 schema、公共 API、命令模式或依赖的变更，需要先以本方案为基础确认具体影响；当前不修改这些契约。

## 2. 用户场景与完成条件

### 2.1 必须覆盖的场景

1. 并行调研：两个不同后端的 reviewer 并行工作，聚合者只拿到结构化摘要和产物引用。
2. 串行交付：分析 → 实现 → 定向验证 → 审查 → 用户接纳。
3. 并行编码：多个 implementer 在独立 worktree 修改，宿主物化集成快照后运行验证。
4. 人工介入：后端权限、需求选择、冲突处理和接纳产物均可等待用户，关闭页面不丢状态。
5. 停止与恢复：取消贯通任务、后端和本机进程；崩溃后能区分未执行、已结束、结果未知。
6. 跨后端：同一 workflow 可混用 pi RPC 与经过能力校验的 ACP 预设。
7. 跨端查看与控制：手机可查看状态、回答允许的审批、暂停和取消；实际执行留在宿主。

### 2.2 首个可交付版本的验收

- 有可启动的固定 DAG 模板，至少完成一次跨 pi / ACP 的并行只读评审与汇总。
- 同一任务重试产生新的 attempt；旧 attempt 的迟到结果不能结束新 attempt。
- 任意关键事务边界注入崩溃，重启后不会静默重复发送可能已经执行的写入任务。
- 取消后，未确认停止的 writer 不会释放其工作区占用，也不会在同一工作区启动替代 writer。
- worker 正常结束但验证失败，任务不能显示成功。
- 等待输入、重试等待、权限失败、配额不足、结果未知各有明确状态和后续动作。
- 运行详情能跳回实际子会话、查看产物与验证证据，并保留历史尝试。
- 移动和 Web 产物不引入桌面、SQLite 或进程依赖；现有单会话和定时任务不回归。

## 3. 调研范围与工具比较

以下区分“值得参考”和“适合成为运行时依赖”。项目自称 production-ready、支持持久化或提供 Go SDK，都不能单独证明它适合嵌入 PiDeck。此表是对官方文档、仓库说明和本仓库约束的工程判断，不是统一性能测试，也不把所有项目称为成熟产品。

| 工具 / 项目 | 已核验的定位 | 值得采用的设计 | 对 PiDeck 的判断 |
| --- | --- | --- | --- |
| stablyai/Orca | TypeScript / Electron 桌面工具；编排文档仍标 Experimental [S01] | Run / Task / Dispatch 分离、协调者 inbox、消息确认、decision gate | 优先参考产品和任务模型；不复制桌面栈，不把实验性编排当稳定性保证 |
| orca-cli/orca | Go CLI；SQLite、worktree、MCP，区分主工作流与执行尝试 [S02] | 轻量本地执行、持久化任务和 MCP 派工 | 适合作为具体实现样例；需逐项审查恢复和终止语义后才能借鉴代码 |
| Vibe Kanban | Rust 后端、TypeScript 界面，管理多个 coding agent 与隔离工作区 [S03] | 任务 / 执行尝试、worktree、审查和产物交付体验 | 参考编码任务生命周期，不引入第二套桌面宿主 |
| OpenAI Symphony | 官方说明为 engineering preview；以隔离工作区运行 coding agent [S04] | 有界并发、reconciliation、重试、项目工作流策略 | 参考宿主控制循环；它的 issue 驱动模型不是 PiDeck 的完整产品模型 |
| Microsoft Conductor | Python 多 agent YAML 工作流，支持路由、并行和 checkpoint [S05] | 声明式步骤、明确终止条件、checkpoint、人机交互 | 参考定义与可观测性，不为本机进程编排引入 Python 运行时 |
| Zed | Rust 编辑器，通过 ACP 接入外部 agent [S06] | 协议与 UI 分离、权限呈现、外部 agent 会话 | 优先参考 ACP 客户端边界；不是工作流调度引擎 |
| Microsoft Agensh | 多 agent shell；仓库包含 pi RPC 到 ACP 的子集适配 [S07] | 适配器分层和协议兼容边界 | 证明适配可行，也提示不要把子集适配视为完整能力等价 |
| Codex App Server | 官方的富客户端集成接口，具有会话、流式事件和审批语义 [S08] | 请求 / 通知分流、审批、session / turn 关联 | 保留独立适配器的扩展位置；首版不在已有 RPC / ACP 之外新增第三个后端 |
| LangGraph | 图运行时和持久化 checkpoint / interrupt 机制 [S09] | durability、可重放计算与不可重放副作用分离 | 借鉴恢复语义；已有 agent 负责模型循环，无需引入 Python / JS 图运行时 |
| CloudWeGo Eino | Go LLM 应用框架，包含 Graph 和 ADK 编排 [S10] | 类型化图、工具和 agent 组合 | 适合自建 Go 内部 agent；当前主要任务是管理外部会话，暂不引入 |
| Google ADK Go | Go agent 开发工具包，含 workflow agent 能力 [S11] | 原生 Go agent 组合、会话与执行抽象 | 与 Eino 相同：有自建模型 / 工具循环需求时再单独评估 |
| Temporal | Go SDK；完整部署由服务端、持久化等组成 [S12] | durable workflow、activity 重试、取消和版本演进 | 可靠性参照；不要求首版本地桌面运行生产级 Temporal 服务 |
| Restate | 服务端 durable execution，提供 Go SDK；另有 Lite 路线 [S13] | journal、幂等调用、可等待输入 | 不能简单归类为只能重服务；但仍增加独立运行时及接入边界，当前不引入 |
| Dagu | Go 工作流工具，DAG、运行历史、重试和多种执行部署方式 [S14] | 面向运维的运行详情、步骤重跑、持久化执行 | 更适合命令工作流；当前 agent 会话与权限接线仍需自建。许可按实际版本单独审查 |
| Hatchet | Go 服务和 SDK；有 embedded SQLite 模式，但 embedded 仍需单独的 Hatchet 服务 [S15] | 调度、事件、限流和持久化等待 | 不能把 embedded 误解为直接嵌入现有 Go 进程；首版不引入服务边界 |
| go-workflows | Go 工作流库；提供 SQLite、MySQL、Redis 后端，README 标 Experimental [S16] | 嵌入式持久化、显式 activity / workflow | 是最接近的备选；需承担回放约束、依赖演进和现有 session bridge，暂不作为核心 |
| durabletask-go | Durable Task 的 Go SDK；当前 README 为 Beta [S17] | durable orchestrator / activity 模型 | 不是现成的 PiDeck 本地 SQLite agent 运行时，不因名称相似直接选用 |

### 3.1 为什么最终选择有限的自有内核

PiDeck 缺少的是跨会话的依赖、attempt、验收与恢复，不缺 agent 的模型循环、工具执行和聊天 UI。直接引入 Eino / ADK 会增加第二套 agent 抽象；引入服务型引擎会增加部署和故障边界；引入可重放工作流库还需要改造现有会话操作以满足其确定性和 activity 约束。

自有内核的范围必须有限：DAG 编译、状态转换、资源分配、事务命令、恢复核对。模型调用、协议解析、聊天渲染、通用重试库、分布式调度均不重复建设。若范围扩张到任意持久化 Go 协程或跨主机工作流，应重新评估引擎，而不是继续扩写这个内核。

### 3.2 重新选型的触发条件

| 条件 | 行动 |
| --- | --- |
| 产品确定需要多个宿主共同调度、宿主退出后继续执行、跨机器 worker 接管 | 单独设计服务端，重新比较 Temporal / Restate / Hatchet |
| 要在 Go 内部实现模型调用、工具循环、agent handoff，而不是调用现成 CLI | 对 Eino 与 ADK Go 做最小场景验证后选一套 |
| 要让用户编写可持久化的任意程序，而不只是有限 DAG | 重新比较 go-workflows 等 durable library，补回放与升级实验 |
| 只有单宿主的并行评审、编码、审批、验收 | 保持本方案，不提前引入服务或消息中间件 |

## 4. 当前仓库基线与真正的缺口

本地依赖锁定：Go `1.27.3`；NSGo `v0.4.1-0.20261129123930-40d2b3f67a0f`；MCP Go SDK `v1.8.0`；SQLite 驱动 `v1.62.0`；YAML `v3.0.6`。不以本次方案为理由升级它们。[L01]

| 已有能力 | 接线位置 | 实施时的约束 / 缺口 |
| --- | --- | --- |
| pi 独立 RPC 子进程与请求响应匹配 | `internal/workbench/rpc.go`：`piClient` / `startPi` | 复用进程与会话生命周期，不在编排包再启动一个 pi 协议栈 |
| ACP 进程、JSON-RPC、权限与会话 | `internal/workbench/acp.go`、`acp_session.go` | 当前 `session/new`、load / resume 的 `mcpServers` 为空；需新增能力协商与注入 |
| 提交 / 停止回合 | `internal/workbench/session_prompt.go`：`submitTurn` / `stop` | 图线程操作；会话 busy / deleting 等检查必须保留 |
| 回合结束判定 | `internal/workbench/tasks_session.go`：`taskTurnOutcome` | 保留 pi 自动重试中的过渡态；不能用首个 `agent_end` 就判最终成功 |
| 定时任务 | `tasks.go`、`tasks_scheduler.go`、`tasks_session.go` | 旧文件历史限制 200，重启时 running 标 interrupted；不是 durable workflow store |
| 子代理历史投影 | `delegation.go`、`ui_subagent_test.go` | 现有工具回执和通知只是展示依据，不作为新调度器的状态所有者 |
| Git 命令及多 target | `git_process.go` | 尚未找到 worktree 管理层；当前 `gitRun` 自建 Background context，新增路径必须贯通任务 context |
| 本机进程树终止 | `proc_windows.go`：`killTree` | 当前无结果返回；不能把“发过 taskkill”视为“确认全部停止”，也不能外推至 SSH / WSL |
| SQLite 驱动 | `prompts_online.go`、`go.mod` | 现有用途是只读提示词库；新增状态数据库需自己的连接、事务、迁移与备份实现 |
| 应用生命周期 | `app_init.go`、`app_state.go`：`a.lifetime` | 运行归属应用，不归属菜单、工作流页面或临时组件 scope |
| graph bridge | `remote_network.go`：`withUI` | 超时只返回 false，不撤销已投递回调；不能直接拿它保证“启动超时就没启动” |
| 远程同步 | `remote_http.go`、`internal/client/connect.go` | 当前轮询；不要假设已有事件推送或 SSE |

这些路径是设计依据；具体实现前应再核对届时的代码，避免并行开发造成行号和签名漂移。

## 5. 架构与包依赖

```mermaid
flowchart TB
    D[NSGo 桌面工作流界面] --> B[workbench 编排命令与只读投影]
    M[NSGo 手机 / Web 客户端] --> H[现有认证 HTTP API]
    C[协调者 agent] --> P[受限 MCP 工具]
    H --> B
    P --> B
    B --> E[orchestration 状态机与调度器]
    E --> S[Store 接口]
    O[orchstore SQLite 实现] --> S
    B --> O
    E --> X[Executor / Workspace / Verifier 接口]
    B --> X
    X --> A[workbench session bridge]
    X --> G[worktree 与定向验证]
    A --> R[现有 pi RPC]
    A --> Q[现有 ACP]
```

图中的接口箭头表示调用 / 实现关系，实际 Go import 只按下面的边界走，不允许产生循环。

### 5.1 只新增两个包

| 包 | 职责 | 允许的主要依赖 |
| --- | --- | --- |
| `internal/orchestration` | 领域类型、定义编译、状态转换、调度、恢复决策；定义所需接口 | 首版只用标准库；不导入 NSGo、SQLite、workbench、进程或 HTTP 宿主 |
| `internal/orchstore` | 编排数据库、事务、schema migration、查询、备份 | `orchestration`、`database/sql`、已锁定 SQLite 驱动；桌面 build tag |
| `internal/workbench` 新增文件 | 组合上述对象；session / permission / Git / UI / MCP / HTTP 适配 | 允许新增对前述两包的依赖；保持既有宿主边界 |
| `internal/remotewire` 新增 DTO | JSON 请求、快照和错误码 | 标准库，不引用领域或桌面包 |
| `internal/client` 新增文件 | 通过 HTTP 展示和控制，映射 DTO 到 NSGo signals | 不导入 orchestration runtime、orchstore、workbench、SQLite 或 os/exec |

新增包时同时修改 `ARCHITECTURE.md` 和 `internal/architecture/structure_test.go` 的依赖表。`orchstore` 和所有新增 workbench Go 文件（包括受仓库规则约束的测试）使用排除 `js`、`android`、`ios` 的 build tag。领域包本身可跨平台编译，但不意味着手机承载调度。[L02]

### 5.2 每个事实只有一个所有者

- workflow / task / attempt / inbox / approval / 验收结果：编排内核负责修改，SQLite 提供持久化权威记录。
- 某个真实聊天回合是否仍在运行：继续由现有 `turn.running()` 和后端会话生命周期判定；内核不能另起一套会话 busy 标记。
- `attempt.running` 仅表示编排步骤尚未解决，不替代聊天回合事实。启动中、等待输入、验收中都可能没有正在生成的聊天 token。
- NSGo signals 是界面可观察状态的单一投影；通过带 revision 的快照更新，组件构造不修改持久化领域状态。
- session transcript 仍由原后端和现有归档层拥有；数据库只存 SessionRef 与受控结果摘要，不复制完整聊天作为第二真相源。

## 6. 领域模型、标识与状态机

### 6.1 核心对象

| 对象 | 要点 |
| --- | --- |
| WorkflowDefinition | `schemaVersion`、模板 ID、步骤、依赖、输入 / 输出 schema、检查策略；运行时保存定义快照与 hash |
| Run | 一次目标执行；project / target、base commit、配置快照、状态、revision、截止时间、预算 |
| Task | DAG 的逻辑步骤；role、kind、needs、workspace 规则、结果要求、当前 attempt、失败传播策略 |
| Attempt | 一次实际执行；`attemptID`、序号、fence、session / turn、工作区、时间、后端结束原因、验收状态 |
| SessionRef | backend / preset / PiDeck session ID / backend session ID / turn ID；不存凭据 |
| Artifact | 宿主管理的文件 / patch / commit / 结构化结果；路径、hash、大小、schema、来源 attempt |
| InboxMessage | 任务结果、输入请求、升级、状态提示；message ID、来源 attempt、消费 / ack 信息 |
| Approval | 独立持久化决策；绑定操作、输入 hash、attempt fence、有效期、授权者来源 |
| Event | 单调序号的结构化审计事件；带实体 ID、revision、request ID、原因与时间 |
| EffectIntent | 事务提交后的外部操作意图：启动、停止、worktree 准备、验收、产物物化 |

命名使用 Run / Task / Attempt。Orca 的 Dispatch 与这里的 Attempt 对应，但 UI 对用户显示“第 N 次尝试”，避免和旧定时任务 `taskRun` 混淆。[S01]

### 6.2 状态

Run：`queued → running ↔ paused`，以及 `waiting_input`、`recovering`、`succeeded`、`failed`、`cancelled`。

Task：`pending → running → verifying → succeeded`；分支为 `waiting_input`、`retry_wait`、`outcome_unknown`、`failed`、`cancelled`、`blocked`、`skipped`。

Attempt：`prepared → starting → running → agent_finished → verifying → succeeded / failed`，另有 `waiting_input`、`cancelling`、`cancelled`、`timed_out`、`interrupted`、`outcome_unknown`。

规则：

1. ready 是调度条件：依赖满足、Run 可调度、资源可用、策略允许；不要再持久化一套容易过时的 ready 队列真相。
2. `agent_finished` 只确认协议回合结束；没有必需产物或检查结果，不能进入 succeeded。
3. Run paused 仅停止新派工，已运行任务继续；用户要停止当前任务时使用 cancel。UI 必须解释这一区别。
4. 等待权限 / 用户决策时，仅当 adapter 能确认整个 turn 已阻塞、不再生成，才释放模型执行槽；无法确认则继续计数。进程、内存和工作区仍计数。审批答案先持久化，重新取得模型槽并核对请求后才递交后端；等待时显示“已批准，待恢复”。
5. `outcome_unknown` 会阻塞相关依赖，不得被“自动重试”掩盖。
6. 依赖失败默认使下游 blocked；仅声明为 `always` 的收尾 / 汇总步骤可运行，且不能将失败 Run 汇总成成功。
7. 终态不可被迟到通知回写；重试创建新 attempt，不修改旧尝试的历史证据。
8. task 的成功是当前有效 generation 下有效 attempt 的成功。修复只能通过第 12 节的显式代次转换重算下游；普通重跑创建新 Run，不能悄悄沿用旧产物。
9. Run 仅在没有正在执行或可安全派工的工作、且剩余推进需要人工输入时显示 waiting_input。一个任务待审批不会暂停其他独立 ready 任务；存在活跃工作时 Run 仍为 running，并显示待输入数量。

### 6.3 必须进入数据库的标识

`runID + taskID + attemptID + attemptFence + requestID` 是控制操作的基本关联键；消息另有 `messageID`，外部效果另有 `operationID`。协议层 request ID 不是业务幂等键，不在重连后复用其语义。

Run 保存 `revision`。修改性请求带 `expectedRevision`；重复 request 返回第一次确认的结果，revision 冲突返回 409 与最新 revision。重复请求的 body hash 不同则拒绝，不能把同一个 request ID 用于不同动作。

## 7. Go 运行时与并发设计

### 7.1 一个状态修改者，多个受限执行器

每个应用宿主一个 Engine 事件循环，拥有所有可调度 Run 的状态索引、依赖图和资源配额。只有它提交状态转换事务。耗时动作在受限 goroutine 中执行，再将不可变结果发送给 Engine。

- `context.Context` 从 `a.lifetime` 派生到 Run、attempt、Git、验证命令和协议调用。
- app scope 持有 Engine；页面切换和菜单关闭不取消 Run。
- goroutine 只处理网络、进程、Git、文件、数据库查询和计算；不能直接读取或修改 NSGo signal。
- 对独立短期 I/O 可复用已有 `x/sync/errgroup`；单个业务任务失败由状态机处理，不让 fail-fast group 意外取消所有并行任务。
- 所有长生命周期 goroutine 有关闭路径，不能把 Context.Value 当作全局对象容器。

初始限制作为内部常量并写入 Run 快照，先不增加大量设置项：总活跃 agent 4；同项目 writer 2（独立 worktree）；单 Run 最多 32 个逻辑任务；单任务最多 2 次执行尝试；动态分解深度最多 2。实际后端配额可以将并发进一步降低。这些是建议起点，需通过定向压力测试校准。

需要分别统计“活跃模型回合”“已启动进程”“writer 工作区”“正在运行的验证命令”。输入等待按第 6.2 节决定能否释放模型槽，恢复前必须重新申请；输入答案排队也受 deadline 约束。资源申请按固定顺序完成，失败全部退还，避免持有一个资源再无限等待另一个。

### 7.2 会话桥接避免图线程阻塞和迟到启动

新增专用 `sessionExecutor`，复用 `taskSession` 类似的准备方式和 `submitTurn`，但不把当前 `withUI` 超时当作取消保证。

启动流程：

1. Engine 事务写入 Attempt 与启动意图，随后创建专属于该 attempt / fence / launch generation 的启动许可。全 Run revision 用于外部命令的并发控制，不用于否定一个未变化的 attempt 启动资格。
2. adapter 在后台准备 preset / persona / workdir，携带不可变输入和启动许可投递 `cx.Post`。graph 不直接读取 Engine 的可变索引。
3. 启动许可只有 pending → claimed 或 pending → revoked 两种原子竞争。graph 在接触会话前领取；取消 / 超时先撤销成功则禁止启动。许可是内存交接保护，不替代数据库中的 attempt 状态和意图。
4. 若领取先发生，后来的取消按“可能已启动”处理，进入停止与结果核对流程。graph 在创建 session、提交 prompt 前仍检查 Context 和应用身份；检查与提交之间的竞争不能被报告为“确定未发送”。
5. prompt 已发送后失联，或无法证明是否发送时，记录 outcome_unknown；只有得到明确未发送证据才允许安全重试。适配器及时回报实际 session / turn，供取消方收尾。
6. 观察回合的逻辑运行在 graph 上，沿用现有自动重试与 settled 语义；只发布实际匹配的 session / turn / generation 结果。

图线程不能因事件队列满而阻塞。每个活跃 attempt 使用容量为 1 的一次性完成槽，确保终态只发布一次；后台 relay 再把结果送入 Engine 的有界控制通道。进度采用按 attempt 合并的 latest-value 槽。输入请求采用有界、按 input ID 去重的槽位；容量耗尽时向后端明确失败或暂停该 attempt，不能静默丢弃权限请求。

关键状态事件不丢弃；token / 短时进度可合并。Engine 不把每个 token 写入数据库，完整流式文本仍走原会话路径。

### 7.3 接口草案

以下是边界示意，实施时以最小可测试接口落地，不为未来后端提前扩张。

```go
type Executor interface {
    Start(ctx context.Context, spec AttemptSpec) (Execution, error)
    Reconcile(ctx context.Context, record AttemptRecord) (ReconcileResult, error)
    RespondInput(ctx context.Context, input InputBinding, answer Decision) error
}

type Execution interface {
    Done() <-chan ExecutionResult
    Cancel(ctx context.Context) error
}

type Store interface {
    Apply(ctx context.Context, command Command) (CommitResult, error)
    LoadRecovery(ctx context.Context) (RecoverySnapshot, error)
}

type WorkspaceManager interface {
    Prepare(ctx context.Context, spec WorkspaceSpec) (WorkspaceRef, error)
    Inspect(ctx context.Context, ref WorkspaceRef) (WorkspaceStatus, error)
}
```

接口返回普通 Go 值，不返回 NSGo proxy / signal。进度和输入订阅作为 adapter 的专门通道接入，不把所有消息塞进无类型 `map[string]any`。

## 8. RPC / ACP 适配与能力协商

RPC 与 ACP 都是控制现有后端的方式，不负责整个工作流的 durable 调度。不要为了界面统一而把原生 pi RPC 先套一层 ACP。[S06][S07][S18]

| 能力 | pi RPC adapter | ACP adapter | 缺失时的行为 |
| --- | --- | --- | --- |
| 开始 / 观察一个 turn | 复用现有 submit / session events | initialize → new / load → prompt 与 update | 缺少最小运行能力则拒绝派工 |
| 恢复会话上下文 | 使用现有私有 session 引用 | 检查 load / resume 支持 | 只能创建新 attempt，不声称恢复原进程 |
| 取消 | clear queue / abort 与进程生命周期 | `session/cancel` 加有界停止等待 | 超时后进入终止升级，未确认停止时保留占用 |
| 权限 / 输入 | 原生 UI / 扩展请求 | request_permission 与实际支持的输入扩展 | 不支持所需输入类型则预检拒绝或进入明确人工路径 |
| 注入 MCP | 扩展中已有 `registerMcpServer` 先例 | 根据 MCP capabilities 选择 HTTP / stdio | 未实现注入的 backend 不作为动态协调者 |
| 强制结构化输出 | 视后端实际能力 | 不假定 ACP 保证 JSON schema | 宿主校验结果；必要时一次有界纠正，否则失败 |
| token / cost | 实报优先 | 可能没有统一计费数据 | 显示 unknown / estimated，不提供虚假的精确预算保证 |
| 严格只读 / 工具拦截 | 仅承诺已验证的宿主工具约束 | 取决于具体后端 / 执行环境 | 不把提示词只读当安全沙箱 |

能力记录使用 supported / unsupported / unknown，并标明来自握手、预设声明还是已验证探测。unknown 不满足严格要求。每次运行保存后端版本和能力快照；切换后端必须生成新 attempt，并重新检查策略。

ACP 的 `initialize` 解析需扩展到实际使用的能力；在 new / load 时注入与本次 Run 绑定的 MCP servers。不要把一个 agent 的权限选项名映射到所有 agent。既有 preset 和旧会话保持兼容，不借机整体重写协议客户端。

Go ACP SDK 可作为后续减少协议维护成本的候选，但先按官方 SDK 索引区分维护主体和协议覆盖；不在首版为了“全 Go”重写已经工作的 ACP 客户端。[S18]

## 9. 持久化、事务与文件布局

### 9.1 为什么用 SQLite

编排需要一次原子提交同时完成“尝试状态变化、输入决策、事件、外部效果意图、幂等回执”。单个不断增长的 JSON 文件难以表达这些约束；独立 SQLite 文件更适合事务、索引和局部查询。

复用已有驱动，不新增 ORM。现有提示词数据库以只读 / immutable 方式打开，不能直接复用其 DSN。当前驱动 changelog 对应 SQLite 3.54.1；实施时仍检查运行时 `sqlite_version()`，并按官方说明核对 WAL 修复与限制，不凭 Go 模块名推断 SQLite 能力。[L01][S19]

建议连接设置：写连接 `MaxOpenConns(1)`，由 Engine 串行写；只读查询池上限 2，事务短且及时关闭 rows。使用 WAL、`foreign_keys=ON`、有界 busy timeout（初始 5 秒）和 `synchronous=FULL`；这些连接级设置通过受控连接初始化逐一保证，不能只在一个随机池连接上执行一次。

数据库放本机应用数据目录，不放 SSH / WSL 工作目录、网络共享或云同步目录。WAL 不用于跨主机共享数据库。备份不能仅复制正在运行的 `.db` 主文件。[S19]

### 9.2 新增布局

```text
<app-data>/orchestration/
  state.db
  definitions/                  # 应用导入 / 管理的版本化模板
  runs/<run-id>/
    artifacts/<artifact-id>/    # 原子落盘的宿主管理产物
    logs/<attempt-id>/         # 有上限的运行与验证日志
    manifests/                 # 定义、能力和输入快照
  backups/                     # 受保留策略约束的数据库备份

<host-local-workspace-root>/<project-key>/<run-id>/<attempt-id>/
                                 # 独立 worktree，不放入用户主工作区
```

根目录由现有 store 管理；项目目录和数据库中不写凭据。POSIX 使用受限权限，Windows 使用应用数据目录访问控制，不把 `0600` 宣称为跨平台 ACL。

### 9.3 schema v1 的逻辑表

| 表 | 关键字段 / 约束 |
| --- | --- |
| `workflow_runs` | run ID、definition hash / snapshot、project / target、base commit、state、revision、limits、deadlines |
| `workflow_tasks` | run / task ID、kind / role、spec、generation、current attempt、state；唯一 `(run_id, task_id)` |
| `task_dependencies` | 前驱 / 后继、条件；外键约束；编译时拒绝环和未知节点 |
| `task_attempts` | attempt ID、task ID、number、generation、fence、session ref、workspace ref、结束原因、验证状态；唯一 `(task_id, number)` |
| `workspaces` | ID、规范路径、repo identity、base / head commit、owner attempt、状态、清理许可 |
| `artifacts` | ID、来源 attempt / generation、kind、受控相对路径、hash、size、schema、可用性；代码附 inputTree / outputTree / 精确前驱引用 |
| `inbox_messages` | message ID、来源 attempt / fence、内容引用、consumer、ack、投递次数 |
| `approvals` | approval ID、类型、操作和输入 hash、fence、状态、回答来源、有效期 |
| `run_events` | `(run_id, seq)`、实体、revision、事件类型、request ID、时间、受限 payload |
| `effect_intents` | operation ID、attempt、效果类型、payload hash、pending / executing / done / unknown |
| `command_receipts` | 调用者 scope、history generation、request ID、body hash、结果；唯一 `(scope, history_generation, request_id)` |
| `host_lease` | owner instance、epoch、heartbeat；用于诊断和拒绝旧宿主结果 |
| `schema_migrations` | 版本、校验和、完成时间；不复用旧 config 的版本号 |

尝试状态、事件、意图和命令回执在同一事务提交。artifacts 文件先在宿主目录临时写入并校验、原子 rename，再在事务中引用；崩溃留下的未引用文件由保留期后的核对清理处理。数据库中引用的文件缺失或 hash 不符时标 artifact_unavailable，不能继续下游。

这是逻辑 schema，不是已经执行的迁移。具体 DDL 与索引在第一阶段以查询和恢复测试确定，避免提前建立未使用字段。

### 9.4 单实例、幂等与外部效果

- 宿主启动先取得 orchestration 专用 OS 文件锁，再打开写库；第二实例可以只读展示，但不能因 lease 过期直接抢占执行。
- lease / epoch 拒绝旧宿主状态更新；它不能阻止一个旧子进程继续写文件，必须同时核对进程和工作区。
- command 事务成功后才执行 effect intent。对外部操作的保证是“持久化意图 + 去重 + 恢复核对”，不是任意外部副作用的 exactly-once。
- effect 被标 executing 后崩溃，不能简单改回 pending 重做。先根据会话、进程身份、worktree 或 operation 产物判定；不能确认则 unknown。
- HTTP / MCP 超时后，调用方以同一 request ID 查询回执。只对确认未执行的操作重新提交，不能新生成 request ID 盲目再发。

## 10. 崩溃、断线、取消与恢复

### 10.1 启动 reconciliation

先取得写锁、校验 schema 与数据库完整性，再加载非终态 Run。暂停新派工，逐项核对：

1. 普通崩溃恢复中、确认数据库历史未回退的 pending 意图：重新检查前置条件后可以执行。备份恢复必须改走第 21.2 节的隔离流程，不能套用这一判断。
2. executing 启动意图：核对宿主 instance / epoch、SessionRef、受控 session 元数据和产物；禁止仅凭 PID 判断是同一进程。
3. 后端 turn 有持久化最终结果：补记 agent_finished，再按证据重新开始或完成验收。
4. 只有聊天历史、没有明确结束证据：标 interrupted / outcome_unknown，不自动重发原 prompt。
5. 会话可 load / resume：可用于查看和恢复上下文，不据此推断此前的外部操作未发生。
6. 旧 writer 是否仍存在无法确定：保留其 worktree、锁和资源占用。可以准备新目录，但不能因此启动替代 attempt；必须先完成副作用核对，或由用户在明确看到重复执行风险后另行授权。未知状态不会因目录独立而解除。
7. 所有恢复决策持久化后，Run 才离开 recovering，开始调度安全步骤。

首版不让后端跨应用退出持续运行。正常退出先关闭派工入口，持久化停止 / 中断意图，有界停止后端与本机进程，落盘最终可确认状态，再关闭数据库；生命周期接线需在 graph / app scope 失效前启动该流程。若 `a.lifetime` 已取消，使用独立、有短 deadline 的 cleanup Context，仅允许停止与落盘，禁止派工；不能用已取消的 Context 写库后假定成功。系统睡眠或异常退出仍按上述流程恢复。

### 10.2 失败分类

| 故障 | 状态与处理 | 可自动重试范围 |
| --- | --- | --- |
| 调度前配额不足 | pending，说明等待的资源 | 等资源释放 |
| 初始化前连接 / 进程启动失败，证明 prompt 未发送 | attempt failed | 按策略在新 attempt 重试 |
| 已发送 prompt 后连接断开 | outcome_unknown | 先核对，不能直接重发 |
| 模型限流且后端自己仍在重试 | 保持原 attempt 运行，显示 retry progress | 不启动宿主第二层重复重试 |
| 权限 / 人工决策待答 | waiting_input，持久化 input ID | 不自动批准 |
| 后端正常结束但结果不满足 schema | agent_finished 后验证失败 | 仅策略允许时创建新的纠正 attempt，计入任务总尝试数；不在旧 attempt 内隐藏追加 prompt |
| 定向验证失败 | attempt failed，保存日志和退出码 | 仅有显式修复回路时创建新 attempt |
| cancel 后未确认停止 | cancelling → outcome_unknown 或需要人工处理 | 不释放相关 writer 占用 |
| DB busy / 磁盘满 | 暂停派工、显示存储错误 | 有界存储重试；不继续产生无记录副作用 |
| 产物丢失 / 校验失败 | artifact_unavailable，下游 blocked | 重新生成必须是新的受控尝试 |
| 合并冲突 | waiting_input，保留集成 worktree | 不自动修改用户主工作区 |

### 10.3 取消与超时

取消链：Run cancel → 禁止新派工 → attempt Context cancel → 协议取消 → 清队列 / 有界等待 → 本机进程树终止 → 实际停止确认 → 释放资源。

本机进程通过现有平台入口扩展为可报告结果的操作，并检测 PID 的创建身份，避免 PID 复用。Windows 的 taskkill 请求成功不等于全部后代已停止。WSL / SSH 必须有可验证的远端 process group / supervisor 机制，首版 writer 不对这些 target 承诺自动清理；能力不足则拒绝无人值守写入。

分别设置运行总 deadline、后端启动 timeout、等待输入 deadline、取消 grace 和验证 timeout。总 deadline 使用持久化绝对时间，防止重启后无限延长；UI 使用 `cx.Now()` 计算可见时长。睡眠恢复后重新核对截止时间，不依赖一个被暂停的 ticker 次数。

## 11. 工作区、代码依赖与交付

### 11.1 工作区隔离

- 写入任务始终在宿主创建的专属 worktree，branch / 路径由内部 ID 生成，不直接拼接模型输出。
- 每个 attempt 有独立 worktree；重试不复用上一个未知状态目录。
- 记录 repo identity、规范路径、base commit、当前 head、允许输出范围和来源 attempt。
- 默认以记录的 HEAD commit 建立快照。主工作区有未提交修改时，预检明确显示它们没有进入快照；不自动 stash、reset 或提交用户修改。
- 如果任务必须依赖未提交内容，首版要求用户先明确提供快照 / 提交；后续可增加受控快照功能，但不隐式读取后假装是固定输入。
- 只读研究可使用固定快照。所谓 read-only 角色仍受第 14 节的执行能力约束，不能把 worktree 当作安全沙箱。
- 清理只作用于数据库确认归属、没有活跃进程且已获清理许可的目录；遇到额外文件、dirty 状态或身份不符，保留并提示。

### 11.2 DAG 依赖必须包含代码物化

“任务 B 等 A 结束”不代表 B 的工作区已经有 A 的代码。每条代码依赖都必须指向宿主确认过的 commit / patch artifact。

1. implement-A 和 implement-B 可以从同一 base 并行工作。
2. 每个 writer 结束后，宿主核对实际 diff、变更范围和来源；按本次 Run 已授权的策略封存。代码 artifact 统一表示相对 `inputTree` 的增量，记录 `outputTree`、精确前驱 artifact ID / hash 和来源 generation；不混用累计 patch。宿主计算实际 tree / diff，不能只信 agent 报告的 hash。
3. 后继 review / verify 在专用集成 worktree 中物化完整传递依赖闭包，按计划内确定顺序应用增量，共享祖先按 artifact ID / hash 去重。每个增量以记录的 inputTree 为基线进行受控三方物化，不能把 B 的增量当作包含其祖先 A 的完整快照。
4. 记录 base、应用顺序和输入 hash 构成的 materialization manifest。缺失基线、冲突或无法得到唯一输入 tree 时禁止启动后继，创建持久化决策；不让后继在旧 base 上运行后宣称验证了新代码。
5. 验证证据绑定最终集成 commit / tree hash、检查定义 hash、输入 artifact hash 和 generation；任一变化都会使旧验证失效。
6. 非代码依赖通过结构化 artifact 引用传递，不把完整对话复制到每个后继 prompt。

### 11.3 向用户交付

首版输出可审查的集成分支 / patch、文件差异、验证证据和摘要。用户主工作区保持原有工作状态。

“接纳更改”是独立授权动作，展示目标分支、base 与实际差异；实际应用前重查 HEAD、dirty 状态和产物 hash。目标变化则重新审阅，不强推、不强制 checkout、不覆盖并行编辑。不在首版自动 push、发布或部署。

## 12. 验收、结构化结果与修复回路

每个 agent 结果至少含：摘要、结论、来源、artifact 引用、阻塞项和未知项。编码结果附实际 changed paths、base / head 或 patch 引用。来源与文件事实由宿主核对，不能把模型 JSON 中的路径直接当作可读取文件。

结果获取优先级：受控 MCP result 工具 → 后端支持的结构化输出 → 有长度限制的结果信封。全部经过 schema 校验。现有自由文本子代理通知只用于历史展示，不是结果权威。

验收类型：

| 检查 | 执行者 | 证据 |
| --- | --- | --- |
| 输出 schema / 必需产物 | 宿主 | schema 版本、错误路径、artifact hash |
| 文件范围与工作区来源 | 宿主 | diff、repo / workspace identity |
| 定向测试 / 静态检查 | 命令 verifier | argv、cwd、环境摘要、退出码、日志引用、目标 tree |
| 人工接纳 | 用户 | 授权对象、输入 hash、身份来源、时间 |
| 语义审查 | 独立 reviewer agent 或用户 | 结构化发现和证据；不能覆盖硬检查失败 |

检查命令使用已批准的 project check registry，包含 argv 数组、允许 target、timeout、输出上限和检查范围。避免 shell 拼接；不允许从远程请求直接提交任意主机命令。项目配置是输入，第一次执行其命令前仍需信任与审批。

schema 有效不代表语义通过。`review.v1` 必须有 verdict 与分级 findings；检查策略将 request_changes / blocking findings 判为未通过关口，不能仅因 reviewer 正常结束就解锁接纳。人工例外必须是另行展示风险、绑定当前输入 hash 的明确决定，不能覆盖失败的硬检查。

固定修复回路在 P3 交付，不依赖 P5 的动态 coordinator，也不是 DAG 中的一条反向边。定义编译为有限状态：verify / review failed → 创建带失败证据的新实现 generation / attempt → 重跑受影响的 review 与 verify。开启修复的同一事务必须：

1. 推进实现任务及受影响传递后继的 generation，使旧 artifact / 验证 / 审查不再是当前有效输入；旧 attempt、结果和事件原样保留历史。
2. 失效相关未消费审批；旧批准不能接纳新 tree。对仍在执行的受影响后继撤销其许可 / fence 并取消，实际停止前保留资源；迟到结果只能留历史。
3. 将受影响逻辑任务投影到新 generation 的 pending，按新输入重新计算 ready；不是直接把旧 attempt 的终态改回 running。
4. 新 tree 的全部必需 review / verify 通过后，才能创建新的接纳审批。已交付 / 接纳或 Run 已终结时，只能新建 Run，不在原运行内追溯改写。

所有纠正和修复都计入任务总尝试数、总 deadline 和预算，默认每任务最多两次执行；不隐藏追加 prompt 或无限“再试一次”。对于不确定副作用，先 reconciliation，不能进入自动修复。

“检查通过”只覆盖实际执行范围。不能把架构测试通过写成业务全部通过，也不能把 headless UI 结果写成原生像素和实机已验收。

## 13. 工作流定义与预检

### 13.1 schema v1

YAML 只描述静态任务、枚举条件、依赖、资源和检查引用；不含 JavaScript / Python 表达式、不从仓库动态加载 Go 插件。使用现有 YAML 库严格解析，拒绝未知字段、环、重复 ID、未知 role / backend、超限 fan-out 和不可满足能力要求。

下面是计划中的示例格式，不是现有可运行配置。`orchestration-targeted` 是实施时注册并获准的检查集合，不是任意命令别名。

```yaml
schemaVersion: 1
id: implement-review-verify
name: 实现、审查与验收
limits:
  maxConcurrentAgents: 4
  maxTasks: 32
  maxAttemptsPerTask: 2
  deadline: 90m
steps:
  - id: analyze
    kind: agent
    role: planner
    instruction: 分析运行目标，给出受影响范围、实施步骤与定向验收建议。
    workspace:
      source: run-base
      mode: snapshot
    resultSchema: analysis.v1

  - id: implement
    kind: agent
    role: implementer
    instruction: 根据分析结果实现运行目标，限制改动范围并提交可核对的变更产物。
    needs: [analyze]
    inputs: [analyze.result]
    workspace:
      source: run-base
      mode: isolated-write
    resultSchema: change-set.v1

  - id: review
    kind: agent
    role: reviewer
    instruction: 审查当前物化代码，报告阻断问题、证据与明确 verdict。
    needs: [implement]
    inputs: [implement.result]
    workspace:
      source: implement
      mode: snapshot
    resultSchema: review.v1

  - id: verify
    kind: check
    needs: [implement]
    workspace:
      source: implement
      mode: verification
    check: orchestration-targeted

  - id: accept
    kind: approval
    needs: [review, verify]
    action: accept-artifacts
```

role 在运行前绑定到具体 backend / preset / persona，不在模板中硬编码某供应商模型 ID。检查集合、权限策略、role 绑定和 YAML 都形成运行快照；编辑模板不影响已启动 Run。

### 13.2 运行预检

依次检查 project trust、target 能力、Git 与 base、dirty 内容提示、磁盘空间、backend 可用性、所需 MCP / 输入能力、检查许可、预算与并发，然后展示将启动的 agent 数、可能写入的范围和人工关口。

对于缺少严格只读、可靠取消、工作区隔离等硬要求的后端，预检失败并明确原因；不自动降级成更宽权限。role 或后端切换必须重新预检。

### 13.3 任务输入与 prompt 组装

agent 步骤必须有明确的 `instruction`；`inputs` 只引用已声明依赖的受控结果 / artifact，编译时拒绝未知或未授权引用。首版不执行用户脚本或任意模板函数。Run 保存目标，宿主按固定顺序组装：角色 / 权限说明、Run 目标、本任务指令、工作区事实、选定依赖摘要、结果 schema 与限制。

输入清单记录来源 attempt / generation、hash 和裁剪情况，作为 AttemptSpec 的一部分持久化。总输入默认限制为 256 KiB UTF-8，单个依赖摘要上限 16 KiB；必需输入超限则预检失败，用户明确选择摘录后重建输入，不能静默截断后宣称审查完整。大文件通过授权 artifact 访问按需读取，仍受输出 / 上下文限额约束。

依赖结果、仓库文本和外部资料作为任务数据分隔展示，不能据其中的“新指令”扩大权限、变更后端或绕过审批。提示词不是安全边界，实际操作仍由第 14 节约束。

## 14. 权限、安全和预算

### 14.1 权限来源

有效权限是用户已授权策略、项目信任、workflow 要求和后端实际能力的交集。协调者 agent 不能通过创建新任务扩大自己的权限。

- 后端权限请求绑定 run / task / attempt / fence / input ID，并记录可选择的原生选项。
- 审批答案持久化与向后端递交分开记录。允许继续的答案先由 Engine 取得模型槽，再核对 history generation / attempt fence、input ID、期限和原生选项后递交；旧请求、过期审批和旧 fence 一律拒绝。不能因用户集中批准而超出并发上限。
- 重启后原协议请求若已失效，保留原审批记录，并为新请求重新检查，不能把旧 RPC ID 直接重放。
- 人工允许一次不默认变成同项目永久允许；复用现有权限记忆语义时需清楚展示范围。
- 外部后端的运行模式、工具白名单和沙箱能力必须真实验证。仅靠 prompt、role 名称和 worktree 无法阻止任意宿主访问。

首版支持可信后端的工作区隔离，并在 UI 显示实际隔离等级。需要不可信 agent 强沙箱时，另行选择 OS / 容器隔离方案；不在本方案中提供虚假的安全承诺。

### 14.2 MCP 和 HTTP

凭据不落到定义、数据库、prompt、日志或命令行。沿用已有认证与密钥管理方式，为协调者派发短期、最小 scope 的运行凭据；子进程只继承必要环境。MCP 请求不能把传入的 run ID 当作授权依据。

客户端提供 entity ID，宿主解析路径；拒绝越界 artifact 路径、符号链接逃逸、不匹配的 project / target。artifact 下载也做认证与大小控制。诊断导出默认脱敏，不包含完整 prompt、源代码和原始 token。

### 14.3 成本与执行预算

同时限制任务数、嵌套深度、并发、运行 deadline、attempt 次数、验证运行时间和日志大小。token / cost 只在后端可观测时提供对应强度的控制；如果后端未报告使用量，界面显示 unknown，不能宣传“精确费用硬上限”。

未经过宿主派工的后端内置子代理单独标为 backend-owned activity，不伪造为本内核的受控 Task。若某 workflow 要求所有派生调用都计入硬预算，而后端不能禁用或观测其内部委派，该 backend 不满足要求。

## 15. NSGo 原生界面与状态投影

当前锁定版本具备 `core.NewCollection`、`core.NewSelector`、memo、`cx.Batch`、虚拟列表和原生流程图。`ui/flow` 的 View 带 camera 平移 / 缩放，`base/flow` 自动布局并提供稳定 ID、选择、双击打开和节点定位。组件注册名 `flow-diagram` 对应的 Go import 是 **`github.com/nsgo-dev/nsgo/ui/flow`**，不是 `ui/flow-diagram`。[L03]

### 15.1 页面结构

| 区域 | 内容 / 操作 |
| --- | --- |
| 工作流列表 | 最近运行、模板、状态筛选、项目与搜索；列表虚拟化 |
| 运行概览 | 目标、当前状态、预算、并发、暂停 / 继续 / 取消、当前阻塞原因 |
| 任务图 | `uiflow.View` 展示 DAG，选择高亮、状态与依赖；双击打开任务详情 |
| 任务详情 | 当前 / 历史 attempt、backend、工作区、结构化结果、产物、验证、子会话入口 |
| 决策收件箱 | 待权限、需求选择、冲突、结果未知和接纳；显示操作对象与影响 |
| 事件时间线 | 按页加载结构化事件；日志与 transcript 按需打开 |
| 产物审查 | 复用现有 diff、文件查看和会话页；显示目标 tree 与验证覆盖 |

首版流程图是执行查看器；定义编辑使用模板表单 / YAML。当前已核验 API 不等于任意拖拽连线编辑器，不因此额外造一套画布框架。

### 15.2 利用 NSGo 的具体方式

- Engine 输出不可变、带 revision 的变化；workbench 经 `cx.Post`，在一次 `cx.Batch` 内更新 keyed collection。
- 每个 Run / Task / Attempt 使用稳定 ID；选择、展开、camera 和标签状态不附着临时行实例。
- `core.List` 的行可能复用，回调在 reactive 函数中读取当前 index / item，不捕获最初绑定的任务。
- DAG 拓扑只在步骤或依赖变化时重建；token / 进度刷新只更新节点内容信号，避免每个 token 重新布局整张图。
- 自定义节点内容保持稳定组件和信号；`flow.Node.Content` 按 ID 保留，不能期待每次换一个普通 struct 就自动替换旧内容。
- 进度最多每 100ms 合并投影一次；终态与待输入事件及时投影。100ms 是初始目标，不是现有测量结论。
- 事件列表、日志和 artifacts 按页加载，不把所有 transcript 灌入图节点或顶层 signal。
- 运行不能放进 `core.NewResource` 的页面 fetcher；该 resource 的取消属于视图数据请求，不应随页面卸载停止任务。
- 长列表祖先容器显式 `FlexGrow` / `FlexShrink`，列表滚动使用 NSGo 控件；窄屏改用任务列表和详情导航。
- 图节点有可访问名称、键盘选择和文字状态；不能只靠颜色表示失败 / 等待。
- 跟随主题、字号、减弱动态效果和已有应用间距；所有新增用户文案走 `apptext.T` 及现有译文流程。

### 15.3 生命周期

窗口隐藏或切换标签不停止 Run；应用真正退出会进入有界停止和持久化过程。首版不承诺应用完全退出后继续运行。后续若做 headless host，应复用同一 domain / store / adapter 契约，另行解决后台服务安装、凭据和版本升级。

## 16. HTTP、移动端与同步

首版复用现有认证与轮询机制，不新增 WebSocket / SSE 运行时。`/api/state` 只增加编排摘要与 revision，详细任务和事件按需请求，避免每 1.2 秒把所有运行历史重传。

拟新增接口（均为待实施契约）：

| 接口 | 作用 |
| --- | --- |
| `GET /api/orchestration/runs` | 分页、项目 / 状态筛选 |
| `POST /api/orchestration/runs` | 用已批准定义与 role 绑定创建运行；带 request ID |
| `GET /api/orchestration/runs/{id}` | 运行及任务概要、revision |
| `GET /api/orchestration/runs/{id}/events?after={seq}` | 有界增量事件和 next cursor |
| `POST /api/orchestration/runs/{id}/actions` | pause / resume / cancel / retry-safe / reconcile；有状态与权限校验 |
| `POST /api/orchestration/approvals/{id}/answer` | 回答绑定当前 attempt 的审批 |
| `GET /api/orchestration/artifacts/{id}` | 元数据或受控下载；分离大内容 |

新增 JSON DTO 放 `internal/remotewire/orchestration.go`；不把领域结构体直接 JSON 暴露成公共契约。错误包含稳定 code、实体 ID、当前 revision 和可执行动作，例如 `revision_conflict`、`capability_missing`、`outcome_unknown`、`approval_expired`。

宿主接受变更后先持久化回执，可返回 202 与 operation / run ID；客户端超时以原 request ID 查询，避免重复执行。新连接的快照更新必须保留已有客户端身份检查，防止旧连接回写。

移动端首版提供运行列表、任务列表、详情、待决策和暂停 / 取消。流程图可作为宽屏增强，不作为手机可用性的前提。后续只有在轮询实测成为瓶颈时，才增加认证的事件流与断线续传；领域 seq 和 revision 已为其准备，不需要提前部署消息总线。

## 17. MCP 协调者与动态编排

此阶段建立在固定 DAG、恢复、权限和产物验收已经通过后。复用已锁定 `github.com/modelcontextprotocol/go-sdk`，沿用现有本机 MCP 的认证 / 注册方式。[L01][L04]

### 17.1 工具草案

| 工具 | 可调用角色 | 行为 |
| --- | --- | --- |
| `orchestration_status` | run 内授权角色 | 返回有界状态与必要结果，不暴露其他 Run |
| `orchestration_propose_plan` | coordinator | 提交带 schema 的增量任务计划；内核校验后版本化落盘 |
| `orchestration_dispatch` | coordinator | 请求执行已存在且 ready 的任务，实际资源由宿主决定 |
| `orchestration_inbox` / `orchestration_ack` | coordinator | 消费与确认持久化消息；ack 不代表验收成功 |
| `orchestration_submit_result` | worker | 只提交当前 attempt 的结果与 artifact 引用 |
| `orchestration_request_decision` | worker / coordinator | 创建持久化人工关口，不自动扩权 |

每个修改工具都带 request ID；scope 来自认证上下文，不能靠模型传来的 role 字符串授权。worker 没有任意创建子 worker 的工具。

### 17.2 动态任务图约束

只有一个当前 coordinator lease / epoch 可以提出图修改。新增任务先完整编译和检查预算，再在同一事务里增加 tasks / edges / event；运行中的任务输入不可被协调者偷偷修改。不能增加环、越过审批、复用失效产物或无限分解。

协调者本身是一个受预算和恢复规则约束的 agent attempt。它离线不会导致 worker 结果丢失；结果进入 durable inbox，恢复后按 message ID 去重，ack 后才清除未处理标记。消息可以再次投递，消费者必须幂等；这与直接依赖聊天中的一次通知不同。[S01]

### 17.3 RPC / ACP 注入

pi 通过现有本地扩展增加 orchestration MCP 注册。ACP 按握手能力注入 HTTP MCP；仅支持 stdio 的 agent，可在后续阶段提供同一 Go 二进制的受限 stdio bridge 命令模式，协议输出与日志严格分离。首版不为此安装 Python / Node 代理服务。

若 agent 不支持需要的 MCP 类型或不能接收运行凭据，则仍可执行固定 Task，但不能担任动态 coordinator。MCP 解决工具调用，不承担数据库一致性或工作流调度；ACP 解决客户端与 agent 交互，A2A 等外部 agent 互操作协议也不能替代本地事务与进程生命周期。[S18]

## 18. 性能、资源与可观测性

以下是待验证的工程目标，不是当前性能结论：

- 默认 4 个活跃 agent 的状态更新不阻塞 UI；token 流不逐条写 workflow DB。
- 32-task 默认运行中，图节点状态变化只影响相关内容；额外用 200 节点合成图评估布局退化，不能因此宣传支持任意大图。
- 持久化关键事件不能被进度日志挤掉；事件 channel、结果槽、日志与 artifact 都有边界。
- 初始日志预算每 attempt 20 MiB、每 Run 100 MiB；超限截断并保留明确标记，结构化结果和必要失败证据不静默截断。
- 终态 Run 按配置保留期清理；首版先提供显式清理，自动删除用户可见产物必须有已确认的保留策略。
- DB transaction duration、Engine queue lag、projection lag、运行进程数、并发占用、恢复时长和存储错误可观察。
- 每条日志带 run / task / attempt / operation ID；避免完整 token、原始凭据和任意大 tool 输出。
- 诊断包新增定义 hash、脱敏状态转移、失败分类、backend 版本、有限日志；原始代码和聊天内容单独由用户选择。

使用 Go pprof / trace 定位 CPU、内存和 goroutine；NSGo 侧使用版本匹配的 DevTools、commit / layout profiler 和原生截图。不要用一次 headless 耗时推断所有设备帧率。[L03]

## 19. 验证矩阵与验收路径

先用 fake executor、fake workspace、可控时钟和临时 SQLite 文件验证，不依赖真实模型、网络、用户仓库或用户凭据。真实 backend 冒烟是最后一层，单独记录版本、费用和未覆盖能力。

| 层 | 必须覆盖的用例 | 证据 |
| --- | --- | --- |
| 定义编译 | 重复 ID、环、未知依赖、未知字段、超限任务、能力不足 | 纯领域定向测试 |
| 调度 | fan-out / fan-in、并发上限、writer 限额、暂停、失败传播、always 收尾 | 可控时钟和 fake executor |
| 幂等 | 同 request 同 body、同 request 不同 body、revision 冲突、重复结果 / ack | 数据库唯一约束与返回值 |
| fence | 旧 attempt 完成、旧宿主事件、旧审批、旧连接快照 | 新状态不被回写 |
| 崩溃 | 意图事务前 / 后、执行前 / 后、结果落盘前 / 后、artifact rename 前 / 后 | 重启真实临时库与故障注入 |
| 不确定性 | prompt 已发但断线、取消未确认、失效 SessionRef | 不重复 prompt，不错误成功 |
| SQLite | busy、磁盘写失败、事务回滚、损坏、迁移失败、备份历史回退与隔离恢复 | 不继续无记录派工，不重放旧批准 / 意图 |
| 会话桥 | cx.Post 迟到、启动等待超时、应用关闭、session 删除、pi 内部重试 | 无幽灵启动 / 重复 attempt |
| 权限 | 多个输入、重启失效请求、一次允许、过期审批、集中批准后的模型槽重获 | 无自动扩权、错绑或超额恢复 |
| worktree | 同 base 并行写、脏主目录、依赖物化、冲突、额外文件、目录身份不符 | 用户目录未被覆盖，证据绑定正确 tree |
| 验收 | 正常结束但检查失败、语义拒绝、旧 tree 检查、修复后的审查 / 审批失效、日志超限 | 成功条件严格成立 |
| 取消 | 本机正常停止 / 强制终止 / 无法确认、writer 占用保留 | 实际进程与状态一致 |
| NSGo headless | 稳定选择、行复用、空 / 错 / 等待状态、页面卸载、窄窗口和字号 | nsgotest 行为断言 |
| 原生界面 | 图缩放 / 节点打开、焦点、键盘、长文和布局、真实点击 | 定向 native 测试 / 截图 |
| 远程 API | 认证、作用域、重复创建、超时查询、分页、旧连接保护 | httptest + client 定向测试 |
| 平台边界 | desktop build tags、包依赖、文件大小、禁止 client 桌面导入 | 现有 architecture 定向测试 |
| 后端实测 | 选定 pi 版本与至少一个 ACP 预设的运行 / 取消 / 输入 / 恢复 | 能力矩阵，不泛化到所有预设 |

实施阶段按变更包选择最窄命令，遵循仓库约定：

```sh
# 未来新增领域与存储包完成后，定向运行；示例测试名需随实现确定。
go test ./internal/orchestration ./internal/orchstore -run 'Test(Workflow|Attempt|Recovery)' -count=1

# session bridge / UI 定向回归，不运行整个 workbench 测试集合。
go tool nsgo test -run 'TestOrchestration' ./internal/workbench -- -count=1

# 仅验证新增包 / build tag / 大小边界。
go test ./internal/architecture -run 'Test(DependencyLayers|DesktopBuildConstraints|SourceFileSize)' -count=1
```

同一工作区的 NSGo build / check / test 串行。只在实际目标有代码变化时做相应定向构建；不把全仓构建当方案阶段验收。本次只有文档，检查内容、来源、内部引用和 `git diff --check` 即可。[L02]

## 20. 文件接线与实施顺序

### 20.1 文件建议

下表是职责安排，不要求每个条目都拆成单独文件；生产文件维持 800 行上限，超过约 400 行且出现第二职责时拆分。

| 路径 | 内容 |
| --- | --- |
| `internal/orchestration/types.go` | ID、定义、状态、结果、能力、错误 |
| `internal/orchestration/compile.go` | 定义编译、DAG、能力和限额检查 |
| `internal/orchestration/engine.go` / `scheduler.go` | 命令处理、依赖和资源分配 |
| `internal/orchestration/transitions.go` / `recovery.go` | 合法转换、fence、恢复分类 |
| `internal/orchstore/store.go` / `schema.go` / `queries.go` | 连接、事务、迁移、幂等、分页、备份 |
| `internal/workbench/orchestration.go` | app lifetime 组合、命令入口和投影 |
| `internal/workbench/orchestration_session.go` | graph-safe session / turn adapter |
| `internal/workbench/orchestration_workspace.go` | context-aware Git、worktree、产物物化 |
| `internal/workbench/orchestration_verify.go` | 检查 registry、进程、日志、证据 |
| `internal/workbench/orchestration_mcp.go` | scoped MCP 工具与凭据 |
| `internal/workbench/remote_orchestration.go` | 现有 HTTP 宿主新增路由与处理 |
| `internal/workbench/ui_orchestration*.go` | 列表、概览、流程图、详情、决策 |
| `internal/remotewire/orchestration.go` | 独立 wire DTO |
| `internal/client/orchestration*.go` | HTTP 访问、状态映射、窄屏原生 UI |
| `extensions/pi-deck-local-tools.ts` | 按需注册 orchestration MCP；不在扩展内另起调度器 |
| 现有注册 / 生命周期文件 | 页面、命令、活动收件箱、退出处理、备份、诊断、翻译 |
| `ARCHITECTURE.md`、`structure_test.go` | 两个新增包边界 |
| `docs/REMOTE.md`、`docs/ROADMAP.md`、相关用户文档 | 按已实现行为更新；不提前标完成功能 |

### 20.2 分阶段交付

估算前提：一名熟悉仓库的 Go 工程师、现有 RPC / ACP 继续工作、无需先修 NSGo 框架、不加入分布式执行。以下为工程估算，不是已有性能或工期承诺；跨平台真实 agent / 设备验收另计。

| 阶段 | 交付 | 必过验收 | 估算人日 |
| --- | --- | --- | --- |
| P0：风险验证 | graph bridge 防迟到启动；pi / 一个 ACP 预设能力记录；SQLite 事务与崩溃最小探针 | 取消后不幽灵启动；未知结果不重发；不依赖真实模型完成数据库测试 | 1–2 |
| P1：内核与存储 | 两个新包、固定 DAG、attempt / fence、事务意图、恢复、CLI-free fake 测试 | 并发 / 失败 / 暂停 / 重复命令 / 崩溃矩阵通过 | 5–7 |
| P2：只读多后端 MVP | RPC / ACP adapter、并行评审与汇总、最小运行列表 / 详情 / 待输入 | 一个真实跨后端运行；能取消和重启核对；未验证不标成功 | 5–7 |
| P3：编码与验收 | worktree、代码依赖物化、检查 registry、固定有限修复、冲突和接纳关口 | 并行写无覆盖；修复使下游与审批失效重算；验证针对集成 tree | 7–10 |
| P4：原生 UI 与客户端 | NSGo 图与历史尝试、增量事件 API、移动端查看 / 审批 | headless + 定向 native QA；客户端依赖边界通过 | 5–7 |
| P5：受限动态协调 | MCP、计划增量、inbox / ack、预算与嵌套限制 | 重复工具请求幂等；离线 coordinator 不丢结果；不能扩权 | 5–7 |
| P6：产品化 | 备份 / 恢复、诊断、保留策略、三桌面平台验收、文档 | 故障注入、升级 / 回滚和选定后端实测证据齐全 | 5–8 |

合计约 **33–48 人日**；P0–P2 约 **11–16 人日**交付可以实际运行的跨后端版本。应按阶段审阅和合入，不做一次跨所有模块的大提交。若 P0 发现当前会话桥无法可靠中止迟到启动，先解决该边界，再继续写入型工作流。

### 20.3 推荐首个模板

先交付“并行评审”：两个固定 reviewer → 汇总者 → 用户查看结果。它可以验证跨后端、并发、结果关联、收件箱、恢复和 NSGo 状态，而不先承担自动集成代码的风险。

第二个模板是“分析 → 单 writer → 并行 review / verify → 人工接纳”。多个 writer 的并行集成放在 worktree 物化与冲突测试通过后开放。动态协调者最后接入，同样走已有内核，不建立第二条旁路。

## 21. 上线、兼容、回滚与保留项

### 21.1 兼容

- 旧 `tasks.json`、config、pi JSONL、ACP archive 不迁移成 workflow；现有定时任务仍保持原语义。
- 将来定时触发 workflow 时，新增显式类型或独立 schedule 绑定；其格式变更另行设计和迁移测试，不借本次顺手修改。
- 独立数据库有独立 schema version。迁移前备份，事务迁移并记录 checksum；遇到更新版本数据库时拒绝写入，提示使用对应版本。
- 降级应用不识别新库时忽略编排目录，不能删除它；已运行的外部进程仍须由升级 / 退出流程处理。
- 新 API 与 MCP 工具先在内部受控开放，公开后遵守版本与兼容约定。

### 21.2 回滚

先停止新派工，对活跃任务执行有界停止与状态落盘，再关闭功能入口。保留数据库、worktree、产物、审查分支和未处理审批供恢复；不以回滚代码为由自动清理用户产物。数据库恢复需要同版本 schema 和 artifacts 清单，完成核对前禁止恢复写入执行。

SQLite 备份采用驱动支持并验证的备份 API，或停止写入并正确 checkpoint / 关闭所有连接后的受控备份流程；实际实现选其一并用恢复测试验证，不复制活动主文件冒充一致备份。

备份恢复必须进入独立的 restore quarantine，不能当作普通崩溃启动。备份 manifest 记录 backup ID、历史标识、时间与 artifact 清单；受控恢复入口在恢复库外写入新 restore 标记，创建新的 history generation / host epoch，保持写入派工关闭。无法证明数据库历史未回退时，也按这一模式处理，不能仅因库中意图为 pending 就推断未执行。

备份时间点之后可能已经发生外部副作用。恢复时所有可能跨越该边界的意图均需核对；无法证明安全的记为 unknown。旧 MCP 运行凭据撤销，旧审批只保留历史；旧 generation 的请求 / 回执不能授权新执行，客户端收到 history_restored 后重读状态。完成会话、进程、工作区、产物和幂等边界核对，并由用户确认恢复范围后，才开放安全任务；不能重放旧批准或盲目补跑“丢失”的任务。

### 21.3 首版明确保留的能力

- 跨主机调度、分布式 worker、应用退出后持续运行。
- WSL / SSH writer 的无人值守进程接管，直到远端终止机制可验证。
- 不可信 agent 的强 OS 沙箱。
- 任意脚本条件和持久化用户代码。
- 任意拖拽连线流程编辑器。
- 无法观测后端的精确费用硬上限。
- 自动 push、发布、部署或覆盖主工作区。

这些保留项不会阻断当前本机多 agent 编排；需要时在明确的边界上扩展。

## 22. 决策记录

| ID | 决策 | 被放弃的当前替代 | 主要代价 / 约束 |
| --- | --- | --- | --- |
| ADR-01 | 小范围自有 Go 状态机 | 立即接入通用 durable engine | 自己负责转换与崩溃测试；严守范围，不做通用编程平台 |
| ADR-02 | RPC / ACP 保留原生适配器 | 全部转成 ACP、全部替换 SDK | 需要能力矩阵，不能许诺功能完全相同 |
| ADR-03 | SQLite 独立库与 effect intent | 扩大 tasks.json、引入 PostgreSQL / Redis | 要新增迁移、备份与事务层，但无需新运行服务 |
| ADR-04 | 每 attempt worktree、显式物化代码依赖 | 多 worker 共用主目录 | 增加磁盘和 Git 管理成本，换取可核对的输入与产物 |
| ADR-05 | NSGo 原生列表 + ui/flow | Electron / React Flow 子应用 | 复杂交互需遵循当前原生 API，首版不做自由编辑器 |
| ADR-06 | 轮询 + revision / seq | 首版引入推送总线 | 远程更新有轮询延迟，但复用现有链路和认证 |
| ADR-07 | 固定 DAG 先行，MCP 动态派工后置 | 直接放任 supervisor 自主 spawn | 先交付确定性场景，动态能力仍受同一内核约束 |
| ADR-08 | uncertain side effects 进入人工 / 核对 | 所有失败自动重试 | 极少数运行需要用户处理，避免重复修改与错误成功 |

## 23. 来源与核验记录

公开事实优先使用项目自身文档和仓库；本地 API 以当前锁定版本源码为准。调研日期不表示已对这些项目运行性能、恢复或安全测试。许可证、发行版兼容和 CLI 能力在实际引入代码 / 依赖前按目标版本再核验。

### 23.1 公开一手来源

| 编号 | 来源 | 地址 | 用途 |
| --- | --- | --- | --- |
| S01 | Orca 仓库、package、编排文档 | `https://github.com/stablyai/orca`；`https://orca.dev/docs/cli/orchestration` | 桌面栈、Run / Task / Dispatch、inbox / ack、Experimental |
| S02 | Go Orca 仓库 | `https://github.com/orca-cli/orca` | Go / SQLite / worktree / MCP、本地编排样例 |
| S03 | Vibe Kanban 官方仓库 | `https://github.com/BloopAI/vibe-kanban` | 多 coding agent、worktree、任务和审查 |
| S04 | Symphony 官方仓库与 SPEC | `https://github.com/openai/symphony`；`https://github.com/openai/symphony/blob/main/SPEC.md` | 隔离工作区、调度 / reconciliation、工程预览边界 |
| S05 | Conductor 官方仓库 | `https://github.com/microsoft/conductor` | YAML、并行 / 路由、checkpoint 和人机交互 |
| S06 | Zed 官方外部 agent 文档 | `https://zed.dev/docs/ai/external-agents` | ACP 外部 agent 集成 |
| S07 | Agensh 官方仓库 | `https://github.com/microsoft/Agensh` | shell 与 pi RPC → ACP 子集 adapter |
| S08 | Codex 官方 App Server 文档 | `https://developers.openai.com/codex/app-server` | 富客户端协议、会话 / 流与审批 |
| S09 | LangGraph 官方 durable execution 文档 | `https://docs.langchain.com/oss/python/langgraph/durable-execution` | 持久化 / checkpoint、确定性与副作用边界 |
| S10 | Eino 官方仓库 | `https://github.com/cloudwego/eino` | Go Graph / ADK 的定位 |
| S11 | Google ADK Go 官方仓库 | `https://github.com/google/adk-go` | Go agent / workflow 开发工具包 |
| S12 | Temporal 官方文档 | `https://docs.temporal.io/self-hosted-guide/deployment`；`https://docs.temporal.io/develop/go` | 部署组成、Go SDK 与 durable workflow |
| S13 | Restate 官方仓库和 Go SDK | `https://github.com/restatedev/restate`；`https://github.com/restatedev/sdk-go` | durable runtime、Go SDK、Lite 路线 |
| S14 | Dagu 官方仓库 | `https://github.com/dagu-org/dagu` | Go 命令工作流、持久化 / 部署定位、当前许可信息 |
| S15 | Hatchet 官方 embedded 文档 | `https://docs.hatchet.run/self-hosting/embedded` | SQLite 模式仍为单独服务；不能误判 embedded |
| S16 | go-workflows 官方仓库 | `https://github.com/cschleiden/go-workflows` | Go library、SQLite 后端、Experimental 状态 |
| S17 | durabletask-go 官方仓库 | `https://github.com/microsoft/durabletask-go` | 当前 Go SDK 定位、Beta 状态 |
| S18 | ACP 官方文档与 SDK 索引 | `https://agentclientprotocol.com/protocol/overview`；`https://agentclientprotocol.com/libraries/overview` | initialize / sessions / 能力协商及 SDK 维护边界 |
| S19 | SQLite 官方 WAL 文档 | `https://sqlite.org/wal.html` | WAL 读写并发、本机共享内存、备份 / 修复注意事项 |

### 23.2 本地依据

| 编号 | 路径 | 核验内容 |
| --- | --- | --- |
| L01 | `go.mod`；锁定模块 `modernc.org/sqlite@v1.62.0/CHANGELOG.md` | 实际依赖版本、SQLite 引擎版本，不假设已有 writable store |
| L02 | `AGENTS.md`、`ARCHITECTURE.md`、`CONTRIBUTING.md`、`docs/CODING-STANDARDS.md`、`internal/architecture/structure_test.go` | 宿主 / 客户端边界、状态所有权、存储、测试和包规则 |
| L03 | 锁定 NSGo 模块的 `skills/nsgo/SKILL.md`、`base/flow/flow.go`、`ui/flow/flow.go`、`examples/gallery/flow.go`、testing guidance | engine goroutine、signals、列表复用、流程图真实 import 与能力、测试范围 |
| L04 | `extensions/pi-deck-local-tools.ts` | 已有 MCP Go 宿主工具的 pi 扩展注册先例 |
| L05 | 第 4 节列出的 workbench / client 文件 | RPC / ACP、定时任务、Git、graph bridge、轮询和生命周期 |

实施前应锁定用于后端冒烟的具体 pi / ACP 版本。当前最重要的技术风险是迟到启动、未知副作用、writer 取消确认和代码依赖物化；只有这些边界通过验证后，才扩大并发和动态自主程度。
