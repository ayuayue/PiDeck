# PiDeck 多 Agent 编排：技术选型与完整实现方案

> 调研日期：2026-12-02；本次深化对照 T3 Code、stablyai/Orca、Paseo 的固定提交，见第 23.3 节。状态：已实施 pi 主会话经受限 MCP 工具派发 pi / ACP worker、执行预设与单次覆盖、持久句柄与取消，以及 `parallel_review` / `sequential_review` 固定报告 DAG、`implement_review` 单实现者编码评审 DAG。工作流冻结步骤配置与 Git 基线，原子预留预算，按依赖和名额派工，并区分失败、阻断、取消与未知结果。编码模板通过宿主私有索引捕获候选提交，评审与汇总分别物化同一个候选；内置 Git diff 检查绑定候选 ID、提交、树及定义哈希，编码 reviewer 的 `review.v1` 结论同样绑定候选；拒绝或阻断发现使工作流失败，编码模板还可选择本机检查清单中的最多 4 个 `checkIds`，冻结定义后插入独立 verify 节点；用户逐次批准绑定候选与检查定义的命令，检查成功才派发 reviewer。两类证据均不代表完整测试或产物验收。已增加独立人工接纳：仅在全部候选绑定证据通过后，展示完整差异和覆盖范围，由用户批准创建新的 `pideck/accepted/<workflowID>` 分支；不切换、合并或推送。批准意图先持久化，未知结果重试只核对引用、不重放写入。下文其余模块、API、数据库表与界面仍属待实施设计，不代表已经存在。
> 适用范围：当前 Go / NSGo 桌面宿主，以现有 pi RPC 和 ACP 后端执行 agent；Web、Android、iOS 继续通过宿主 HTTP API 使用能力。
> 决策目标：充分利用 Go 的并发、类型、进程和测试能力，以及 NSGo 的响应式状态、原生控件、流程图和跨端复用能力，同时保留现有会话、权限和存储边界。

