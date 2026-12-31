# AGENTS.md

PiDeck（NSH 原生桌面版）每次会话注入本文，仅放铁律与路由，限 **120 行 / 8KB**。场景规则写进 docs 并加路由，注明触发、动作与验证，及时删除失效引用。
本项目只维护根这一份 `AGENTS.md`，不在子目录生成规则文件；`~/.pi/agent/AGENTS.md` 的通用规则（中文、先读后改、最小改动、专用工具优先）仍然生效，冲突时以本文件为准；与代码实际类型/API 冲突时以代码为准。

## 项目

PiDeck NSH 是基于 [Native Shell](https://nsh.dev)（NSH 0.12）的原生桌面工作台，应用代码位于 `nsh-app/`（旧 Electron 版本在 `dev` 分支维护，本 worktree 通过 `sparse-checkout` 聚焦 NSH）。

- 栈：QuickJS TSX（signal 驱动原生视图，`nsh/base`、`nsh/desktop`、`nsh-icon-lucide`）+ Rust nshm（`nsh-app/ext/pideck-core`）+ 内嵌移动 Web（`nsh-app/mobile-web/`）。
- 会话后端：`pi`（`pi --mode rpc` stdio JSON-RPC，主路径）与原生 ACP（外部 CLI stdio JSON-RPC，18 个预设 + 自定义 CLI）；支持从 13 类外部工具与 ACP `session/list` 只读导入历史会话。
- **职责边界**：Agent 行为、工具调用、会话读写、模型调用归后端；PiDeck 负责窗口、进程生命周期、工作区与会话浏览、文件/Git/终端/设置与移动 Web。TSX 不直接碰 Node 系统 API，长生命周期任务与系统能力统一走 Rust `pideck-core` 路由。

## 命令

以下命令均在 `nsh-app/` 目录下执行（Windows 需确保 `PATH` 包含 `%LOCALAPPDATA%\nsh\bin` 与 Rust `cargo`）：

| 场景 | 命令 |
|------|------|
| 类型与 Rust 编译检查（每次改动后） | `nsh check`（离线加 `--offline`；纯 TS 检查 `npx tsc --noEmit`） |
| 针对性 UI / E2E 无头测试（日常必跑） | `nsh test <相关>.test.tsx` 或 `node scripts/test.mjs --only ui --filter "<关键字>"` |
| Rust 核心单测 / 路由测试 | `node scripts/test.mjs --only rust`（或 `cargo test --manifest-path ext/pideck-core/Cargo.toml`） |
| 全量门禁（check → rust → 全部 UI/E2E） | `node scripts/test.mjs` |
| Windows 原生布局 / 截图验收（独立隐藏桌面） | `node scripts/win-isolated-nsh.mjs test --offline --target windows --headless <目标>` |
| 本地启动桌面窗口 | `nsh run` |
| 本地热更新服务（Windows） | `node scripts/local-updater.mjs`（首次或改 Rust / 权限先跑 `base`） |
| 打包安装包 | `node scripts/package.mjs`（**非用户明确要求禁止全量打包**） |

- **门禁**：合并/交付前 `nsh check` + 改动涉及的针对性测试全绿；涉及 UI 改动按 `pideck-design` Skill 实际渲染、看截图并修复复验。禁止「先合再修」。
- **退出码**：门禁命令禁止用管道吞 rc（如 `nsh check | tail` 返回 tail 的 0）；需要时用 `set -o pipefail` 或重定向后查 `$?`。
- **bash 禁用管道**（`| tail` / `| grep` / `| head`）：rtk 包装下管道无 EOF 会挂死。要截取就直出或改用专用工具。

## 铁律

1. **严格遵守 TSX ↔ Rust 边界**：TSX 层禁止依赖 `node:fs` / `node:child_process` / `node:pty`；pi/ACP 进程、文件、Git、终端、索引与持久化全部经 `ext/pideck-core` 路由（`store.rs` ↔ `ui/api.ts`），协议与通道不扩成通用后门。
2. **只读兼容旧版数据与 pi 活跃会话**：不改写旧版 Electron `%APPDATA%\PiDeck`（`projects.json`、`session-catalog.json` 等）及 pi 正在使用的活跃 JSONL；NSH 自身写路径落在独立状态目录（`PIDECK_NSH_STATE_DIR`，默认 Windows `%LOCALAPPDATA%\PiDeck`），编辑/归档/删除走覆盖层与墓碑。
3. **遵守 NSH 响应式模型**：组件函数只执行一次，动态数据一律写 accessor（`() => wb.xxx()`），禁止在组件顶层缓存 signal 快照；`Each` 行内动态显示读取 signal 或将变化字段纳入 key；NSH 无 Fragment 支持。
4. **视觉与布局走共享令牌**：颜色、字号、间距、圆角、控件尺寸统一取自 `nsh-app/ui/theme.ts` 与 `nsh-app/ui/spacing.ts`（并同步 `nsh.json`），禁止散落硬编码色值或用窗口宽度推断中栏宽度。
5. **破坏性动作先确认**：删除/覆盖用户数据、连接外部系统、merge、发布、部署，先说明影响并取得授权；数据迁移 / schema / 公共契约变更先给实施计划。
6. **不自动提交**：只有用户明确说「提交 / commit / push」才执行 `git add`/`commit`/`push`；完成后总结并问一句。本条覆盖全局 `~/.pi/agent/AGENTS.md` 默认。
7. **不破坏并行 agent 的未提交工作**：只 `git add <本任务文件>`；禁止 `add -A/.`、`restore`/`checkout --` 非本任务文件、`git clean`、`reset --hard`、`stash`；并行期间不杀不认识的进程。
8. **测试随需求和契约演进**：任务内可更新、替换或删除过时测试；后端路由契约变化时同步更新 `nsh-app/ui/ShellPreview.tsx` 夹具；禁止仅为消红而弱化断言、跳过有效用例或迁就错误实现。

## 改动方法

- **先减后加**：动手前先找能删的复杂度；新增块与已有块结构相同（只差名字、字面量）时合并，不复制。
- **攻击前提**：同一前提下的两次修复挂在同一道门禁上，用一句话写下该前提、指出谁在承担不对称，然后删掉那段实现——不写第三次修复。
- **不焊新需求**：新需求与现有结构形状不符时，先问「它一开始就在我会建什么」，再分片交付。
- **造杠杆**：同一手工动作第二次，先手工做完一个单元，再让工具复现它。
- **可重入**：迁移、同步、热更新、落盘重跑一次或中途崩溃再跑，必须收敛到同一状态。

## 改动前先读（路由表）

| 改动涉及 | 先读 |
|---|---|
| NSH 总体架构、目录结构、边界规则、里程碑状态与踩坑 | `docs/nsh-rewrite-plan.md` 与 `nsh-app/README.md` |
| 任何 UI 页面、组件、主题、布局、动效 | `DESIGN.md`、`nsh-app/DESIGN.md` 与 `.claude/skills/pideck-design/SKILL.md`（改后按 Skill 渲染截图复验） |
| 产品定位、用户场景、设计边界与核心原则 | `PRODUCT.md` |
| 测试分层、E2E 驱动（`testing/e2e.ts`）、夹具契约、Rust 路由测试 | `docs/nsh-testing.md` |
| CI 门禁与跨平台发布 / 热更新流水线 | `.github/workflows/ci-nsh.yml` 与 `.github/workflows/release-nsh.yml` |

## 协作

- **日常开发与修复**：直接在当前 `nsh` 分支改动，先定位根因再修；验证通过后列出本任务改动与验证命令。
- **多 agent 并行**：按模块划 ownership，公共汇聚文件（`AGENTS.md`、`nsh-app/nsh.json`、`nsh-app/ui/api.ts`、`nsh-app/ui/workbench.ts`、`nsh-app/ext/pideck-core/src/store.rs`）避免并发写冲突。只读任务不受限。
- **收尾**：列出本任务产生的未提交文件与验证结果，停下等用户决定是否提交；不清理、不暂存、不评判他人的改动。
