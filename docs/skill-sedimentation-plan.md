# 技能沉淀（Skill Sedimentation）功能设计方案

> **Status: Implemented（2026-12-27 · Phase 1 `4a7793fe1`、Phase 2 `cc030497c`、Phase 3 `bdce80b6e`，含对抗审查后的修订）**
>
> 前置调研：[skill-sedimentation-research.md](skill-sedimentation-research.md)（Hermes Agent、Qwen Code AutoSkill、Autoharness、Alma、`pi-hermes-memory` 对比与取舍结论）。
> 原始分期设计供追溯，现行审批和恢复行为见下节。

---

## 桌面设置 · 提案生命周期（2026-12-29）

- 设置页沿用共享外壳：窗口宽度 ≤820px 时在顶部显示横排设置导航，其余宽度保留左侧竖排；内容列较窄时收起搜索说明。技能沉淀页在窄列下换行显示操作，保留完整标题、状态和保存说明。
- 待处理（摘要、生成中、待审批）可预览或忽略；历史记录（已忽略、已过期、已保存）按状态筛选；受管技能独立显示启用和归档版本。是否保留提案记录与技能文件是否存在无关。
- 桌面主框架确认后调用 `skill-sediment:delete-proposal`，传入提案 ID 和所见历史状态。主进程拒绝活动、状态不符、正在写入或待恢复的提案；已删除的 ID 重试成功。仅原子更新 proposals.json，发出 proposal-deleted。不清空静音、冷却、拒绝指纹或登记，不改会话和技能文件。
- 重置冷却与解除全部会话静音（`skill-sediment:unmute-all`）是独立操作。相同自动提案仍受 30 天拒绝指纹约束。记忆、MCP 来源没有实际会话，忽略时不再新增虚拟会话静音。
- 以上为本机记录管理，不调用模型、不连接主机，不改变 pi / DSH / ACP（含 Codex）、本地 / WSL / SSH 能力。SSH 条目不可归档。生图、视频、Web、手机和 MCP 不增加入口。保留 v1 存储，无迁移。

## 审查后的行为约定

- 本地 pi 先应用分支、编辑、移除和压缩。大行流式解析保留父链，模型只接收有效消息；自动触发的增量使用当前分支累计工具数，排除已移除调用。空终态、匿名会话及无法解析的指定项目均停止分析。DSH 支持 `tool-call` 与历史格式。
- 每次调用前核对运行代次、开关、会话身份和有效内容。自动摘要记录消息范围、来源摘要及更新目标的受管 ID 和版本。旧摘要缺来源或取材已失效时释放待审名额，不记用户拒绝。追加消息按原消息末端定位，旧消息被编辑时不得沿用原理由和引用。只有忽略自动提案才推进全局退避和同内容抑制。手动操作仍可绕过频控。
- 记忆聚类的全局入口明确包含全部项目和设备的经验、失败记录。显式项目入口解析失败直接拒绝。模型选取更新目标必须命中实际展示的清单。理由、引用、草稿及附件保存前均扫描；附件整包校验，SSH 暂不接受附件。
- 新建允许选择位置；原项目缺失时禁止批准。改名只同步模板标题。更新沿用目标文件和宿主签发的 `previewId`，复查正文、勾选附件和原先不存在的文件。冲突后刷新差异保留正文及勾选状态，要求重新确认覆盖。审批历史的 Markdown、名称与附件使用实际批准值。
- 受管身份按主机、项目、根目录、文件名及内容版本核验。手写文件替换原路径后重新要求覆盖确认，身份不符不可归档。恢复前检查信任和跨根重名。仅在撤销刚刚失败的归档时容许保留原先的跨根重名，禁止覆盖新占用的目录。
- 同一服务串行处理写入、移动和计数，最近 4000 个引用消息摘要用于去重。登记前核验发布内容，回滚只处理仍由本次写入的文件。临时恢复记录位于 `userData/skill-sediment/`。完整本机发布补登记；正文仍为原版本时，在核对当前路径、信任和版本后恢复中断的附件。跨盘移动先核对目录清单与文件内容，只清理核对通过的源文件。移动中断仅对账。外部修改、身份不明或无法安全恢复时保留凭据供核对。
- 已确认的 SSH 结果独立于提案过期与列表裁剪。启动不连接远端；用户重试未确认操作时，只读核对同一目标，匹配则补登记，其他版本提示冲突，通信仍失败时禁止重复写入。兼容记录见 [数据迁移登记](data-migrations.md)。
- 自动提案支持项目级三态覆盖：`ProjectMetadata.skillSedimentAuto`（缺省跟随全局默认，`true`/`false` 强制开/关；worktree 子项目未设置时先继承父项目覆盖）。项目关闭只阻止自动提案，手动入口仍可用；`liteMode` 与后端/位置能力闸门不变。项目右键菜单与「设置 → 技能沉淀」均提供覆盖入口，判定统一收口在 `SkillSedimentService.autoPolicy`（纯解析见 `resolveSkillSedimentAutoEnabled`）。
- 回归入口为 `tests/skillSediment*.test.mjs`、`tests/projectSkillSedimentAuto.test.mjs`、`tests/piDeckMcpSkillSediment.test.mjs` 和 `e2e/skill-sediment.spec.ts`。本节优先于下方历史分期设计。

## 1. 目标、验收判据与非目标

**一句话定位**：PiDeck 原生宿主侧「技能沉淀」能力——支持「手动从当前会话沉淀」与「回合结算后自动发现（默认关闭）」，采用「两阶段无工具补全 + 人工预览/Diff 审批 + 宿主确定性原子落盘」提案制，统一覆盖 `pi` / `dsh` / `acp` 三后端。

### 1.1 验收判据（Done 定义）

**Phase 1（MVP — 手动闭环 + 自动轻量提案 + 新建落盘）**

