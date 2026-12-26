---
name: pideck-acp-sync-audit
description: "PiDeck 维护者的 ACP 第三方 CLI 兼容审计流程——某个 ACP 工具（agy / codex-acp / codex app-server / codebuddy / qoder / gemini / kimi / claude-agent / opencode / omp …）发新版、用户报障 ACP 行为异常（命令菜单消失、用量不显示、权限档切不动、待办或子代理不显示、历史会话列不出来）、新增 ACP 预设、或核对/更新 docs/acp-compatibility.md 兼容账本时加载。含只读握手探针、三档分类、回归集与记账要求。Use when auditing ACP third-party CLI updates, regressions, presets, or updating docs/acp-compatibility.md."
---

# PiDeck：ACP 第三方 CLI 兼容审计

> 路径一律相对 **PiDeck 仓库根**。只改 PiDeck；不改对方 CLI；不替对方实现功能。
> 主输出 = 三档结论（无需改动 / 宽容层已覆盖 / 必须适配）+ 必要时 PiDeck 侧改动 + `docs/acp-compatibility.md` 账本更新 + 验证证据。
> 参考文件：`references/evidence-gathering.md`（跨平台探针 / 生成类型 / fake CLI / 回归集命令）。

## 红线

- 不自动 commit/push；不改 `.gitignore`；不跑全量 `npm run build`；不修与本次无关的既有红灯。
- **ACP v1 标准协议面不逐家适配**；只核对账本 §2 列出的「我们消费的事实契约」。
- **禁止按名字猜**：档位取值、字段形状必须有握手 / 源码 / 官方文档证据；读不出的字段按缺省处理（不抛错、不告警），但账本要记「待实测」。
- 不改 ACP 出站协议；未知 `sessionUpdate` kind / `configOption` type 保留透传或忽略。
- 不新增 pi↔PiDeck 通道（铁律 1）；不把单家 CLI 的私有字段写进公共协议类型。
- 静态判不了的行为一律进账本 §4「待真实回归」，不许写成已验证。

## 0. 先读账本（唯一基线与待办来源）

`docs/acp-compatibility.md`：
- §1 当前基线 → 目标工具的已核对版本与取证方式；
- §2 契约面清单 → 每面的代码 / 测试 / 重验触发；
- §3 按工具的事实矩阵 → 逐条看「重验触发」；
- §4 待真实回归 / 未采全；§5 兼容分支移除条件。
本 skill 不复制这些清单（复制必过期）。

## 1. 确定触发与目标

| 触发 | 第一步 |
|---|---|
| 对方发新版 | 查版本：`npm view <package> version` 或 `<cmd> --version`；对照账本 §1 基线 |
| 用户报障 | 按症状定位面（见下表），直接查 §2 对应面 + §3 该工具行 |
| 新增 ACP 预设 | 走全流程：§2.1 握手 → §2.3 权限 → §2.5 发现 → §2.6 预设（若涉新 IPC/配置契约，同步走 `pideck-feature-spec`） |
| 定期核对 / 升 SDK | §2.8 SDK 对照 + 对本地已装 CLI 跑探针 |

症状 → 面速查：

| 症状 | 先看 |
|---|---|
| 命令菜单 `/` 里没有该 CLI 的命令 | §2.2 `available_commands_update` 键名（规范 `availableCommands`）；偶发缺失先看 §2.1 握手期早到通知缓冲 |
| 上下文/用量/费用不显示 | §2.2 `usage_update` 形状、`_meta.usage.model_calls` |
| 权限档选不动 / 选了不生效 / 每条还弹审批 | §2.3 枚举值、下发通道、`permissionLevelReached` |
| 待办 / 子代理不显示 | §2.4 工具名 + 参数形状 |
| 历史会话列表缺失 / 打不开 | §2.5 `session/list` + `loadSession`、数据目录 |
| 会话建不起来 / -32602 | §2.1 `mcpServers` 必填、env 数组、能力声明 |
| 模型 / 思考档 / 模式列表变了 | §2.1 configOptions、§2.3 声明表 |

## 2. 取证（只读，优先零模型调用）

1. **握手探针**（首选，不发 prompt、不花 token）：

   ```bash
   node scripts/acpHandshakeProbe.mjs <command> [args...]
   # 例：node scripts/acpHandshakeProbe.mjs agy acp
   #     node scripts/acpHandshakeProbe.mjs npx -y @agentclientprotocol/codex-acp
   ```

   输出一段 JSON：`initialize`（protocolVersion / agentInfo / agentCapabilities）、`session/new` 结果（modes / configOptions / models）、握手期 `session/update` 的 kind 计数、`available_commands_update`（规范键 `availableCommands` 优先，双键共存标 `availableCommands+commands`）以及顶层 `config_option_update`（`updates.configOptionUpdates`）。`sessionId` 已归一为 `<session>`，可直接跨版本 diff。
   探针的 `clientCapabilities` 与生产 `src/main/acp/AcpHandshake.ts` 对齐（不声明 fs/terminal，声明 `elicitation.form` 与 CodeBuddy `_meta` 两键）——**改了生产握手声明要同步改 `scripts/acpHandshakeProbe.mjs`**。
   失败时 `ok:false` + `stderrTail`（常见：需要先登录、命令不在 PATH、npx 首次下载超时）。

2. **上游源码 / 类型**（探针不够时）：`npm pack <pkg>@<版本>` 到系统临时目录解包对比 `dist`；或查本机安装目录；Codex App Server 用 `codex app-server generate-ts --out <临时目录>` 生成类型，对照 `src/main/codex/` 实际调用的方法与字段（跨平台命令见 `references/evidence-gathering.md`）。

