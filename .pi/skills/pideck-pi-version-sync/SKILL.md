---
name: pideck-pi-version-sync
description: "PiDeck 维护者的 pi 上游发版同步流程——pi CLI / pi-ai 发新版后判断哪些要适配、哪些不用管、改哪些文件、哪些留作待同步项，并记账与验证。当任务涉及「pi 出新版本 / 升级 pi / 适配 pi 1.x / pi-ai catalog 升级 / pi 与 PiDeck 兼容核对 / npm pack pi-coding-agent 对比 dist / 更新 docs/pi-compatibility.md 兼容账本」时加载。Use when syncing PiDeck with a new @earendil-works/pi-coding-agent or pi-ai release, updating the catalog, or editing docs/pi-compatibility.md."
---

# PiDeck：pi 上游版本同步

> 路径一律相对 **PiDeck 仓库根**。只改 PiDeck；不替 pi 实现功能；不借机升级 DSH 版本（DSH 走独立任务，见 `docs/dsh-remote-contract.md` / `docs/dsh-0.2.0-migration.md`）。
> **注意**：当前 DSH 的 `dsh-llm-pi-ai` 已 dedupe 共用根 `@earendil-works/pi-ai`——升根 `pi-ai` 会影响下次 DSH runtime 打包，需在账本「待真实回归」里登记 DSH host smoke。
> 主输出 = PiDeck 侧改动 + `docs/pi-compatibility.md` 新矩阵（无需改动的也要记）+ 验证证据。
> 参考文件：`references/upstream-audit.md`（唯一取证脚本与契约面）、`references/pideck-touchpoints.md`（要改什么）、`references/verification-and-ledger.md`（验证与记账）。

## 红线

- 不自动 commit/push（用户明确要求才做）；不改 `.gitignore`；不跑全量编译/打包；不修与本次无关的既有红灯。
- 不把 `@deepseek-ai/dsh-*` 拉进升级范围（另一条任务）。
- 静态无法确认真实行为的，一律进账本「待真实回归」，不许写成已验证。
- 若 `CURRENT_SESSION_VERSION` 变化，按**独立适配任务**处理并先向用户确认，走 `pideck-feature-spec` 出方案（会话文件格式迁移，见 `references/pideck-touchpoints.md` §4）。

## 0. 先读账本（唯一基线与待办来源）

`docs/pi-compatibility.md`：
- 「当前基线」→ 本次基线版本；
- 矩阵「移除条件」列 + 「待真实回归」+ 「PiDeck 后续工作清单」→ 顺带检查/清理的预留项；
- 「兼容代码移除规则」→ 删兼容代码前的 5 个条件。
本 skill 不复制这些清单（复制必过期）。

## 1. 取证（只读，唯一脚本收口）

严格按 `references/upstream-audit.md` §1 执行：
1. 在系统临时目录 `npm pack @earendil-works/pi-coding-agent@<基线>` 与 `@<目标>` 并解包对比；
2. 先按 15+ 个契约面文件逐一哈希/内容对比（忽略 `bundle/chunks/chunk-*` 哈希噪声）；
3. 再比对 `docs/`、`package.json`（确认 `@earendil-works/pi-ai` / `pi-schema` / `pi-telemetry` 变化）与 `CHANGELOG.md`。

## 2. 三档分类（先分类，再动手）

| 档 | 判定 | 动作 |
|---|---|---|
| **A 必须适配** | 命中取证表里任一契约面（RPC / 扩展 API / SDK 入口 / `AuthEvent` / settings 与资源过滤 / `models.json` 非聊天模型 / 会话格式 / MCP CLI 输出） | 改 PiDeck 消费点 + 针对性测试 |
| **B 无需改动** | TUI、内部请求构造、重试、打包发行等 PiDeck 不经手的行为 | 账本记一行「无需改动」+ 核对方式 |
| **C 待真实回归** | 静态判不了：扩展触发时序、提示词注入次数、真实会话行为、DSH 共用 `pi-ai` host smoke | 写进账本「待真实回归」，给出可判定回归项 |

**最少动作路径**：若 RPC / 扩展 API / SDK 入口 / `AuthEvent` / settings 与资源过滤 / 会话格式全部未变，通常只剩「§3 第 1 条（模型目录）+ 供应商端点 + 账本 + 测试」，不要额外扩工作面。

## 3. 落地（要改什么）

按域的完整命令与判定 → `references/pideck-touchpoints.md`：

