# ACP 权限档位对齐计划（PiDeck ↔ 各家 agent）

Status: Historical · 最后更新 2026-12-11（本次审查补登）

状态：**W1 + W2 + W2b + W3 已实施**；仅 W4（补齐未登录/未安装那 4 家的档位账本）待做。

起因：用户开了 agy 的「Accept edits」，执行 `rg` 这类命令时仍每条弹 Allow/Deny；顺带要求「能不能把各家 agent 自己的安全档位都映射进来，而不是每个都装一遍去凑」。
本文只做**对照 + 分步计划**，不动代码。实施前请先确认 W1/W2 的边界（见 §7）。

## 1. 结论先行

- **档位不是行业统一枚举**。ACP 只在 `session/new` 的 `modes` / `configOptions[mode]` 里给一个自由枚举，值名、档数、下发方式全由 agent 决定，因此「抄一张表」不成立。
- 可行结构是三层：**归一档位轴（PiDeck 定义，唯一 UI）+ 每工具声明表（纯数据，描述每档怎么下发）+ 语义识别兜底（声明表没覆盖时按值名/描述关键词认）**。
- 现有实现只有一层半：一个硬编码的 bypass 值表 + 一次「无 bypass 档」提示，**在已核对的 5 家里有 3 家是废的**（agy / codex / Qoder，见 §3 G1/G2）；另外只认 configOptions 的做法对 **Gemini 直接失效**（它只走 `session/set_mode`）。
- 客户端在 `session/request_permission` 直接应答是**协议允许的**（ACP v1 Tool Calls：「Clients MAY automatically allow or reject permission requests according to the user settings」），这是 agy 这类「枚举里没有全放行档」的唯一干净兜底。

## 2. 采集账本（证据分级：实测 / 文档 / 待实测）

| Agent | 原生值 | 语义 | 下发手段 | 证据 |
|---|---|---|---|---|
| **agy 1.5.23** | `default` / `accept-edits` / `plan` | default=编辑与命令都问；accept-edits=**只**自动放行工作区编辑，命令仍问；plan=只读规划 | `session/set_config_option{configId:"mode"}`（实测接受） | 本机 `initialize+session/new` 实测 + `~/.gemini/antigravity-cli/log/acp-server-*.log` 有 `mode set to accept-edits` |
| **codex-acp 2.13.0** | `read-only` / `workspace-write` / `agent` / `agent-full-access` | read-only=只读；workspace-write=工作区可写、外部路径与网络要问；agent=「Auto review」只对疑似危险动作问；agent-full-access=全放行 | `session/set_config_option`（回整表） | 本机实测（默认档 `agent`） |
| **CodeBuddy 2.178.1** | `default` / `bypassPermissions` / `acceptEdits` / `auto` / `plan` / `delegate`；IDE 协议专用 `work` / `fullAccess` / `ignore` | fullAccess=连 HIGH/CRITICAL 危险命令都跳过（仅 IDE 传入）；bypassPermissions=跳提示但危险命令仍拦；auto=只对疑似危险问 | `--permission-mode` 或 `set_config_option` | CodeBuddy 官方《权限模式》文档 + PiDeck 既有实测记录（`tests/acpAgentManager.test.mjs:1344`） |
| **Qoder 1.1.80** | `default` / `accept_edits` / `auto` / `bypass_permissions`（别名 `yolo`、`bypassPermissions`） | auto=授权由 agent 决定；bypass_permissions=YOLO，仅保留少量 path-shape 保护 | **只能** `--permission-mode`：运行期 `set_config_option` 回 `-32603 unknown permission_mode: yolo`（PiDeck 已实测） | Qoder 官方《permissions》文档 + `tests/acpAgentManager.test.mjs:1146` |
| **Claude (claude-agent-acp)** | `default`(Manual) / `acceptEdits` / `plan` / `auto` / `bypassPermissions` | 与 agy 类似但多 auto、bypass；后两者「when available」 | `set_config_option`；初始档还可能来自 Claude 自己 `settings.json → permissions.defaultMode` | 官方 `docs/air-extensions.md`（mode ids = Claude SDK ids） |
| **Cursor ACP** | `agent` / `plan` / `ask` | agent=全工具；plan / ask=只读 | `set_config_option`；权限请求路给 `allow-once` / `allow-always` / `reject-once` | Cursor 官方《ACP》文档 |
| **Gemini CLI** | `default` / `auto_edit` / `yolo` / `plan`（plan 可选） | default=每次问；auto_edit=自动放行编辑工具；yolo=全放行；plan=只读 | **`session/set_mode`**（`setMode(modeId)` → `config.setApprovalMode`），不走 configOptions | 源码 `packages/cli/src/acp/acpUtils.ts:buildAvailableModes` + `acpSession.ts:setMode` |
| **Kimi CLI** | `default` / `plan` / `auto` / `yolo` | default=手动；plan=只读；auto=无人值守但仍尊重显式 deny；yolo=常规操作自动放行，敏感动作仍可能确认 | 运行期 mode（`modes` + `mode` configOption） | 源码 `packages/acp-server/src/modes.ts`（ACP_MODES） |
| **OpenCode** | `mode` **不是权限档**，是「可见的 primary agent」（build/plan） | 权限靠 `permissions` 规则 `allow/deny/ask`；权限请求给 `once` / `always`(allow_always) / `reject` | 客户端自动放行，或改 `opencode.jsonc` 规则 | OpenCode 官方《ACP》《Permissions》文档 |
| **MiMo Code** | `build` / `plan`（`mode` = 会话模式，非权限档） | build=按 `kilo/opencode` 式权限规则执行；plan=禁所有编辑工具 | configOption `mode`（同时给标准 `modes`） | 本机实测（`@mimo-ai/cli` 0.1.18，`initialize`+`session/new`） |
| **Copilot CLI** | `/permissions` 三档：`default` / `assisted`(LLM 自动评估) / `allow-all` | assisted=由模型判定安全的请求自动批 | 待实测 | 文档 + issue #845；本机 `session/new` 回 `Authentication required`（需登录才能读到枚举） |
| **Cline** | 无权限档枚举：`plan` / `act` 两态 + `--auto-approve true\|false`（ACP 模式默认**关**） | auto-approve=全放行，否则逐个问 | 启动参数 | Cline CLI 文档；本机 `session/new` 回 `Authentication required: Call authenticate before starting a session`（需登录才能验证枚举） |
| **Kilo Code** | 无权限档枚举：`kilo.jsonc` 逐工具 `allow` / `ask` / `deny` + YOLO 总开关 | 无匹配时默认 `ask` | 配置文件 | Kilo 官方 docs（auto-approving-actions） |
| **MiniMax Code** | 未见档位枚举；文档只说明 ACP 宿主可收到「权限提示/问题」与「模型、Plan 控制」 | 逐次询问 | 客户端自动放行 | 文档 + 本机实测（`@minimax-ai/code` 0.8.2，`session/new` 回 `Run mcode login`） |

