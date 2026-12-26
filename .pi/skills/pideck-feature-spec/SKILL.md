---
name: pideck-feature-spec
description: "PiDeck 新功能与全栈/跨层需求的设计评审、边界定责、契约冻结与分波实施流程——新增功能模块、Electron 主进程/IPC/preload/preview/piDeckApi/持久化/迁移、多后端（pi/dsh/acp/codex/imagegen/videogen）与多位置（本地/SSH/WSL/Web）能力对齐、或拆解复杂需求为可独立验证 wave 时加载。UI 实施阶段配合 pideck-ui-feature，上游规则对齐配合 pideck-upstream-parity-review。Use when designing new PiDeck features, IPC/preload/persistence contracts, migrations, or multi-backend architecture specs."
---

# PiDeck：功能需求设计与跨层契约（先边界 → 再契约 → 分波落地）

> 路径一律相对 **PiDeck 仓库根**。先定清「谁负责、不越哪条界、跨后端怎么表达」，再写第一行实现代码。
> 配套模板：`references/feature-spec-template.md`（直接复制填写一页式规格书）。

## 红线

- **不加第二条 pi↔PiDeck 通道**（铁律 1）：触碰 `src/main/pi/**`、`resources/*.mjs`、`resources/extensions/**`、MCP host 或侧车前，必查 `docs/host-boundaries.md` 既有例外（现 9 条 + 侧车/SSH helper 通用规则）；确需新通道或新工具，**先改 `docs/host-boundaries.md` 再改代码**。
- **不直接改写 pi 活着的会话 JSONL**（铁律 2）：编辑/删除走 `context_edit`，重发用 `deleted` 墓碑，导入/迁移走专用写入路径。
- **不在巨文件里堆新业务**：`src/main/index.ts`、`src/main/pi/AgentManager.ts`、`src/renderer/src/App.tsx`、`src/main/ipc/sessionIpc.ts`、`src/main/ipc/systemIpc.ts`（及 `scripts/fileSizeBaseline.json` `hard` 表内全部封顶文件）只许薄包装与装配，禁止净增长；新领域逻辑落新模块。
- **高风险变更先给计划**：涉及持久数据 schema / 迁移、公共契约、服务重启、破坏性动作（删除/覆盖用户数据、外连系统、发布），必须先出实施计划并获用户确认。
- **不自动 commit / push**；不破坏并行 agent 的未提交工作。

## 0. 先读真源（按触达面加载）

- 必读：`AGENTS.md`、`docs/architecture.md`、`docs/engineering-standards.md`。
- 涉及宿主/扩展/MCP/侧车：`docs/host-boundaries.md`、`docs/pideck-mcp.md`、`docs/agent-memory.md`。
- 涉及窗口/打包/原生模块/路径/git/终端：`docs/electron-playbook.md`。
- 涉及持久数据格式/迁移：`docs/data-migrations.md`。
- 涉及特定成熟域（商店/搜索/会话存储/插件/公告/发版/云同步/远端）：先查 `docs/maintenance-domains.md` 顶部速查表。

## 1. 三步定责与第一性原理（写代码前必答）

1. **Pi vs PiDeck 分工**：这件事属于 Agent 行为/工具/会话读写/模型调用（归 pi / 后端），还是窗口/进程生命周期/会话浏览/Git/终端/设置/UI 呈现（归 PiDeck）？
2. **宿主边界核查**：是否落在 `docs/host-boundaries.md` 既有九条例外之一？
   - 是 → 严格遵守该例外的单一用途与禁止项（如独立实例、token 验权、fail-closed、禁止透传任意 JS/shell/FS）。
   - 否，且只需标准能力 → 优先走现有标准 RPC / MCP tool / `SessionRuntimeCoordinator` 窄接口。
   - 确需新增宿主通道 → 停下来写方案并先更新 `docs/host-boundaries.md`。
3. **从第一性原理重设计**：问自己一句——「如果这个需求第一天就在，我会建哪个领域模块、用什么数据结构让非法状态写不出来？」不要往既有 `switch/if` 巨链或错误抽象上硬焊补丁。

## 2. 多后端 × 多位置能力矩阵（硬约束速查）

PiDeck 不是单一本地 pi 客户端。新功能**必须显式填表**，不允许隐式假设“全后端/全环境通用”：