- [x] **默认安全零打扰**：`autoProposeEnabled` 默认 `false`；关闭时不发起任何后台补全请求、不写技能目录、不影响主会话。
- [x] **与记忆开关解耦**：即使用户关闭 `agentMemoryEnabled`，手动沉淀与自动提案（若开启）仍可独立工作。
- [x] **手动沉淀闭环**：在会话头部/命令面板点击「从本会话沉淀为 Skill」，无视阈值与冷却，依次完成 Stage 1 判别 → Stage 2 草稿合成，打开预览抽屉；用户确认后原子写入目标 `.agents/skills/<name>/SKILL.md`（或切换至 `.pi/skills` / `~/.pi/agent/skills`），写后通过重读校验并记入 provenance 注册表。
- [x] **自动提案闭环（opt-in）**：开启后，回合正常结束且满足工具调用阈值、增量水位、技能根未变动与冷却规则时，后台仅执行轻量 Stage 1 判别并写入待审提案（不直接生成全文、不写技能目录）；用户在**系统设置 → 技能沉淀**的「提案收件箱」点「生成预览」时才按需执行 Stage 2。
- [x] **安全与回滚闸门**：模型输出及用户编辑后的文本在落盘前必过安全扫描（零宽/双向控制字符、提示注入话术、高置信度凭据/私钥）、slug 与长度校验、路径/符号链接逃逸检查；写入后重读/刷新失败必须自动回滚（删除新建目录或恢复旧文件）。
- [x] **跨后端发现与提醒节制**：可解析 `pi` / `dsh` / `acp` 本地已落盘单会话文件；支持同会话 dismiss 永久禁提 + 全局连续 dismiss 退避冷却 `[1, 3, 7, 14, 30]` 天（批准保存任意技能后清零）。
- [x] **结构与门禁全绿**：完成 IPC 五步闭环与 `piDeckApi` 门面同步；不新增第二条 pi↔PiDeck 通道；新增文件均 ≤ 400 行（`SkillSedimentService.ts` 软提示 438 行），存量封顶文件零净增长。

**Phase 2（更新 Diff + 非阻塞时间线提示 + `references/` + E2E）**

- [x] 支持对 provenance 注册表内已有自动技能执行 `update`：Stage 2 读取磁盘原文并产出 Unified Diff（复用 `CodeDiffView`），落盘前校验 `expectedBaseHash`（CAS）。
- [x] 用户手写技能（不在注册表）默认不被自动更新；若手动指定更新需显式二次确认。
- [x] 会话时间线底部提供非阻塞提议微条（`SessionSkillSedimentStrip`），支持「生成/查看预览 / 忽略 / 关闭自动提示」。
- [x] 可选随技能写入 `references/` 补充文件（默认空；最多 4 个、单文件 ≤ 16 KiB / 400 行，纳入 `approvalHash` 绑定、安全扫描与原子回滚）。
- [x] 系统设置 → 技能沉淀页提供专用分析模型选择器与提案收件箱。
- [x] 补充 Playwright E2E 回归（`e2e/skill-sediment.spec.ts`）。

### 1.2 明确不做（Non-goals）

- **不做宿主插件（Host Plugin）**：见 [host-plugin-dev-guide.md](host-plugin-dev-guide.md)，插件跑在无 Node 沙箱中，无模型调用、技能目录写入、回合结算监听与时间线 UI 能力；硬扩权会击穿宿主插件安全模型。
- **Phase 1 不新增 `pi` 扩展**：核心逻辑留在宿主侧以跨三后端统一生效（不在 `resources/extensions/` 加第二套逻辑）。
- **不做默认静默写盘**：`SKILL.md` 是会被未来会话加载为指令的持久资产，Phase 1/2 一律采用人工审批提案制，不提供「无确认自动落盘」。
- **永不自动改写用户手写技能**：未在宿主 provenance 注册表登记的技能，不接受自动更新，也不纳入后续自动归档。
- **绝不写入 `~/.pi/agent/pideck-skills`**：`pideck-global` 由随包清单与热更新覆盖层独占管理（见 [bundledSkills.ts](../src/main/skills/bundledSkills.ts)）。
- **Phase 1/2 不支持远端 SSH 落盘**：待 Phase 3 复用现有 SSH helper `resources.*` 固定域契约后再开放。
- **不做自动删除或自动 LLM 合并技能**：未来治理只做「可恢复归档（移动不删除）」，LLM 合并仅作为按需触发项。

---

## 2. 职责归属与宿主边界核查

- **归属判定**：完全归属 **PiDeck 宿主层**（新建独立领域 `src/main/skillSediment/`，与 `src/main/agentMemory/` 并列）。`pi` / `dsh` / `acp` 只负责正常执行会话并落盘日志，不感知技能沉淀逻辑。
- **宿主边界核查**（对照 [host-boundaries.md](host-boundaries.md)）：
  - [x] **不新增第二条 pi↔PiDeck 通道**（遵守铁律 1）。
  - [x] **不直接改写 pi 活着的会话 JSONL**（遵守铁律 2）：只读解析已落盘单会话文件。
  - [x] **复用例外四（`resources/pi-enhance-host.mjs` 一次性补全侧车）**：新建独立常驻实例 `createCompletionHelperService("skill-sediment")`，在 `src/main/startup/services.ts` 装配并登记 `quitCleanup.register("skill-sediment", ...)`。因为该侧车是单飞语义（「新 run 打断旧 run」），绝不能与提示词增强、输入预测、智能体调用或记忆学习共用实例。系统提示词只由主进程常量注入，渲染层禁传 `systemPrompt`。
    - **Wave 0 必做门禁**：写实现代码前，必须先更新 [host-boundaries.md](host-boundaries.md) §例外四，将 `skill-sediment` 登记为新增独立消费者并写明用途与禁传约束。
  - [x] **复用例外五（`resources/extensions/pi-deck-runtime.ts` `/reload`）**：仅对本机、idle、无挂起 UI 请求的 `pi` 会话，在技能落盘后提供可选一键触发既有 `sessions:runtime-reload-resources` 热重载；非 `pi` 后端不渲染该按钮。

### 2.1 关键解耦决策：单会话只读解析，不依赖 `agentMemoryEnabled`

本方案**不强依赖** `agentMemoryEnabled` 开关，也不要求用户先建立全局 `agent-memory.db` SQLite 索引：