反面例子记一笔：Qoder 官方文档明说 ACP 集成是「Sends requestPermission RPC to IDE — **IDE prompts or auto-decides**」，即客户端有权自动裁决；这和 agy 文档「Your permission rules still apply, actions already allowed don't prompt」一起说明：**审批权在两端共享，客户端不做策略就等于把决定权全推给 agent**。

## 3. 现有实现的缺口（按代码位置）

| 编号 | 位置 | 问题 |
|---|---|---|
| G1 | `src/main/acp/acpToolConfig.ts:124` | `ACP_BYPASS_MODE_PRIORITY` 只认 5 个字面值（fullaccess / bypasspermissions / bypass_permissions / bypass / yolo）。**Codex 的 `agent-full-access` 不在表里 → 勾「bypass 权限」空操作且无提示**；CodeBuddy 的 `fullAccess` 靠小写化碰巧命中 |
| G2 | `src/main/acp/AcpConfigOptions.ts:105` | 找不到 bypass 档就只发一次提示（agy 场景），**不兜底**：用户仍每条审批 |
| G3 | 全仓搜索 `session/set_mode` = 0 命中（已实证影响面） | 只走 `session/set_config_option`。**Gemini CLI 的档位只经标准 `modes` + `session/set_mode` 暴露**，Kimi 同时给两种；只认 configOptions 的 PiDeck 对 Gemini 根本改不动档，也拿不到它 `yolo` 这类档 |
| G4 | `acpToolConfig.ts:isAcpModeOption` | 认 `id/category = mode`；OpenCode 的 `mode` 是 agent 选择而非权限档 → 会把它当权限档显示/记忆 |
| G5 | `AcpConfigOptions.ts:141` `pinnedBypassModeOptionId` | 「启动参数已定档 → 记忆让路」这条规则硬绑 bypass 语义；档位扩容后必须泛化 |
| G6 | `settings.acpToolConfigDefaults` | 只记 `toolId → optionId → 原始值`，没有「档位语义」层；换一家 agent 无法沿用「我习惯 Auto 档」 |

