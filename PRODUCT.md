# Product

<!-- impeccable:product-schema 1 -->

## Platform

desktop

## Users

- **单人开发者（主要）**：同时在本机多个项目目录里跑 pi 或 ACP 编码会话，需要在一个原生窗口里切项目、翻会话历史、看文件与 Git 状态、跑终端，而不是多开终端窗口。
- **Agent 重度玩家**：同时使用多个后端（pi 与多款原生 ACP CLI）、多模型、多思考档位与外部会话导入，愿意细调权限策略、主题与界面插件。
- **小团队 / 工作室**：多人共用一套项目目录与协作习惯，需要可搜索、可恢复、可导出、可追溯的会话历史作为协作凭证，并偶尔通过内置移动 Web 远程查看或续聊。

## Product Purpose

把本地编码 Agent 装进轻量、快速的原生桌面工作台。PiDeck 负责窗口、进程生命周期、多项目与会话浏览、全文内容搜索、文件/Git/终端/设置与移动 Web；Agent 行为、工具调用、会话读写、模型调用交给后端。成功同时包含四件事：日常不再多开终端；成为 pi 生态顺手的原生桌面端；让不熟 CLI 的人也能无门槛用上本地编码 Agent；与旧版 PiDeck 及主流外部编码工具的会话资产平滑衔接。

## Positioning

不是 pi 的分支，也不复刻 pi。PiDeck NSH 是基于 Native Shell（Rust 宿主 + QuickJS TSX）的轻量原生桌面外壳，通过 `pi --mode rpc` 与原生 ACP 协议驱动多个本地编码 Agent，把多项目管理、会话时间线、历史搜索、文件/Git/终端抽屉、设置与远程移动 Web 整合成原生桌面体验；pi 的能力与会话文件仍由 pi 原生提供，PiDeck 不劫持、不改写。pi 是主路径，原生 ACP 是一等支持，不是降级兜底。

## Operating Context

- 用户在本地已有多个代码仓库，Agent 直接在这些目录里工作。
- 会话来源涵盖 pi 原生 JSONL、原生 ACP 归档（含 `session/load` 历史重放与 `session/list` 发现导入），以及 13 类外部工具（Codex CLI、Claude Code、Cursor Agent、OpenCode、Kimi Code/Work、CodeBuddy、MiniMax Code 等）的只读扫描与导入。
- 桌面三栏工作台长期同时承载：左侧「活动 / 聊天 / 项目」导航与全文搜索、中间项目总览或对话时间线与输入框、右侧可开合抽屉（文件 / Git / 终端 / 上下文），配合系统托盘速控与桌面通知。
- 支持内置局域网/远程移动 Web，便于在手机或浏览器查看与操作同一工作区。
- 发行渠道 GitHub（`v1.x.y` 正式版、预发布版与签名代码热更新），覆盖 Windows / macOS / Linux 安装包。

## Capabilities and Constraints

- 后端矩阵：`pi`（`pi --mode rpc`，主路径）与原生 `acp`（18 个官方/社区预设 + 自定义 CLI，支持交互式权限审批与 `session/load` 历史重放）。
- 技术栈：NSH 0.12（Rust `ext/pideck-core` + QuickJS TSX，`nsh/base`、`nsh/desktop`、`nsh-icon-lucide`）+ 内嵌 `mobile-web/`。
- 视觉与交互：遵循 Ink Workbench 设计系统（`DESIGN.md`、`nsh-app/DESIGN.md`），提供「界面插件」（亮白色/亮色/羊毛纸/暗色主题；关闭/一般/极致三档动效，尊重系统减少动态效果设置）。
- 边界与数据安全：TSX 不直接访问 Node 系统 API，全部经 `pideck-core` 路由；只读复用旧版 Electron `%APPDATA%\PiDeck` 与 pi 活跃 JSONL，不改写原文件；NSH 独立状态写入 `%LOCALAPPDATA%\PiDeck`（macOS/Linux 为对应应用数据目录），重命名/归档/删除采用覆盖层与墓碑机制。
- 当前状态：NSH 重构版（`nsh-app/nsh.json` v0.1.0），核心工作台、Git、终端、ACP、导入、托盘、通知、界面插件与本地热更新链路已可用。
- 已知未决：跨平台签名发布全链路验收、完整 PTY 与更多语言支持待后续里程碑推进。

## Brand Commitments

- 名称 PiDeck = pi desktop，品牌标识为 PD 字标（`nsh-app/assets/pideck-mark-*.svg`、`pideck-app-icon.png`）。
- 开源，MIT。
- 中文优先，表达直接、务实、克制。
- 视觉克制：单色墨阶 + 品牌强调色，无渐变装饰、无玻璃拟态、无彩色图标墙。

## Evidence on Hand

- 品牌与图标资产：`nsh-app/assets/pideck-app-icon.png`、`nsh-app/assets/pideck-app-icon.svg`、`nsh-app/assets/pideck-mark-light.svg`、`nsh-app/assets/pideck-mark-dark.svg`。
- 设计与验收规范：`DESIGN.md`、`nsh-app/DESIGN.md`、`.claude/skills/pideck-design/SKILL.md`。
- 测试与能力基线：`docs/nsh-rewrite-plan.md`、`docs/nsh-testing.md`、`nsh-app/README.md`。
- 不存在且不得编造：用户评价、客户 logo、性能基准、定价页、部署案例。

## Product Principles

1. **真相源归后端**：pi 优先，ACP 原生接入；PiDeck 只做原生桌面外壳，不复制 Agent 语义。
2. **本地优先与只读兼容**：项目路径、代码、消息与会话内容不出本机；旧版数据与 pi 活跃 JSONL 只读不破坏。
3. **多项目是一等场景**：任何界面都要能同时服务 N 个项目与后台并行会话，而不是围绕单个仓库设计。
4. **同一功能两个深度**：新手零配置开箱可用，重度玩家能细配后端、权限、主题与工作流，不为简化砍掉可配置项。
5. **会话可追溯**：历史必须可搜索、可恢复、可分叉、可导出、可导入，且不因 PiDeck 的操作被损坏。
