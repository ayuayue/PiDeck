# 架构与跨层契约

> **Status: Current（2026-12-31 更新桌面 Git 状态窗口；以代码与测试为准）**


> 改 `src/main/index.ts`、`src/main/ipc/`、`src/shared/`、新增领域模块或调整后端适配层前读本文。
> 铁律与路由见根 `AGENTS.md`；Electron 运行时细节见 `docs/electron-playbook.md`。配套流程：`.pi/skills/pideck-feature-spec/SKILL.md`。

## 后端矩阵（PiDeck 不只跑 pi）

`AgentBackend = "pi" | "dsh" | "acp" | "imagegen" | "videogen"`（`src/shared/types/agent.ts`）。

| 后端 | 通信方式 | 归属 |
|---|---|---|
| `pi` | stdio JSON-RPC（`AgentManager` ↔ pi 子进程） | 会话/工具/模型/会话文件全部由 pi 负责 |
| `dsh` | 内置 DSH host（`src/main/dsh/`，进程内 handler + 可选 runner node sidecar） | DSH runtime 随包分发，版本由 `sync:dsh-version` 对齐 |
| `acp` | 外部 CLI 的 stdio NDJSON：ACP v1，或显式选择 Codex App Server 原生协议 | 只做协议适配与会话投影，不实现 Agent 行为 |
| `imagegen` / `videogen` | PiDeck 自有生成链路 + 供应商 API | 产物落 `userData/imagegen`，见 `docs/maintenance-domains.md` §生图 |

- **会话是唯一一等公民**：`SessionRecord.id` 跨重启稳定；`agentId` 只表示当前子进程；runtime 命令与事件必须带 `sessionId + agentId + runtimeGeneration`，旧 generation 的迟到结果一律拒绝（`SessionRuntimeCoordinator`）。

### 外部 CLI 的原生协议

- `AcpToolConfig.protocol` 缺省为 `acp`；`codex-app-server` 明确选择 `src/main/codex/`，不按命令名猜协议，不经过 `codex-acp`。两者复用 `AcpSessionConnection` 窄接口、进程生命周期和会话投影，catalog 仍保存 `backend=acp` 与工具 id。
- Codex 预设只运行用户安装的 `codex app-server`；不打包、下载或托管升级 CLI，不读取/改写其凭据、`CODEX_HOME` 或全局配置。握手使用上游 Codex CLI 客户端标识 `codex_cli_rs`（标题 `Codex CLI`），不发送 PiDeck 标识。模型目录从原生 `model/list` 读取；未主动选择时保留 CLI 的模型、思考与审批默认值。
- Codex 线上帧不带 `jsonrpc` 字段：`initialize → initialized → thread/start|resume → turn/start`；回合只由匹配的 `turn/completed` 收口，停止发送 `turn/interrupt` 请求。原生审批按线程/回合隔离并复用现有审批 UI，未知请求不自动授权。
- Codex 只声明已实现的流式消息、思考/工具投影、线程恢复、模型/思考档及只读/询问/全放行档位；不伪装支持 ACP 的任意命令、热重载或宿主 MCP 注入，MCP 仍由用户自己的 Codex 配置管理。

### 远端（SSH）会话的发现与身份

- **发现是项目级**：`remoteSessions.scan(hostId, projectId)` 只列该项目的会话。默认根只看它自己的
  encoded-cwd 目录；项目自己的 `.pi/settings.json` 写了 `sessionDir` 时额外扫那个目录（相对值按项目根解析，
  与 pi 的 cwd 语义一致）。不带 `projectId` 的主机级扫描只留给诊断探针。
- **身份是 `(hostId, remoteSessionId)`**：默认根之下沿用旧相对 id（`<encoded-cwd>/<file>.jsonl`）；
  项目级 `sessionDir` 之下用 `project:<encoded-cwd>/<file>.jsonl` 命名空间（两个项目各自 `.pi/sessions/x.jsonl`
  不能撞同一个 id）。扫描登记与运行时登记（`RemoteRuntimePort.registerRemoteSession`）只允许一份推导：
  `RemoteSessionScanner.identityForPath`。
