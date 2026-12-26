# 技能沉淀（Skill Sedimentation）调研与设计建议

> **Status: Research（2026-12-25，补充 Alma 实读）** — 调研结论与设计建议，尚未进入实现；以外部项目公开文档/源码解读与 PiDeck 当前代码为准。Alma 一节为 `yetone/alma` 主分支 `112d336`（v0.4.3060，2026-12-25）源码直读。

一句话：**把「什么时候值得把一次任务经验写成 Skill」做成 PiDeck 宿主侧的能力——回合结算后台复盘、生成可审阅的提案、用户显式批准后由宿主确定性落盘；默认关闭，不静默改写技能库。** 不做宿主插件，也不把核心逻辑长期放在 pi 扩展里。

## 0. Alma（yetone/alma）的实读补充

Alma 是我们本机 `~/.agents/skills/alma-*` 的宿主，也是 PiDeck 最近的同类产品（agent harness + 多端 GUI，自带 agent、skills、MCP、memory）。它**已经自带**「技能自动提取」，且**默认就是提案制**，正好是本次要学的机制里最贴近我们的一份实现。

### 0.1 它怎么做（源码直读）

| 问题 | Alma 的做法 |
|---|---|
| 触发 | 每轮助手回复结束（`finalizeTurn` 的 after-turn 流水线，和记忆、追问建议并列）。**按会话累计工具调用数**判定，不是按轮数：`skillExtraction.minToolCalls` 默认 **5**；门槛按线程全部消息里的 tool-call part 累计。没有增量水位，改用「上次分析时的累计数 `last`」：再分析要 `total - last >= max(min, last)`，即要么涨够 `min` 且至少翻倍；`last=0` 时只要 `total >= min` |
| 跳过 | 设置 `skillExtraction.enabled` 为假；**隐身会话（incognito）**；工具调用不够；涨得不够；没有配置**工具模型**（此时不分析，只在消息上标 `skillExtractionNoToolModel`，手机端显示一张「未设置工具模型，本次未检查」的小卡） |
| 怎么分析 | 不是 fork agent，也不给工具：用**工具模型**（小而快的辅助模型，`getEffectiveToolModel`，与对话模型分开）做**两次** `generateText`。第一次 `analyzeConversationForSkill`：把会话摘要 + 现有技能 `name: description` 清单给它，输出 JSON `{worthy, skillName, skillDescription, reasoning, existingSkillToUpdate}`，prompt 明确「Be VERY selective，大多数会话不该产出技能」并列了 EXTRACT / DO NOT 清单（排除简单问答、一次性修 bug、琐碎 1–2 步、已有技能覆盖、纯调试、纯信息性）。第二次 `generateSkillContent`：生成完整 `SKILL.md`（若命中已有技能则把旧正文一起给它，要求合并更新） |
| 喂什么 | `buildConversationSummary`：**最近 8 条消息全文**（单条文本截 3000 字符），更早的消息只留 300 字符摘要 + 工具名，早期段截 3000 字符，总截 18000 字符；只带 user/assistant 文本和工具名 |
| 落盘 | 默认 `skillExtraction.autoSave` 关：**只把建议挂在助手消息的 `metadata.extractedSkill` 上**，不写技能目录。用户点卡片「Create Skill / Update Skill」→ `POST /api/skill-suggestions/:id {accept:true}` 才走 `saveExtractedSkill`；点 Dismiss 标 `dismissed`。`autoSave` 打开才直接写 |
| 写到哪 | **只写个人技能目录 `~/.config/alma/skills/<name>/SKILL.md`**，不写项目目录；更新目标来自分析阶段的 `existingSkillToUpdate`（按名字在所有已加载技能里找，命中任意来源都取它的 `fullContent`/`path`——即连用户手写技能也可能被提议更新，**没有 provenance 保护**）；同名目录已存在按 updated 处理 |
| 写后校验 | 用 `sanitizeSkillMd` 修 frontmatter（description 里含 `: ` 的补引号，YAML 可解析）；写完 `skillsManager.refresh`，如果刷新后加载不到这个技能，就**回滚**（新建的删目录，更新的写回旧文件）——「加载不了的技能不留在磁盘上每次重载都报错」 |
| 提醒节制 | `skillquiet.go`：**某会话 dismiss 过一次，该会话永不再提**；全局连续 dismiss 后冷却 1/3/7/14/30 天，成功创建一个技能就清零。源码注释写明动机是 Discord 用户抱怨「老是弹出来要给我创建技能」 |
| 呈现 | 卡片挂在触发它的那条助手回复下面（桌面/Android/iOS 都有 `SkillExtractionCard`）：建议态显示「Suggested Skill」+ 名称 + 描述 + 正文预览 + `Create Skill` / `Preview` / `Dismiss`；保存后变「Skill Extracted」+ 名称 + `Updated` 标记 + 关闭。阶段进度经 `skill_extraction_progress` 广播（analyzing → extracting → saving → suggested/done/skipped） |
| 另外两块 | `skill-analysis.ts` 是**回复前选技能**（按用户消息 + 上下文挑 skillIds），与提取无关；`turn-skills.ts` 决定本轮给模型看哪些技能（auto 选择、always-inject、brief 描述截 90 字符）；`self-reflection` 技能是每日日记/自省，不是技能提取 |

### 0.2 和 PiDeck 的关系