- 会话采集采用**「按目标单会话文件只读解析」**策略，复刻并复用 [resources/agent-memory/sessions.mjs](../resources/agent-memory/sessions.mjs) 同口径的三后端解析语义：
  - `pi`：JSONL（`type: "session" | "message"`）；
  - `acp`：`<userData>/acp-sessions/<sha1>.json` 归档信封；
  - `dsh`：`$DSH_HOME/sessions/<workspace>/<id>/session[.vN].jsonl[.zstd]`（逐帧解压，单帧 8 MiB 上限）。
- 统一硬约束：单文件上限 **64 MiB**、最多保留最近 **2000 条**消息、跳过 `system` 消息与工具结果正文、保留 `user`/`assistant` 文本与 `toolCalls` 工具名数组、不跟随符号链接、单行解析失败跳过不中断。
- 收益：每次复盘只读 1 个文件（O(1) 开销），避免为技能沉淀拖起整套全库 SQLite 扫盘与锁竞争；记忆开关关闭时功能仍完全可用。

---

## 3. 多后端 × 多位置能力矩阵

| 后端 / 位置 | 状态 | 硬约束核对 / UI 隐藏策略 |
|---|---|---|
| `pi`（本地 RPC） | **支持** | 从本地 JSONL 只读采集；支持新建/更新 `.agents/skills` 与 `.pi/skills`；落盘后若当前会话本机 idle 且无挂起请求，预览抽屉与 toast 提供一键 `/reload`（例外五）。 |
| `dsh`（内置 host） | **支持** | 从 DSH 事件日志（`.jsonl[.zstd]`，跳过派生/子代理会话）采集；默认落点 `.agents/skills` 可被 [skillCatalog.ts](../src/main/skills/skillCatalog.ts) 原生发现（`projectAgents` / `userAgents`）；无会话级 `reloadResources`，不渲染重载按钮，提示「新会话生效」。 |
| `acp`（标准 v1） | **降级支持** | 从 `userData/acp-sessions/*.json` 归档采集；支持复盘与落盘 `.agents/skills`；宿主无法保证外部 CLI 是否自动加载该目录，UI 显式提示「已写入 `.agents/skills`，是否生效取决于该 CLI」，无热重载按钮。 |
| `acp`（`codex-app-server`） | **降级支持** | 仅从 PiDeck 自身本地归档读取（不读取/改写用户 `CODEX_HOME` 或全局配置，不注入 `mcpServers`）；无热重载按钮；落盘提示同标准 ACP。 |
| `imagegen` / `videogen` | **不支持** | 生成类会话无多步工具工作流；`capabilities.skillSediment` 缺席，隐藏手动入口并跳过自动触发。 |
| 远端 SSH 项目 | **不支持（Phase 1/2）** | 不按本机路径 `stat`/写入（遵守远端位置边界）；隐藏手动入口并跳过自动触发。Phase 3 接入既有 SSH helper `resources.*` 固定域（需同步 bump helper 版本与 sha256 pin）后再开放。 |
| WSL 项目 | **支持（降级读失败跳过）** | 经统一主机路径解析（[WslPaths.ts](../src/main/wsl/WslPaths.ts) / `SkillManager.configureWsl` / `ProjectResourceManager.resolveProjectPath`）做单文件只读采集与落盘；不依赖 Go sidecar（Go sidecar 对 WSL 返回 `null`）；路径不可读时静默跳过并记日志。 |
| Web / 手机壳 | **不支持（Phase 1）** | 与 [agentMemoryIpc.ts](../src/main/ipc/agentMemoryIpc.ts) 同安全级别，IPC 仅接受 Electron 主框架 `sender === window.webContents.mainFrame`；`WebChatApp.tsx` 不渲染沉淀入口，后续若开放需独立设计 `/api/*` 与鉴权。 |

> **铁律落实**：不支持的组合在渲染层依据统一能力判定直接隐藏入口，禁止渲染「点不了或报错的假按钮」。

---

## 4. 核心机制详设

### 4.1 怎么发现？（规则初筛 + 水位 + 变动跳过 + 退避冷却）

触发入口两处：
1. **自动入口**：挂接 `compositeAgentGateway.onAgentSettled`（见 [sessionRuntime.ts](../src/main/startup/sessionRuntime.ts)），与 `agent-memory` 学习钩子并列但独立。
2. **手动入口**：会话头部操作菜单 / 命令面板「从本会话沉淀为 Skill」，**无视阈值、水位、技能根变动与冷却**，直接进入两阶段管线。

**自动触发的 5 道零成本本地闸门（全部通过才调 Stage 1 模型，0 token 预筛）**：

1. **开关与模式**：全局默认 `settings.skillSediment.autoProposeEnabled`（默认 `false`）叠加项目覆盖（`resolveSkillSedimentAutoEnabled`：项目 > worktree 父项目 > 全局），生效为开启且 `!settings.liteMode`；会话属于受支持的后端与位置（见 §3）。
2. **正常收口 + 复杂度阈值**：
   - 最后一条 assistant 回合正常结束（`stopReason === "stop"`，非中断/失败/截断/空响应）；
   - 会话累计工具调用数 `totalToolCalls >= minToolCalls`（默认 **`8`**，可配置范围 `3–50`）；
   - 去重后的工具种类数 `distinctToolNames >= 2`（避免同一只读命令重复跑 8 次误触发）。
3. **增量水位**（借鉴 Alma 累计工具数翻倍策略）：
   - 读取 `state.json` 中该会话上次复盘时的工具调用累计数 `lastAnalyzedToolCalls`（缺省 `0`）；
   - 若 `last === 0`，满足 `totalToolCalls >= minToolCalls` 即放行；
   - 若 `last > 0`，必须满足 `totalToolCalls - last >= Math.max(minToolCalls, last)`，防止长会话每跑几步就反复复盘。
4. **技能目录变动跳过**（借鉴 Qwen Code）：
   - 比较本轮会话开始/上次复盘时记录的技能根（全局 `~/.agents/skills`、`~/.pi/agent/skills` + 项目 `.agents/skills`、`.pi/skills`）文件快照 `(path, mtimeMs, size)`；
   - 若有任意技能文件新增、修改或删除，说明用户或主 agent 本轮刚手动动过技能 → 跳过本轮自动复盘并推进水位，避免打架。