### 实施状态

| 编号 | 状态 | 落地位置 |
|---|---|---|
| G1 | ✅ 已修 | 新增 `src/shared/acpPermissionLevels.ts`（声明表 + 语义识别）；`acpToolConfig.findAcpBypassModeValue` 改为「既有强度顺序 + 声明表兜底」，codex 的 `agent-full-access` 现在能被认出并下发 |
| G2 | ✅ 已修 | `AcpPermissionRequests` 新增 `AcpPermissionAutoApprove`：全放行档（`bypass`）在会话里没有原生档位时，客户端就地应答（优先 `allow_always`，否则 `allow_once`），每会话一条 `notice.acpPermissionsAutoApproved` 审计提示；无 allow 类选项时**回落人工审批**（fail-closed） |
| G3 | ✅ 已修 | `acpToolConfig.resolveAcpModeChannel` 选通道：声明了 mode configOption → `set_config_option`；只有标准 `modes`（Gemini）→ `session/set_mode`；`applyCurrentMode` 统一处理 `current_mode_update` 与响应；`AcpHandshake` 存 `runtime.sessionModes` |
| G4 | ⬜ 未做 | 区分「权限档」与「primary agent 选择」（OpenCode/MiMo 的 `mode` 是后者）；目前靠声明表不打它们的标回避 |
| G5 | ✅ 已修 | `pinnedModeOptionId` 泛化：任何已到位的配置档位都让记忆重放让路（不再硬绑 bypass） |
| G6 | ✅ 已修 | `AcpToolConfig.permissionLevel` + `acpToolConfigDefaults.permissionLevel` 语义键（旧布尔 `bypassPermissions` 读兼容，`acpToolPermissionFields` 在全放行档上继续写它） |

## 4. 归一档位轴（PiDeck 唯一对外 UI）

| 归一档 | 定义（编辑 / 命令 / 范围） | 对应各家 |
|---|---|---|
| `read-only` | 编辑全拦；命令只读放行；不出工作区 | agy `plan`、codex `read-only`、cursor `plan`/`ask`、Claude `plan`、Qoder `default` 偏严 |
| `ask` | 编辑要问；命令要问 | agy `default`、codex `workspace-write`、Claude `default`、Qoder `default`、CodeBuddy `default`/`work` |
| `accept-edits` | 工作区编辑自动放行；**命令照旧问** | agy `accept-edits`、Qoder `accept_edits`、Claude `acceptEdits`、CodeBuddy `acceptEdits`、gemini `auto_edit` |
| `auto` | 编辑自动放行；命令由 agent 判定，只对疑似危险问 | codex `agent`、Qoder `auto`、Claude `auto`、CodeBuddy `auto` |
| `bypass` | 全放行（agent 侧 deny 规则仍可能先拦） | codex `agent-full-access`、CodeBuddy `bypassPermissions`/`fullAccess`、Claude `bypassPermissions`、Qoder `bypass_permissions`、cursor `agent` + allow-always |

注意 `accept-edits ≠ auto`——这正是用户当前困惑的根源，UI 文案必须把「命令照旧问」显式写出来。

## 5. 声明表草案（纯数据，新文件 `src/shared/acpPermissionLevels.ts`）

```ts
export type AcpPermissionLevel = "read-only" | "ask" | "accept-edits" | "auto" | "bypass";

export type AcpPermissionRoute =
  | { kind: "option"; optionId: string; value: string }          // 运行期 set_config_option
  | { kind: "flag"; args: string[] }                              // 只能启动参数定档（Qoder/agy）
  | { kind: "client-auto-approve" }                                // agent 侧无档位 → 客户端应答 allow
  | { kind: "unsupported"; reasonKey: string };                    // 明说不可用，禁止静默

export type AcpPermissionProfile = Partial<Record<AcpPermissionLevel, AcpPermissionRoute>>;
```

按工具挂（`AcpToolPreset.permissionProfile` / 用户自建工具留空走语义识别）。示例：