**可以照抄的**：
- 「工具模型 + 两次无工具补全 + 只出建议」的形态，和我们「宿主侧 sidecar 一次性补全、模型不碰文件」完全同构，Alma 的实装证明了它够用、不需要 fork agent。
- 按**累计工具调用数**触发且默认 5，比我们草案里的 15+2 种工具更简单；「上次分析累计数」这种无状态水位（只需在消息/会话上记一个数）比维护独立的 `learn-state.json` 更省事。
- **默认不写盘**、建议挂在消息上、卡片就地 `Create / Preview / Dismiss`，以及 dismiss 后**全局退避冷却**（1/3/7/14/30 天）和「该会话不再提」——这条「被嫌烦就闭嘴」的反馈回路是我们草案缺的，必须补。
- 写后 `refresh` 加载不到就回滚；写前 `sanitizeSkillMd` 修 YAML；已有同名按更新处理。
- 没有工具模型时明确告知「本次未检查」而不是静默假装做了（可放设置页状态行，不必占消息卡片）。

**不要照抄 / 我们要更强的**：
- Alma 把建议存在助手消息的 `metadata.extractedSkill` 上（因为它是多端同步同一份 SQLite 消息），PiDeck 消息历史不归宿主写，应独立存 `skill-proposals.json` 收件箱；但「提案带来源消息/会话引用」值得保留。
- Alma 的更新目标按名字匹配**所有来源**技能，没有 `created_by` 概念，用户手写技能也可能被提议改写；PiDeck 草案的「只更新带 provenance 的自动技能，用户手写技能永不被自动改」更安全，保留。
- Alma 只写个人目录 `~/.config/alma/skills`，没有项目级自动沉淀；PiDeck 跨 pi/DSH 应默认写 `.agents/skills`（项目或全局可选），且项目写入前看项目信任。
- Alma 的两次补全里，第一次失败返回 null 直接结束；我们的解析失败不推进水位以便重试，保留。
- Alma 把技能当「个人 agent 的能力扩展」，项目/技能/记忆混在一个产品里；我们与 `agent-memory` 的分工（记忆=事实，技能=流程）更清晰，坚持。

**一个对照结论**：Alma 的「工具模型」角色 = PiDeck 的 `createCompletionHelperService` 侧车；Alma 的 `metadata.extractedSkill` 卡片 = 我们设计的提案卡片；Alma 的 `skillquiet.go` = 我们缺的节流/退避策略。

## 1. 结论先行

1. 外部已经形成三类范式：
   - **会话后自动复盘并写入**：Hermes Agent、Qwen Code AutoSkill、Autoharness。Hermes 最完整（后台 review fork + `skill_manage` + provenance + Curator），Qwen Code 最克制（工具调用阈值 + 沙箱 + `source: auto-skill` 保护 + 项目级）。
   - **会话内工具/节律提醒**：Hermes 的系统提示 + `skill_manage`；Pi 生态的 `pi-hermes-memory` 复刻了同一套（复杂任务后追问「should we save a reusable procedure?」）。
   - **显式提案与批准**：Hermes `skills.write_approval`（staged writes + `/skills pending|diff|approve|reject`）、Claude Code 生态的 `retrospect` / `claude-wrap-up` / `claude-adam`、`skillmem`（所有 agent 写入默认 unapproved，批准绑定到用户看到的那份字节）。
2. **推荐原生（宿主侧）**，形态是「**提案制**」而不是「自动写入制」：
   - 触发：复用 `CompositeAgentGateway.onAgentSettled` + 会话索引，覆盖 pi / DSH / ACP；只读已落盘会话，不新增 pi↔PiDeck 通道（与记忆自动学习同构）。
   - 判断：一次无工具的一次性补全（独立侧车实例）做复盘，只产出结构化 JSON 提案；模型不碰文件系统。
   - 落盘：宿主校验（扫描、查重、路径约束、大小上限、原子写），用户点「保存」后写 `SKILL.md`；默认写 `.agents/skills`（pi 与 DSH 都能发现），写前展示目标路径与内容。
   - 默认关闭；开启后仅对「工具调用达标且任务成功收尾」的会话做复盘；每次最多提 1 条；随时可忽略，不打断会话。
3. **宿主插件（Host Plugin）走不通**：现有能力面只有读会话 / 受控网络 / 本地服务 / 私有 storage，无文件写入与技能管理权限，页面还在 sandbox webview 里。硬做就得扩权限面，等于先改宿主。
4. **pi 扩展**（如 `pi-hermes-memory` 的做法）能跑，但只覆盖 pi、绕开 PiDeck 的设置/提案 UI/技能目录/项目信任/安全闸门，也看不到 DSH/ACP。适合做**可选的前台工具**（`skill_manage` / 会话内询问）或早期验证，不适合作为产品主干。
5. 无论哪种实现，**第一阶段都只「提议」不「自动写」**：技能是会被未来会话当指令加载的持久资产，写错的代价比漏提一条高得多；用户信任靠少而准的提案积累。

## 2. 外部项目怎么做的

