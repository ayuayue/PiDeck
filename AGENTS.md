# AGENTS.md — PiDeck 代理工作指南

本文件适用于仓库中的编码代理及其子代理。以本次用户指令为先，遵守适用的仓库约束。目录级 `AGENTS.md` 细化上级约束。

## 开始任务

1. 核对分支、现有改动和并行工作路径。重叠时协调归属，保留其他任务的工作区与暂存区改动。[开发工作流](CONTRIBUTING.md#workflow)
2. 明确完成条件、受影响目标与最短验证路径。读相关包和同类实现，将改动限制在任务所需的路径。
3. 按改动选择下列资料，再沿用所属包的实现方式。

| 改动 | 先读 |
| --- | --- |
| 包依赖、桌面与客户端边界、会话和状态所有权 | [架构说明](ARCHITECTURE.md) |
| Go 实现、持久化、UI、文案、注册入口和测试 | [代码与测试规范](docs/CODING-STANDARDS.md) |
| NSGo 组件、布局、信号、无头 UI 或工具命令 | [仓库的 NSGo 技能](.pi/skills/nsgo/SKILL.md) |
| 设备环境、构建、嵌入和签名 | [开发与发布](docs/DEVELOPMENT.md) |
| 审查变更或准备 PR | [代码审查流程](CONTRIBUTING.md#code-review) |

## 仓库硬约束

| 编号 | 约束 | 判定方式 |
| --- | --- | --- |
| H1 | `internal/sessionimport` 与 `internal/workbench` 的所有 Go 文件（含测试）以 `//go:build` 排除 `js`、`android`、`ios`。通用桌面文件用 `//go:build !js && !android && !ios`。 | `TestDesktopBuildConstraints` 验证平台排除 |
| H2 | 依赖遵循架构表。新增包先说明边界与影响，同步 `ARCHITECTURE.md` 与 `internal/architecture/structure_test.go` 的 `dependencies`。 | `TestDependencyLayers` |
| H3 | 生产 Go 文件至多 800 行，测试文件至多 1000 行。超过 400 行且出现第二种职责时拆分。 | `TestSourceFileSize` 与职责审查 |
| H4 | 客户端通过 HTTP 使用宿主服务。`internal/client` 禁止依赖 `workbench`、`sessionimport`、SQLite、`os/exec` 或其他桌面能力。 | `TestDependencyLayers` 与桌面依赖审查 |
| H5 | 桌面代码不得进入 Web 产物。`webassets/site/` 由构建生成，禁止手改或提交。 | 内嵌 Web 构建的 12 MiB Brotli 预算与差异检查 |
| H6 | 磁盘、网络、子进程和长计算在 UI 线程外运行。结果通过 `cx.Post` 回到图，用户可感时长用 `cx.Now()`。 | 代码审查 |
| H7 | 每个事实只有一个所有者。`turn.running()` 决定运行状态，会话文件、配置和 pi 响应各自拥有对应数据。 | 状态所有权审查 |
| H8 | 保持外部格式与凭据语义兼容。变更前说明方案和影响并确认，改动带明确版本和迁移测试。 | [持久化与兼容](docs/CODING-STANDARDS.md#持久化与兼容) |
| H9 | 新增依赖先说明理由并单独确认。 | 差异检查 |
| H10 | 包以具体能力、协议或宿主为边界。禁止新增 `utils`、`common`、`helpers`、`models`、`global` 等通用包。 | 包边界审查 |

应用仅在自有目录写入会话。ACP 归档是投影，配置与会话写入通过现有存储层。删除用户数据前说明影响并取得确认。[状态与并发](ARCHITECTURE.md#state-and-concurrency)

## 验证与交付

- 按改动及直接受影响的调用方选择最窄验证。全仓检查、全量编译和全平台构建仅在本次任务明确要求时在本地执行。同一工作区内的 NSGo build/check/test 串行执行。[本地验证分级](CONTRIBUTING.md#local-verification)
- 行为改动补针对性回归。新增文案、设置或其他扩展项按入口更新相应实现、译文、测试和文档。[扩展点](docs/CODING-STANDARDS.md#扩展点) · [测试要求](docs/CODING-STANDARDS.md#测试)
- 用户可见行为、公共契约、配置语义或部署方式变化时同步相关用户文档与路线图。[路线图](docs/ROADMAP.md)
- 检查格式、差异与验证结果。按路径提交可独立验证、可回滚的改动并保留并行任务的改动。提交前排除 `dist/`、临时脚本和测试运行数据，清理本任务的临时产物。汇报验证结果、缺口与保留证据的位置。[开发工作流](CONTRIBUTING.md#workflow) · [提交约定](CONTRIBUTING.md#commits)

## 维护本文件

根 `AGENTS.md` 记录仓库级约束、验证入口和必读资料。规则写明适用范围、执行动作与判定方式。稳定的目录专属约束写入对应目录的 `AGENTS.md`。修改已有规则时更新其原文档并核对引用。