```ts
// agy
{ "accept-edits": { kind: "option", optionId: "mode", value: "accept-edits" },
  "ask":          { kind: "option", optionId: "mode", value: "default" },
  "read-only":    { kind: "option", optionId: "mode", value: "plan" },
  "bypass":       { kind: "flag", args: ["acp", "--dangerously-skip-permissions"] } }

// codex-acp
{ "read-only": { kind: "option", optionId: "mode", value: "read-only" },
  "ask":       { kind: "option", optionId: "mode", value: "workspace-write" },
  "auto":      { kind: "option", optionId: "mode", value: "agent" },
  "bypass":    { kind: "option", optionId: "mode", value: "agent-full-access" } }

// Qoder（运行期一律拒）
{ "bypass": { kind: "flag", args: ["--acp", "--permission-mode", "bypass_permissions"] } }
```

## 6. 下发手段与降级矩阵

| 场景 | 处理 |
|---|---|
| 声明表有 `option` 且枚举里确有该值 | `set_config_option` 下发，成功后按既有记忆链写回 |
| 声明表只有 `flag` | 不改当前会话（flag 只在 spawn 生效）：提示「下次新建会话生效」，并在工具行显示将要追加的参数 |
| 枚举里没有该档、且档位是 `auto`/`bypass` | `client-auto-approve`：`session/request_permission` 就地应答，优先 `allow_always`、其次 `allow_once`；emit 一条可审计的「已按 X 档自动放行」通知 |
| 枚举里没有该档、档位是 `read-only`/`ask` | 不伪造：显示「该 agent 未提供此档」，回落到它最强的只读/询问档 |
| 声明表未覆盖的工具 | 语义识别：值名 + `name`/`description` 关键词（`full|bypass|yolo|danger|unrestricted` → bypass；`accept-?edit|auto-approve` → accept-edits；`read-?only|plan` → read-only；`ask|confirm|review` → ask）；识别不到标「未声明」 |

安全边界（硬约束）：

1. `client-auto-approve` **只影响「允许」侧**：agent 自己的 deny 规则在执行前就拦掉了，PiDeck 根本收不到请求。
2. 无声明、无识别时不放行（fail-closed，默认仍弹框）。
3. 会话内必须**可见**当前档位（底栏 chip 已有）+ 首次自动放行时的一次性提示，避免「以为在问、其实已全放行」。
4. `reject_*` 路径、取消、超时（`PERMISSION_TIMEOUT_MS`）语义一律不动。

## 7. 分步实施（每步独立可验证，不跨步顺带改）

**W1 — 纯函数/数据层（无 UI、无 spawn、无 IPC 变更）** ✅ 已实施
- 新增 `src/shared/acpPermissionLevels.ts`（五档轴 + 声明表 + `identifyAcpModeLevel` / `findAcpModeValueForLevel` / `hasNativeAcpPermissionLevel` / `resolveAcpPermissionAgent`）
- `acpToolConfig.ts` 的 `findAcpBypassModeValue` / `isAcpBypassModeValue` 保留原签名与强度顺序，内部改为「字面量表 → 声明表/语义识别」（调用点不动）
- 表驱动单测：用 §2 的**真实枚举**做用例（agy / codex / CodeBuddy / Qoder / Claude / Gemini / Kimi），含反例（codex 的 `agent` 不得判成 bypass）
- 验证：`node --test tests/acpPermissionLevels.test.mjs tests/acpToolConfig.test.mjs tests/acpBypassUnavailable.test.mjs`

**W2 — 权限桥接兜底（`src/main/acp/AcpPermissionRequests.ts`）** ✅ 已实施（`session/set_mode` 部分见 W2b）
- `AcpPermissionRequests` 新增可选 `AcpPermissionAutoApprove`（`shouldAutoApprove` 每次请求实时判定 + `onAutoApproved` 审计回调）
- manager 的唯一构造点 `createPermissionRequests`：勾了 bypass 权限且该 agent 枚举无全放行档 → 就地应答；`WeakSet` 保证每会话只提示一次
- 安全约束：无 allow 类选项 → 回落人工审批；agent 有原生 bypass 档时不抢答（避免把 agent 自己会拦的危险命令当成已批准）
- 用例：两选项自动允许、`allow_always` 优先、有原生档位不抢答、只提示一次
- 验证：`node --test tests/acpPermissionLevels.test.mjs tests/acpAgentManager.test.mjs`