| 项目 | 触发 | 谁判断 / 生成 | 写入与审批 | 保护 / 治理 |
|---|---|---|---|---|
| **Hermes Agent** | 主循环累计工具迭代，`skills.creation_nudge_interval` 默认 10；只在有最终回复、未中断、`skill_manage` 可用时，回合结束后复盘；计数器清零，review 内不再触发 review | 后台 review fork（继承父上下文/缓存，工具白名单只有 memory/skills）；prompt 要求 class-level、优先更新已加载/已有 umbrella，其次加 `references/`，最后才新建 | `skill_manage`（create/patch/edit/delete/write_file/remove_file）；`patch` 优先；只有 background review 的 create 记 `created_by=agent`，前台用户要求创建不算自动资产 | `skills.write_approval` 可把所有写操作 staged 到 `~/.hermes/pending/skills/`，用 `/skills pending|diff|approve|reject` 审；`curator lock/pin`；Curator 按空闲 7 天、30 天 stale、90 天归档（移动不删除），LLM 合并默认关闭；`/learn` 支持显式从资料生成技能 |
| **Qwen Code AutoSkill** | 会话结束时 `toolCallCount ≥ 20`；若本轮有任何写操作落在 `.qwen/skills/`（用户自己动过技能）则跳过 | fork 独立 review agent（最多 8 轮、2 分钟），权限沙箱：只读/写/改项目 `.qwen/skills/`，`write_file` 只能新建不存在的文件，`edit` 只允许带 `source: auto-skill` 的 frontmatter；禁止删除；realpath 防 symlink 穿越 | 无专用写入工具，直接走通用文件工具；新建 skill 必须带 `source: auto-skill`；主会话手动改 skill 会跳过本轮自动 review | 项目级写入；prompt 直接移植自 Hermes `_SKILL_REVIEW_PROMPT`；自动发现靠现有 skill 扫描 |
| **pi-hermes-memory**（Pi 扩展） | 文档写：单回合 8+ 次工具调用且用到 2+ 种不同工具后，自动对 agent 说「This was a complex task — should we save a reusable procedure?」；后台 review 默认关，开启后每 10 轮或 15 次工具调用触发一次 | 主模型在正常工作中直接调 `skill_manage`，或后台 review 提取；`skill_manage` 支持结构化字段（when_to_use / procedure_steps / pitfalls / verification_steps），新建必须显式选 global/project | 工具自己写 Pi 原生技能位置（`~/.pi/agent/pi-hermes-memory/skills/<slug>/SKILL.md` 或项目目录）；项目技能经 `resources_discover` 暴露；每次写入过内容扫描（注入/密钥） | 重名 / 高相似度阻拦，要求先增强已有 skill；`/memory-skills` 管理；直接补全侧车（失败回退 `pi -p` 子进程）；记忆/技能默认用 policy-only 不常驻注入 |
| **Autoharness**（Claude Code 插件） | `PreToolUse` 累计工具调用，每 50 次或会话结束时触发；子进程后台跑 | 第二个 Claude 会话（reflector，只有 Read/Grep/Glob + `stage_skill`，无 Write/Edit/Bash）只产出 proposal intents 队列 | 模型只能提议；Python `promoter` 是唯一确定性写者：校验 name/description/body/evidence、路径、`created_by: agent` 边车；先写支持文件最后原子写 `SKILL.md` | 正文 ≤25 行、description ≤60 字符；证据存 `references/evidence-<hash>.md`；只注入自动创建技能的索引；记录 use/view，试用期后按使用率归档（移动不删）；每 250 轮 curator 合并窄技能并备份 |
| **Alma**（yetone/alma） | 每轮回复后 after-turn 流水线；按线程**累计工具调用数** ≥ `skillExtraction.minToolCalls`（默认 5），且较上次分析 `total-last ≥ max(min,last)`（涨够且至少翻倍）；隐身会话跳过；无工具模型则标「未检查」 | **工具模型**（辅助小模型，与对话模型分开）做两次无工具补全：先分析 `{worthy, skillName, skillDescription, existingSkillToUpdate}`（提示词要求 VERY selective），再生成完整 SKILL.md；喂最近 8 条全文 + 更早的 300 字摘要 + 工具名，总截 18000 字符 | 默认 `autoSave` 关：建议挂在助手消息 `metadata.extractedSkill`，卡片 `Create Skill`/`Preview`/`Dismiss`，`POST /api/skill-suggestions/:id` 才写 `~/.config/alma/skills/<name>/SKILL.md`；写前 `sanitizeSkillMd` 修 frontmatter；写完刷新加载不到就回滚；更新目标按名字匹配**任意来源**（无 provenance 保护） | `skillquiet.go`：该会话 dismiss 过就不再提，全局连续 dismiss 冷却 1/3/7/14/30 天，成功创建清零；无工具模型显示提示卡；只有个人目录，无项目级自动沉淀 |
| **Claude Code 生态小实验** | `retrospect` / `claude-wrap-up` 在 Stop 或手动触发；`continuous-learning` Stop hook 且消息 ≥10；`claude-adam` 持续采集纠错/循环/死路/编辑反复等信号，`/reflect` 时分析；`sixthsense` 每个 SessionEnd 自动抽取 | `retrospect`：硬规则「没有本次会话明确 yes 不保存技能，沉默≠同意」；`claude-wrap-up`：CAPTURE→CLASSIFY(HIGH/MED/LOW)→ROUTE→**PROPOSE（带证据、请求确认）**→COMMIT；`claude-adam`：LLM 分析师产出提案，只有 confidence≥4、低爆炸半径、跨会话证据、冷却和矛盾否决全过才自动应用，其余排队；`sixthsense`：反其道而行，ambient 静默，正则抽取+信号加权衰减，分数够就回写技能，明确反对「should I remember this?」的打扰 | `continuous-learning` 默认 `auto_approve: false`；`skillmem`：所有 agent/recap 写入默认 unapproved，召回时套「这是数据不是指令」的框，只有用户在终端/聊天里明确同意那段文本才成为规则，批准绑定展示内容的 hash | `claude-adam` 有 7 天 A/B 效果测量与回滚；`skillmem` 有 strength 衰减与 90 天归档；`claude-wrap-up` 有 drift 检测 |