1. **模型目录（最高频，必看）**：`pi-ai` 版本变了 → 锁版本安装、lock 只留必要 hunk（**含 `pi-ai` / `pi-schema` / `pi-telemetry` 及实际变更子依赖**）、重新生成 catalog、按 `provider::id::type` 统计、更新测试。
2. **供应商端点与用量探测**：catalog 的 `baseUrl` / `api` 变化 → `KNOWN_PROVIDER_ENDPOINTS` + 探针 host 白名单（新地址进默认、旧前缀保留兼容）；新增 `api` 须同步核对 `src/main/config/baseUrlPath.ts` 与 `src/main/config/providerModelPagination.ts` 的 `NO_MODEL_LIST_APIS`。
3. **settings.json 面**：默认**不加**设置页专用控件；只有高频 + 易误解 + 会丢数据的才加常驻控件（三态设置永远不能布尔；新增 UI 控件配合 `pideck-ui-feature`）。
4. **会话文件格式**：`session-manager.js` 的投影/`context_edit`/compaction 语义变了 → `src/main/pi/sessionContextProjection.ts` 与 `SessionHistoryReader` / `SessionFileEditor`（语义对拍配合 `pideck-upstream-parity-review`）；`CURRENT_SESSION_VERSION` 变了先停下走 `pideck-feature-spec`。
5. **条件触达**：RPC 面 / 扩展 API / `AuthEvent`（`pi-ai/dist/auth/types.d.ts`） / `models.json` 非聊天模型（`image`/`classifier`） / 资源过滤 / MCP CLI / 模型列表 / 版本门槛 / i18n —— 见 `references/pideck-touchpoints.md`。

## 4. 验证门禁

必跑（改动后每次都跑，禁止管道吞退出码）：

```bash
npm run typecheck
npm run check:file-size
npm run check:test-shape
npm run check:pi-ai-catalog         # 动了目录时
npm run check:pi-ai-catalog-drift   # 核对上游/内置漂移时
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

针对性测试与主力回归探针（`scripts/probe-pi-1.4-regression.mjs`）见 `references/verification-and-ledger.md`；并行脏工作树下勿跑全仓 `npm run format`。红灯先用改动前基线 worktree 复跑判定归属（见 `references/verification-and-ledger.md` §4）。

## 5. 记账与收尾

账本必更 4 处：基线、新矩阵、`pi-ai` 升级记录、后续工作清单/待真实回归。
**仅在用户明确要求提交时**才执行 `git add <本任务文件>` + `git commit`（格式：`chore(pi): 同步 pi <版本>（…）`），写清核对方式、触点、验证命令与未验证项。
与远程同主题工作合并取并集；语义分歧（端点取值、设置页呈现这类）先问用户再合。

## 6. 长期预留（结构性，不随单次版本乱动）

- catalog 与运行时 pi 解耦（权威闸门是 `pi --list-models` 与 RPC `set_model`）；关注根 `pi-ai` 变更对 DSH `dsh-llm-pi-ai` 的 dedupe 影响。
- 例外通道清单以 `docs/host-boundaries.md` 为准（新增通道必须先改那份文档再改代码）；不得借机扩成通用桥。
- 内置扩展/技能热更新按逐文件 sha256，不按版本号；`pi-ai` 必须精确 pin，目录只来自锁定版本。

## 7. 关键实战坑

- 环境 npm 常是 12，会被 `.npmrc` 的 engine-strict 拒 → `npx -y npm@11.6.2`。
- `npm install` 会顺带重写 lock 里 tailwind bundled 条目与 peer 标记 → 只保留 `pi-ai` / `pi-schema` / `pi-telemetry` 及实际变更子依赖 hunk（CI `npm ci` 依赖 bundled 条目）。
- catalog 条目身份用 `provider::id::type`；用 `file::api::id` 会把 API 迁移重复计数。
- `tests/piAiCatalogUpdater.test.mjs` 夹具走版本防降级守卫：夹具版本必须高于内置且高位化（如 `9.8.x` 常量）。
- `check:file-size` 也数注释行：贴顶基线的巨文件加一行注释也会红。
- **格式命令严禁扫全目录 `src tests`**（违反 `AGENTS.md` 铁律 8，会改写并行 agent 脏文件）；统一用 `node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>`。
- `pi-ai` 的 `providers/data` 新增 api 时，下拉、`src/main/config/baseUrlPath.ts`（吃不吃版本段）与 `src/main/config/providerModelPagination.ts` 的 `NO_MODEL_LIST_APIS` 三处各自独立，必须都判一次。
- `tests/sessionContextProjection.test.mjs` 若找不到本机 pi 包会静默跳过；真 oracle 对拍时严禁把本机路径提交进仓库。