- **catalog 写绝对 `remotePath`**：远端读/写/归档本来就优先用绝对路径，不再依赖会话根；旧记录（相对
  `remotePath`）仍按默认根解析兼容。
- **pi 上报的相对 `sessionFile` 必须先归一化**：`sessionDir` 是相对值时 pi 会报相对 cwd 的路径，直接用会让
  `--session` 重启、换绑比较与身份推导全部失配；归一化入口只有 `src/main/pi/remoteSessionPath.ts`。
- **失败必须可见**：启动失败的错误卡要在 `stop()` 清 messages **之前**读出（`SessionRuntimeCoordinator`），
  否则界面只能显示 `(error)`；身份类稳定码经 `remoteSessionCopy.ts` 给可读文案。
- **未知进程环境仍不可知**：`PI_CODING_AGENT_SESSION_DIR` / `--session-dir` 指走的会话文件会被如实拒绝
  （`REMOTE_SESSION_LOCATOR_UNRESOLVED`），不猜、也不静默当成默认根下的会话。
- **会话里的文件路径属于会话所在位置**：远端会话正文与工具参数给的是远端主机上的绝对路径，打开前必须先按项目根
  （`locator.remotePath`）归一成 `ProjectFileTarget`（`utils/remoteProjectPath.ts`）再走 `files:*` 的位置分派；
  直接当本机路径 stat 会把远端主机上存在的文件报成「路径不存在或已失效」。本机系统动作（默认应用 / 文件管理器 /
  Ctrl+“左键打开”）在远端没有对应物，右键菜单只保留复制类项；目录链接的落点是文件抽屉里的远端目录树
  （`utils/remoteFolderReveal.ts` 携带 `projectId + nonce`，由该项目的 `useRemoteFileTree` 消费）。
- 新增后端不是加一个 `if`：先实现 `SessionRuntimeCoordinator` 的窄接口（capabilities 声明能做什么），再在 `CompositeAgentGateway` 注册；不支持的能力（如 DSH/ACP 的 `reloadResources`）必须显式缺席，让 UI 自然不渲染入口。

## 目录与依赖方向

```
src/
├── main/              # Electron 主进程（唯一可访问 Node/主进程能力）
│   ├── pi/            # pi RPC 进程、认证、模型请求快照、standby 池、enhance 侧车
│   ├── dsh/ acp/ codex/ # 非 pi 后端与原生协议适配
│   ├── sessions/      # 会话扫描、导入、SessionRuntimeCoordinator
│   ├── git/           # GitService；子进程收口 git/gitRun.ts
│   ├── prompts/ skills/ extensions/ settings/ plugins/   # 各领域 Manager
│   ├── terminal/      # node-pty 终端会话
│   ├── browser/ cua/  # 内置浏览器 / CUA 桌面输入（pideck-cua MCP 工具面）
│   ├── memory/        # 内存剖析（MemoryMonitor / DOM 归属 / 内存画像 CSV）
│   ├── agentMemory/   # 智能体长期记忆：stdio MCP 服务器挂载（脚本在 resources/agent-memory/）
│   ├── feishu/ pet/ web/                               # IM、桌宠、Web 服务
│   └── ipc/           # ★ *Ipc.ts 只做入参校验与转发
├── preload/           # contextBridge 暴露最小 PiDesktopApi
├── renderer/src/      # atoms/ components/<域>/ hooks/ i18n/ styles/
└── shared/            # 纯契约层：types/*.ts 按域拆分 + ipc.ts 通道定义
```