### 值得直接抄的做法

- **交付与复盘解耦**（Hermes / Qwen / Autoharness）：先让用户拿到结果，后台再评估；复盘失败绝不影响会话。
- **模型只提议、代码落盘**（Autoharness 的 `stage_skill` + promoter；`skillmem` 的 approval bound to shown bytes）：权限沙箱、校验、原子写、证据留存都放在宿主里；即使 prompt 被会话内容带偏，落盘前还有确定性闸门。
- **分类级技能，不是一次任务一个技能**（Hermes/Qwen 的 umbrella 思路）：优先更新已有自动技能，其次把细节写进 `references/`，最后才新建；名字要描述一类任务，正文写「教训不是日志」，不写 PR 号/日期/事故叙事。
- **provenance 区分资产归属**（Hermes `created_by=agent`、Qwen `source: auto-skill`、Autoharness `created_by: agent` 边车）：自动机制只能更新自己创建的技能；用户手写的技能永远不被自动改，只能由用户批准。
- **触发看任务复杂度而不是聊天句数**：工具调用次数、不同工具种类、错误恢复、用户纠正，比对话轮数更能代表「有可复用流程」。
- **用户动过技能就跳过本轮自动 review**（Qwen）：避免和用户正在进行的编辑打架。
- **不删只归档 + 用量治理**（Hermes/Autoharness）：长期技能库会膨胀，归档可恢复比删除安全；LLM 合并默认关，按需开启。
- **静默自动化的反例也有价值**（sixthsense）：它把打扰降到零，但技能库会无声膨胀，且用户无法在写入前判断内容是否含隐私/临时信息；PiDeck 第一版不采用。

### 要避开的坑

- **不要问「要不要沉淀 skills？」这种空泛 yes/no**：用户不知道要保存什么。必须同时给出名称、作用、触发条件、证据、目标路径（更新则给 diff）。
- **不要在每轮/每次工具调用后打断**：提案必须低频、非模态、可忽略；被拒绝后不要反复问同一件事。
- **不要把每轮对话都叫去调模型**：默认关闭 + 阈值 + 单飞 + 每会话水位；一次复盘最多 1 条候选。
- **不要让 review 模型带工具去改文件**：Hermes 用工具白名单、Qwen 用权限沙箱都是因为风险真实存在；PiDeck 更简单的做法是 review 侧车不挂工具，只输出 JSON。
- **不要把「陈述性记忆」误装成 Skill**：偏好/事实/项目约定归已有的 `agent-memory`；Skill 只收程序性知识（步骤、命令、坑、验证）。

## 3. PiDeck 现状：已有的积木与缺口

### 已有

- **技能目录与发现**：`SkillManager`（全局 `~/.pi/agent/skills`、`~/.agents/skills`、随包 `~/.pi/agent/pideck-skills`）与 `ProjectResourceManager`（项目 `.pi/skills`、`.agents/skills`）；DSH 走 `skillCatalog.dshSkillRoots`（项目 `.dsh/skills`、`.agents/skills`，用户 `~/.dsh/skills`、`~/.agents/skills`）。两套都读 `SKILL.md` frontmatter。
- **技能创建与编辑 UI**：设置里的 `SkillsTab` / `ConfigSkillsTab`，项目级 `createSkill`（创建骨架）、重命名、删除、导入、禁用、商店安装等；但都是用户主动操作，没有「从会话提炼」。
- **跨后端复盘基建**：`agent-memory` 的自动学习（默认关闭）：`CompositeAgentGateway.onAgentSettled` 统一回合结算 → 记忆索引（SQLite，`messages.role/content/tool_calls` 已含工具名）→ 独立 sidecar 一次性补全（`createCompletionHelperService("agent-memory")`）→ 纯函数解析/水位/单飞/安全扫描 → 失败不影响会话。这套骨架可直接复用于技能提案，但技能是另一条产品线，不应把技能塞进记忆条目。
- **用户确认 UI 先例**：`linked-sessions` 的 offer 卡片、`ask_question` 工具、通知/toast；提案收件箱可以借鉴「持久化提案 + 卡片按钮」的形态。
- **宿主边界**：pi↔PiDeck 只走既有通道；记忆学习没开新通道（只读已经落盘的会话文件 + 第 4 条例外的一次性补全侧车）。技能沉淀沿用这个边界。

### 缺口 / 需要新建

- 没有「技能提案」实体与收件箱（状态、证据、目标路径、内容 hash、拒绝墓碑）。
- 没有统一的跨后端技能写入管线：现有 `createSkill` 只写骨架且按项目/全局分开；需要校验、扫描、查重、原子写、缓存失效、provenance。
- 没有统一的「技能写入安全扫描」：`resources/agent-memory/scan.mjs` 只有记忆用；写技能前也需要过零宽/双向控制符、指令覆盖句式、疑似凭据扫描。
- 没有「本会话是否动过技能」的检测：宿主可对技能根做快照（mtime/size/hash）或看索引里写文件类工具调用，建议前者更可靠。
- ACP 是外部 CLI，技能发现/加载由 CLI 决定；宿主能写入项目 `.agents/skills`，但不能保证任一 ACP CLI 会加载。第一阶段 ACP 可只做「分析与提案」，落盘目标标为「创建到项目目录，是否生效取决于该 CLI」或先不支持写入 ACP 会话的提案。

