# 功能规格书模板（复制填写，控制在 1 页内）

> Status: Draft（YYYY-MM-DD）· 关联 Issue / 讨论：#<id>
> 原则：只写可判定的契约、矩阵与验证命令，不写空泛形容词。

## 1. 目标与非目标

- **解决什么痛点**：一句话说清现状与用户可感知结果。
- **验收判据（Done 定义）**：
  - [ ] …
  - [ ] …
- **明确不做（Non-goals）**：列出本次刻意不碰的范围，防止蔓延。

## 2. 职责归属与宿主边界

- **归属判定**：`pi / 后端` 还是 `PiDeck`？
- **宿主边界核查**（对照 `docs/host-boundaries.md` 现行九条例外 + 侧车/SSH helper 规则）：
  - [ ] 不新增第二条 pi↔PiDeck 通道
  - [ ] 不直接改写 pi 活着的会话 JSONL
  - [ ] 若复用既有例外，写明是哪一条及是否保持单一用途：___
  - [ ] 若确需新增通道/工具：先提交 `docs/host-boundaries.md` 变更确认

## 3. 多后端 × 多位置能力矩阵

| 后端 / 位置 | 状态（支持 / 降级 / 不支持） | 硬约束核对 / UI 隐藏策略 |
|---|---|---|
| `pi`（本地 RPC） | | |
| `dsh`（内置 host） | | （无扩展 / 无隐藏 `agentMessage` / 无记忆 MCP） |
| `acp`（标准 v1） | | （走 `mcpServers` 挂载；无热重载） |
| `acp`（`codex-app-server`） | | （无 `jsonrpc` / 不收 `mcpServers`） |
| `imagegen` / `videogen` | | （禁 base64 进会话归档） |
| 远端 SSH 项目 | | （`locator.remotePath` / helper 4 固定域契约） |
| WSL 项目 | | （Go sidecar 返回 `null` / `gitWsl.ts` / 无 `pi-auth`） |
| Web / 手机壳 | | （独立 `/api/*` + `WebEventStreamRouter` + `WebChatApp.tsx`） |

## 4. 共享类型与 IPC 五步闭环

- **共享类型**：`src/shared/types/<domain>.ts`（新设置项拆独立子契约，不直堆 `settings.ts`）
- **通道子表**：若新增域通道，拆 `src/shared/<domain>Ipc.ts` 展开进 `src/shared/ipc.ts`，**并同步登记 `scripts/check-ipc-wiring.mjs` 的 `CHANNEL_MODULES`**
- **事件隔离确认**：仅主进程内部 emit 的 `agentEventTags` 不进入 `ipcChannels`

| 通道名 (`src/shared/ipc.ts` 或子表) | Handler (`src/main/ipc/<domain>Ipc.ts`) | Preload (`src/preload/api/<域>.ts`) | Preview 桩 (`src/renderer/src/preview/<域>.ts`) | `piDeckApi` / 快照同步 | 边界校验 |
|---|---|---|---|---|---|
| `<domain>:<action>` | | | | `domainCatalog` / `unifiedApi*.test.mjs` | |

## 5. 持久化、出网、迁移与故障恢复

- **主进程出网**：是否走 `src/main/modelHttp/` 或注入 `net.fetch`？（禁裸全局 `fetch`）
- **存储位置与原子写入**：（如 `<userData>/<name>.json`，临时文件 + rename）
- **向后兼容 / 迁移策略**：旧版本缺失或旧字段如何读取？（若涉迁移登记 `docs/data-migrations.md`）
- **可重入性与特性开关**：崩溃重跑是否收敛到同一终态？高风险项是否带默认保守开关？
- **失败模式与降级**：

| 失败场景 | 表现 / 结构化错误码 | 恢复或兜底 |
|---|---|---|
| 入参非法 / 路径越界 | | |
| 外部进程 / 网络超时 | | |
| 磁盘只读 / 旧格式损坏 | | |

## 6. 模块归属与体量预算

| 文件（新建或修改） | 职责（一句话） | 预计行数 / 约束 |
|---|---|---|
| `src/shared/types/<domain>.ts` | 纯契约 | ≤ 400 |
| `src/main/<domain>/...` | 领域行为 | ≤ 400 |
| `src/main/ipc/<domain>Ipc.ts` | 入参校验与委托 | ≤ 400 |
| `src/preload/api/<域>.ts` | Preload 转发 | ≤ 400 |
| `src/renderer/src/preview/<域>.ts` | Preview 类型桩 | ≤ 400 |
| `src/renderer/src/utils/...` | 纯策略（无 React） | ≤ 400 |
| `tests/<domain>.test.mjs` | 行为单测 | 零 `readFileSync` 源码正则；注意 VM 跨 Realm |

- 确认未给 `main/index.ts`、`App.tsx`、`AgentManager.ts`、`sessionIpc.ts`、`systemIpc.ts` 净增业务逻辑。

## 7. 分波实施与验证命令

- **Wave 1（契约 + 纯逻辑）**：…
  - 验证：`node --test tests/<domain>.test.mjs`
- **Wave 2（主进程 + IPC 五步闭环 + 持久化）**：…
  - 验证：`npm run typecheck; npm run check:ipc-wiring; node --test tests/<domain>.test.mjs tests/unifiedApi*.test.mjs`
- **Wave 3（UI — 走 `pideck-ui-feature`）**：是否先出单文件 HTML 交互原型？☐ 是 ☐ 否
  - 验证：`npm run check:hooks; npm run check:file-size; npm run check:test-shape; npm run build:fast; npx playwright test e2e/<spec>.spec.ts`
- **收尾检查**：`node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>` + 文档更新（`docs/` & `docs/README.md`）+ 询问是否提交。
