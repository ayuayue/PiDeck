---
name: pideck-pi-version-sync
description: PiDeck 维护者的 pi 上游发版同步流程——pi CLI / pi-ai 发新版后判断哪些要适配、哪些不用管、改哪些文件、哪些留作待同步项，并记账与验证。当任务涉及「pi 出新版本 / 升级 pi / 适配 pi 1.x / pi-ai catalog 升级 / pi 与 PiDeck 兼容核对 / npm pack pi-coding-agent 对比 dist / 更新 docs/pi-compatibility.md 兼容账本」时加载。
---

# PiDeck：pi 上游版本同步

> 路径一律相对 **PiDeck 仓库根**。只改 PiDeck；不替 pi 实现功能；不升 DSH 依赖树。
> 主输出 = PiDeck 侧改动 + `docs/pi-compatibility.md` 新矩阵（无需改动的也要记）+ 验证证据。
> 参考文件：`references/upstream-audit.md`（取证与契约面）、`references/pideck-touchpoints.md`（要改什么）、`references/verification-and-ledger.md`（验证与记账）。

## 红线

- 不自动 commit/push（用户明确要求才做）；不改 `.gitignore`；不跑全量编译/打包；不修与本次无关的既有红灯。
- 不把 `@deepseek-ai/dsh-*` 及其嵌套 pi-ai 拉进升级范围（另一条任务）。
- 静态无法确认真实行为的，一律进账本「待真实回归」，不许写成已验证。
- 若 `CURRENT_SESSION_VERSION` 变化，按**独立适配任务**处理并先向用户确认，不塞进普通同步（会话文件格式迁移，见 `references/pideck-touchpoints.md` §4）。

## 0. 先读账本（唯一基线与待办来源）

`docs/pi-compatibility.md`：
- 「当前基线」→ 本次基线版本；
- 矩阵「移除条件」列 + 「待真实回归」+ 「PiDeck 后续工作清单」→ 顺带检查/清理的预留项；
- 「兼容代码移除规则」→ 删兼容代码前的 5 个条件。
本 skill 不复制这些清单（复制必过期）。

## 1. 取证（只读）

```bash
mkdir -p /tmp/pi-audit && cd /tmp/pi-audit
npm view @earendil-works/pi-coding-agent versions --json     # 确认目标版本与是否有跳版
npm pack @earendil-works/pi-coding-agent@<基线> && npm pack @earendil-works/pi-coding-agent@<目标>
mkdir v_old v_new && tar xzf *-<基线>.tgz -C v_old --strip-components=1 && tar xzf *-<目标>.tgz -C v_new --strip-components=1
# 先按契约面逐文件 cmp（快、不被 bundle chunk 哈希淹没）
for f in modes/rpc/rpc-types.js modes/rpc/rpc-types.d.ts modes/rpc/rpc-mode.js modes/rpc/rpc-mode.d.ts \
         core/extensions/types.d.ts index.js index.d.ts core/package-manager.js core/settings-manager.js \
         core/settings-defaults.js core/session-manager.js core/mcp-servers.js extensions/mcp/cli.js \
         extensions/mcp/config.js; do cmp -s "v_old/dist/$f" "v_new/dist/$f" && echo "SAME  $f" || echo "DIFF  $f"; done
# 再抽样看整体（bundle/ 下的 chunk 名带内容哈希，宁可只看计数与新增文件名）
diff -rq v_old/dist v_new/dist | grep -v '\.map' | grep -v '/bundle/chunks/chunk-'
sed -n '/^## \[<目标>\]/,/^## \[/p' v_new/CHANGELOG.md
diff -rq v_old/docs v_new/docs
diff v_old/package.json v_new/package.json                    # 看 pi 依赖的 pi-ai / pi-tui 版本
```

契约面逐文件判定表、PiDeck 消费点清单、不关注清单 → `references/upstream-audit.md`。

## 2. 三档分类（先分类，再动手）

| 档 | 判定 | 动作 |
|---|---|---|
| **A 必须适配** | 命中取证表里任一契约面（RPC / 扩展 API / SDK 入口 / settings 与资源过滤 / 模型 json / 会话格式 / MCP CLI 输出） | 改 PiDeck 消费点 + 针对性测试 |
| **B 无需改动** | TUI、内部请求构造、重试、打包发行等 PiDeck 不经手的行为 | 账本记一行「无需改动」+ 核对方式 |
| **C 待真实回归** | 静态判不了：扩展触发时序、提示词注入次数、真实会话行为 | 写进账本「待真实回归」，给出可判定回归项 |

账本行示例（5 列：上游变化 / PiDeck 处理 / 状态 / 代码与验证 / 移除条件）：

```
| opencode baseUrl 由 `opencode.ai/zen` 改为 `opencode.ai/inference` | 用量探针追加新前缀并保留 zen 兼容存量 models.json；KNOWN_PROVIDER_ENDPOINTS 改用 inference | **本轮已适配** | `providerUsageProbe.ts`、`tests/providerUsageProbe.test.mjs` | zen 域名彻底下线后删掉兼容分支 |
```

**最少动作路径**：若 RPC / 扩展 API / SDK 入口 / settings 与资源过滤 / 会话格式全部未变，通常只剩「§3 第 1 条（模型目录）+ 供应商端点 + 账本 + 测试」，不要额外扩工作面。

## 3. 落地（要改什么）

按域的完整命令与判定 → `references/pideck-touchpoints.md`：