2026-12-03 已接入原生 Codex App Server。桌面固定工作流可分别选择 pi RPC、Codex App Server 或 ACP，已有会话可通过关联会话交接到其他 Agent。原生 Codex 和声明支持 HTTP MCP 的 ACP 会话可以访问与 pi 共用的编排工具。本机 CLI 通过桌面宿主提交、查询和取消固定工作流。[当前使用方式](USER-GUIDE.md#对话)

## 1. 结论与交付边界

推荐技术栈：**Go 宿主内嵌编排内核 + 现有 pi RPC / ACP 会话适配器 + SQLite 事务存储 + Git worktree + NSGo 原生工作流界面 + MCP 协调者工具**。

编排内核负责依赖、派工、资源限额、状态转换、持久化、验收和恢复；agent 继续通过自身后端调用模型和工具。协调者 agent 可以提出任务图、请求派工和提交结果，但实际执行必须经过内核的类型校验、权限检查与事务。

基础 MVP（P0–P2）首先打通“现有 pi 主会话 → 宿主受控派工 → pi / ACP worker → 结果返回”，同时保留预定义 DAG 模板。pi 继续作为用户交互与统筹入口，宿主负责执行和状态；首版即支持执行预设、单次任务模型覆盖与首发前生效确认。编码阶段 P3 增加预定义、有限次数的修复回路；任意任务图增量、嵌套派工和 ACP 动态协调者留到 P5。首版不建立通用分布式工作流平台，也不重新实现 agent 的模型调用循环。

关键决策：

| 领域 | 选择 | 原因 |
| --- | --- | --- |
| 编排运行时 | Go 内嵌、持久化状态机、单一状态修改者 | 直接接入现有会话和应用生命周期，控制并发与副作用 |
| Agent 执行 | 原生 pi RPC 优先；通用 ACP 并列接入 | 保留 pi 主会话和现有使用习惯；普通 ACP worker 不以支持 MCP 为前提 |
| 执行配置 | backend / instance / persona / ExecutionProfile 分离；每任务可覆盖 | 同一 agent 可用多个模型；首发前确认生效，不改全局默认，不跨后端盲目继承 |
| 状态存储 | 复用已锁定的 `modernc.org/sqlite`，新增独立数据库 | 需要跨任务、尝试、消息、审批和事件的原子事务；不扩写旧 `tasks.json` |
| 工作区 | 每次写入尝试独立 worktree，依赖间显式物化代码快照 | 避免并行覆盖，并保证后继任务确实看到前驱产物 |
| 结果判定 | 回合结束、后台工作、执行停止、资源释放、验收分别记录 | 一次完成通知不能证明后台写入结束或产物可安全封存 |
| 客户端一致性 | 权威快照 + 有作用域的连续事件游标；轮询仍为首版传输 | 连接成功不代表数据补齐；看历史不能启动 agent |
| 命令与权限 | 原生 UI / HTTP / MCP 共享类型化命令入口与语义授权 | 避免不同入口各自实现派工、审批和权限规则 |
| 界面 | NSGo 列表、详情、`ui/flow`、现有聊天与 diff 入口 | 利用已存在的原生能力，不新增 WebView 流程图应用 |
| 协调者接入 | 现有 MCP Go SDK；按 run / attempt 授权 | 复用工具传输和权限边界，避免另造 agent 间通信协议 |
| 远程控制 | 扩展现有 HTTP API，首版复用轮询 | 客户端不拥有进程、SQLite、Git 或调度器 |
| 定义格式 | 版本化 YAML，经严格编译生成不可变执行计划 | 适合审阅、导入和复用；不执行任意脚本表达式 |

本方案已获准分阶段实施。当前落地的是单任务派工、固定报告 DAG、单实现者编码候选串接，以及桌面固定模板的启动、运行历史和取消入口；独立派工数据库已以事务升级至版本 3，保留既有任务、工作流和执行预设，旧版程序拒绝打开新版存储。编码模板要求 1–32 个允许发布的仓库路径；宿主取得根进程退出回执后捕获候选，以输入提交为唯一父提交，在项目公共 Git 仓库创建只增不覆写的专用保留引用。候选标记为 candidate-only，既不证明脱离的后代已停止，也不自动验收、合并或清理。默认仅运行内置 `git diff --check`；显式选择本机 project check registry 中的检查 ID 时，还运行逐次经用户批准的定向命令，不能从 MCP 直接传入命令。编码评审已增加 `review.v1` schema 与语义关口：拒绝、阻断发现、格式错误或候选绑定不符均不能算成功；有效的否定结论作为证据持久化，汇总仍可解释已知失败。人工接纳已支持创建新分支，并保存绑定候选与目标状态的批准意图和发布回执；不会自动修改当前分支。完整事件日志、多实现者集成、接纳后的合并、审批调度、任意 DAG 与可视化任务图仍是后续设计；新增超出已批准范围的契约或依赖时另行确认。

## 2. 用户场景与完成条件

### 2.1 必须覆盖的场景

1. 并行调研：两个不同后端的 reviewer 并行工作，聚合者只拿到结构化摘要和产物引用。
2. 串行交付：分析 → 实现 → 定向验证 → 审查 → 用户接纳。
3. 并行编码：多个 implementer 在独立 worktree 修改，宿主物化集成快照后运行验证。
4. 人工介入：后端权限、需求选择、冲突处理和接纳产物均可等待用户，关闭页面不丢状态。
5. 停止与恢复：取消贯通任务、后端和本机进程；崩溃后能区分未执行、已结束、结果未知。
6. 跨后端：同一 workflow 可混用 pi RPC 与经过能力校验的 ACP 预设。
7. 跨端查看与控制：手机可查看状态、回答允许的审批、暂停和取消；实际执行留在宿主。
8. pi 主会话派工：用户继续与当前 pi 对话，由受限工具委派 pi / ACP worker，查询、等待、取消并取回结果；不要求用户先编写完整 DAG。
9. 按任务选模型：同一后端实例可同时运行采用不同模型 / 参数的独立任务；可复用命名执行预设，也可只覆盖本次执行，主会话和其他任务不被改动。

### 2.2 首个可交付版本的验收

- 当前 pi 主会话能通过受限工具委派一个 ACP 只读任务，获得持久化句柄、查询 / 有界等待 / 取消，并取回通过结果校验的摘要；ACP worker 无需 MCP。
- 同一 agent 可选择两个不同执行预设，并可临时覆盖某个任务的模型 / 推理参数；首条 prompt 前确认生效，显式选择失败不静默降级，已有主会话与其他任务不受影响。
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
| T3 Code | 客户端 / 宿主分离，provider adapter 与持久化命令 / 事件接线 [S20][R01][R02] | provider instance 隔离、commit 后发布、后台工作身份、连接与数据新鲜度分离 | 优先吸收适配器和一致性边界；保留 Go / NSGo，不复制其 TypeScript / Effect 栈 |
| stablyai/Orca | TypeScript / Electron 桌面工具；编排仍标 Experimental；Run 本身不派工 [S01][R04] | Task / Dispatch、持久化 inbox、decision gate、停止 / 释放证据 | 参考生命周期与并发测试；宿主 DAG 另行负责调度，不照搬消息默认消费语义 |
| Paseo | daemon 管理 agent，协议 / 客户端 / 工具目录分层 [S21][R08] | 权威历史补齐、epoch / seq、工具元数据与语义权限、读取与进程启动分离 | 优先参考跨端同步和工具入口；不把它已有的 daemon 级权限误写为项目级隔离 |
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

### 3.3 三个重点项目：吸收什么、舍弃什么

本轮对照到文档、实现接口与回归测试，而不只看 README。以下“采用”都是 PiDeck 的设计决定，不表示已经移植代码或通过实机验证。快照提交与证据层级见第 23.3 节。

| 来源 / 机制 | 吸收后的 PiDeck 设计 | 不直接复制的部分 / 原因 |
| --- | --- | --- |
| T3：provider instance 与 native ID 分层 [R01][R03] | 应用 ID 为主键；原生 session / turn / subagent ID 总与后端实例绑定，能力快照随 attempt 固定 | 不按供应商名字分支，也不假设不同账号的相同 native ID 是同一会话 |
| T3：委派目标按实例 / 模型解析选项 [R15] | 每个任务分别解析 instance、model 和受支持选项；仅目标实例与模型均匹配时允许显式继承父选项 | 不把父 pi 的模型 / reasoning 名称套给另一个 ACP 后端，也不从 UI 默认值推导实际生效值 |
| Orca：单次 launch 的 model / effort 覆盖 [R16] | 覆盖只作用于新 attempt；能力不足明确拒绝，不修改默认配置 | 不把已有忙碌 worker 当作可随意换模型的共享槽；不假定每个 agent 支持同一组启动参数 |
| Paseo：命名 Agent Profile [S22] | 保存带用途说明的执行预设；宿主解析并冻结配置，编辑只影响新建任务 | 不将 Profile 等同角色或凭据，也不要求模型自行正确展开 Profile；其 MCP 创建参数需按真实接口映射 |
| T3：EventSink 的事务提交后发布 [R02] | 状态、event、effect intent、receipt 同事务；提交成功再发布 UI / 客户端投影 | 保持有限状态机，不引入完整 event-sourcing 框架、Effect runtime 或第二套聊天事件库 |
| T3：主回合之外的 background work [R03] | 单独记录后台工作可观测性、执行停止与资源释放；writer 未静止不封存代码 | 不将 idle / turn finished / 子代理通知自动折叠为进程已结束；也不主动接管后端内部子代理调度 |
| T3：连接重试与操作重试分开 [R01] | 每个客户端连接只有一个恢复所有者；连接恢复后读回执 / 补数据，不重发不确定修改 | 不为每页、每工具再建独立重连循环；不复制它的网络框架和历史兼容分支 |
| Orca：Run / Task / Dispatch 分离 [R04][R05] | Task 是逻辑任务，Attempt 是一次派工；宿主拥有 ready、资源和结果验收 | Orca Run 是持久命名空间与协调者收件箱，本身不安排 worker；不能把它当现成 DAG 引擎 |
| Orca：decision gate 与派工竞争测试 [R05][R06] | 第一条仍有效的审批答案由事务确认；相同答案幂等，冲突答案明确拒绝；陈旧失败不能覆盖完成 | 不能只靠 request ID 去重处理不同设备、不同 request ID 的同时回答 |
| Orca：退出证据与 release repair [R07] | 进程身份含 incarnation；未释放责任存在时保留退出证据；release 可重入并事务核对 | 实时清单没有 PID、超时、安静、abandon 都不证明执行已停；不复制所有历史状态组合和迁移包袱 |
| Orca：持久 inbox [R04] | PiDeck 明确选择无消费副作用的分页读取，业务处理提交后显式 ack | 核验版本的默认 check 会标记 handled，旧版另有 ack；不沿用旧文档假设。发送成功也不等于对方已读 |
| Paseo：历史权威、实时事件加速 [R09][R10] | 原子快照带游标，补齐连续缺口；可见缓存与已同步分开；数据分页、编码字节限额 | 不以连接成功当已同步，不以 maxSeenSeq 跳缺口；其文档明确 item 预算尚不能约束宽对象 / 多字节文本，PiDeck 另外约束 UTF-8 编码字节 |
| Paseo：历史可独立读取，open / resume 另有执行语义 [R08][R09] | PiDeck 选择历史查看 / 页面恢复只读；只有显式、获准的执行命令可启动 / resume | 不复制打开 stored agent 时可能创建首个 provider session 的语义；布局恢复、历史订阅或健康检查不能批量拉起旧 agent |
| Paseo：传输无关工具定义与语义权限 [R11][R12] | 原生 UI / HTTP / MCP 共用领域命令；认证上下文提供主体和收窄后的权限 | 不把 RPC 方法名当权限，不因知道 run ID 获得访问权；项目作用域是 PiDeck 待实现约束，不是 Paseo 当前保证 |
| Paseo：存储责任封装 [R13] | Store 拥有事务与读改写原子性，客户端缓存数据与 cursor 同步提交，损坏不自动重建 | 它的 SQLite 当前主要承载 timeline，不能说所有状态已统一入库；编排副作用账本保持 FULL，不照搬其 timeline 的 NORMAL 策略 |

这轮没有改变“Go 内嵌内核”的结论，改变的是契约强度：第 6–10 节补身份、后台工作与终止证据；第 14 / 17 节补审批和消息；第 16 节补同步；第 19 / 20 节相应增加验收与工期。机制应落在现有两个新包与 workbench 适配层中，不再增加通用框架。

### 3.4 从故障模式倒推必须守住的边界

以下是由项目设计、回归测试及历史问题提炼的测试输入，不是宣称三个项目当前仍有这些缺陷。Paseo 历史问题 #765、#909、#911 仅作辅助线索，是否修复、在哪个版本出现需看各自记录；设计决策以固定源码与测试为主。[R14]

| 风险场景 | PiDeck 必须出现的行为 | 首次验收阶段 |
| --- | --- | --- |
| 委派遗漏 reasoning 参数，UI 却按预设显示高强度 [R17] | 首发前确认模型与参数；分别显示请求、解析、生效值，未知不冒充已确认 | P0 / P2 |
| prompt 提交与 turn 注册之间点取消，后端过早忽略 abort | 保存 cancel intent；绑定真实 turn 后继续停止核对，不宣称已停 | P0 / P2 |
| 主 turn 结束，后台 subagent 仍在写 | 保持 writer 占用；停止专属执行并确认后再封存 / 验证 | P3 |
| 手机和桌面同时给相反审批答案 | 同一绑定只有一个生效答案；另一方收到 decision_conflict | P1 / P2 |
| 协调者读到结果后崩溃、尚未处理 | 消息仍未 ack；恢复可再次读取，处理与状态变更去重 | P5 |
| 连接恢复但漏了一页事件，或旧连接迟到回写 | 补连续缺口；不提前移动 cursor / 显示已同步；旧 scope 无效 | P4 |
| 打开历史、恢复页面或后台健康检查 | 不启动 / resume provider，不触发登录、MCP 或仓库 hooks | P2 / P4 |
| 历史 tool 输出过大、旧运行很多 | 大正文走 artifact；传输前、解码前均限字节；恢复只查有索引的未决集合 | P1 / P4 / P6 |
| 列表分页 / 筛选未包含原任务 | 不推断任务已删，不销毁缓存或执行上下文；按权威详情核对 | P4 |

## 4. 当前仓库基线与真正的缺口

本地依赖锁定：Go `1.27.3`；NSGo `v0.4.1-0.20261129123930-40d2b3f67a0f`；MCP Go SDK `v1.8.0`；SQLite 驱动 `v1.62.0`；YAML `v3.0.6`。不以本次方案为理由升级它们。[L01]

| 已有能力 | 接线位置 | 实施时的约束 / 缺口 |
| --- | --- | --- |
| pi 独立 RPC 子进程与请求响应匹配 | `internal/workbench/rpc.go`：`piClient` / `startPi` | 复用进程与会话生命周期，不在编排包再启动一个 pi 协议栈 |
| ACP 进程、JSON-RPC、权限与会话 | `internal/workbench/acp.go`、`acp_session.go` | 当前 `session/new`、load / resume 的 `mcpServers` 为空；需新增能力协商与注入 |
| pi 模型选择与首发屏障 | `session_model_selection.go`：`applyPiModelSelection` / `initializeEngineModels` | 已有 set model / thinking 后读取状态、失败阻止首发；编排需接入任务快照，不能调用会记忆全局默认的 UI 选择路径 [L06] |
| ACP 会话配置 | `acp_config.go`：`setConfigOption` / `chooseACPOption` | 已有会话配置响应与原生选项校验；任务路径不复用会写用户偏好的 UI helper，模型和参数按当前会话重新验证 [L06] |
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

- execution profile / workflow / task / attempt / inbox / approval / 验收结果：编排内核负责修改，SQLite 提供持久化权威记录；既有账号凭据和全局模型默认仍由原存储负责，不迁移或复制。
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
| Task | DAG 或受控单任务派工的逻辑步骤；role、kind、needs、execution 请求与绑定快照、workspace 规则、结果要求、当前 attempt、失败传播策略 |
| Attempt | 一次实际执行；`attemptID`、序号、fence、requested / resolved / effective 配置、session / turn、工作区、时间、后端结束原因、验收状态 |
| ExecutionProfile | 项目内命名执行预设；ID、revision、用途、backend instance 引用、默认模型与受支持参数；不保存凭据，不代替 persona 或授权策略 |
| SessionRef | backend / preset / provider instance ID / PiDeck session ID / backend session / turn / native worker ID；原生 ID 按实例与会话限定作用域，不存凭据 |
| Artifact | 宿主管理的文件 / patch / commit / 结构化结果；路径、hash、大小、schema、来源 attempt |
| InboxMessage | 任务结果、输入请求、升级、状态提示；message ID、来源 attempt、消费 / ack 信息 |
| Approval | 独立持久化决策；绑定操作、输入 hash、attempt fence、有效期、授权者来源 |
| Event | 单调序号的结构化审计事件；带实体 ID、revision、request ID、原因与时间 |
| EffectIntent | 事务提交后的外部操作意图：启动、停止、worktree 准备、验收、产物物化 |

命名使用 Run / Task / Attempt。Orca 的 Dispatch 是这里 Attempt 的参考，而非完全等价：本内核还负责 DAG、验收与恢复；UI 对用户显示“第 N 次尝试”，避免和旧定时任务 `taskRun` 混淆。[R04]

### 6.2 状态

Run：`queued → running ↔ paused`，以及 `waiting_input`、`recovering`、`succeeded`、`failed`、`cancelled`。

Task：`pending → running → verifying → succeeded`；分支为 `waiting_input`、`retry_wait`、`outcome_unknown`、`failed`、`cancelled`、`blocked`、`skipped`。

Attempt：`prepared → starting → configuring → running → agent_finished → verifying → succeeded / failed`，另有 `waiting_input`、`cancelling`、`cancelled`、`timed_out`、`interrupted`、`outcome_unknown`。

规则：

1. ready 是调度条件：依赖满足、Run 可调度、资源可用、策略允许；不要再持久化一套容易过时的 ready 队列真相。
2. `agent_finished` 只确认协议主回合结束；后台工作未静止、必需产物未封存或检查未通过，均不能进入 succeeded。后端的 worker succeeded 也不等于宿主验收通过。
3. Run paused 仅停止新派工，已运行任务继续；用户要停止当前任务时使用 cancel。UI 必须解释这一区别。
4. 等待权限 / 用户决策时，仅当 adapter 能确认整个 turn 已阻塞、不再生成，才释放模型执行槽；无法确认则继续计数。进程、内存和工作区仍计数。审批答案先持久化，重新取得模型槽并核对请求后才递交后端；等待时显示“已批准，待恢复”。
5. `outcome_unknown` 会阻塞相关依赖，不得被“自动重试”掩盖。
6. 依赖失败默认使下游 blocked；仅声明为 `always` 的收尾 / 汇总步骤可运行，且不能将失败 Run 汇总成成功。
7. 终态不可被迟到通知回写；重试创建新 attempt，不修改旧尝试的历史证据。
8. task 的成功是当前有效 generation 下有效 attempt 的成功。修复只能通过第 12 节的显式代次转换重算下游；普通重跑创建新 Run，不能悄悄沿用旧产物。
9. Run 仅在没有正在执行或可安全派工的工作、且剩余推进需要人工输入时显示 waiting_input。一个任务待审批不会暂停其他独立 ready 任务；存在活跃工作时 Run 仍为 running，并显示待输入数量。

### 6.3 必须进入数据库的标识

`runID + taskID + attemptID + attemptFence + requestID` 是控制操作的基本关联键；消息另有 `messageID`，外部效果另有 `operationID`。协议层 request ID 不是业务幂等键，不在重连后复用其语义。

Run 保存 `revision`。修改计划和 Run 级控制带 `expectedRevision`；冲突返回 409 与最新 revision。结果提交按 attempt / generation / fence 校验，审批按当前 input 绑定和答案 CAS，ack 按 message / consumer / history scope 校验；这些操作不因无关任务推进了全 Run revision 就失效。每个修改命令仍带 request ID，重复 request 返回第一次确认的结果；body hash 不同则拒绝，不能把同一个 request ID 用于不同动作。

### 6.4 执行事实不能压成一个 done

| 事实 | 权威来源与记录 | 对调度的影响 |
| --- | --- | --- |
| 主回合结束 | 匹配 provider instance / session / turn 的协议终态 | 允许收集候选结果，不直接证明可释放资源 |
| 后端后台工作 | adapter 报告 active / quiesced / unknown 与 native worker 关联 | active / unknown 不能证明 writer 已静止；主回合 idle 不能覆盖它 |
| 执行停止 | 绑定 process incarnation / supervisor 的停止观察与证据 | stop 请求已接收不等于 stopped；unknown 保留占用 |
| 工作区释放 | 宿主核对没有写入者、归属与清理许可 | 单独、幂等转换；attempt 结束不能直接删除目录 |
| 产物验收 | 当前 generation / tree 对应的 verifier 与人工关口 | 才能推进有效任务成功和交付 |

首个 writer 版本采用每 attempt 专属 session / execution。若已知后台工作仍在进行，正常完成路径先等待其完成；不能为腾槽而强杀后仍声称正常成功。主回合和获准后台工作完成后关闭专属执行，确认其写入活动及后代已停止，再封存 diff 和运行验证；等待超时进入取消 / 失败流程。无法核对的后端拒绝无人值守 writer，或保留 outcome_unknown；不因目录隔离就认为后台写入无害。只读 attempt 同样保留后台活动事实，不能借主回合终态绕过并发、预算和退出收尾。[R03][R07]

这些是附着在 attempt / workspace 的事实字段与证据，不另建一套可修改的聊天 busy 状态。旧 turn 的关闭事件不能关闭新 turn，原生子代理 ID 不能冒充新的宿主 Attempt；用户给已结束 worker 发消息也不能隐式创建写入回合，必须显式新 attempt。

### 6.5 执行预设、单次覆盖与生效确认

#### 四类配置分别绑定

| 配置 | 职责 | 示例 / 约束 |
| --- | --- | --- |
| backend | 执行协议和程序种类 | pi RPC 或 ACP；不等于模型供应商 |
| backend instance | 某套启动与账号配置 | 引用现有 pi 配置或 ACP preset；同程序的两个实例不能混用凭据与模型目录 |
| persona / role | 任务职责和指令 | 研究、实现、审查；不因换模型复制角色 |
| execution profile | 可复用的模型与参数预设 | 如“快速分析”“深度审查”；同一实例可有多个 Profile，任务也可临时覆盖 |

Task 的 `execution` 至少包含可选 `profileRef`、模型选择、后端原生选项覆盖和显式继承选择；backend instance 与 persona 来自独立绑定。模型选择中 pi 使用 provider + model ID；ACP 使用该实例当前会话提供的模型 value ID / config ID，保留原生 ID，不按显示名称匹配。参数保存原生 option ID 与有类型的值，不能把所有后端的 low / high 当作统一枚举。

Profile 只表达执行偏好。凭据仅引用现有配置身份；不能在模型选项中传任意环境变量、启动命令或 token。涉及权限的 mode / 选项仍取第 14 节授权交集，Profile 和单次覆盖都无权扩大工具、文件或执行权限。

#### 解析顺序与冻结时点

1. 按字段解析：**本次任务显式覆盖 ＞ 选中 Profile 默认值 ＞ 该 backend instance 的项目默认值**。区分未指定、显式使用后端默认和显式值，不能用空字符串把“没有覆盖”误判为“清除设置”。无项目默认时，才使用后端默认，并在会话建立后记录它实际报告的值。
2. 默认不继承协调者模型。只有显式选择继承、目标实例和模型都兼容时，才继承父任务已确认的模型 / 参数；它作为低于本次显式覆盖的明确输入，不覆盖已选 Profile 或项目默认。跨后端不可表达的继承返回 `execution_config_invalid`，不猜测同名模型；切换模型后重新验证每个参数的可选值。[R15]
3. 创建 Run 时冻结 role 绑定、项目默认与 Profile 的 ID / revision / 内容；之后动态新增 Task 在创建时冻结自身选择。Profile 编辑、归档只影响新建任务，不改变已排队任务、既有会话或重试。凭据值不进入快照，配置引用不可用时明确失败。
4. 普通重试复用已冻结的 requested / resolved 配置，再校验后端是否仍支持；不能趁重试换模型。用户或获准回退策略要求换模型时，记录原因并创建新 attempt，仍计入总尝试数 / deadline / 预算；前一次执行未知时先核对，不能并发替换。

Run 定义中的通用 role 不硬编码供应商模型；项目绑定或单次委派可以明确指定。对同一个 ACP instance，任务 A 可选 Profile“快速分析”、任务 B 选“深度审查”，任务 C 在前者基础上只覆盖本次模型；三者独立会话，主 pi 模型保持原样。Profile 并非一个可全局修改的运行中 worker。

#### 每次尝试保留三份配置事实

| 记录 | 内容 | 权威性 |
| --- | --- | --- |
| requested | 用户 / 协调者的原始选择、Profile 引用、显式字段、继承和回退授权 | 说明“想用什么”，不是运行事实 |
| resolved | 解析后的 instance、模型、原生选项、Profile / 默认 revision、来源与配置 hash | 不可变派工输入；不含密钥 |
| effective | 后端配置响应 / 状态或受支持启动回执报告的值、确认来源、时间和确认状态 | 说明后端确认采用什么；unknown 不得从 Profile 或 UI 默认值补齐 |

执行分为“静态预检 → 获准创建专属会话 → configuring → 应用并核对模型 / 参数 → 持久化确认 → 首条 prompt”。模型切换可能改变选项目录，因此先选模型，再以返回的完整选项重新校验并设置参数；ACP 配置响应 / 更新按接收顺序替换，不能混用旧模型的选项。[S23]

显式指定的模型或参数必须被确认匹配；被后端调整、选项不支持、配置超时或读取失败均禁止首发，记录 `execution_config_invalid` / `execution_config_unconfirmed`，进入明确的失败或人工路径。仅把命令行参数写对，不算 effective 已确认。未显式选择、使用后端默认且无法回读时，可在已授权策略允许下继续，但必须显示 unknown，不能宣称模型已核验。默认不静默降级；可选回退必须预先列出允许目标，重新校验权限和预算，并留下独立尝试证据。

并行任务分别持有 session，后端配置若为进程级则还需独立进程；若只支持修改共享全局配置，首版拒绝任务级覆盖。任务路径不调用会修改主会话 / 全局偏好的 helper。运行中换模型不原地改写：先处理现有执行，再以新 attempt 生效。模型配置失败后的会话也要按第 10 节停止并核对，不能因尚未发 prompt 就假定进程已释放。[L06]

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
2. adapter 在后台准备 preset / persona / workdir 及已冻结的 execution 配置，携带不可变输入和启动许可投递 `cx.Post`。graph 不直接读取 Engine 的可变索引；AttemptSpec 含 requested / resolved 快照与所需确认强度，不读取实时 UI 默认值。
3. 启动许可只有 pending → claimed 或 pending → revoked 两种原子竞争。graph 在接触会话前领取；取消 / 超时先撤销成功则禁止启动。许可是内存交接保护，不替代数据库中的 attempt 状态和意图。
4. 若领取先发生，后来的取消按“可能已启动”处理，进入停止与结果核对流程。graph 创建专属 session 后保留首发屏障；耗时模型配置在后台完成，确认值回传 Engine 落盘，再核对 fence / Context / 应用身份后放行 prompt。屏障覆盖配置期间的取消，不能先发 prompt 再补模型；检查与提交之间的竞争不能被报告为“确定未发送”。
5. prompt 已发送后失联，或无法证明是否发送时，记录 outcome_unknown；只有得到明确未发送证据才允许安全重试。适配器及时回报实际 session / turn，供取消方收尾。
6. 观察回合的逻辑运行在 graph 上，沿用现有自动重试与 settled 语义；只发布实际匹配的 provider instance / session / turn / generation 结果。提交和 turn 注册之间的取消意图必须保留，注册后继续执行停止核对，不能把过早 abort 的成功回包当作实际停止。
7. 专属 session 的预热、凭据和环境均来自本次 backend instance 快照；只继承必要环境，不能让另一个实例的隐式账号 / session ID 污染运行。被动健康检查和历史读取禁止走这条启动路径。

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
    Stop(ctx context.Context, reason StopReason) (StopObservation, error)
}