### 跨后端技能落点

| 根 | pi | DSH | PiDeck 设置页可见 | 建议 |
|---|---|---|---|---|
| `~/.agents/skills/<name>/SKILL.md` | ✅ 自动发现 | ✅ 自动发现 | ✅（全局） | **全局提案默认落点** |
| `<项目根>/.agents/skills/<name>/SKILL.md` | ✅（需项目信任） | ✅ | ✅（项目） | **项目提案默认落点** |
| `~/.pi/agent/skills`、`<项目根>/.pi/skills` | ✅ | ❌ | ✅ | 仅当用户明确选 pi-only 时 |
| `~/.dsh/skills`、`<项目根>/.dsh/skills` | ❌ | ✅ | DSH 走自己的发现 | 不主动写 |
| `~/.pi/agent/pideck-skills` | ✅（`--skill` 注入） | — | 内置技能 | **绝不写**（随包/热更新管理，别混用户技能） |

注意 `.agents/skills` 是跨工具约定目录，写入后不仅 PiDeck 的 pi/DSH 会话能看见，其他读 `.agents/skills` 的 CLI 也可能看见；提案里应明确展示路径。

## 4. 插件还是原生？

| 方案 | 能写技能文件 | 覆盖后端 | 设置/UI/模型/安全闸门 | 结论 |
|---|---|---|---|---|
| **PiDeck 宿主插件**（`pideck-plugin.json` + webview） | ❌ 现有权限 `sessions.read` / `network.*` / `service.local` / `storage` 都不含文件系统或技能管理；页面 sandbox 无 Node | 仅能看会话（读） | 无：不能调宿主补全侧车、写设置、用 SkillManager | **不适合**。要做先扩宿主插件权限面，等于原生先做一半还多一个攻击面 |
| **pi 扩展**（`resources/extensions/*.ts` 或用户安装的 pi 包） | ✅ 扩展进程有文件工具，可注册 `skill_manage` / hook `turn_end`；`pi-hermes-memory` 已验证 | 仅 pi（DSH 内置 host 不加载 pi 扩展；ACP 更不行） | 要自己解决模型调用（`completeSimple` 或 `pi -p`）、凭据/代理、通知；拿不到 PiDeck 设置、技能收件箱、项目信任判断；用户可移除扩展 | **只能做辅助/试验**：前台 `skill_manage` 工具、对话内询问；不能作为「PiDeck 功能」的主实现 |
| **PiDeck 原生（宿主侧）** | ✅ 主进程 fs + 现有技能目录/catalog；可做统一校验与原子写 | ✅ pi / DSH / ACP 都能从索引复盘；落盘后 pi/DSH 可见 | ✅ 复用 sidecar 补全、settings、IPC、收件箱 UI、扫描、SkillManager 缓存失效 | **推荐主干** |

**推荐形态：原生核心 + 可选薄 pi 扩展**。

- 核心（第一版）：宿主在回合结算后读取已索引会话做复盘，生成提案；不涉及 pi 运行时，不需要新通道，三种后端一视同仁。
- 可选（后续）：如果希望「任务刚做完时 agent 能主动问一句」，再加一个 pi 扩展注册 `skill_manage` 工具或在 `turn_end` 注入 nudge；它只服务 pi，且仍需把写入落到同一套宿主校验/提案存储里（不能扩展私自写文件绕过安全闸门）。这一步不是第一版必需。

## 5. 推荐设计：回答五个问题

### 5.1 怎么发现？

**信号源**：

1. 宿主 `onAgentSettled`（`CompositeAgentGateway`）→ 拿 `deckSessionId` / `backend` / `projectId`；
2. 会话索引（复用 `resources/agent-memory` 的 `indexSources`/`snapshot`）：已存 `messages.role`、`content`、`tool_calls`（工具名数组）、`ts`；
3. 会话级水位 `<userData>/skill-sediment-state.json`：记录每个会话上次复盘到的位置（消息 rowid 或工具调用累计数 / 已处理消息数）；
4. 技能根快照：会话开始或上次复盘时记录全局/项目技能根的 `(path, mtime, size)`，结算时比对；变了说明用户或 agent 本轮动过技能 → 跳过自动复盘（Qwen 的做法）。

**达到阈值才值得调用模型**（初值建议，可调）：

- 自上次复盘以来：工具调用 ≥ 15 次，且用过 ≥ 2 种不同工具；同时至少新增 1 个用户回合；
- 任务正常收尾（最后一条 assistant 有最终回复，不是中断/失败/纯流式中间态）；
- 会话不是纯问答/纯聊天（工具调用不达标自然跳过）；
- 项目级落盘要求项目已信任（否则提案只允许全局，或提示需先信任项目）；
- 远端 SSH 会话第一版跳过（技能资源写入可后续接 `resources.*`）。

**人工入口**：会话头部/菜单加「从本会话沉淀为 Skill」，无视阈值立即走同一复盘管线（等价 Hermes `/learn`、但输入是当前会话）；设置里的技能页也应有「最近提案」。

**模型输入**：