1. **模型目录（最高频，必看）**：pi 依赖的 pi-ai 版本变了 → 锁版本安装、lock 只留必要 hunk、重新生成 catalog、按 `provider::id::type` 统计、更新测试。
2. **供应商端点与用量探测**：catalog 的 `baseUrl` / `api` 变化 → `KNOWN_PROVIDER_ENDPOINTS` + 探针 host 白名单（新地址进默认、旧前缀保留兼容）。
3. **settings.json 面**：默认**不加**设置页专用控件（未知键随「其他设置项」可编辑）；只有高频 + 易误解 + 会丢数据的才加常驻控件（三态设置永远不能布尔）。
4. **会话文件格式**：`session-manager.js` 的投影/`context_edit`/compaction 语义变了 → `sessionContextProjection.ts` 与 `SessionHistoryReader` / `SessionFileEditor`；`CURRENT_SESSION_VERSION` 变了先停下问用户。
5. **条件触达**：RPC 面 / 扩展 API / 资源过滤 / MCP CLI / 模型列表 / 版本门槛 / i18n —— 只有对应上游文件变了才动，清单见 `references/pideck-touchpoints.md`。

## 4. 验证门禁

必跑（改动后每次都跑）：

```bash
npm run typecheck
npm run check:format
npm run check:pi-ai-catalog     # 动了目录时
```

针对性测试按触达域从 `references/verification-and-ledger.md` 的家族清单里挑；全量 `npm test` 只在跨域大改动或合并前最终确认时跑。红灯先用改动前基线 worktree 复跑判定归属（步骤见 `references/verification-and-ledger.md` §4）。

## 5. 记账与提交

账本必更 4 处：基线、新矩阵、pi-ai 升级记录、后续工作清单/待真实回归。
提交：一个版本同步一个 commit（`chore(pi): 同步 pi <版本>（…）`），写清核对方式、触点、验证命令与未验证项。
与远程同主题工作合并取并集；语义分歧（端点取值、设置页呈现这类）先问用户再合。

## 6. 长期预留（结构性，不随单次版本乱动）

- DSH 依赖树独立；catalog 与运行时 pi 解耦（权威闸门是 `pi --list-models` 与 RPC `set_model`）。
- 例外通道清单以 `docs/host-boundaries.md` 为准（新增通道必须先改那份文档再改代码）；本流程只核对入口安全，不得借机扩成通用桥。PiDeck 已不定位 pi-tui，也没有 GUI 桥 / ext-points 体系。
- 内置扩展/技能热更新按逐文件 sha256，不按版本号；pi-ai 必须精确 pin，目录只来自锁定版本。
- 提示词模板、技能安装、会话写盘等既有约定不因升级放宽（写会话文件的三道闸见 `references/pideck-touchpoints.md` §4）。

## 7. 实战坑（2026-10 的 1.3.0 同步）

- 环境 npm 常是 12，会被 `.npmrc` 的 engine-strict 拒 → `npx -y npm@11.6.2`。
- `npm install` 会顺带重写 lock 里 tailwind bundled 条目与 peer 标记 → 只保留 pi-ai/pi-telemetry hunk（CI 的 `npm ci` 依赖那些 bundled 条目）。
- catalog 条目身份用 `provider::id::type`；用 `file::api::id` 会把 API 迁移重复计数。
- `piAiCatalogUpdater` 夹具走版本防降级守卫：内置目录一升级，旧夹具就被判「已是最新」→ 覆盖层不落盘（4 例红）；夹具版本必须高于内置且高位化（如 `9.8.x` 常量）。
- zh-TW 是生成物：改 zh-CN 后重跑 `node scripts/genZhTwCopy.mjs`；合并冲突取任意一侧后重跑即可。
- 「RPC 逐字节相同」之外，`dist/core/extensions/types.d.ts` 与 pi-tui 也要单独比——比 `index.js` 更容易漏。
- `bundle/chunks/chunk-*.js` 的文件名带内容哈希，`diff -rq dist` 会刷出 200+ 行噪声；先按上面 §1 的契约面清单逐文件 `cmp`，再看非 chunk 的差异，否则真正的契约面变化（如 1.5.0 的 `mcp-servers.js` 加 `clientRegistration: "auto"`）会被淹掉。
- 会话投影的差异校验测试（`tests/sessionContextProjection.test.mjs`）用绝对路径找本机 pi 包，换机器会**静默跳过**；需要真 oracle 对比时临时把 `loadPiOracle` 指向本机 pi 安装目录，不要提交机器路径。
- 无法在 CI 覆盖的行为（工具恢复、`/share` 目标、扩展触发次数）一律进「待真实回归」。
- `check:file-size` 也数注释行：在 `ConfigManager.ts` 这类已顶到基线的巨文件里加一行文档注释就会红。加说明前先把它并进已有行（或删同域一行），别指望「只是注释」。
- `npx biome format --write <单文件>` 在本仓库会打印「Lint: No issues found」而不落盘；要么手改到与 `check:format` 输出一致，要么按目录跑 `node_modules/.bin/biome format --write src tests`。
- pi-ai 的 `providers/data` 里新增 api 时，别只更新下拉：`baseUrlPath.sessionBaseUrlVersionPolicy`（会话侧吃不吃版本段）与 `ConfigManager.NO_MODEL_LIST_APIS`（有没有 /models 端点）是各自独立的面，三处都要判一次（1.9.0 的 `google-interactions` 就是三处同改）。