5. **频控与退避冷却**（借鉴 Alma `skillquiet.go`）：
   - **单会话待审上限**：若该会话已有 `status === "pending"` 的提案，跳过；
   - **单会话拒绝禁提**：用户在某会话对任意提案点过 `dismiss`，该会话永久写入 `mutedSessions` 不再自动提（手动触发仍可用）；
   - **全局连续忽略退避**：维护 `consecutiveDismisses` 与 `cooldownUntil`。每发生一次自动提案被 `dismiss`，`consecutiveDismisses += 1`，退避天数取阶梯 **`[1, 3, 7, 14, 30]`**（超过 5 次封顶 30 天）；只要有任意一次提案被用户 `approve` 落盘，立即清零（`consecutiveDismisses = 0`, `cooldownUntil = 0`）；
   - **全局单飞锁**：同一时刻只跑 1 趟复盘。**手动触发优先**：若后台正在跑自动 Stage 1，手动请求可调用侧车 `cancel()` 抢占；若用户正在手动生成 Stage 2，自动结算直接跳过不打断。

### 4.2 怎么判断、提什么、怎么生成？（两阶段无工具补全管线）

模型**全程不挂载任何文件/命令工具**，只经 `createCompletionHelperService("skill-sediment")` 做纯文本结构化补全。模型优先级复用 [enhanceModelPreference.ts](../src/shared/enhanceModelPreference.ts) 口径：`skillSediment.model`（可选固定模型）> `settings.enhanceModel` > 当前会话记录模型；都缺失时跳过自动复盘（在状态信息中记 `no-model`，手动触发时弹出明确提示引导配置）。

#### 转录与技能清单输入

- **会话转录构造**（纯函数 `buildSedimentTranscript`）：
  - 保留**最近 8 条**消息全文（单条文本截断 **3000 字符**）；
  - 更早消息每条仅留 **300 字符**摘要，并完整保留 `[tools] <工具名列表>`；
  - 总长度上限 **14,000 字符**（超出从早期段头部裁剪，优先保证近期执行轨迹完整）。
- **现有技能清单摘要**（仅 `name + description + managed(boolean)`，排除 `pideck-global`）：
  - 汇总全局 `~/.agents/skills`、`~/.pi/agent/skills` + 当前项目 `.agents/skills`、`.pi/skills` + DSH `skillCatalog.ts`；
  - `managed` 标记该技能是否存在于宿主 `registry.json`（用于约束自动更新只能瞄准受管技能）。

#### Stage 1：轻量判别（约 150 输出 token，决定「值不值得」）

- 自动触发默认**只跑 Stage 1**，落盘轻量提案（`stage: "brief"`），用户忽略时省去 ~90% token；手动触发则 Stage 1 → Stage 2 连续执行。
- 严格 JSON 输出契约：

```json
{
  "decision": "create | update | skip",
  "reason": "一句话说明为何值得沉淀或为何跳过",
  "confidence": "high | medium | low",
  "scope": "project | global",
  "name": "kebab-case-skill-slug",
  "description": "触发导向的一句话描述：什么时候该用、什么时候不该用",
  "targetSkill": "existing-managed-skill-name（仅 decision=update 时必填）",
  "evidenceQuotes": [{ "quote": "简短原话或现象摘要", "turnRange": [3, 7] }]
}
```

- **判别 Rubric（写入主进程常量 `SKILL_SEDIMENT_ANALYZE_PROMPT`）**：
  - **Memory vs Skill 分流**：一句偏好/事实/仓库约定（如「用 npm 不用 pnpm」）→ 输出 `skip`（此类归 `agent-memory`）；只有**多步可复用工作流 + 踩坑分支 + 验证方式**才产出技能。
  - **宁缺毋滥**：简单问答、翻译、纯信息查询、1–2 步琐碎改动、一次性事故/临时环境故障、未验证成功的猜测方案、`AGENTS.md` 已明文写死的规则，一律 `skip`。
  - **Class-level 命名**：标题与正文描述一类可复现任务，不写 PR/issue 号、日期、一次性文件名或流水账。
  - **优先 update 而非重复 create**：若现有 `managed: true` 技能已覆盖该主题且只是补坑/补分支，优先输出 `update` + `targetSkill`；若命中 `managed: false`（用户手写）技能，自动模式应降级为 `skip` 或提示需人工合并，不自动提议覆盖。
- **水位推进与后置过滤**：
  - 模型输出 `decision: "skip"` → **推进水位**至 `totalToolCalls`，不创建提案；
  - 解析失败 / 非 JSON / 超时 / 侧车不可用 → **不推进水位**，只记 `skill-sediment` 日志，待下次达标重试；
  - 命中 **30 天拒绝指纹墓碑**（对 `name + normalized(description)` 或内容哈希比对）→ 静默丢弃并推进水位；
  - `decision: "update"` 但 `targetSkill` 不在 `registry.json` 或磁盘文件不存在 → 自动模式下拒收并记日志（防止误改用户手写技能）。

#### Stage 2：完整草稿合成（按需懒执行）

- 触发时机：用户点击待审提案的「生成预览」（`skillSediment:materialize`），或手动入口 Stage 1 判为 `create`/`update` 后直通。
- 输入：同源会话转录 + Stage 1 提案意图；若 `action === "update"`，额外读取目标 `SKILL.md` 当前磁盘原文并记录 `baseHash = sha256(原文)`。
- 严格 JSON 输出契约（宿主不让模型直接吐带任意 YAML 的整文件，减少格式损坏）：

```json
{
  "name": "kebab-case-skill-slug",
  "description": "触发导向描述（≤ 200 字符推荐，硬上限 1024）",
  "whenToUse": "适用场景与不适用边界",
  "procedure": ["最短正确步骤 1", "步骤 2（含命令模板）"],
  "pitfalls": ["真实踩过的坑、原因与规避方式"],
  "verification": ["验证命令与期望结果"]
}
```