- 最近一段会话转录（尾部截断，例如最近 40 条 / 6000 字符；只取 user + assistant 文本和工具名，工具结果已不在索引里）；
- 现有技能目录的 `name + description` 清单（全局 + 当前项目；用于提示已有技能、避免重复）；
- 若模型选中某个已有自动技能作为更新目标，再提供该技能正文（或候选 top 1–2 的正文）让它做增量修改；
- 一个严格 JSON schema 与判断规则（见 5.3）。

### 5.2 要不要沉淀？

分两层，都是「默认保守」：

1. **要不要发起复盘**：由上面的阈值/排除条件决定，不达标不调模型。
2. **要不要出提案**：模型按 rubric 判断，宁缺毋滥；输出 `skip` 完全正常，并且不打扰用户。

**Rubric（写进 system prompt）**：

- 必须是**可复用的程序性知识**：一次成功的多步做法、命令序列、排错路径、工具/项目特性规避法、用户纠正后的正确流程；
- 优先**更新已有自动创建技能 / umbrella**，其次把细节写成 `references/` 文件，最后才新建 class-level 技能；
- 必须是**非平凡**的：试错、报错后找到的路径、用户明确纠正、用户说「以后都这样做/记住这个流程」；
- 必须**能独立成立**：不写 PR/issue 号、日期、聊天原文、一次性任务叙事；写规则 + 为什么；
- **不要**收：环境临时故障、对工具/能力的否定断言（要收就收修复方法）、密钥/凭据/隐私、AGENTS.md 已写明的规则、工具 schema 已有内容、一次性的简单任务；
- **记忆 vs 技能分流**：一句偏好/事实/项目约定 → 不产出技能（已有的记忆自动学习负责）；只有「怎么做一件事」才产出技能；
- 没有值得的就 `skip`。

**批准策略**：

- 第一版**不自动写**，所有提案等用户批准；用户不点就过期（例如 14 天）。
- 批准动作绑定**当前展示的内容**：宿主记录提案内容 hash，保存前比对；用户编辑后按编辑后的文本重新校验/记录，模型不再插手。
- 拒绝记录指纹（`name + description + body` 的规范化 hash）与时间，30 天内不重复提同一指纹；用户删除的自动技能也记提案墓碑避免复活。
- 之后若数据证明误报率很低，最多考虑「低风险新建技能可自动保存」的可选项，但默认仍保持人工批准；更新已有技能、改技能正文必须人工确认。

### 5.3 提什么？

提案卡片/收件箱条目至少包含：

- `action`: `create` | `update`
- `name`（小写连字符 slug）、`description`（触发导向，说明什么时候用；建议 ≤ 200 字符，展示时截断）
- `scope`: `project` | `global`，以及**目标路径**（如 `<项目根>/.agents/skills/<name>/SKILL.md` 或 `~/.agents/skills/<name>/SKILL.md`）
- 正文预览：`When to Use` / `Procedure` / `Pitfalls` / `Verification` 四段（结构化渲染）
- 更新时：已有技能名 + 旧内容 hash + unified diff
- **证据**：来源会话标题、消息范围/轮次、1–2 句引用 + 一句「为什么值得复用」
- 提示：写入后「新会话生效」；项目技能需项目信任；`.agents/skills` 可能被其他工具读到

模型返回 JSON 建议（宿主解析，禁止模型直接写文件）：

```json
{
  "decision": "create | update | skip",
  "reason": "一句话说明为什么值得/不值得",
  "scope": "project | global",
  "name": "debug-vite-subpath-404",
  "description": "排查 Vite 部署在子路径下静态资源/HMR 404 时使用：核对 base、资源前缀与代理重写。",
  "action": "create",
  "targetSkill": "existing-auto-skill-name",
  "whenToUse": "……",
  "procedure": ["……", "……"],
  "pitfalls": ["……"],
  "verification": ["……"],
  "evidence": [{ "quote": "……", "turns": [12, 18] }],
  "confidence": "high"
}
```

宿主渲染成标准 `SKILL.md`（沿用现有 frontmatter：`name` + `description`，正文四段；**不把 provenance 写进 frontmatter**，避免污染标准格式/被其他工具误读，provenance 存宿主注册表）。

### 5.4 怎么生成与落盘？

**生成：一次性补全侧车，不 fork agent、不给工具**

- 新建 `createCompletionHelperService("skill-sediment")` 独立实例（与增强/预测/记忆学习各自独立，避免互相打断）；模型优先级沿用：用户指定的增强模型 → 该会话记录模型 → 跳过；失败只记日志。
- 为什么不用 Hermes/Qwen 的「fork review agent」：PiDeck 只需要产出 JSON 提案，宿主已经有会话索引和技能目录，不需要 reviewer 自己读文件/跑命令；无工具还消除了沙箱逃逸面，并且天然跨三后端。若以后需要 reviewer 读项目源码/已有技能正文，用宿主在组装 prompt 时把候选技能正文喂进去即可，不需要给它工具。
- 全局单飞（同时只跑一趟）；解析失败/超时/无模型：不推进水位，留待后续回合重试（与记忆学习一致），只记 `skill-sediment` 日志。

**宿主确定性写入（用户批准后）**：