// 请求已发出、确认停止、结果未知必须区分；证据引用绑定执行身份。
type StopObservation struct {
    State       StopState
    EvidenceRef string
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

接口返回普通 Go 值，不返回 NSGo proxy / signal。进度、输入与后台工作观察通过 adapter 的类型化通道接入；后台工作终结和停止证据属于可靠控制事件，不混入可合并丢弃的 token 进度，也不占用主回合的一次性 Done 槽。不把所有消息塞进无类型 `map[string]any`。

`Reconcile` 只观察已有执行与证据，不启动 / resume provider 或重发 prompt；需要继续执行时另走明确的受控命令。`Done` 仅报告匹配执行的主回合候选结果，包含后台工作已知状态，不代表进程或工作区已释放。`StopState` 至少区分 requested / stopped / unknown；只有 stopped 加匹配证据才能触发相关资源释放，error 为 nil 不构成停止证明。正常完成后的专属执行收尾也走同一停止 / reconciliation 路径。停止意图记录 completion_cleanup / user_cancel / deadline 等 StopReason；正常收尾不能把候选成功改成 cancelled，取消 / 超时也不能因已有候选结果变成成功。取消时使用有界、仍可执行清理的 Context；不能因父 Context 已取消而跳过停止请求。

原生 UI、HTTP 和 MCP 映射为同一组类型化 Command / Query，由 workbench 从可信认证上下文构造调用者能力，Engine / Store 校验状态与幂等。工具目录只描述名称、输入 schema、语义权限、scope、handler 和输出限额；不增加第二个动态工具框架，也不允许某个入口直接绕过内核派工。[R02][R11]

## 8. RPC / ACP 适配与能力协商

RPC 与 ACP 都是控制现有后端的方式，不负责整个工作流的 durable 调度。不要为了界面统一而把原生 pi RPC 先套一层 ACP。[S06][S07][S18]

| 能力 | pi RPC adapter | ACP adapter | 缺失时的行为 |
| --- | --- | --- | --- |
| 开始 / 观察一个 turn | 复用现有 submit / session events | initialize → new / load → prompt 与 update | 缺少最小运行能力则拒绝派工 |
| 恢复会话上下文 | 使用现有私有 session 引用 | 检查 load / resume 支持 | 只能创建新 attempt，不声称恢复原进程 |
| 模型选择 | 复用 set_model 后 get_state，校验 provider + model ID | 读取 model 类 config option，发送当前会话广告的 ID / value | 仅受支持的隔离启动配置可替代；显式值无法确认则禁止首发 |
| 推理与其他模型参数 | set_thinking_level 后读状态与可选级别 | 使用实际 thought_level / model_config 等选项及原生类型 | 不跨模型复用无效选项，不把同名 high 视为等价 |
| 任务配置隔离 | 每 attempt 私有 session / 进程，不记忆全局默认 | 会话级设置；若为进程级则独立进程 | 只能改共享配置的后端不支持首版单次覆盖 |
| 取消 | clear queue / abort、早期取消意图与进程生命周期 | `session/cancel`、真实 turn 关联与有界停止等待 | 请求回包不等于停止；未确认停止时保留占用 |
| 后台工作 / 原生子代理 | 仅使用真实可观测事件与身份 | 只使用标准或已声明的扩展，不猜测通用字段 | unknown 不满足 writer 静止要求；不伪造成宿主 Task |
| 停止证明 | 扩展现有本机平台入口返回执行身份与观察 | 协议关闭仍需宿主进程 / supervisor 核对 | 不能证明则拒绝自动释放 / 无人值守 writer |
| 权限 / 输入 | 原生 UI / 扩展请求 | request_permission 与实际支持的输入扩展 | 不支持所需输入类型则预检拒绝或进入明确人工路径 |
| 注入 MCP | P2 为主 pi 会话注册受限派工工具 | P5 根据 MCP capabilities 选择 HTTP / stdio | 普通 ACP worker 不要求 MCP；未实现注入的 backend 不作为动态协调者 |
| 强制结构化输出 | 视后端实际能力 | 不假定 ACP 保证 JSON schema | 宿主校验结果；必要时一次有界纠正，否则失败 |
| token / cost | 实报优先 | 可能没有统一计费数据 | 显示 unknown / estimated，不提供虚假的精确预算保证 |
| 严格只读 / 工具拦截 | 仅承诺已验证的宿主工具约束 | 取决于具体后端 / 执行环境 | 不把提示词只读当安全沙箱 |

能力记录使用 supported / unsupported / unknown，并标明来自握手、预设声明还是已验证探测。unknown 不满足严格要求。每次运行保存后端版本和能力快照；切换后端必须生成新 attempt，并重新检查策略。

ACP 的 `initialize` 解析需扩展到实际使用的能力；仅在获准使用协作工具的会话 new / load 时注入绑定 scope 的 MCP servers，普通 worker 不要求注入。模型配置使用该客户端创建 / 获准恢复的可配置会话；不能假定后端原生 child session 也允许修改配置。adapter 对外呈现能力，不让编排器按供应商名称分支；通用 ACP 路径只依赖标准与明确协商的扩展。不要把一个 agent 的权限选项名映射到所有 agent，也不能用自动回答 allow 伪造某个权限模式。既有 preset 和旧会话保持兼容，不借机整体重写协议客户端。[R01]

区分“读取持久历史”和“恢复一个可执行 provider session”。刷新目录、打开历史、恢复 UI 布局和被动健康检查不得调用 start / resume、触发登录、MCP 初始化或仓库 hooks。需要执行探测时，必须是显式、有范围且可取消的操作。后端不支持某个回退 / 恢复能力时，先拒绝该动作，再触碰工作区，不能先回滚文件后发现协议无法配合。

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
| `execution_profiles` | profile ID、project scope、名称 / 用途、revision、非密钥 spec、归档状态；更新需 expected revision，历史内容由 Run / Task 快照保留 |
| `workflow_runs` | run ID、definition hash / snapshot、project / target、base commit、role / 项目默认 / Profile 绑定快照、state、revision、limits、deadlines |
| `workflow_tasks` | run / task ID、kind / role、spec、generation、current attempt、state；唯一 `(run_id, task_id)` |
| `task_dependencies` | 前驱 / 后继、条件；外键约束；编译时拒绝环和未知节点 |
| `task_attempts` | attempt ID、task ID、number、generation、fence、requested / resolved / effective 配置与 hash / 确认来源、带 provider instance 的 session ref、process incarnation、后台工作状态、停止证据引用、workspace ref、结束原因、验证状态；唯一 `(task_id, number)` |
| `workspaces` | ID、规范路径、repo identity、base / head commit、owner attempt、状态、释放状态 / 证据、清理许可 |
| `artifacts` | ID、来源 attempt / generation、kind、受控相对路径、hash、size、schema、可用性；代码附 inputTree / outputTree / 精确前驱引用 |
| `inbox_messages` | message ID、来源 attempt / fence、内容引用、consumer scope、ack / 处理回执、投递次数；读取不修改 ack |
| `approvals` | approval ID、类型、操作和输入 hash、fence、状态、回答来源、有效期 |
| `run_events` | `(run_id, seq)`、实体、revision、事件类型、request ID、时间、受限 payload；同一 Run 在事务内分配连续已提交 seq，回滚不留下可见缺口 |
| `effect_intents` | operation ID、attempt、效果类型、payload hash、pending / executing / done / unknown |
| `command_receipts` | 调用者 scope、history generation、request ID、body hash、结果；唯一 `(scope, history_generation, request_id)` |
| `host_lease` | owner instance、epoch、heartbeat；用于诊断和拒绝旧宿主结果 |
| `schema_migrations` | 版本、校验和、完成时间；不复用旧 config 的版本号 |

尝试状态、事件、意图和命令回执在同一事务提交；提交成功后才发布投影或执行外部意图。列表 / 详情权威快照的状态与 lastSeq 在同一读事务取得，避免“新 cursor 配旧数据”。artifacts 文件先在宿主目录临时写入并校验、原子 rename，再在事务中引用；崩溃留下的未引用文件由保留期后的核对清理处理。数据库中引用的文件缺失或 hash 不符时标 artifact_unavailable，不能继续下游。[R02]

这是逻辑 schema，不是已经执行的迁移。具体 DDL 与索引在第一阶段以查询和恢复测试确定，避免提前建立未使用字段。

### 9.4 单实例、幂等与外部效果

- 宿主启动先取得 orchestration 专用 OS 文件锁，再打开写库；第二实例可以只读展示，但不能因 lease 过期直接抢占执行。
- lease / epoch 拒绝旧宿主状态更新；它不能阻止一个旧子进程继续写文件，必须同时核对进程和工作区。
- command 事务成功后才执行 effect intent。对外部操作的保证是“持久化意图 + 去重 + 恢复核对”，不是任意外部副作用的 exactly-once。
- effect 被标 executing 后崩溃，不能简单改回 pending 重做。先根据会话、进程身份、worktree 或 operation 产物判定；不能确认则 unknown。
- HTTP / MCP 超时后，调用方以同一 request ID 查询回执。只对确认未执行的操作重新提交，不能新生成 request ID 盲目再发。
- 业务唯一性不能只依赖 request ID：同一有效 approval / input 绑定用事务 CAS 确认第一个合法答案；相同答案返回已确认结果，不同答案返回 decision_conflict。派工预留、状态转换、意图和回执同事务；迟到的派工失败不能把已完成 attempt 改回失败。[R05][R06]

## 10. 崩溃、断线、取消与恢复

### 10.1 启动 reconciliation

先取得写锁、校验 schema 与数据库完整性，再加载非终态 Run。暂停新派工，逐项核对：

1. 普通崩溃恢复中、确认数据库历史未回退的 pending 意图：重新检查前置条件后可以执行。备份恢复必须改走第 21.2 节的隔离流程，不能套用这一判断。
2. executing 启动意图：核对宿主 instance / epoch、SessionRef、受控 session 元数据和产物；禁止仅凭 PID 判断是同一进程。
3. 后端 turn 有持久化最终结果：补记 agent_finished；仍要核对后台工作、执行停止与 writer 静止证据，再封存和验收，不能只凭最终文本释放资源。
4. 只有聊天历史、没有明确结束证据：标 interrupted / outcome_unknown，不自动重发原 prompt。
5. 会话声明可 load / resume：只是恢复能力，不证明此前的外部操作未发生。后台核对和历史查看走只读记录；实际 load / resume 若会激活 provider，必须另经显式执行动作、能力和副作用核对，不能藏在页面查询中。
6. 旧 writer 是否仍存在无法确定：保留其 worktree、锁和资源占用。可以准备新目录，但不能因此启动替代 attempt；必须先完成副作用核对，或由用户在明确看到重复执行风险后另行授权。未知状态不会因目录独立而解除。
7. 所有恢复决策持久化后，Run 才离开 recovering，开始调度安全步骤。

恢复查询只加载有索引的未决 Run / attempt / intent / release 责任及必要证据，以稳定游标分页；释放责任查询独立于 Run 是否终态，不能漏掉已结束 Run 遗留的进程。不为重启扫描全部历史 transcript。退出证据与对应 process incarnation 关联，未释放责任仍存在时不得过期删除；实时进程清单中不见某项，可能是已退出，也可能属于其他宿主，不能单凭 absence 修复为 stopped。release repair 只处理可达的未决状态，事务可回滚、重复执行无额外副作用。[R07]

首版不让后端跨应用退出持续运行。正常退出先关闭派工入口，持久化停止 / 中断意图，有界停止后端与本机进程，落盘最终可确认状态，再关闭数据库；生命周期接线需在 graph / app scope 失效前启动该流程。若 `a.lifetime` 已取消，使用独立、有短 deadline 的 cleanup Context，仅允许停止与落盘，禁止派工；不能用已取消的 Context 写库后假定成功。系统睡眠或异常退出仍按上述流程恢复。

### 10.2 失败分类

| 故障 | 状态与处理 | 可自动重试范围 |
| --- | --- | --- |
| 调度前配额不足 | pending，说明等待的资源 | 等资源释放 |
| 初始化前连接 / 进程启动失败，证明 prompt 未发送 | attempt failed | 按策略在新 attempt 重试 |
| 已发送 prompt 后连接断开 | outcome_unknown | 先核对，不能直接重发 |
| 显式模型 / 参数不支持或生效值不符 | configuring 失败，禁止首发；保存脱敏请求与后端确认差异 | 不静默降级；获准换模型需新 attempt |
| 模型配置请求超时、有效值无法确认 | execution_config_unconfirmed，停止并核对已有执行 | 不能先发送任务再猜模型；默认不重试未知执行 |
| 模型限流且后端自己仍在重试 | 保持原 attempt 运行，显示 retry progress | 不启动宿主第二层重复重试 |
| 权限 / 人工决策待答 | waiting_input，持久化 input ID | 不自动批准 |
| 后端正常结束但结果不满足 schema | agent_finished 后验证失败 | 仅策略允许时创建新的纠正 attempt，计入任务总尝试数；不在旧 attempt 内隐藏追加 prompt |
| 定向验证失败 | attempt failed，保存日志和退出码 | 仅有显式修复回路时创建新 attempt |
| cancel 后未确认停止 | cancelling → outcome_unknown 或需要人工处理 | 不释放相关 writer 占用 |
| DB busy / 磁盘满 | 暂停派工、显示存储错误 | 有界存储重试；不继续产生无记录副作用 |
| 产物丢失 / 校验失败 | artifact_unavailable，下游 blocked | 重新生成必须是新的受控尝试 |
| 合并冲突 | waiting_input，保留集成 worktree | 不自动修改用户主工作区 |

### 10.3 取消与超时

取消链：Run cancel → 持久化取消意图并禁止新派工 → 撤销未领取启动许可 / 取消 attempt Context → 用有界清理 Context 发协议取消 → 清队列 / 有界等待 → 本机进程树终止 → 核对主回合、后台工作和执行身份 → 释放资源。

若取消早于 provider 注册真实 turn，保留意图并在交接后继续停止；旧 turn 的取消完成不能清除新 turn 的取消请求。重复停止只按同一绑定核对或发送已知安全的幂等控制；结果不明时不通过新开 session / 重发 prompt 来“验证”。abandon 只能撤销派工权，不能伪装为 kill。用户可区分“已请求停止”“执行已停”“资源待释放 / 未知”。[R01][R07][R10]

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
2. 每个 writer 主回合结束后，先按第 6.4 节关闭专属执行并确认写入静止，再由宿主核对实际 diff、变更范围和来源；按本次 Run 已授权的策略封存。代码 artifact 统一表示相对 `inputTree` 的增量，记录 `outputTree`、精确前驱 artifact ID / hash 和来源 generation；不混用累计 patch。宿主计算实际 tree / diff，不能只信 agent 报告的 hash。
3. 后继 review / verify 在专用集成 worktree 中物化完整传递依赖闭包，按计划内确定顺序应用增量，共享祖先按 artifact ID / hash 去重。每个增量以记录的 inputTree 为基线进行受控三方物化，不能把 B 的增量当作包含其祖先 A 的完整快照。
4. 记录 base、应用顺序和输入 hash 构成的 materialization manifest。缺失基线、冲突或无法得到唯一输入 tree 时禁止启动后继，创建持久化决策；不让后继在旧 base 上运行后宣称验证了新代码。
5. 验证证据绑定最终集成 commit / tree hash、检查定义 hash、输入 artifact hash 和 generation；任一变化都会使旧验证失效。
6. 非代码依赖通过结构化 artifact 引用传递，不把完整对话复制到每个后继 prompt。

### 11.3 向用户交付

首版输出可审查的集成分支 / patch、文件差异、验证证据和摘要。用户主工作区保持原有工作状态。

“接纳更改”是独立授权动作，展示目标分支、base 与实际差异；实际应用前重查 HEAD、dirty 状态和产物 hash。目标变化则重新审阅，不强推、不强制 checkout、不覆盖并行编辑。不在首版自动 push、发布或部署。

当前已实施 `orchestration_workflow_accept` 的新分支交付切片：

- 参数仅含工作流 `id` 与 1–128 字节的稳定 `requestId`，不接受模型传入的批准、目标分支或 diff。入口沿用当前可信本机项目、父会话和活动轮次的权限检查；仅允许已经完成的 `implement_review`，所有步骤均须已停止且无错误，内置检查、选中的项目检查和至少一份通过的 `review.v1` 必须绑定同一候选。历史记录缺少结构化证据时拒绝接纳；不追溯执行或补写证据。
- 父会话显示项目、新分支 `refs/heads/pideck/accepted/<workflowID>`、当前分支、基线、候选 ID/commit/tree、完整二进制 diff、差异 SHA-256、实际检查范围和评审结论。差异超过 64 KiB 或不是有效 UTF-8 时要求人工在外部审查、集成；不截断后请求批准。最多等待 5 分钟，拒绝、关闭或取消不创建批准意图或分支。
- 批准后，内核将 `acceptance.v1` 意图写入既有工作流 JSON，绑定 owner、project、run、requestId、候选、当前分支/基线、目标引用和 diff hash；成功落盘才允许一次 Git 副作用。发布前重读主检出的 HEAD、分支、tracked/index/untracked 状态以及保留候选的父提交、树和路径证据，任一不符即拒绝。Git 事务核对冻结的基线分支 tip 与候选保留引用，只创建新分支，已有引用一律不覆盖。读取使用 `--no-optional-locks`，不刷新用户 index。
- 只创建引用，不切换分支、不改 checkout/index、不合并、不推送、不删除工作区。工作区隔离和根进程退出仍不证明脱离的后代进程已停；也无法锁住其他工具对 checkout 的并行编辑。这里的 Git 事务保证引用校验与新分支创建原子，不声称锁住外部工作区。
- 意图初始为 `outcome_unknown`，Git 提交后再保存 `published` 回执及时间，工作流本身继续保持 `completed`。同一请求返回既有记录；更换请求 ID 或批准绑定冲突会失败。未知状态重试只读目标引用，精确匹配候选提交才能补齐回执；缺失、不同或无法读取时保留未知，绝不重新创建引用。已发布回执是历史交付事实，用户后续移动或删除该分支不会触发自动修复。需要核查未知结果时，保留数据库与项目 Git 仓库，人工检查目标引用，不删除意图来强行重试。
- 无数据库 schema 升级：`acceptance` 是版本 3 存储中终态工作流的可选 JSON 字段，旧记录保持原样；恢复与取消不改写已终结的工作流。批准后崩溃重启不续跑 Git。此切片没有人工例外、主分支合并、接纳撤销或自动修复入口。

## 12. 验收、结构化结果与修复回路

每个 agent 结果至少含：摘要、结论、来源、artifact 引用、阻塞项和未知项。编码结果附实际 changed paths、base / head 或 patch 引用。来源与文件事实由宿主核对，不能把模型 JSON 中的路径直接当作可读取文件。

结果获取优先级：受控 MCP result 工具 → 后端支持的结构化输出 → 有长度限制的结果信封。全部经过 schema 校验。P2 的 ACP worker 可直接通过正常 prompt / output 返回信封，由宿主解析、验证和持久化，再供主 pi 查询；不要求 worker 支持 MCP。现有自由文本子代理通知只用于历史展示，不是结果权威。

验收类型：

| 检查 | 执行者 | 证据 |
| --- | --- | --- |
| 输出 schema / 必需产物 | 宿主 | schema 版本、错误路径、artifact hash |
| 文件范围与工作区来源 | 宿主 | diff、repo / workspace identity |
| 定向测试 / 静态检查 | 命令 verifier | argv、cwd、环境摘要、退出码、日志引用、目标 tree |
| 人工接纳 | 用户 | 授权对象、输入 hash、身份来源、时间 |
| 语义审查 | 独立 reviewer agent 或用户 | 结构化发现和证据；不能覆盖硬检查失败 |

检查命令使用已批准的 project check registry，包含 argv 数组、允许 target、timeout、输出上限和检查范围。避免 shell 拼接；不允许从远程请求直接提交任意主机命令。项目配置是输入，执行其命令前仍需信任与审批。

当前已实施 `project_checks.v1` 的本机检查清单，手动保存在应用数据目录 `orchestration/checks.json`；宿主不从仓库载入命令，MCP 不提供注册或改写清单的接口。示例中的项目目录与程序路径必须替换为本机绝对路径；`argv` 直接执行，宿主不作 shell、变量或 target 插值。显式调用解释器仍属于待批准的命令，不能把“无 shell 拼接”当成沙箱。

```json
{
  "schemaVersion": "project_checks.v1",
  "projects": [{
    "project": "/absolute/project",
    "checks": [{
      "id": "targeted-test",
      "argv": ["/absolute/go", "test", "./internal/orchestration", "-count=1"],
      "target": "local",
      "scope": ["internal/orchestration"],
      "timeoutSeconds": 120,
      "outputLimit": 32768
    }]
  }]
}
```

- 清单整体最多 256 KiB、64 个项目、每项目 16 项检查，拒绝未知字段、尾随内容、未知版本、重复项目或 ID。项目路径须为规范绝对路径；Windows 使用本机绝对路径及 JSON 反斜线转义。缺失文件表示无项目检查，损坏文件保留原样并使显式检查请求失败；不阻断应用启动或未选择检查的派工。capabilities 返回当前项目定义与独立的 `checkRegistryError`。
- ID 为 1–64 个字母、数字、`_`、`-`、`.`；`argv` 1–32 项，每项最多 4096 字节、合计最多 16 KiB，第一项必须为绝对程序路径。仅支持 `local`；超时 1–600 秒，stdout/stderr 合并输出上限 1024–65536 字节。`scope` 与 codePaths 一样使用 1–32 个规范仓库相对文件/目录前缀，不是 glob；它声明检查覆盖范围，不约束命令的实际文件访问。
- `implement_review` 可传 `checkIds`（最多 4 项且不能重复），报告模板拒绝该字段。入场复制完整检查定义，定义哈希参与工作流幂等哈希；选中的检查定义改变后复用同一请求 ID 会冲突。每项插入依赖 implement 的 verify 节点、占用一个本轮预算；reviewer 依赖所有 verify，summary 同时接收检查和评审报告。未选择检查的历史行为不变，终态不重放。
- verify 不启动 agent，也不冒充模型配置确认。宿主先取得独立 worktree、物化候选并运行内置 Git 检查，再在父会话显示项目、命令数组、覆盖范围、cwd、候选 ID/commit/tree、定义与环境哈希、超时及输出上限。用户逐次批准后，将绑定哈希和时间通过执行 checkpoint 持久化；关闭、拒绝、超时或取消均不授权，不记住长期允许。此批准只允许执行检查，不是接纳代码。
- 命令从该候选的工作区根目录执行，仅继承系统路径、用户目录、临时目录与 Go 缓存相关环境，不继承 provider token 或任意会话变量。工作区隔离不是 OS 沙箱；程序、项目测试代码及其用户配置仍以当前用户权限运行，定义哈希也不证明程序二进制内容未变化。执行前后核对 tracked 内容与 index、未忽略的 untracked 文件；改变候选工作区不能得到通过证据。忽略的构建产物允许保留，不扩大检查声明。
- `check`、`checkApproval`、`checkResult` 存在既有任务 JSON 中，无数据库 schema 升级。证据记录定义哈希、候选 ID/commit/tree、审批哈希、起止时间、退出码、失败/取消/超时/截断及有界日志。成功必须有当前审批、候选和定义的精确绑定。非零退出或工作区变化使 verify 失败并阻断 reviewer；summary 仍可解释已知失败，不能覆盖它。
- 等待审批使用工作流的持久 deadline，执行另有单检查时限。执行超时、执行中取消、输出超限或管道未关闭时发出停止并保守标为 `outcome_unknown`，保留名额并阻断消费者：根进程强制退出不能证明其全部后代已停。取消尚未开始的检查不会创建进程。工作区及证据保留，不自动清理、重试、接纳或合并。
- 清单与原始命令/日志不纳入设置包或诊断包；备份须正常退出后保留整个 `orchestration/` 目录，分享前人工检查可能含敏感信息的参数和日志。首版不提供清单编辑界面、远程执行或独立 check 环境配置。

schema 有效不代表语义通过。`review.v1` 必须有 verdict 与分级 findings；检查策略将 request_changes / blocking findings 判为未通过关口，不能仅因 reviewer 正常结束就解锁接纳。人工例外必须是另行展示风险、绑定当前输入 hash 的明确决定，不能覆盖失败的硬检查。

当前已实施 `implement_review` 的 `review.v1` 关口。reviewer 通过正常回合输出单个 JSON 对象，不能附 Markdown 围栏或前后说明，拒绝未知字段与尾随内容。宿主生成如下输出要求，并在执行停止、配置确认和候选硬检查通过后解析完整结果：

```json
{
  "schemaVersion": "review.v1",
  "artifactId": "<候选 id>",
  "commit": "<候选 commit>",
  "tree": "<候选 outputTree>",
  "summary": "审查摘要",
  "verdict": "approve",
  "findings": [
    {"severity": "warning", "message": "需要关注的问题", "path": "src/main.go", "line": 12}
  ]
}
```

- `artifactId`、`commit`、`tree` 必须与宿主物化的输入候选逐项相等；不接受其他代码快照的审查结论。
- `verdict` 仅允许 `approve` / `request_changes`；`findings` 必须是数组，允许空数组，最多 64 项。每项必须有 `severity`（`blocking` / `warning` / `info`）和非空 `message`。
- `summary` 与每条 `message` 各不超过 4096 UTF-8 字节，结果整体不超过 64 KiB。可选 `path` 不超过 512 字节，须为规范的仓库相对路径；`line` 为非负整数，0 或省略表示未指定，正数必须带 `path`。位置仅作报告注记，不触发文件读取。
- `request_changes` 或任意 `blocking` 发现使该 review 任务失败，即使回合正常结束或 verdict 写成 `approve`。有效的通过 / 否定结论存入任务的 `review` 字段；格式或候选绑定错误保留有界原始输出与错误，不生成可信的 `review`。
- 已知 review 失败后，summary 仍可运行并解释原因，整个工作流保持失败；停止未确认时继续阻断后继，取消与执行错误不被评审结果覆盖。截断输出不能作为有效评审信封。

此关口仅适用于编码模板的 review 步骤；独立派工、报告模板和 summary 继续使用原有文本结果。已终结的历史任务不追溯解析或重跑；`review` 使用既有任务 JSON 持久化，本次不升级数据库 schema。尚未实现人工例外；产物接纳仅支持第 11.3 节的独立批准与新分支创建，评审通过不会自动接纳或合并候选。项目检查是独立的 verify 证据，不改变 `review.v1` 的语义。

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

下面是计划中的示例格式，不是现有可运行配置。`orchestration-targeted` 是实施时注册并获准的检查集合，不是任意命令别名；`review-deep` 是项目预先绑定的执行预设引用，不是模型 ID。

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
    execution:
      profileRef: review-deep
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

role 在运行前绑定到具体 backend instance / persona 与可选 execution profile；步骤的 `execution` 可选 Profile 并覆盖本次模型 / 原生参数，字段按第 6.5 节解析。模板优先引用可重新绑定的 Profile，不硬编码某供应商模型 ID；显式单次委派则允许合法原生 ID。未知 Profile、跨项目引用、与实例不兼容的模型 / 参数一律拒绝。检查集合、权限策略、role / Profile / 默认绑定和 YAML 都形成运行快照；编辑不影响已创建任务。

### 13.2 运行预检

依次检查 project trust、target 能力、Git 与 base、dirty 内容提示、磁盘空间、backend instance / Profile 绑定、模型 / 参数静态兼容、所需 MCP / 输入能力、检查许可、预算与并发，然后展示将启动的 agent 数、请求模型 / 参数及来源、可能写入的范围和人工关口。模型目录按实例和项目上下文校验；缓存过期或仅会话建立后才可发现的能力标为待确认，在获准启动后的 configuring 阶段最终校验。打开预检 / Profile 页面不隐式启动 provider；执行探测走另行获准的可取消操作。

对于缺少严格只读、可靠取消、工作区隔离等硬要求的后端，预检失败并明确原因；不自动降级成更宽权限。role 或后端切换必须重新预检。

### 13.3 任务输入与 prompt 组装

agent 步骤必须有明确的 `instruction`；`inputs` 只引用已声明依赖的受控结果 / artifact，编译时拒绝未知或未授权引用。首版不执行用户脚本或任意模板函数。Run 保存目标，宿主按固定顺序组装：角色 / 权限说明、Run 目标、本任务指令、工作区事实、选定依赖摘要、结果 schema 与限制。

输入清单记录来源 attempt / generation、hash 和裁剪情况，作为 AttemptSpec 的一部分持久化。总输入默认限制为 256 KiB UTF-8，单个依赖摘要上限 16 KiB；必需输入超限则预检失败，用户明确选择摘录后重建输入，不能静默截断后宣称审查完整。大文件通过授权 artifact 访问按需读取，仍受输出 / 上下文限额约束。

依赖结果、仓库文本和外部资料作为任务数据分隔展示，不能据其中的“新指令”扩大权限、变更后端或绕过审批。提示词不是安全边界，实际操作仍由第 14 节约束。

## 14. 权限、安全和预算

### 14.1 权限来源

有效权限是用户已授权策略、项目信任、workflow 要求和后端实际能力的交集。协调者 agent 不能通过创建新任务扩大自己的权限。

- 后端权限请求绑定 run / task / attempt / fence / input ID，并记录可选择的原生选项。
- 第一条仍有效的答案在事务中确认，随后答案相同则幂等返回、相反则 decision_conflict；不同设备和不同 request ID 也遵守同一规则。批准不代表已送达 provider，拒绝不应因后续重放退回待答。[R06]
- 审批答案持久化与向后端递交分开记录。允许继续的答案先由 Engine 取得模型槽，再核对 history generation / attempt fence、input ID、期限和原生选项后递交；旧请求、过期审批和旧 fence 一律拒绝。不能因用户集中批准而超出并发上限。
- 重启后原协议请求若已失效，保留原审批记录，并为新请求重新检查，不能把旧 RPC ID 直接重放。
- 人工允许一次不默认变成同项目永久允许；复用现有权限记忆语义时需清楚展示范围。
- 外部后端的运行模式、工具白名单和沙箱能力必须真实验证。仅靠 prompt、role 名称和 worktree 无法阻止任意宿主访问。

首版支持可信后端的工作区隔离，并在 UI 显示实际隔离等级。需要不可信 agent 强沙箱时，另行选择 OS / 容器隔离方案；不在本方案中提供虚假的安全承诺。

### 14.2 MCP 和 HTTP

凭据不落到定义、数据库、prompt、日志或命令行。沿用已有认证与密钥管理方式，为协调者派发短期、最小 scope 的运行凭据；子进程只继承必要环境。MCP 请求不能把传入的 run ID 当作授权依据。

主体 principal、认证凭据、配对邀请分别建模；凭据用于识别主体，运行 session 只能收窄权限，不能借配对或 preset 扩权。定义 `orchestration.read / control / answer / accept` 等语义能力，并绑定 host / project / run / attempt；HTTP 路由名、MCP 工具名和模型声明的 role 都不是权限本身。各入口共用同一鉴权及命令处理，不把 agent 执行与 terminal 执行包装成可互不影响的弱权限：两者都可能执行宿主代码。Paseo 当前文档主要是 daemon 级权限、项目级范围仍是后续方向；本方案的项目边界必须在 PiDeck 自己落实，不能借名声称已具备。[R11][R12]

客户端提供 entity ID，宿主解析路径；拒绝越界 artifact 路径、符号链接逃逸、不匹配的 project / target。artifact 下载也做认证与大小控制。诊断导出默认脱敏，不包含完整 prompt、源代码和原始 token。

### 14.3 成本与执行预算

同时限制任务数、嵌套深度、并发、运行 deadline、attempt 次数、验证运行时间和日志大小。token / cost 只在后端可观测时提供对应强度的控制；如果后端未报告使用量，界面显示 unknown，不能宣传“精确费用硬上限”。

未经过宿主派工的后端内置子代理单独标为 backend-owned activity，不伪造为本内核的受控 Task。若某 workflow 要求所有派生调用都计入硬预算，而后端不能禁用或观测其内部委派，该 backend 不满足要求。

## 15. NSGo 原生界面与状态投影

桌面已实现固定模板表单、按项目的最近 50 次运行、步骤依赖和详情、worker 会话跳转，以及取消。界面和 pi MCP 调用共用工作流调度与存储。桌面点击启动产生独立授权，MCP 调用的派工授权仍来自主会话活动轮次。下表列出后续页面能力。

当前锁定版本具备 `core.NewCollection`、`core.NewSelector`、memo、`cx.Batch`、虚拟列表和原生流程图。`ui/flow` 的 View 带 camera 平移 / 缩放，`base/flow` 自动布局并提供稳定 ID、选择、双击打开和节点定位。组件注册名 `flow-diagram` 对应的 Go import 是 **`github.com/nsgo-dev/nsgo/ui/flow`**，不是 `ui/flow-diagram`。[L03]

### 15.1 页面结构

| 区域 | 内容 / 操作 |
| --- | --- |
| 工作流列表 | 最近运行、模板、状态筛选、项目与搜索；列表虚拟化 |
| 运行概览 | 目标、当前状态、预算、并发、暂停 / 继续 / 取消、当前阻塞原因、数据是否补齐 |
| 任务图 | `uiflow.View` 展示 DAG，选择高亮、状态与依赖；双击打开任务详情 |
| 执行预设 / 派工表单 | 复用现有模型选择控件；按实例显示模型与原生参数、用途、Profile 保存 / 另存；默认仅本次覆盖，不修改主会话或全局默认 |
| 任务详情 | 当前 / 历史 attempt、backend instance、Profile revision、requested / resolved / effective 模型与参数、确认中 / 已确认 / unknown、配置差异、工作区、执行事实、产物、验证、子会话入口 |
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

首版复用现有认证与轮询机制，不新增 WebSocket / SSE 运行时。`/api/state` 只增加编排摘要与 revision，详细任务和事件按需请求，避免每 1.2 秒把所有运行历史重传。连接恢复与业务操作重试是不同责任；沿用现有 client 连接所有者，不让各页面、HTTP 工具或 MCP handler 各自启动重连循环。[R01][R09]

### 16.1 查询与命令契约

拟新增接口（均为待实施契约）：

| 接口 | 作用 |
| --- | --- |
| `GET /api/orchestration/runs` | 分页、项目 / 状态筛选；明确是否为完整集合 |
| `POST /api/orchestration/runs` | 用已批准定义与 role / execution 绑定，或受限单任务派工创建运行；带 request ID |
| `GET /api/orchestration/execution-profiles` | 项目范围的脱敏 Profile / revision 与静态能力信息；读取不启动 provider |
| `POST /api/orchestration/execution-profiles` | 创建 / 更新 / 归档 Profile 的类型化命令；request ID、项目授权、更新时 expected revision |
| `GET /api/orchestration/runs/{id}` | 同一读事务内的概要 / 任务、revision、historyGeneration、lastSeq、projectionVersion |
| `GET /api/orchestration/runs/{id}/events?cursor={cursor}` | 带作用域的增量事件、nextCursor、hasMore、权威 head / history 标识 |
| `GET /api/orchestration/receipts/{requestID}` | 在认证调用者及 history scope 内查询修改命令回执；不存在不等于确定未执行 |
| `POST /api/orchestration/runs/{id}/actions` | pause / resume / cancel / retry-safe / reconcile；有状态与权限校验 |
| `POST /api/orchestration/approvals/{id}/answer` | 回答绑定当前 attempt 的审批 |
| `GET /api/orchestration/artifacts/{id}` | 元数据或受控下载；分离大内容 |

新增 JSON DTO 放 `internal/remotewire/orchestration.go`；不把领域结构体直接 JSON 暴露成公共契约。错误包含稳定 code、实体 ID、当前 revision 和可执行动作，例如 `revision_conflict`、`capability_missing`、`execution_config_invalid`、`execution_config_unconfirmed`、`outcome_unknown`、`approval_expired`、`decision_conflict`、`history_reset_required`。

宿主接受变更后先持久化回执，可返回 202 与 operation / run ID；客户端超时以原 request ID 查询。重连不自动重发创建、批准、派工、接纳或 prompt。不支持的 feature 在运行前通过 capability / projection 版本协商拒绝；wire 容忍未知可选字段，不能因此容忍已知字段类型错误。严格解析本地 YAML 与兼容读取 wire 是不同策略。[R08]

### 16.2 快照、增量与新鲜度

- cursor 绑定 host identity、run ID、history generation 和 projection version，携带该流的 seq；授权始终另外验证。generation 表示历史身份，普通重启不重置，备份恢复或不可兼容投影变更才要求显式重新同步。
- 初次查询取得原子快照与 lastSeq，随后拉取其后的连续事件；不先读一个 cursor 再单独拼快照。服务端允许在一次补齐中固定目标 head，直到 hasMore=false，再继续检查新 head。
- 增量承载已版本化的宿主投影变化与审计元数据，客户端不重跑领域状态机；不认识的投影变化回到权威快照。同一事务的变化应用完整后才宣告该 revision 已同步，分页不能把半个事务标为完整状态。单事务投影超过页预算则返回 snapshot_required，改取有界概要快照；审计历史仍分页，不无限缓存半事务。
- 只推进连续、已成功应用的水位；不能用看见的最大 seq 跳过缺口。数据与 cursor 同步更新；若持久化缓存，二者同事务。取消查询、解码 / 应用失败或 scope 已变时，不推进 cursor。
- 缺口、游标超出保留范围、history / projection 不匹配均重新取权威快照；不能把“查不到后续”当作已经补齐。分页补齐未完成期间显示同步中，已有缓存可以展示但标明陈旧。[R09][R10]
- 旧 host / project / run 订阅的结果不能覆盖新选择；取消重试与查询随所属连接 scope 失效。恢复沿用一个有上限、带抖动的退避所有者；离线 / 认证失败等待明确唤醒。读取失败可以重试，修改命令须先查回执。
- 查询历史、分页、恢复布局与订阅都不启动 / resume provider。分页 / 筛选列表没有某项不等于已删除；先以权威详情或显式删除事实核对，不能据此清除运行上下文。[R01][R09]

### 16.3 有界传输与跨端显示

工程起点：单页最多 200 条且编码后不超过 256 KiB；单条结构事件 payload 最多 16 KiB，超过则存 artifact 引用。服务端编码前检查结构和内容限额，客户端在 JSON 解码前对响应体设字节上限。大日志、tool 输出与 transcript 不嵌入状态快照；达到限额要返回可继续的位置或明确错误，不能默默丢事件。默认值由 P4 定向压力测试校准。[R01][R09]

移动端首版提供运行列表、任务列表、详情、待决策和暂停 / 取消。传输连接状态与数据新鲜度分别呈现，宽屏流程图不作为手机可用性前提。后续只有在轮询实测成为瓶颈时才增加事件流；届时复用相同 cursor / gap repair 与作用域，不另造一致性模型。

## 17. pi 派工入口与受限动态编排

分两层交付：P2 先让现有主 pi 通过工具委派一个受控任务、选择模型并取回结果；P5 再开放计划增量、嵌套和 ACP 动态协调者。两层共用同一内核、恢复、权限和验收，不等完整动态 DAG 做完才接通 pi → ACP。复用已锁定 `github.com/modelcontextprotocol/go-sdk` 与现有本机 MCP 认证 / 注册方式。[L01][L04]

### 17.1 工具草案

| 工具 | 阶段 / 调用者 | 行为 |
| --- | --- | --- |
| `orchestration_capabilities` | P2 / 授权主 pi | 返回有界后端实例、Profile 和已知模型 / 原生选项目录及新鲜度；未知留待获准启动确认，不为查询拉起 agent |
| `orchestration_delegate` | P2 / 授权主 pi | 创建固定单 worker 结构的 Run；显式 instruction、instance、persona、Profile / overrides；返回 run / task / operation 句柄 |
| `orchestration_status` / `orchestration_wait` | P2 / run 内授权调用者 | 读状态与通过校验的有限结果；wait 有界，超时返回句柄，不取消任务或重发 prompt |
| `orchestration_cancel` | P2 / run 内授权调用者 | 请求停止指定工作单元；回执区分请求已接收与实际停止 |
| `orchestration_propose_plan` | P5 / coordinator | 提交带 schema 的增量任务计划；内核校验后版本化落盘 |
| `orchestration_dispatch` | P5 / coordinator | 请求执行已存在且 ready 的任务，实际资源由宿主决定 |
| `orchestration_inbox` / `orchestration_ack` | P5 / coordinator | 有界、无消费副作用地读取 / 分页；显式确认已处理消息，ack 不代表验收成功 |
| `orchestration_submit_result` | P5 / 获准 worker | 只提交当前 attempt 的结果与 artifact 引用；P2 普通 worker 仍可走协议输出 |
| `orchestration_request_decision` | P5 / worker 或 coordinator | 创建持久化人工关口，不自动扩权；既有后端权限请求在 P2 已可人工处理 |

每个修改工具都带 request ID；scope 来自认证上下文，不能靠模型传来的 role 字符串授权。P2 主 pi 的创建权限限定 project / caller session、允许的实例 / Profile 和预算；创建后按 Run 收窄查询 / 控制权限，不获得其他 Run 的访问权。主 pi 保留原模型与上下文，不自动转成受管 coordinator attempt；结果持久化后由 status / wait 取回，无需先引入 P5 的 inbox ack 协议。普通 worker 没有继续派工的权限。

`delegate` 是固定单任务模板的薄入口，不接受任意 edges、递归 spawn 或自选宿主命令；一次并行委派仍逐项经过共享资源和总预算检查。累计任务数、deadline 和可核算预算绑定宿主签发的 caller / 派工批次授权，跨其创建的 Run 计数并持久化，不能靠连续新建 Run 重置；成本不可观测仍受任务数、时长和并发硬上限约束。Profile 在宿主解析，MCP 调用者不能自行伪造 effective 值；返回请求 / 解析 / 后端确认的差异与可执行错误，避免参数在工具链中漏传。[R15][S22]

### 17.2 动态任务图约束

只有一个当前 coordinator lease / epoch 可以提出图修改。新增任务先完整编译和检查预算，再在同一事务里增加 tasks / edges / event；运行中的任务输入不可被协调者偷偷修改。不能增加环、越过审批、复用失效产物或无限分解。

P5 受管动态协调者本身是一个受预算和恢复规则约束的 agent attempt；它不同于 P2 继续由用户交互控制的主 pi 会话。它离线不会导致 worker 结果丢失；结果进入 durable inbox，恢复后按 message ID 去重。PiDeck 的读取不修改 handled / ack：消费者把处理结果或下一步命令持久化后才显式 ack；处理造成的领域变更 / 意图与本地 ack 能合并时同事务，否则依据处理回执去重。仅显示、发送、投递成功都不算处理完成。[R04]

消息可重复投递，ack 不删除审计历史，也不代表任务验收。处理回执以稳定 message ID / 逻辑 consumer / history generation 去重，不能因 coordinator 换了 attempt 就产生第二次业务动作；ack 与计划变更均校验当前 coordinator lease / epoch。首次默认页 100 条且受第 16.3 节字节上限约束，返回 nextCursor / hasMore；协调者必须继续分页，不能读满一页就宣布 inbox 已清空。未处理集合与历史浏览分开，新的恢复轮次不能从旧浏览 cursor 跳过未 ack 消息。超过消息 / 输入预算暂停并显式报告，不以覆盖旧消息维持运行。

Orca 核验版本的默认 check 会标 handled，旧版 ack 行为不同；这里刻意采用显式 ack，避免“读到后、业务提交前崩溃”丢失处理义务。这是 PiDeck 自己的契约，不宣称与 Orca CLI 完全兼容。

### 17.3 RPC / ACP 注入

P2 先通过现有本地扩展为授权主 pi 注册 orchestration MCP。ACP worker 由宿主直接 prompt / 观察输出 / 取消，不以 MCP 支持为前提。P5 的 ACP 协调者才按握手能力注入 HTTP MCP；仅支持 stdio 的 agent，可在后续阶段提供同一 Go 二进制的受限 stdio bridge 命令模式，协议输出与日志严格分离。首版不为此安装 Python / Node 代理服务。

若 agent 不支持需要的 MCP 类型或不能接收运行凭据，则仍可执行固定 Task，但不能担任动态 coordinator。MCP 解决工具调用，不承担数据库一致性或工作流调度；ACP 解决客户端与 agent 交互，A2A 等外部 agent 互操作协议也不能替代本地事务与进程生命周期。[S18]

## 18. 性能、资源与可观测性

以下是待验证的工程目标，不是当前性能结论：

- 默认 4 个活跃 agent 的状态更新不阻塞 UI；token 流不逐条写 workflow DB。
- 32-task 默认运行中，图节点状态变化只影响相关内容；额外用 200 节点合成图评估布局退化，不能因此宣传支持任意大图。
- 持久化关键事件不能被进度日志挤掉；事件 channel、结果槽、日志与 artifact 都有边界。记录数与编码字节数同时设限，不能等完整大正文分配 / 解码后才截断。
- 恢复 / 列表 / 增量读取必须走索引与 seek cursor，启动成本取决于未决集合，不随全部保留 transcript 线性增长；通过大量历史、少量未决的合成数据验证，而不是全量载入后再过滤。[R01]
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
| 配置解析 | 同 agent 多 Profile、字段覆盖优先级、默认 / 未设置、显式继承、跨实例模型冲突、Profile 编辑 / 归档、重试冻结 | 纯 Go resolver；快照和配置 hash 可核对，无凭据 |
| 首发生效 | 模型切换后参数目录变化、无效选项、后端调整值、超时、配置期间取消、旧配置响应迟到 | fake RPC / ACP；必须确认的配置未匹配时 prompt 次数为零 |
| 配置隔离 / 回退 | 同实例不同模型并行、进程级参数、主 pi 默认不变、回退未授权 / 授权、旧执行未知 | 无全局写入 / 串线；回退独立 attempt；UI 不把 requested 当 effective |
| pi 派工闭环 | 无 MCP 的 ACP worker、重复 delegate、wait 超时、主 pi 重连后查询、越 scope / 预算派工 | 持久化句柄与结果，不重复 prompt，无隐式递归或扩权 |
| 幂等 | 同 request 同 body、同 request 不同 body、revision 冲突、重复结果 / ack、派工预留与回滚 | 数据库唯一约束与返回值；陈旧失败不覆盖已完成 |
| fence | 旧 attempt 完成、旧宿主事件、旧审批、旧连接快照 | 新状态不被回写 |
| 崩溃 | 意图事务前 / 后、执行前 / 后、结果落盘前 / 后、artifact rename 前 / 后 | 重启真实临时库与故障注入 |
| 不确定性 | prompt 已发但断线、取消未确认、失效 SessionRef | 不重复 prompt，不错误成功 |
| SQLite | busy、磁盘写失败、事务回滚、损坏、迁移失败、备份历史回退与隔离恢复 | 不继续无记录派工，不重放旧批准 / 意图 |
| 会话桥 | cx.Post 迟到、启动等待超时、提交后注册前取消、应用关闭、session 删除、pi 内部重试、相同 native ID 的两个实例 | 无幽灵启动 / 重复 attempt / 账号或 turn 串线 |
| 权限 | 多输入、重启失效、过期、集中批准后的模型槽重获、不同 request ID 同答 / 冲突答案竞争、跨 run 工具调用 | 首个有效答案唯一；无扩权、错绑或超额恢复 |
| worktree | 同 base 并行写、脏主目录、依赖物化、冲突、额外文件、目录身份不符 | 用户目录未被覆盖，证据绑定正确 tree |
| 验收 | 正常结束但检查失败、语义拒绝、旧 tree 检查、修复后的审查 / 审批失效、日志超限 | 成功条件严格成立 |
| 取消 / 释放 | 本机停止 / 强杀 / 未知、主 turn 已停但后台仍写、进程清单缺项、旧取消完成、release repair 重入 / 回滚 | 无停止证据不释放；不提前封存或验证仍变化的 tree |
| 消息 | 读后崩溃、业务提交与 ack 边界、重复投递、跨页未处理消息、过期 coordinator | 未处理义务不丢失；无隐式跟进执行 |
| 被动读取 | 历史、页面恢复、健康检查、只读订阅 | fake provider 的 start / resume / prompt 调用次数均为零 |
| NSGo headless | 稳定选择、行复用、空 / 错 / 等待状态、页面卸载、窄窗口和字号 | nsgotest 行为断言 |
| 原生界面 | 图缩放 / 节点打开、焦点、键盘、长文和布局、真实点击 | 定向 native 测试 / 截图 |
| 远程 API | 认证、作用域、重复创建、超时回执、分页、连续 seq 缺口、多页补齐、历史回退、旧连接、取消查询、不完整列表、超大正文 | httptest + client 定向测试；无跳 cursor、误删或重复执行 |
| 协议兼容 | 未知可选字段、已知字段类型错误、缺 feature / projection 能力；本地 YAML 未知字段 | wire 可演进，功能不假装支持，配置严格拒绝 |
| 查询规模 | 多量终态历史、少量未决、长 tool 输出、页内字节边界 | 索引 / seek 路径、受控分配、无全历史扫描 |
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
| `internal/orchestration/execution.go` | 执行预设 / 覆盖的纯值解析、来源、快照、模型 / 选项匹配；目录由 adapter 传入 |
| `internal/orchestration/engine.go` / `scheduler.go` | 命令处理、依赖和资源分配 |
| `internal/orchestration/transitions.go` / `recovery.go` | 合法转换、fence、恢复分类 |
| `internal/orchstore/store.go` / `schema.go` / `queries.go` | 连接、事务、迁移、幂等、分页、备份 |
| `internal/workbench/orchestration.go` | app lifetime 组合、UI / HTTP / MCP 共用命令与语义授权、投影 |
| `internal/workbench/orchestration_session.go` | graph-safe session / turn adapter、配置首发屏障 |
| `internal/workbench/orchestration_models.go` | 复用 pi / ACP 模型设置、完整选项核验、生效观察；不写 UI 默认或全局配置 |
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
| P0：风险验证 | graph bridge 防迟到启动；pi / 一个 ACP 的身份、模型配置首发屏障、早期取消与后台工作探针；SQLite 最小事务探针 | 配置失败不发 prompt、主 pi 不被切模型；取消不幽灵启动；明确哪些 backend 能证明 writer 停止 | 2–3 |
| P1：内核与存储 | 两个新包、固定 DAG / 单任务模板、attempt / fence、execution profile / resolver / 三份配置记录、事务意图 / 回执、审批 CAS、原子快照、索引恢复 | 配置优先级 / 冻结 / 隔离、并发 / 失败 / 暂停 / 重复命令 / 崩溃通过；不同请求争答唯一生效 | 6–8 |
| P2：pi → ACP 只读派工 MVP | 主 pi 的 capabilities / delegate / status / wait / cancel；RPC / ACP 模型生效确认、Profile 最小表单与单次覆盖、实例身份、固定并行评审、列表 / 详情 / 待输入 | 同 agent 多模型独立执行；显式选择失败不降级；无 MCP 的 ACP 闭环；取消 / 重启核对、看历史零启动、未验证不标成功 | 8–11 |
| P3：编码与验收 | 专属 writer 执行与退出证据、worktree、依赖物化、检查、有限修复、冲突与接纳 | 后台仍写不封存；并行无覆盖；修复失效下游 / 审批；验证针对集成 tree | 8–11 |
| P4：原生 UI 与客户端 | NSGo 图、历史、快照 / cursor / gap repair、移动查看 / 审批、wire 能力协商 | headless + native QA；多页补齐 / 陈旧缓存 / 大输出 / scope 切换通过 | 6–8 |
| P5：受限动态协调 | 在 P2 派工入口上增加计划增量、受管 coordinator / ACP MCP 注入、无副作用 inbox / 显式 ack、嵌套预算 | 重复工具幂等；读后崩溃不丢义务；满页不漏消息；不能扩权或隐式跟进 | 5–7 |
| P6：产品化 | 备份 / 恢复、诊断、保留策略、恢复规模 / release repair、三桌面平台与文档 | 故障、升级 / 回滚、历史隔离和选定后端实测证据齐全 | 6–9 |

将任务级执行配置与主 pi 派工入口纳入首版后，合计调整为约 **41–57 人日**；P0–P2 约 **16–22 人日**交付可选择模型的 pi → ACP 派工和固定跨后端工作流。这是同一人力假设下的设计估算，不是对参考项目的性能比较。应按阶段审阅和合入，不做一次跨所有模块的大提交。若 P0 无法证明迟到启动可控或 writer 可可靠停止，先解决或收窄后端支持范围，再继续写入型工作流。

### 20.3 推荐首个模板

先交付最短闭环：“用户在当前 pi 指定 agent 与执行预设 / 单次模型覆盖 → 宿主启动独立 ACP 只读 worker → 首发前确认模型 → 主 pi 查询 / 等待并汇总结果”。不要求 ACP worker 自行调用 pi，也不要求用户先填写 DAG。

随后交付“并行评审”：两个固定 reviewer → 汇总者 → 用户查看结果，核对同一 agent 的两套模型配置可并行、跨后端结果关联和恢复。再交付“分析 → 单 writer → 并行 review / verify → 人工接纳”；多个 writer 的并行集成待物化与冲突测试通过后开放。P5 才开放任意任务图增量与受管动态协调者，继续走同一内核。

## 21. 上线、兼容、回滚与保留项

### 21.1 兼容

- 旧 `tasks.json`、config、pi JSONL、ACP archive 不迁移成 workflow；现有定时任务仍保持原语义。ExecutionProfile 放独立编排库，只引用既有 instance / 凭据身份，不修改旧默认模型和 ACP 偏好格式；归档 Profile 保留已有任务快照。
- 将来定时触发 workflow 时，新增显式类型或独立 schedule 绑定；其格式变更另行设计和迁移测试，不借本次顺手修改。
- 独立数据库有独立 schema version。迁移前备份，事务迁移并记录 checksum；遇到更新版本数据库时拒绝写入，提示使用对应版本。
- 降级应用不识别新库时忽略编排目录，不能删除它；已运行的外部进程仍须由升级 / 退出流程处理。
- 新 API 与 MCP 工具先在内部受控开放，公开后遵守版本与兼容约定。已知 wire 字段类型不随意改变，新增可选字段允许旧端忽略；实际功能由能力协商控制，不用一个全局版本号猜所有行为。
- 客户端缓存是可丢弃的展示数据，不是运行或授权真相；cache key 包含 host / 实体类型 / ID，history / projection 不兼容时重建。数据与 cursor 原子更新，迁移失败保留可诊断状态，不静默重建宿主权威库。[R08][R13]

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
| ADR-07 | P2 主 pi 受控单任务派工 + 固定 DAG；P5 任意图增量 / 嵌套 | 把全部 MCP 派工推迟到 P5，或直接放任 supervisor spawn | 首版解决 pi → ACP 交互；动态能力仍受同一内核约束 |
| ADR-08 | uncertain side effects 进入人工 / 核对 | 所有失败自动重试 | 极少数运行需要用户处理，避免重复修改与错误成功 |
| ADR-09 | 主回合 / 后台工作 / 停止 / 释放分离 | 单个 done 代表全部完成 | 增加证据与收尾步骤；避免仍有 writer 时验证 / 删目录 |
| ADR-10 | 原子快照 + 连续作用域 cursor | 连接成功即已同步、只记最大 seq | 增加 gap repair 与陈旧状态；轮询和未来推送共用正确性模型 |
| ADR-11 | 类型化共享命令与语义权限 | UI / HTTP / MCP 各自实现行为 | 保持薄入口；状态、作用域和审批校验不可旁路 |
| ADR-12 | inbox 无消费副作用读取 + 处理后显式 ack | 读消息就认为已处理 | 增加 ack 与处理回执；可恢复读后崩溃，消息允许重复投递 |
| ADR-13 | instance / persona / Profile 分离；任务覆盖、首发确认与不可变快照 | agent 固定一个模型、继承主 pi 全部参数、写全局配置切换 | 多模型并行需私有 session / 必要时进程；确认不足明确失败，不静默降级 |

## 23. 来源与核验记录

公开事实优先使用项目自身文档和仓库；本地 API 以当前锁定版本源码为准。调研日期不表示已对这些项目运行性能、恢复或安全测试。许可证、发行版兼容和 CLI 能力在实际引入代码 / 依赖前按目标版本再核验。

### 23.1 公开一手来源

| 编号 | 来源 | 地址 | 用途 |
| --- | --- | --- | --- |
| S01 | Orca 仓库、package、编排文档 | `https://github.com/stablyai/orca`；`https://orca.dev/docs/cli/orchestration` | 桌面栈、Run / Task / Dispatch、当前 check / handled 与旧 ack 差异、Experimental |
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
| S20 | T3 Code 官方仓库 | `https://github.com/pingdotgg/t3code` | provider、宿主 / 客户端、事件事务、连接与性能边界；固定源码见下表 |
| S21 | Paseo 官方仓库 | `https://github.com/getpaseo/paseo` | daemon、timeline 同步、权限与传输无关工具；固定源码见下表 |
| S22 | Paseo Agent Profiles 与 MCP 官方文档 | `https://paseo.sh/docs/agent-profiles`；`https://paseo.sh/docs/mcp` | 命名模型 / thinking / mode 预设、修改不影响已有 agent；创建工具的参数与 Profile 展开区别，网页未作提交固定 |
| S23 | ACP Session Config Options 官方文档 | `https://agentclientprotocol.com/protocol/v1/session-config-options` | 原生选项、完整配置响应、当前生效值与子会话能力边界；网页未作提交固定 |

### 23.2 本地依据

| 编号 | 路径 | 核验内容 |
| --- | --- | --- |
| L01 | `go.mod`；锁定模块 `modernc.org/sqlite@v1.62.0/CHANGELOG.md` | 实际依赖版本、SQLite 引擎版本，不假设已有 writable store |
| L02 | `AGENTS.md`、`ARCHITECTURE.md`、`CONTRIBUTING.md`、`docs/CODING-STANDARDS.md`、`internal/architecture/structure_test.go` | 宿主 / 客户端边界、状态所有权、存储、测试和包规则 |
| L03 | 锁定 NSGo 模块的 `skills/nsgo/SKILL.md`、`base/flow/flow.go`、`ui/flow/flow.go`、`examples/gallery/flow.go`、testing guidance | engine goroutine、signals、列表复用、流程图真实 import 与能力、测试范围 |
| L04 | `extensions/pi-deck-local-tools.ts` | 已有 MCP Go 宿主工具的 pi 扩展注册先例 |
| L05 | 第 4 节列出的 workbench / client 文件 | RPC / ACP、定时任务、Git、graph bridge、轮询和生命周期 |
| L06 | `internal/workbench/session_model_selection.go`、`session_models.go`、`acp_config.go`、`tasks.go` | pi 首发生效屏障、记忆默认的 UI 路径、ACP 原生配置 / 偏好边界；现有定时任务尚无结构化模型覆盖 |

### 23.3 本轮重点核验的固定源码

以下提交由调研时仓库 API 返回，并用对应固定提交文件核对。文档陈述表示作者的设计契约；实现片段与测试表示机制及覆盖意图，均不等于本次已执行这些项目的测试或证明没有其他缺陷。

| 项目 | 核验提交 | 固定源码基址 |
| --- | --- | --- |
| T3 Code | `30c61ac2f1e3981e2cd0214134be098fec93a866` | `https://github.com/pingdotgg/t3code/blob/30c61ac2f1e3981e2cd0214134be098fec93a866/` |
| stablyai/Orca | `ef7e03f7ba5abf7279f4c24c661c3fbb5ca67a71` | `https://github.com/stablyai/orca/blob/ef7e03f7ba5abf7279f4c24c661c3fbb5ca67a71/` |
| Paseo | `5a6e6d19188fd4b5c6800ea44a2e3ea0c6065c23` | `https://github.com/getpaseo/paseo/blob/5a6e6d19188fd4b5c6800ea44a2e3ea0c6065c23/` |

下表路径相对对应项目源码基址，均为已读取或定向核验的文件；长实现仅按相关接口与机制取段，不宣称逐行审计整个仓库。

| 编号 | 项目 / 文件 | 证据层级与用途 |
| --- | --- | --- |
| R01 | T3：`docs/internals/01_architecture.md`、`03_providers.md`、`09_connection-runtime.md`、`16_performance-regressions.md`（后三者同目录） | 官方设计：宿主、能力、实例、早期取消、重连所有权、新鲜度与有界数据 |
| R02 | T3：`apps/server/src/orchestration-v2/EventSink.ts` | 实现：提交事件 / 意图 / 回执、provider batch、commit 后发布的边界 |
| R03 | T3：`packages/provider-core/src/server/ProviderAdapter.ts` | 接口：pendingBackgroundWork、sessionScoped、retainedNativeTurnIds、background_work 事件 |
| R04 | Orca：`docs/site/content/docs/cli/orchestration.mdx` | 官方契约：Run 不调度、Dispatch、worker done、当前 inbox 消费语义、决策与 teardown 未知状态 |
| R05 | Orca：`src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-races.test.ts` | 回归测试：派工竞争、失败回滚 / 重排、陈旧失败不能覆盖 worker 完成 |
| R06 | Orca：`src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 回归测试：首次决定、同答重放、冲突答案与已解析任务不回退 |
| R07 | Orca：`src/main/runtime/orchestration/terminal-authority/release/in-process-worker-exit-evidence.ts`、`worker-dispatch-repair-safety.test.ts`（同目录） | 实现注释 / 回归测试：退出证据、进程清单缺项不充分、release 修复幂等 / 事务回滚 |
| R08 | Paseo：`docs/architecture.md`、`docs/protocol-compatibility.md` | 官方设计：daemon、protocol / client 分层、wire 兼容与能力协商、读操作与执行分离 |
| R09 | Paseo：`docs/timeline-sync.md` | 官方设计与已声明限制：历史权威、epoch / seq、连续覆盖、补齐、新鲜度、历史读取 / 打开执行差异、item 预算边界 |
| R10 | Paseo：`packages/app/src/timeline/timeline-sync-plan.ts`、`timeline-sync-plan.test.ts`、`turn-liveness.test.ts`（后两者同目录） | 实现 / 回归测试：有界 tail / after、hasNewer 补齐判定、旧 turn / cancel 不覆盖当前状态 |
| R11 | Paseo：`packages/server/src/server/agent/tools/types.ts` | 接口：工具定义含 group / scope / semantic permission / handler，执行上下文带取消与进度 |
| R12 | Paseo：`docs/permissions.md` | 官方设计及当前边界：principal / credential / pairing、权限收窄、daemon 范围与未来项目范围 |
| R13 | Paseo：`docs/data-model.md` | 官方设计及存储现状：Store 原子性、SQLite timeline、缓存复合主键 / cursor、迁移与失败处理 |
| R14 | Paseo 历史问题：`https://github.com/getpaseo/paseo/issues/765`、`https://github.com/getpaseo/paseo/issues/909`、`https://github.com/getpaseo/paseo/issues/911` | 辅助故障线索：过大 tool / 历史输出、历史与恢复；不据此断言当前版本仍有缺陷 |
| R15 | T3：`apps/server/src/mcp/OrchestratorMcpService.ts` | 实现：resolveTarget / inheritsOptions 按具体实例与模型解析、同目标才继承选项、显式参数覆盖 |
| R16 | Orca：`skill-guides/orca-cli.md` | 官方指南：新 worker 启动时传 agent / model / effort，覆盖能力因 agent 而异，不修改全局默认 |
| R17 | T3 问题报告：`https://github.com/pingdotgg/t3code/issues/31344` | 辅助故障线索：子任务推理参数遗漏与 UI 默认值推断造成显示 / 执行不一致；不据此认定所有版本仍有问题 |

实施前仍需锁定实际运行的 pi / ACP 版本。首要风险包含迟到启动、未知副作用、后台 writer 停止证明、代码依赖物化，以及跨端缺口补齐；对应阶段通过证据验收后才扩大并发和动态自主程度。