- **宿主确定性渲染成标准 `SKILL.md`**：
  - 固定结构：YAML frontmatter（仅 `name`、`description`）+ `# <name>` + `## When to Use` / `## Procedure` / `## Pitfalls` / `## Verification` 四段。
  - **Frontmatter 转义修复（`sanitizeSkillFrontmatter`）**：对含 `: `、`#`、引号或换行的 `description` 做安全 YAML 双引号转义与换行折叠，保证 [SkillManager.ts](../src/main/skills/SkillManager.ts) 与 [skillCatalog.ts](../src/main/skills/skillCatalog.ts) 均可无告警解析。
  - **体积上限**：正文 UTF-8 **≤ 8 KiB 且 ≤ 200 行**（超限拦截并提示精简）。
  - **纯净标准格式**：**不**向 `SKILL.md` frontmatter 写入 `created_by` / `source_session` 等私有 provenance 字段；所有来源与哈希统一存宿主 `registry.json`，保证文件可跨 pi / DSH / Claude / Codex / Cursor 通用且干净进 Git。

### 4.3 安全闸门、作用域落盘与写后回滚

用户点击「保存」时，宿主按以下 **7 步确定性管线**执行（任何一步失败立即中止并保留提案供修订）：

1. **展示字节哈希绑定（`approvalHash`）**：计算待写入文本的 `sha256`；若前端传回的 `expectedApprovalHash` 与当前待保存字节不一致（例如用户未刷新或并发改写），返回 `approval-hash-mismatch` 拒绝写入。
2. **结构与格式校验**：`name` 符合 `^[a-z0-9]+(?:-[a-z0-9]+)*$`（≤ 64 字符）；`description` 非空且 ≤ 1024 字符；正文非空且 ≤ 8 KiB / 200 行。
3. **内容安全扫描**：将 [resources/agent-memory/scan.mjs](../resources/agent-memory/scan.mjs) 中的判定规则抽为共用模块（零宽/双向控制字符、除 `\n\t` 外控制字符、指令覆盖话术、高置信度凭据/私钥正则）。**模型生成的草稿**与**用户手改后的草稿**保存前都必须通过扫描，命中即拒绝并返回稳定错误码（不回显敏感原文）。
4. **作用域、信任与防重检查**：
   - 默认落点为跨 `pi` / `dsh` 通用的 **`.agents/skills/<name>/SKILL.md`**（项目级 `<projectRoot>/.agents/skills/` 或全局 `~/.agents/skills/`）；预览抽屉允许用户显式切换目标目录为 `.pi/skills` 或 `~/.pi/agent/skills`。
   - **禁止写入 `pideck-global`**（白名单校验，传别的一律 `target-forbidden`）。
   - 项目级落盘校验：必须为非 `chat` 本机/WSL 项目；若项目尚未通过 [projectTrustGate.ts](../src/main/pi/projectTrustGate.ts) 信任，阻止直接落项目目录并提示「需先信任项目，或改为保存到全局」。
   - 重名检查：`create` 时检查目标目录及跨根同名冲突；`update` 时核对目标必须存在、若不在 `registry.json` 中必须携带 `confirmUnmanagedOverwrite: true`（仅手动入口可触发），且校验当前磁盘 `sha256 === expectedBaseHash`（CAS 乐观锁）。
5. **路径与符号链接防逃逸**：沿用 [SkillManager.ts](../src/main/skills/SkillManager.ts) 与 [ProjectResourceManager.ts](../src/main/projects/ProjectResourceManager.ts) 的 `lstat` + `realpath` 边界模式：拒绝父目录或目标路径为 symlink/junction 且解析逃逸根白名单的情况；在 `mkdir` 前后与 `rename` 前重复校验规范路径。
6. **原子写与备份**：
   - `create`：写入同父目录临时目录 `.<name>.<uuid>.tmp/SKILL.md` → 校验 → `rename` 为目标目录；
   - `update`：内存中保留旧原文 `previousContent` → 同目录写入临时文件 `SKILL.md.<uuid>.tmp` → `rename` 覆盖。
7. **写后刷新校验与自动回滚**（借鉴 Alma）：
   - 调用 `SkillManager.invalidateListCache()`（全局）并重读解析新写入的 `SKILL.md` 验证 frontmatter 合法且 `valid === true`；
   - 若重读解析失败或抛错：**自动回滚**（`create` 删除刚创建的目录；`update` 原子写回 `previousContent`）并返回 `post-write-verify-failed`；
   - 校验通过：更新 `registry.json`（记录 `path`、`targetKind`、`scope`、`projectId`、`name`、`sourceSessionId`、`contentHash`、`createdAt`、`updatedAt`），提案状态置 `approved`，清零全局退避冷却，推送 `skill-sediment:changed` 通知渲染层刷新技能列表。

---

## 5. 共享类型、Settings 子契约与 IPC 五步闭环

> **零余量基线预警**（依据 `scripts/fileSizeBaseline.json`）：
> - `src/shared/types/settings.ts` 当前约 1341 行（基线 **1342**），**严禁直接平铺堆新字段**；
> - `src/shared/ipc.ts` 基线 **1492**，**严禁直接堆新通道**。

### 5.1 共享类型与 Settings 子契约

- 新建 `src/shared/types/skillSediment.ts`（参照 [webRemoteSettings.ts](../src/shared/types/webRemoteSettings.ts)）：
  - `SkillSedimentSettings`：`autoProposeEnabled: boolean`（默认 `false`）、`minToolCalls: number`（默认 `8`，clamp `3..50`）、`model: { provider: string; modelId: string } | null`（默认 `null`，跟随增强/会话模型）。
  - 在 `src/shared/types/settings.ts` 仅新增 1 行引用与默认字段挂载（保持净增最小且严格不超基线；若超则顺手外抽现有小类型平衡）。
  - 核心域类型：`SkillTargetKind`（`"project-agents" | "project-pi" | "global-agents" | "global-pi"`）、`SkillSedimentProposal`（判别状态 `"pending-brief" | "materializing" | "ready" | "approved" | "dismissed" | "expired"`）、`SkillSedimentDraft`、`SkillSedimentScanResult`、`SkillSedimentStatus`、`SkillSedimentManagedEntry`、`SkillSedimentResult<T>`（`{ ok: true; value: T } | { ok: false; code: string }`）。