1. 重新解析并校验提案：`name` 符合 slug（`^[a-z0-9]+(?:-[a-z0-9]+)*$`，≤64），`description` 非空且有长度上限，正文四段非空/总长度上限（例如 ≤ 8 KB 或 200 行）+ 可选 `references/` 单文件上限；
2. 内容扫描：零宽/双向控制符、`ignore previous instructions` 类句式、疑似凭据（复用记忆写入的扫描规则，抽成主进程可复用模块）；
3. 查重：对全局 + 项目当前技能目录（及 DSH 目录）比 slug 与描述相似度；重名/近似重名拒绝或要求改名；更新目标必须存在且是宿主注册表里的自动技能（用户手写技能永不自动改，用户编辑过的自动技能 hash 不符则冻结）；
4. 路径约束：目标根白名单（项目根 `.agents/skills` 或 `~/.agents/skills`），拒绝 `..`、符号链接/junction 逃逸（参照 `SkillManager`/`ProjectResourceManager` 的 realpath/lstat 做法）；
5. 原子写：同目录临时文件/临时目录 → 校验 → rename；更新写前对旧文件做 hash CAS（不符则报「技能已被修改，需重新审阅」），旧版本留在提案记录里可恢复；
6. 写后：`SkillManager.invalidateListCache()`（当前是私有方法，需暴露/提供写入口）、通知渲染层刷新技能列表；`skill-sediment-registry.json` 记录 `{path, scope, projectId, name, createdBy, sourceSessionId, contentHash, createdAt, updatedAt}`；
7. 证据与提案持久化：`<userData>/skill-proposals.json`（原子写；状态 pending/approved/rejected/expired/superseded；上限与 TTL 清理）；证据引用只存在提案/注册表，不塞进 `SKILL.md`（或用户可选生成 `references/evidence-*.md`，默认不生成）。

**提案收件箱（UI）**：

- 入口：设置 → 技能（或专门「技能提案」区）+ 侧栏/设置角标；新提案来一条轻量 toast/通知，**不弹模态、不打断当前会话**；
- 卡片：标题（`新建`/`更新` + name）、description、scope/目标路径、四段正文预览、证据折叠、按钮 `保存` / `编辑后保存` / `忽略`；
- 编辑：textarea 预览可直接改，保存前重新校验/扫描；更新条目显示 diff；
- 过期/已删除会话：提案仍可在收件箱处理（记录 projectId 与 sourceSessionId）；
- 会话时间线卡片可后置（复用 linked-sessions 提案卡片样式），第一版收件箱足够。

### 5.5 什么情况下？（触发、跳过、节流）

| 条件 | 动作 |
|---|---|
| 设置 `skillsAutoProposeEnabled` 关闭（默认） | 不注册/不运行，完全无感 |
| 回合结算，新增工具调用 ≥ 15 且工具种类 ≥ 2，任务正常收尾 | 进入复盘（每会话每水位一次） |
| 工具调用不够 / 纯聊天 / 中断 / 失败 / 空会话 | 跳过，推进水位或不等，不调模型 |
| 本轮有技能文件变动（用户或主 agent 改/建/删技能） | 跳过本轮复盘 |
| 已有一个 pending 提案来自同一会话 | 跳过，等用户处理 |
| 模型输出 `skip` / 不是 JSON / 校验不过 | 不产生提案；解析失败不推进水位以便重试，`skip` 推进水位 |
| 同一指纹曾被用户拒绝（30 天内） | 静默丢弃，不再问 |
| 用户连续忽略提案 | 全局退避冷却（参照 Alma：1/3/7/14/30 天逐次拉长，成功保存一次清零）；同一会话被忽略过则不再在该会话提 |
| 提案待处理 | 不重复生成；TTL 14 天，过期自动清理 |
| 项目未信任 | 允许生成全局提案；项目提案提示需先信任项目（或不出项目提案） |
| 远端 SSH 会话 | 第一版跳过（后续走远端 `resources.*`） |
| 用户点「从本会话沉淀」 | 无视阈值跑一次同管线 |
| 模型调用失败/超时 | 只写日志，不推进水位，不影响会话与后续回合 |

**成本**：一次复盘 = 一次一次性补全（与记忆学习同量级）；默认关闭 + 阈值 + 单飞确保不会每轮烧钱。模型选择、代理和凭据沿用现有 sidecar 机制。

### 5.6 长期治理（后续阶段）

- **使用追踪**：技能被调用（composer `/skill:name`、pi 的 skill 工具调用无法直接看见则用会话索引文本/命令表，或先只记录手动使用）→ 标记 used。
- **stale / archive**：参考 Hermes（30 天 stale、90 天 archive）与 Autoharness（试用期/容量裁剪）：只对宿主注册表里的自动技能生效，**只移动不删除**，用户手写/编辑过的技能永不自动归档；LLM 合并默认关、按需开启；归档前备份。
- **记忆升级**：已有记忆条目中被反复验证/引用的程序性内容，可作为后续「从记忆升级为技能」的提案来源（Sixthsense / Self-Improving Agent 的 promotion 思路），但第一版不做。

## 6. 落地切片（建议实施顺序）