**W2b — `session/set_mode` 下发（G3）** ✅ 已实施
- `resolveAcpModeChannel` 决定通道（configOption 优先，**不双发**）；`enqueueSetMode` 与配置写入共用 `configChain` 串行链
- `applyCurrentMode`：`current_mode_update` / `set_mode` 响应共用写点，同时镜像进 mode configOption 的 `currentValue`（UI 唯一数据源）
- 只经标准 `modes` 暴露档位的 agent（Gemini）现在能切 `auto_edit` / `yolo`；Kimi/MiMo 保持 configOptions 路径不变

**W3 — 设置 UI + 记忆（公共契约变更，需二次确认）** ✅ 已实施
- 工具行「bypass 权限」改为「权限档」下拉（跟随 agent / 5 档），每档旁标注下发方式，文案全部来自 `acpPermissionDelivery`（UI 不硬编码 flag）
- `AcpToolConfig.permissionLevel` + `acpToolConfigDefaults.permissionLevel`；旧 `bypassPermissions: true` 读兼容并归一到 `bypass`（重存幂等）
- **收口（父会话）**：`AcpConfigOptions.applyToolPermissionDefault` 从「只兑现 bypass」泛化为「按声明表兑现任意 option 档」；`pinnedModeOptionId` 同步泛化
- **语义收紧**：`isAcpAutoApproveLevel` 只认 `bypass`——`auto` 的语义是 agent 自行判定，客户端全放行会**超过用户所选**，未声明的 `auto` 一律报 `unsupported`

**W3.1 — 兜底判据修正（2026-12-04，用户报的 Qoder 漏兜底 + 误导文案）** ✅ 已实施
- 旧判据「agent 枚举里有没有这一档」是错的：Qoder 枚举里有 `bypass_permissions`，运行期写一律 `-32603`，于是勾全放行后客户端不兜底、用户继续每条点确认还没有提示。
- 新判据「**本会话是否真的停在所选档**」：`applyToolPermissionDefault` 把结果写进 `runtime.permissionLevelReached`（true / false / undefined=未配），审批兜底只读它；手动换档（`applyConfigOption`）也刷新该事实——换成 `auto_edit` 就不再算已放行。
- 文案修正：全放行档的 flag 路线改报「**也可以**写进启动参数；不改参数则由 PiDeck 在审批时直接放行」（`acp.permissionLevelDeliveryFlagFallback`），不再误导成「只能改参数、否则不生效」。
- 回归：新增 Qoder 式用例（枚举有值 + 运行期拒写 → 必须兜底），并把 Gemini 用例改成「先换掉 yolo → 客户端恢复代答 → 再切回 → 停止抢答」。

**W4 — 补齐账本（可选，需先采全）**
- 剩余 agent 的握手采集 → 更新本文件 §2 表格 + 声明表

## 8. 待实测清单与采集方法

- 已采全 13 家（§2）；**本机已实测**：agy 1.5.23、codex-acp 2.13.0、MiMo 0.1.18（另有 MiniMax 0.8.2 / Cline 3.0.76 / Copilot 1.0.120 的 `initialize` 版本号已拿到，但 `session/new` 被登录拦住，枚举读不到）。
- **登录后才能落地**的三家：Cline、MiniMax、Copilot（各回 `Authentication required`）；**本机没有**：Cursor（`agent` 不在 PATH，官网脚本安装）。这四家的档位目前只能靠文档 —— 声明表里必须写 `unsupported` 而不是猜。
- Gemini 的档位只走 `session/set_mode` 这一点已经改变 W1/W2 的形状：**W2 必须补一条 `session/set_mode` 下发路径**，否则映射表对 Gemini 是空的。
- 方法（**不装包优先**）：对已安装/已在 npx 缓存里的 ACP server 做只读握手——`initialize` → `session/new`，读 `modes` / `configOptions`，随后立即 `stdin.end()`。不发 prompt、不产生模型调用。
- 未安装的只查官方文档；文档没写值名的标 `待实测`，**禁止按名字猜**（本次已抓到反面案例：Codex 的 `agent-full-access` 就不符合任何直觉命名）。

## 9. 明确不做

- 不默认给任何 agent 追加危险 flag（`--dangerously-skip-permissions` 等只在用户显式选 `bypass` 且该 agent 无对应档时，作为**提示**给出的备选，不静默加）。
- 不在无声明、无识别时静默放行。
- 不新增 pi↔PiDeck 通道（铁律 1）；这些能力全部在既有 ACP 链路内完成。
- W1/W2 不碰 UI 与设置 schema；W3 才动契约，且先给迁移/回滚说明。