### 5.2 IPC 子表与五步闭环

- 新建 `src/shared/skillSedimentIpc.ts` 导出 `skillSedimentIpc`，在 `src/shared/ipc.ts` 展开；**同步登记进 [scripts/check-ipc-wiring.mjs](../scripts/check-ipc-wiring.mjs) 的 `CHANNEL_MODULES`**。
- 仅主框架放行（`event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame`，与 `agentMemoryIpc.ts` 一致）。
- 仅主进程内部 emit 的 `agentEventTags` 不混入 `ipcChannels`。

| 通道名（`skillSedimentIpc`） | 类型 | Handler (`src/main/ipc/skillSedimentIpc.ts`) | Preload (`src/preload/api/skillSediment.ts`) | Preview 桩 (`src/renderer/src/preview/skillSediment.ts`) | `piDeckApi` / 快照同步 | 边界校验 |
|---|---|---|---|---|---|---|
| `skill-sediment:status` | invoke | 返回运行态、冷却截止时间、待审数量、上次触发原因（含 `no-model`） | `skillSediment.status()` | 返回空态默认对象 | `domainCatalog.ts` 新增 `skill-sediment` 行 + `facadeTypes.ts` + `docs/unified-api.md` + `tests/unifiedApi*.test.mjs` | 仅主框架 |
| `skill-sediment:list` | invoke | 列提案收件箱（可按 `status` / `sessionId` 过滤，自动清理过期 pending） | `skillSediment.list(filter?)` | 返回 `[]` | 同上 | 枚举/字符串长度校验 |
| `skill-sediment:trigger` | invoke | 手动对 `sessionId` 跑 Stage 1 → Stage 2（抢占后台自动任务） | `skillSediment.trigger(sessionId)` | 返回 `unsupported` | 同上 | 查 catalog 校验后端/位置受支持 |
| `skill-sediment:materialize` | invoke | 对 `pending-brief` 提案按需跑 Stage 2 生成完整草稿与可选 Diff | `skillSediment.materialize(proposalId)` | 返回 `unsupported` | 同上 | UUID/存在性/状态校验 |
| `skill-sediment:approve` | invoke | 执行 §4.3 7 步确定性校验、扫描、原子落盘与回滚 | `skillSediment.approve(input)` | 返回 `unsupported` | 同上 | 校验 `targetKind` 白名单、`approvalHash`、可选 `expectedBaseHash`、正文上限与扫描 |
| `skill-sediment:dismiss` | invoke | 标 `dismissed`、写拒绝指纹墓碑、写入会话禁提并推进全局退避阶梯 | `skillSediment.dismiss(proposalId)` | 返回 `{ ok: true }` | 同上 | ID 存在性校验 |
| `skill-sediment:cancel` | invoke | 取消当前进行中的沉淀补全 run | `skillSediment.cancel()` | 返回 `{ ok: true }` | 同上 | 仅主框架 |
| `skill-sediment:reset-cooldown` | invoke | 设置页手工清零全局退避冷却与连续忽略计数（可选解除某会话禁提） | `skillSediment.resetCooldown(sessionId?)` | 返回 `{ ok: true }` | 同上 | 可选 ID 格式校验 |
| `skill-sediment:list-managed` | invoke | 只读列出 `registry.json` 中的受管技能及其来源会话、哈希状态 | `skillSediment.listManaged()` | 返回 `[]` | 同上 | 仅主框架 |
| `skill-sediment:changed` | event | 主进程广播提案/状态/冷却变更（附轻量 `{ reason }`） | `skillSediment.onChanged(cb)`（返回 unsubscribe） | no-op unsubscribe | 同上 | 销毁窗口静默跳过 |

> **说明**：渲染层**禁止**经任何通道传 `systemPrompt`、`targetPath` 绝对路径或原始 `cwd`；目标目录永远由主进程按 `targetKind` + 已登记 `projectId` + 规范化 `name` 拼装校验。

---

## 6. 持久化、出网、迁移与故障恢复

- **主进程出网**：全部模型调用经 `EnhancePromptService`（`resources/pi-enhance-host.mjs`），继承既有代理与凭据管理，**零裸全局 `fetch`**。
- **存储位置与原子写入**（均落 `<userData>/skill-sediment/`，写临时文件 `*.<pid>.tmp` + `rename`，失败删临时文件）：
  - `state.json`（`version: 1`）：每会话 `{ lastAnalyzedToolCalls, skillSnapshotHash, lastCheckedAt }`、`mutedSessions: string[]`、`consecutiveDismisses: number`、`cooldownUntil: number`、拒绝指纹墓碑 `dismissedFingerprints`（上限 **500 条**，**30 天** TTL）。
  - `proposals.json`（`version: 1`）：提案收件箱（上限 **100 条**，超额按终态→最老淘汰；`pending-brief`/`ready` **14 天** TTL 到期自动置 `expired`）。
  - `registry.json`（`version: 1`）：受管技能注册表（`path`、`scope`、`targetKind`、`projectId`、`name`、`sourceSessionId`、`contentHash`、`createdAt`、`updatedAt`）。不进 `SKILL.md` frontmatter。
- **向后兼容与迁移**：全新域、默认关闭，无需迁移存量用户数据；文件缺失视为空初始态。若后续升级 `version`，再登记 [data-migrations.md](data-migrations.md)。
- **可重入性**：原子写保证崩溃不留半截 JSON；同一 `proposalId` 重复 `approve` 按幂等或 `already-approved` 返回，不会重复创建/覆盖；`dismiss` 幂等，同一提案只计数 1 次冷却。

### 6.1 失败模式与降级矩阵