**Phase 1 — 原生 MVP，提案制**（Alma 已实装同构方案，可对照它的实现细节）
- 新域 `src/main/skills/skillSediment*.ts`：纯函数（阈值/水位/提示词组装/JSON 解析/验证/查重/路径）+ 编排（`onAgentSettled` → 索引 snapshot → sidecar 补全 → 提案存储）。
- 提案存储 `skill-proposals.json` + registry；IPC：列表/批准/拒绝/编辑保存（三处同步：`shared/ipc.ts`、`src/main/ipc/skillsIpc.ts` 或新 `skillSedimentIpc.ts`、preload）。
- 设置：`skillsAutoProposeEnabled`（默认 false）+ 可选阈值；i18n zh-CN 后跑 `genZhTwCopy.mjs`。
- UI：设置 → 技能里的「提案」收件箱 + toast/角标；不做时间线卡片。
- 写入：只支持 create（`scope` project/global，落 `.agents/skills`），只写用户明确保存的字节；扫描/查重/路径/原子写；provenance registry。
- 覆盖后端：pi / DSH / ACP 都能被复盘并生成提案；ACP 落盘提示 CLI 兼容性未知。
- 测试（纯函数为主、假补全、不联网）：阈值/水位/跳过条件/解析/扫描/查重/拒绝墓碑/批准 hash/路径逃逸/写守卫/设置默认关/IPC 接线/类型检查。

**Phase 2 — 更新与体验**
- 更新已有自动技能（diff + CAS + 注册表保护）；手动「从本会话沉淀」；会话时间线提案卡片（复用 linked-sessions 样式）；提案证据查看；`references/` 支持。

**Phase 3 — 前台与治理**
- 可选 pi 扩展：`skill_manage` 工具 + 会话内 nudge（仅 pi，写入仍走宿主同一套校验/提案）；使用统计与只归档的 curator；远端 SSH 技能写入；记忆→技能升级提案。

## 7. 主要来源

- Hermes Agent Skills 文档（`skill_manage`、write_approval、`/learn`、项目/外置技能、扫描与更新生命周期）：<https://nousresearch.github.io/hermes-agent/docs/user-guide/features/skills>
- Hermes 自进化循环源码解读（触发阈值、后台 review fork、工具白名单、provenance、Curator 归档/合并）：<https://rainpot.github.io/blog/hermes-agent-skill-auto-sedimentation>
- Hermes Curator 文档（7 天/空闲 2h、30/90 天、pin、consolidate 默认关）：<https://ryderfreeman4logos.github.io/hermes-agent-docs-i18n/en/website/docs/user-guide/features/curator.html>
- Qwen Code AutoSkill 设计文档（20 次工具调用阈值、沙箱权限、`source: auto-skill` 保护、项目级写入、跳过条件）：<https://github.com/QwenLM/qwen-code/blob/main/docs/design/skill-nudge/skill-nudge.md>
- Qwen Code AutoSkill 源码逆向解读：<https://cncsmonster.github.io/en/posts/qwen-code-autoskill-deep-dive-en>
- pi-hermes-memory（Pi 扩展，`skill_manage`、结构化字段、复杂任务后询问、10 轮/15 次工具调用、`resources_discover`）：<https://pi.dev/packages/@schovest/pi-hermes-memory>
- Autoharness 逐段源码解读（每 50 次工具调用、reflector 只提议、`stage_skill` → promoter、`created_by: agent`、25 行/60 字符、证据文件、试用/归档/curator）：<https://sotaaz.com/post/autoharness-walkthrough-en>
- claude-adam（摩擦信号采集、`/reflect` 分析师、自动应用严格闸门、A/B 与回滚）：<https://github.com/lukaszraczylo/claude-adam>
- Claude Wrap-Up（5 阶段 wrap-up：CAPTURE → CLASSIFY → ROUTE → PROPOSE → 用户确认后 COMMIT）：<https://github.com/stephanbuettig/claude-wrap-up>
- Claude Code retrospect（Stop hook，明确 yes 才保存，沉默≠同意）：<https://gist.github.com/sumeet-bansal/354cf6045af30a1f4e3112780382e5c1>
- continuous-learning（Stop hook、消息 ≥10、`auto_approve: false`）：<https://raw.githubusercontent.com/worldflowai/everything-claude-code/main/skills/continuous-learning/SKILL.md>
- sixthsense（ambient 自动抽取、信号加权与衰减、分数回写技能、明确不询问用户）：<https://github.com/shihwesley/sixthsense>
- skillmem（所有 agent 写入 unapproved、数据框召回、批准绑定展示字节、90 天归档）：<https://neoneye.github.io/agent-memory-atlas/systems/skillmem>
- Alma（yetone/alma，v0.4.3060 / `112d336`）源码：`electron/skill-extraction.ts`（提示词、分析/生成/保存/摘要）、`server-go/internal/afterturn/skill.go`（触发闸门与累计计数）、`skillquiet.go`（dismiss 冷却）、`skillextract.go`、`skillsuggest.go`（建议/接受/忽略路由）、`electron/skills/skillsManager.ts`、`frontmatter-repair.ts`、`android-native/.../SkillExtractionCard.kt`：<https://github.com/yetone/alma>
- Alma 文档（Skills、工具模型、设置）：<https://alma.now/docs/zh/features/skills.html>、<https://alma.now/docs/zh/settings/general.html>
- PiDeck 自有设计：`docs/agent-memory.md`（宿主侧学习循环、观测/水位/安全扫描）、`docs/host-plugins.md`（宿主插件能力面）、`docs/host-boundaries.md`（例外四一次性补全侧车）、`src/main/skills/SkillManager.ts`、`src/main/skills/skillCatalog.ts`、`src/main/projects/ProjectResourceManager.ts`、`src/main/agentMemory/autoLearn.ts`、`src/main/agentMemory/agentMemoryLearner.ts`