- `shared/` 不得反向依赖任何运行时层；类型按域拆文件，IPC 通道名只在 `shared/ipc.ts`。
- `main/<domain>/` 放领域行为；`main/ipc/*Ipc.ts` 只做校验与委托；`main/index.ts` 只增装配不增业务。
- `renderer/` 只经 `desktopApi`/preload 调桌面能力；不得直接 import Node/Electron；跨组件状态只用 Jotai。
- 单向依赖：`main`/`preload`/`renderer` → `shared`；`main` 不 import renderer。

## 桌面 Git 状态窗口

本机 / WSL 的 `git:status(projectId, repoTarget?, limit?)` 仅在抽屉显式给出正整数时返回有限窗口，截断时附四组完整 `counts` 与 `truncated: true`。冲突优先，同一文件的两种状态一起展示。加载更多重新读取更大窗口，不拼接不同快照；未完整加载时禁止提交、批量和目录写操作。普通调用（包括文件树）、写校验、自动化和 Web 不设展示窗口。读取失败向调用方报告，不作为干净工作区。SSH 仍按 helper 原有能力返回完整状态或拒绝，不变更协议。

本地暂存与取消暂存按每批最多 1000 个目标顺序执行，失败即停并刷新，不回滚已完成批次；目录放弃超限则拒绝。提交前重读同仓状态，核对暂存路径集合；智能提交还要求工作区不再有待暂存项。路径复核不锁定 Git 索引，也不保证同路径内容未变。

## IPC 注册（新增通道三处同步）

1. `src/shared/ipc.ts` 加通道常量（`domain:action` 命名）。
2. `src/main/ipc/<domain>Ipc.ts` 注册 handler：第一行校验入参（类型/路径合法性/枚举范围），再委托领域模块。
3. `src/preload/index.ts` 用 `ipcChannels.<name>` 逐个转发/订阅；事件订阅必须返回 unsubscribe。

漏任一处 → 运行时 undefined。新增域时开新 `*Ipc.ts`，不要继续往 `sessionIpc.ts` / `systemIpc.ts` 里堆。

**别把 Agent 事件名加进 `ipcChannels`**：`src/shared/ipc.ts` 有两张语义不同的表。
`agentEventTags`（`agents:state` / `agents:message` / `agents:text-stream` 等 8 个）是
`AgentManager` / `AcpAgentManager` / `DshAgentManager` 调 `emit()` 的第一个参数，只由
`emitSessionRuntimeEvent()` 聚合成单通道 `sessionsRuntimeEvent` 出去，**preload 里不存在**。
混进 `ipcChannels` 会让「三处同步」失去机械可判定性（要么误报，要么开白名单）。
`npm run check:ipc-wiring` 校验这两条边界（CI 已接入）：通道必须主进程 + preload 齐备，事件标签只准在主进程。

**live 流按可见会话裁剪**：`agents:text-stream` / `agents:thinking` 只对主窗口当前挂载的聊天栏
（当前会话 + 分屏）下发。渲染层经 `sessions:set-visible-sessions` 上报可见集合，主进程
`VisibleSessionRegistry` 判定；不可见会话没有 live 消费者，几百路并发时会把渲染进程主线程打满
（discussion #446）。其余事件标签（`agents:message` / `agents:state` / `agents:runtime-state` /
`agents:notice` / `agents:ui-request`）全量下发；新可见的会话由 `AgentManager.emitLiveSnapshot()`
补一帧全量正文/思考。

**历史会话预热不重置显示面**：runtime 的显示消息由「已加载历史前缀 + 当前窗口段」组成。
后台预热可能先发布空窗口；加载/空态和底部输入框挂载按完整显示消息判断，不能把窗口为空当成没有历史。
非空历史前缀仍是有效的初始加载缓存，且 `clearSessionHistoryAtom` 在窗口仍为空时拒绝回收，避免删除唯一可见内容。
正常预热与延迟历史接管的 DOM、输入焦点和动画回归见 `e2e/session-prewarm-history.spec.ts`。

## 文件体量（增量门禁，防回流）