| 失败场景 | 表现 / 结构化错误码 | 恢复或兜底 |
|---|---|---|
| 入参非法 / 路径逃逸 / 尝试写 `pideck-global` | `invalid-input` / `path-outside-root` / `target-forbidden` | 直接拒写并记 warn 日志，不触碰文件系统 |
| 无可用模型 / 侧车未就绪 / 超时 / 被取消 | `no-model` / `service-unavailable` / `timeout` / `aborted` | 自动模式**不推进水位**、静默记日志并更新 `status.lastSkipReason`；手动模式返回可读提示 |
| 模型输出非 JSON 或缺必填字段 | `invalid-model-output` | **不推进水位**；自动模式跳过不打扰；手动模式可重试 |
| 内容命中安全扫描（注入/不可见字符/凭据） | `content-invisible-chars` / `content-control-chars` / `content-injection` / `content-secret` | 拒绝落盘，只回错误类型与形态，**不回显敏感原文** |
| 批准哈希不符（内容已被变更） | `approval-hash-mismatch` | 拒绝写入，引导重新确认预览 |
| 磁盘 CAS 冲突（更新目标被外部修改） | `base-content-changed` | 拒绝覆盖，引导刷新 Diff 重新审阅 |
| 写后 `SkillManager` 重读/解析校验失败 | `post-write-verify-failed` | **自动回滚**（删新目录或写回 `previousContent`），保留提案状态 |
| `state.json` / `proposals.json` / `registry.json` 损坏 | 记 warn 日志并备份 `*.corrupt.<ts>` | 按空初始态重建启动，绝不阻塞应用或会话（`registry.json` 损坏时默认保护所有已有技能视作非受管） |

---

## 7. UI / 交互设计要点（Wave 3 切换加载 `pideck-ui-feature`）

- **Phase 1 UI**：
  - **设置 → 技能页**：新增「自动沉淀」开关、阈值滑块（3–50，默认 8）、模型选择器（跟随默认 / 固定）、退避冷却状态与「重置冷却」按钮，以及**提案收件箱**（按 pending / history 筛选，支持「生成预览 / 忽略」与轻量角标）。
  - **手动入口**：受支持会话的头部操作菜单与命令面板（Ctrl+K）添加「从本会话沉淀为 Skill」。
  - **预览与审批抽屉**：展示来源会话与证据引用、目标作用域切换（项目 `.agents/skills` / 项目 `.pi/skills` / 全局 `.agents/skills` / 全局 `~/.pi/agent/skills`）与真实路径预览（提示 `.agents/skills` 会被其他 CLI 读到）、新建可编辑 Markdown 编辑器 / 更新 Unified Diff 视图（Phase 2）、安全扫描结果条；保存成功后，若为本机 idle `pi` 会话则显示一键「重载资源」按钮（否则提示「新会话生效」）。
- **Phase 2 UI**：
  - 会话时间线底部非阻塞提议微条（参考 `linked-sessions` 的 `own_initiative` 卡片），**严禁弹模态打断当前输入**，按钮：`[生成预览]` `[忽略]` `[关闭自动提示]`。
- **i18n 约束**：所有文案进 `rendererCopy.zh-CN.ts`（及主进程词典 `mainProcessCopy.ts`），改完**必须重跑 `node scripts/genZhTwCopy.mjs`**；禁止 JSX 硬编码中英文。
- **原型先行**：Wave 3 写 React 组件前，先产出单文件 HTML 交互原型供用户确认「提案卡片 + 预览/审批抽屉」信息密度与交互动线。

---

## 8. 模块归属与体量预算

| 文件（新建或微改） | 职责（一句话） | 预计行数 / 基线约束 |
|---|---|---|
| `src/shared/types/skillSediment.ts`（新） | 共享契约 + `SkillSedimentSettings` 子契约 | ≤ 220 |
| `src/shared/skillSedimentIpc.ts`（新） | 10 条 IPC 通道子表 | ≤ 40 |
| `src/main/skillSediment/contentScan.ts`（新） | 复用 `resources/agent-memory/scan.mjs` 规则的扫描入口（或两处共享纯函数） | ≤ 120 |
| `src/main/skillSediment/sessionTranscriptReader.ts`（新） | 单会话只读解析（pi/dsh/acp，64 MiB/2000 条）与工具统计 | ≤ 260 |
| `src/main/skillSediment/sedimentRules.ts`（新） | 纯逻辑：阈值、翻倍水位、快照哈希、退避阶梯、指纹墓碑、转录拼接 | ≤ 260 |
| `src/main/skillSediment/sedimentPrompts.ts`（新） | 主进程唯一来源的 Stage 1 / Stage 2 系统提示词、JSON 解析与 `sanitizeSkillFrontmatter` 渲染器 | ≤ 260 |
| `src/main/skillSediment/sedimentStore.ts`（新） | `state.json` / `proposals.json` / `registry.json` 原子读写、TTL 与损坏隔离 | ≤ 280 |
| `src/main/skillSediment/skillWriter.ts`（新） | §4.3 7 步确定性落盘、symlink 防护、CAS、写后校验与自动回滚 | ≤ 280 |
| `src/main/skillSediment/SkillSedimentService.ts`（新） | 编排层：单飞锁、手动抢占、自动钩子、Stage 1/2 调度与事件广播 | ≤ 350 |
| `src/main/ipc/skillSedimentIpc.ts`（新） | 入参校验、主框架鉴权与委托 | ≤ 200 |
| `src/preload/api/skillSediment.ts`（新） | Preload 转发与 `onChanged` 取消订阅 | ≤ 80 |
| `src/renderer/src/preview/skillSediment.ts`（新） | Preview 模式类型桩 | ≤ 60 |
| `src/renderer/src/utils/skillSedimentCapabilities.ts`（新） | 多后端 × 多位置能力判定纯函数（UI 隐藏唯一依据） | ≤ 80 |
| `src/renderer/src/components/skills/SkillSediment*.tsx`（新，Wave 3） | 收件箱、预览/审批抽屉、时间线微条（按职责拆文件） | 各 ≤ 300 |
| `src/main/skills/SkillManager.ts`（微改） | 仅将 `invalidateListCache()` 改为 `public`（+0 行净增，可保持注释精简） | 现 640 ≤ 基线 **656** |
| `src/main/startup/services.ts`（微改） | 装配 `createCompletionHelperService("skill-sediment")` + `quitCleanup` | +10 行左右薄装配 |
| `src/main/startup/sessionRuntime.ts`（微改） | 新增 `compositeAgentGateway.onAgentSettled` 回调触发（独立于记忆开关） | +10 行左右薄装配 |
| `src/shared/types/settings.ts`（微改） | 仅引用 `SkillSedimentSettings` 子契约并设默认关闭 | ≤ 基线 **1342** |
| `src/shared/ipc.ts`（微改） | 展开 `...skillSedimentIpc` | ≤ 基线 **1492** |
| `scripts/check-ipc-wiring.mjs`（微改） | `CHANNEL_MODULES` 登记 `skillSedimentIpc` | +1 行 |
| `src/shared/api/domainCatalog.ts` / `facadeTypes.ts` / `docs/unified-api.md`（微改） | `piDeckApi` 统一门面与快照同步 | 薄登记 |
| `src/main/index.ts`、`src/renderer/src/App.tsx`、`AgentManager.ts`、`systemIpc.ts`、`sessionIpc.ts` | **零业务逻辑新增**（仅必要时透传已装配引用） | 零净增长 |