| 后端 / 位置 | 必须核对的硬技术底线 |
|---|---|
| `pi`（本地 RPC） | 标准 stdio JSON-RPC；支持扩展注入、隐藏 `agentMessage`、`/reload`（经 `pi-deck-runtime.ts`）、`pideck-agent-memory` MCP。 |
| `dsh`（内置 host） | 无 pi 扩展、无隐藏 `agentMessage`（角色设定退化为可见前缀）、无会话级 `reloadResources`、**尚未挂载记忆 MCP**、斜杠命令走 `src/main/dsh/pideckCommandsBridge.ts`。 |
| `acp`（标准 ACP v1 CLI） | 经 `mcpServers`（数组 `env`）挂载记忆 MCP；无 pi 扩展与热重载；权限/命令/用量走宽容投影。 |
| `acp` + `codex-app-server` | 线上帧无 `jsonrpc` 字段；**不接受 ACP `mcpServers` 注入**；不支持任意斜杠命令与热重载。 |
| `imagegen` / `videogen` | PiDeck 自有生成链路；产物落 `userData/imagegen`（禁止 base64 进会话归档 JSON）。 |
| 远端 SSH 项目 | 路径按 `locator.remotePath` 归一（禁本机 `stat`/默认应用）；文件上传/会话编辑/配置/资源必走 `docs/host-boundaries.md` 的 **4 条 SSH helper 固定域契约**；改 helper 协议必 bump 版本与 sha256 pin。 |
| WSL 项目 | `pi-auth` 不支持；**Go sidecar（`session-index` / `file-index`）对 WSL 跳过返回 `null`**；Git 必走发行版内 `src/main/git/gitWsl.ts`（收口 `gitRun.ts`）；MCP 页仅支持源文件编辑。 |
| Web / 手机壳 | **独立于 Electron IPC / `App.tsx`**：走 `src/main/web/*` `/api/*` + `WebEventStreamRouter`（三后端流式事件必须分别挂载，漏挂即退化为轮询）+ `src/renderer/src/web/WebChatApp.tsx` + `webApi.ts` + `WebI18n.ts` + `mobile-capacitor/`。 |

**铁律**：不支持的能力必须在 `capabilities` 里**显式缺席**，让 UI 自然隐藏入口；禁止渲染点不了/报错的假按钮，禁止按工具名猜测协议。

## 3. 跨层契约与稳定性设计

### 3.1 共享类型（纯契约层）
- 类型放 `src/shared/types/<domain>.ts`（`shared/` 禁止反向 import 任何运行时层）；外部输入只在边界解析一次，内部信任已校验类型；用判别联合表达状态机，拒绝 `any` 与松散布尔组合。
- **零余量预警**：新增设置项禁止直接堆进已贴顶基线的 `src/shared/types/settings.ts`（应拆独立子契约再组合导入，先查 `scripts/fileSizeBaseline.json`）。

### 3.2 IPC 五步闭环 + 零余量拆表规则（漏一步必红！）
1. **`src/shared/ipc.ts` 通道常量**：`src/shared/ipc.ts` 已贴基线（余量近 0）——新增域通道优先拆子表 `src/shared/<domain>Ipc.ts` 并在 `ipc.ts` 展开，**且必须同步登记进 `scripts/check-ipc-wiring.mjs` 的 `CHANNEL_MODULES`**（否则门禁会静默漏检）。**严禁把仅主进程内部 emit 的 `agentEventTags` 混进 `ipcChannels`**。
2. **`src/main/ipc/<domain>Ipc.ts` handler**：新域开新文件；首行校验入参（类型/枚举/路径合法性），再委托 `src/main/<domain>/`；渲染层数据一律不可信。
3. **`src/preload/api/<域>.ts` 转发**：`src/preload/index.ts` 已拆成纯聚合入口，真实转发与 `unsubscribe` 清理放在 `src/preload/api/<域>.ts`；禁止透传 `ipcRenderer`。
4. **`src/renderer/src/preview/<域>.ts` 同步桩**：`src/renderer/src/previewApi.ts` 的 `createPreviewApi(): PiDesktopApi` 严格实现 `PiDesktopApi` 类型——漏补 preview 桩 **`npm run typecheck` 当场红灯**。
5. **`piDeckApi` 统一门面与快照守卫**：同步 `src/shared/api/domainCatalog.ts`、`src/shared/api/consolidations.ts`、`src/shared/api/facadeTypes.ts`、`src/main/api/`、`docs/unified-api.md`，并更新对应的 `tests/unifiedApi*.test.mjs` 快照断言（否则全量 `npm test` 必红）。