存量现实（2026-12 核对）：`main/index.ts` 4285 行、`AgentManager.ts` 4007、`App.tsx` 1984，全仓 **82 个文件 >600 行**（前期多波拆分已显著瘦身，继续以门禁防回流）。

因此规则按「增量」执行，不再承诺全局 ≤400：

- **新增文件**目标 ≤400 行；单文件超 600 行必须先写拆分计划再合入。
- **存量巨文件控净增长（+40 行小修补缓冲）**：基线内文件允许最多 +40 行小修补缓冲（黄字提醒、不逼伪拆分），基线本身不自动上调；累计超缓冲必须拆出独立模块，或确无自然切分点时在 PR 中显式更新基线并说明理由（`scripts/fileSizeBaseline.json` 受 `prGate.mjs` R6 保护）。
- `main/index.ts`、`App.tsx` 只准更薄；`sessionIpc.ts`、`systemIpc.ts`、`ConfigModal.tsx`、`DshAgentManager.ts` 同理。
- 例外：i18n 词典与生成物（`rendererCopy.*`、`*.zh-TW.ts`、manifest）不受行数约束。
- 机械执行点：`npm run check:file-size`（CI 全仓跑；本地 `pre-commit` 只查暂存文件）。基线在 `scripts/fileSizeBaseline.json`；拆完一波跑 `node scripts/check-file-size.mjs --update` 把额度收紧到新值（`--verbose` 查看全部可收紧与 >400 提示）。
- 拆分方法、波次排期与当前行数基线：`docs/mega-file-split-plan.md`（前三份 `main-index/app-tsx/agent-manager-split-plan.md` 已转历史勘界图）。

## 模块内聚（功能能跑 ≠ 结构合格）

1. **一个模块一件事**：状态机/策略/解析放纯函数；UI 只做呈现与事件转发；hook 拥有该域状态。禁止把完整域逻辑写进 `App.tsx` 匿名回调。
2. **按域抽 hook，不按屏幕堆 props**：跨子树同一域有明确 owner；禁止 30+ 字段「props 袋」；视图 props 只留身份与 chrome 开关。
3. **选中 ≠ 呈现**：`selectSession` 只管「当前会话是谁」；Tab 预览/分屏/拖拽属于 chrome 域，在边界组合。
4. **多实例按 session 订阅**：分屏/多栏只订本栏 `sessionId` 的 atom family，不订 `currentSession*` 全局原子。
5. **纯策略可单测**：落点边、预览替换、过滤排序等产品规则写成纯函数配 `tests/*.test.mjs`，不活在 JSX lambda 里。
6. **异步与拖放用快照/稳定入口**：`drop`/`close`/定时器不闭包过期状态；用 ref 快照、`useCallback` 或单一 `dispatch`；依赖数组禁止写整个 `props`。
7. **同一 UI 能力一个挂载点**：共享 chrome 放外层，避免 solo/split 各挂一份。
8. **改前自检**：改动是否让 `App.tsx` 更懂业务？新状态是否有单一 owner？多会话订阅是否按 `sessionId` 隔离？核心规则能否离开 React 单测？

## 长期重构纪律

- 大重构先写对照计划（能力 parity 表 + 合并门禁），文档放 `docs/` 并注明状态；落地后更新状态行，不留悬空计划。
- 域迁移固定手法：源码整块迁出 + 原文件留薄包装或依赖注入，**行为零变化**；每步迁完 `grep -rl "<旧文件路径>" tests/` 同步改 `readFileSync` 源码契约测试（含断言里的旧标识符前缀）。
- 跨文件共享的可变单例用 `{ current }` ref 槽位，不复制第二份状态；目标文件行数**单调下降**才算一个 wave 完成。
- 禁止无对照表的长期分叉分支；main 的用户可感知改动当周回填到进行中的重构分支。
- 重构冲突禁止 `-X theirs` / `-X ours` 静默吞掉对方改动；每个冲突都要确认能力归属。