---

## 9. 分波实施与验证门禁

### 9.1 分波排期

- **Wave 0 — 边界登记（前置门禁）**
  - 更新 [host-boundaries.md](host-boundaries.md) §例外四，登记 `skill-sediment` 独立侧车消费者及禁止项。
  - 若需评审 `settings.ts` / `ipc.ts` 基线余量，提前确认微改方案。
- **Wave 1 — 契约与纯逻辑（无 Electron 依赖）**
  - 交付：`src/shared/types/skillSediment.ts`、`contentScan.ts`、`sedimentRules.ts`、`sedimentPrompts.ts`、`sedimentStore.ts` + 对应 `tests/*.test.mjs`（阈值、翻倍水位、退避阶梯、指纹墓碑、Stage 1/2 解析、frontmatter 转义、安全扫描、原子落盘与损坏恢复）。
  - 验证：`node --test tests/skillSedimentRules.test.mjs tests/skillSedimentPrompts.test.mjs tests/skillSedimentStore.test.mjs`
- **Wave 2 — 单会话解析、写入器、编排与 IPC 五步闭环**
  - 交付：`sessionTranscriptReader.ts`（覆盖 pi JSONL / DSH zstd / ACP 归档与上限保护）、`skillWriter.ts`（symlink 防护、CAS、写后校验回滚）、`SkillSedimentService.ts`（单飞与手动抢占）、`skillSedimentIpc.ts` + preload + preview + `check-ipc-wiring.mjs` 登记 + `piDeckApi` 快照更新 + `startup/services.ts` & `startup/sessionRuntime.ts` 装配。
  - 验证：
    ```powershell
    npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run check:ipc-wiring; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run check:file-size; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run check:test-shape; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run check:hooks; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    node --test tests/skillSedimentReader.test.mjs tests/skillSedimentWriter.test.mjs tests/skillSedimentService.test.mjs tests/unifiedApi*.test.mjs
    ```
- **Wave 3 — Phase 1 UI（切换 `pideck-ui-feature`）**
  - 先出单文件 HTML 交互原型确认收件箱与预览/审批抽屉布局 → 接入 `ui-shadcn` 组件、四份 i18n 词典 + `node scripts/genZhTwCopy.mjs` → 构建并跑 E2E（验证默认关、手动沉淀预览落盘、扫描拦截、dismiss 冷却与重载提示）。
  - 验证：
    ```powershell
    node scripts/genZhTwCopy.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run build:fast; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npx playwright test e2e/skill-sediment.spec.ts
    ```
- **Wave 4 — Phase 2 演进**
  - 更新已有受管技能（Stage 2 喂旧文 + Unified Diff + `expectedBaseHash` CAS）；非阻塞时间线提议微条（参考 `linked-sessions`）；可选 `references/` 写入。
- **Phase 3（已实现）**
  - [x] 远端 SSH 项目（`pi`）接入既有冻结 `resources.*` 域与 `RemoteSessionHistoryReader`（零 SSH helper 脚本改动）；
  - [x] 打通 `agent-memory`（聚类 `failures.md` / `MEMORY.md` 升维生成待审技能提案）；
  - [x] PiDeck MCP 服务新增默认关闭的 `allowSkillSedimentPropose` 开关，暴露只读元数据 `skill_sediment_list` 与仅入队列 `skill_sediment_propose`；
  - [x] 受管技能被动引用计数与「仅归档不删除 / 可恢复」治理（`skillArchive.ts`）。

### 9.2 测试纪律与收尾

- 加载生产 TS 模块一律用 `tests/helpers/loadTsCommonJs.mjs` 或 `tests/helpers/createTsSandbox.mjs`；注意 VM 跨 Realm 三陷阱（`deepEqual` 原型归一、未注入宿主 `Error`/`structuredClone`/`btoa`/`atob`、禁用 `import.meta.url`）。
- 测行为不测实现，**禁止新增 `readFileSync("src/...")` 只读源码正则测试**（`check:test-shape` 会拦）；全部补全测试使用假 `complete` 函数，不联网、不花钱。
- 格式化仅对本任务改动文件执行：`node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <改动文件>`。
- 实施完成后同步更新 [host-boundaries.md](host-boundaries.md)、[maintenance-domains.md](maintenance-domains.md)（如需新增维护行）与 [docs/README.md](README.md)，并将本稿状态回写或移入 `docs/archive/`。

---

## 10. 评审前待确认事项

1. **自动阈值默认值**：`minToolCalls = 8`（`distinctToolNames >= 2`）是否合适？若偏保守可调到 `12`，参考 Alma 为 `5`、Qwen Code 为 `20`。
2. **默认作用域推荐策略**：全局 vs 项目是由 Stage 1 模型按「是否依赖本仓库私有流程」自动建议（用户可在预览抽屉改），还是默认一律先选「项目级」？
3. **Phase 1 范围切口**：是否按本文「Phase 1 先做设置页收件箱 + 手动沉淀 + 新建落盘，Phase 2 再加更新 Diff 与时间线微条」推进？