### 3.3 进程、出网、路径与原生模块安全
- **主进程出网红线**：一切出网 HTTP（模型/供应商 API、CDN、目录更新）**必须走 `src/main/modelHttp/` 或注入的 Electron `net.fetch`，严禁直接调用全局 `fetch`**（Node undici 不读系统/应用代理，代理环境下会挂死超时）。
- **路径安全**：文件读写限制在项目目录或 `userData` 内，拼接前规范化 + 逃逸检查。
- **子进程安全**：`spawn` / `exec` 必须数组参数 + 挂 `error` 监听 + 超时 kill + `sanitizePiChildEnv`；不得拼 shell 字符串。
- **原生模块**：`koffi` / `node-pty` 禁止顶层静态 import，只在专属模块内 `createRequire` 惰性加载 + try/catch 降级。
- **生命周期配对**：监听/定时器/子进程/watcher 必有成对清理，退出清单登记 `QuitCleanupRegistry`。

### 3.4 持久化、可重入与体量预算
- 原子落盘（临时文件 + rename）；重跑一次或中途崩溃再跑必须收敛到同一终态（可重入）。
- 设置项 / 会话文件 / 缓存格式变更必须有迁移或默认值兜底，删旧字段前保留一个版本读取兼容，必要时补 `docs/data-migrations.md`。
- 高风险或实验功能加默认保守的特性开关，可一键关闭回退。
- 新建模块目标 ≤ 400 行（hard ≤ 600）；大文件按 `docs/mega-file-split-plan.md` 原则外抽协作者。

## 4. 分波拆解与技能联动

复杂需求切成**可独立验证、可独立回滚的小 wave**（使用 `references/feature-spec-template.md`）：
- **Wave 1 — 契约与纯逻辑**：`shared/types` + 纯状态机/解析/策略模块 + `tests/*.test.mjs`（先红后绿）。
- **Wave 2 — 主进程域与 IPC 五步闭环**：`main/<domain>/` + `ipc/<domain>Ipc.ts` + `preload/api/` + `preview/` + `piDeckApi` 快照 + 边界/迁移/故障测试。
- **Wave 3 — 渲染层与视觉验收**：切换加载 **`pideck-ui-feature`**（有交互分歧先出单文件 HTML 原型，再接 `ui-shadcn`、四组 i18n、`npm run build:fast` + Playwright 截图自查）。
- **并行核对**：凡 PiDeck 自己重写了 pi / DSH 规则（模板、frontmatter、命令分发、投影等），同步加载 **`pideck-upstream-parity-review`** 做上游对拍。

**测试纪律与 VM 沙箱三陷阱**：
- 加载生产 TS 模块使用 `tests/helpers/loadTsCommonJs.mjs` 或 `tests/helpers/createTsSandbox.mjs`（禁止手写 `vm` 加载器）。
- **跨 Realm 三陷阱**：① `node:assert/strict` 的 `assert.deepEqual` 校验原型相等，VM 返回的数组/对象需 `[...arr]` 或 `JSON.parse(JSON.stringify(x))` 归一后再断言；② `createTsSandbox.mjs` 未默认注入宿主 `Error` / `structuredClone` / `btoa` / `atob`（`assert.rejects(..., Error)` 易失配）；③ VM 脚本不支持 `import.meta.url`（需用 `loadTsCommonJs` 的 `rewriteSource`）。
- 测行为不测实现；**禁止新增 `readFileSync("src/...")` 只读源码契约测试**（`npm run check:test-shape` 会拦）。

## 5. 验证门禁与文档回写

门禁命令直出，禁止管道吞退出码（PowerShell 5.1 用 `;` + `$LASTEXITCODE`）：

```bash
npm run typecheck
npm run check:ipc-wiring
npm run check:file-size
npm run check:test-shape
npm run check:hooks
node --test tests/<相关>.test.mjs tests/unifiedApi*.test.mjs
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

- 并行脏工作树下勿跑全仓 `npm run format`；`npm run check:format` 红灯落在非本任务文件时按基线归属说明。
- 跨域大改或合并前跑全量 `npm test`；涉及 Electron IPC / 真实渲染 / 窗口行为时，**先 `npm run build:fast`** 再跑对应 `npx playwright test e2e/<相关>.spec.ts`。
- 新增公共契约、持久迁移或维护域时，同步更新对应 `docs/*.md`（含 `Status:` 行与日期）和 `docs/README.md`；新计划完成后及时归档到 `docs/archive/`。
- 收尾：汇报改动文件、能力矩阵落地情况、测试与门禁结果、已知风险/后续 wave，停手等用户决定是否提交。