3. **现有测试**：先跑相关回归集确认基线，再用 `tests/helpers/acpAgentHarness.mjs` 的 fake CLI 把新观察到的帧形状固化成测试。

## 3. 三档分类（先分类，再动手）

| 档 | 判定 | 动作 |
|---|---|---|
| **A 必须适配** | 命中账本 §2 消费面且形状/语义变了：现有宽容层读不出或读错（静默降级） | 改该面唯一收口 + 针对性测试 + 账本 §3/§6 |
| **B 宽容层已覆盖（记新形状）** | 对方发的变体已被现有双读/兜底覆盖，或只是多了一种新形状 | 账本 §3 补一条实测（工具 + 版本 + 帧形状）；必要时补一条 fake CLI 测试锁住 |
| **C 无需改动** | 只有协议标准面 / 对方内部行为 / 能力新增但 PiDeck 不消费 | 账本 §3 记一行「已核对无变化」+ 核对方式 |

判定必须写清「依据哪条证据」；静态判不了的进 §4。

## 4. 改动落地（仅 A 档）

- 按面找唯一收口（账本 §2 每面第一行的「代码」），不要在各调用点散改：
  - 协议类型 / 握手：`src/main/acp/acpProtocol.ts`、`src/main/acp/AcpHandshake.ts`（含握手期早到通知缓冲：`session/new` 响应前的 `session/update` / `config_option_update` 先缓冲、拿到 sessionId 后重放）
  - 入站宽容 / 投影：`src/main/acp/acpWireTolerance.ts`、`src/main/acp/AcpEventProjector.ts`（投影器是唯一消费方）
  - 工具配置 / 策略：`src/main/acp/acpToolConfig.ts`、`src/main/acp/AcpSessionPolicy.ts`
  - 权限：`src/shared/acpPermissionLevels.ts`（声明表）+ `src/main/acp/AcpConfigOptions.ts`（通道）+ `src/main/acp/AcpPermissionRequests.ts`（兜底）
  - 工具推导：`src/shared/toolActivityDerivation.ts`
  - 发现：`src/main/acp/AcpSessionDiscovery.ts` / `src/main/acp/codeBuddySessionDiscovery.ts` / `src/main/acp/codexSessionDiscovery.ts`
  - 预设：`src/shared/acpToolPresets.ts`
  - Codex 原生：`src/main/codex/`
- 权限相关：声明表只收文档/握手实测值；`acpPermissionDelivery` 仍是 UI + 主进程唯一口径；新增/修改档位或通道要补 `tests/acpPermissionLevels.test.mjs` 与 `tests/acpAgentManager.test.mjs`。
- 涉及 PiDeck 本地复刻的上游规则对齐（工具活动推导、命令过滤等）时，同步参考 `pideck-upstream-parity-review`。
- 预设变更补 `tests/acpToolPresets.test.mjs`；wire 宽容变更补 `tests/acpCompatibility.test.mjs` / `tests/acpEventProjector.test.mjs`；工具推导补 `tests/toolActivityDerivation.test.mjs`。
- 出站协议不变：只做入站宽容，不把非标准字段写回请求。

## 5. 验证门禁

必跑（**注意：`src/main/acp/AcpAgentManager.ts` 贴近体量基线，严防净增长**）：

```bash
npm run typecheck
npm run check:file-size
npm run check:test-shape
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

按触达域挑针对性测试（完整清单见账本 §2 各面「测试」行；常用集合）：

```bash
node --test tests/acpCompatibility.test.mjs tests/acpPermissionLevels.test.mjs tests/acpToolConfig.test.mjs tests/acpEventProjector.test.mjs tests/acpAgentManager.test.mjs tests/acpRuntimeLifecycle.test.mjs tests/acpSessionDiscovery.test.mjs tests/acpToolPresets.test.mjs tests/toolActivityDerivation.test.mjs
```

- 涉及 Web 端 ACP 投影差分流时：加跑 `tests/webAcp*.test.mjs`。
- 改了 `scripts/acpHandshakeProbe.mjs`：`node --check scripts/acpHandshakeProbe.mjs`，并对一个本地已装 CLI 实跑一次。
- 改了 Codex 原生链路：加跑 `tests/codex*.test.mjs`。
- 并行脏工作树下优先只检查本任务改动文件格式，勿跑全仓 `npm run format`。
- 真实 CLI smoke 需要登录 + 模型调用，不进 CI；改动涉及投影/宽容时按 `references/evidence-gathering.md` 手动跑受影响工具。
- 红灯先用改动前基线复跑判定归属；不要为了消红弱化断言。

## 6. 记账（`docs/acp-compatibility.md` 必更）

- **§1 基线表**：目标工具的「已核对版本」与取证方式（更新或新增）。
- **§3 按工具矩阵**：新增/更新行（事实 | 基线版本 | 证据 | 代码/测试 | 重验触发）。
- **§4 待真实回归**：静态判不了的行为；已解决的删掉。
- **§5 移除条件**：新增兼容分支必须同时写「什么时候能删」。
- **§6 审计记录**：追加一行（日期 | 触发 | 对象/版本 | 结论 | 验证命令）。
- 结论是 C 档也要记——「已核对无变化」本身就是账本的价值。

## 7. 长期约定

- 账本是唯一基线；发现与本 skill / `docs/maintenance-domains.md` 冲突时，以代码与测试为准并同次修正文档。
- 新增预设必须同时在账本 §1 有基线行（没有实测就写「未核对」+ 首次握手采集）。
- 不把 `docs/acp-permission-levels-plan.md` 里的历史计划当现状——它是设计记录；现状以本账本 §3 + 代码为准。
