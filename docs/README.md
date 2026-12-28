# PiDeck 文档索引与治理规则

> 本文件是 `docs/` 的唯一入口。**只列现行文档与活动计划；历史文档在 [archive/](archive/README.md)。**
> 文档由历代 AI 会话与人工共同维护：**代码与测试是事实，文档是意图/契约/记录**。带 `Status:` 行的是可信度最高的；没有状态行的按本文分类为准。

## 1. 文档状态与规则

| 状态 | 含义 | 放哪 |
|---|---|---|
| **Current** | 现行契约/指南，改代码前先读 | `docs/` 根 |
| **Active plan** | 正在执行或待执行的任务书 | `docs/` 根 |
| **Historical** | 已交付/已过期的计划、交接、评审、调研 | `docs/archive/` |
| **Archive index** | 归档清单与旧路径映射 | [archive/README.md](archive/README.md) |

规则：

1. 新文档首行必须有 `Status:`（Current / Active plan / Historical）与最后更新日期；没有状态的文档默认视为 Historical。
2. **完成后**的计划：状态改为 Historical，移入 `docs/archive/<category>/`，并在 archive/README.md 登记旧路径。
3. 只有满足以下全部条件才可**删除**：已完成/已废弃、无代码/测试引用、无其他文档链接、内容已被现行文档覆盖。
4. 被 `src/`、`tests/`、`scripts/` 引用的文档**保留原路径**（改路径必须同步改引用），本文标注“代码引用”。
5. 不要再把“计划”写成“现状”；现状只写进 Current 文档。

## 2. 现行文档（Current）

| 文档 | 用途 |
|---|---|
| [architecture.md](architecture.md) | 分层与跨层契约（shared / main / ipc / preload / renderer） |
| [config-environments.md](config-environments.md) | Pi 配置管理的环境模型（本机/SSH/WSL）、能力矩阵与切换契约 |
| [host-boundaries.md](host-boundaries.md) | pi ↔ PiDeck 通道边界与例外 |
| [engineering-standards.md](engineering-standards.md) | 代码/测试/安全/兼容标准 |
| [electron-playbook.md](electron-playbook.md) | 窗口、preload、打包、原生模块 |
| [../DESIGN.md](../DESIGN.md) | 设计语言与视觉规范（The Ink Workbench：色板、四档字号、阴影配给、组件原则） |
| [ui-and-css.md](ui-and-css.md) | Tailwind / CSS 双轨 / 标题栏热区 / 主题皮肤 / 壁纸透明契约 |
| [maintenance-domains.md](maintenance-domains.md) | 领域维护手册（改到哪读哪） |
| [unified-api.md](unified-api.md) | `piDeckApi` 统一门面契约 |
| [pi-compatibility.md](pi-compatibility.md) | pi 版本兼容矩阵与上游差异 |
| [pierre-diffs-upstream-watch.md](pierre-diffs-upstream-watch.md) | @pierre/diffs 上游更新巡检流程、能力对照与每日定时任务说明 |
| [acp-compatibility.md](acp-compatibility.md) | ACP 第三方 CLI 兼容性账本（基线、审计矩阵与实测） |
| [host-plugins.md](host-plugins.md) | 宿主插件机制 |
| [host-plugin-dev-guide.md](host-plugin-dev-guide.md) | 宿主插件开发指南 |
| [project-location-architecture.md](project-location-architecture.md) | 本地/SSH/WSL 位置模型 ADR（**Proposed**，未实现部分未定） |
| [remote-host-root-pooling-adr.md](remote-host-root-pooling-adr.md) | 同主机多 root 池化 ADR（测量 + 方案；默认关闭的池化路径已实现，真机验收未做） |
| [remote-wsl-verification-log.md](remote-wsl-verification-log.md) | SSH/WSL 功能收敛的验证证据（现行台账） |
| [remote-acceptance-55dd5b702.md](remote-acceptance-55dd5b702.md) | 检查点 55dd5b702 独立验收：四焦点复核、Linux 证据、真实 SSH 方案、旧文档同步 |
| [ci-linux-known-failures.md](ci-linux-known-failures.md) | Linux CI remote/SSH 清零记录、21 文件硬门禁与跟踪边界 |
| [e2e-known-failures.md](e2e-known-failures.md) | 未进 CI 的 e2e 已知失败清单 |
| [process-group-implementation-contract.md](process-group-implementation-contract.md) | 过程组冻结契约（已实现） |
| [jump-window-anchor.md](jump-window-anchor.md) | 时间线锚定窗口的状态约束 |
| [long-body-scroll.md](long-body-scroll.md) | 长正文滚动排版与阅读位置约束 |
| [release-process.md](release-process.md) | 发版流程 |
| [release-test-shape-exceptions.md](release-test-shape-exceptions.md) | `check:test-shape` 基线例外 |
| [data-migrations.md](data-migrations.md) | 持久数据迁移索引 |
| [ai-assist.md](ai-assist.md) | AI issue/PR 协助工作流 |
| [development-loop-evaluation.md](development-loop-evaluation.md) | 自动化开发闭环选型：Magpie / DBX 实例、审核试验、原生与插件边界（调研，未实施） |
| [pr-merge-gate.md](pr-merge-gate.md) | 社区 PR 合并门禁、安全红线、回归复盘（首筛脚本 `scripts/prGate.mjs`） |
| [dsh-remote-contract.md](dsh-remote-contract.md) | DSH Typert Remote 集成契约 |
| [dsh-0.2.0-migration.md](dsh-0.2.0-migration.md) | DSH 0.2.0 增量契约（与上文叠加；V3→V4 与回退边界仍现行） |
| [pideck-mcp.md](pideck-mcp.md) | PiDeck 本机 MCP 服务说明 |
| [agent-memory.md](agent-memory.md) | 智能体长期记忆（stdio MCP 服务器、三后端挂载、DSH 待办） |
| [RELAY.md](RELAY.md) | 自有域名中继（固定地址）配置与说明 |
| [web-prompt-templates.md](web-prompt-templates.md) | Web API 只读 `/api/prompt-templates` 契约 |
| [cloud-sync-testing-guide.md](cloud-sync-testing-guide.md) | 云同步全链路测试指南 |
| [timeline-manual-qa.md](timeline-manual-qa.md) | 时间线翻页/刻度跳转的真机验收清单（每次打包前照做） |
| [catalog-cold-start-measurement.md](catalog-cold-start-measurement.md) | Catalog 冷启动分段测量方法（opt-in） |
| [performance-audit.md](performance-audit.md) | renderer 压缩与性能审计记录 |
| [memory-optimization.md](memory-optimization.md) | 内存优化与长稳验收记录（未验收通过） |
| [git-panel-component-parity.md](git-panel-component-parity.md) | GitPanel / RemoteGitPanel 组件 parity 与合并门禁 |
| [browser-element-annotation-research.md](browser-element-annotation-research.md) | 内置浏览器「元素批注并提问」调研与 MVP 落地差异 |
| [ssh-config-management-plan.md](ssh-config-management-plan.md) | SSH 配置与资源管理补齐（已完成，被 `host-boundaries.md` 引用） |
| [remote-sftp-evaluation.md](remote-sftp-evaluation.md) | 远程文件管理 SFTP 接入调研与实施建议（结论：采用；未接入生产） |

## 3. 活动计划（Active plan）

| 文档 | 状态 |
|---|---|
| [mega-file-split-plan.md](mega-file-split-plan.md) | 巨文件拆分总方案（Wave 0 门禁已落地，W1–W11 排期见文内） |
| [ui-commercialization-plan.md](ui-commercialization-plan.md) | Wave 1–7 已落地；剩余项按文中标记 |
| [acp-permission-levels-plan.md](acp-permission-levels-plan.md) | ACP 权限档位对齐：W1–W3 已实施，仅 W4 待补 |
| [acp-replay-batching-plan.md](acp-replay-batching-plan.md) | ACP 重放卡顿：先测量再改，分「增量尾部 → 窗口化 → 分块投递」三阶段；未实现 |
| [gtd-inbox-plan.md](gtd-inbox-plan.md) | GTD 收件箱（#546）：阶段 1 后端/IPC 已落地，UI 未做 |
| [rebind-ui-design.md](rebind-ui-design.md) | 重新绑定主机（rebind）UI 设计稿（未实现） |
| [wsl-project-in-distro-io-plan.md](wsl-project-in-distro-io-plan.md) | WSL 项目 IO 走发行版内执行（Wave 0 已合入，Wave 1a 待真机验证） |
| [remote-text-and-session-io-plan.md](remote-text-and-session-io-plan.md) | 远端文本编辑与长会话维护方案（阶段一/二已实施） |
| [remote-sftp-phase-1-plan.md](remote-sftp-phase-1-plan.md) | 远程 SFTP Phase 1：流式传输与安全提交 |
| [remote-sftp-phase-2-plan.md](remote-sftp-phase-2-plan.md) | 远程 SFTP Phase 2：有界目录读取迁移 |
| [remote-file-tree-and-git-unification-plan.md](remote-file-tree-and-git-unification-plan.md) | T1–T9 分片已交付；当前事实/保留项见 §10.7/§10.8 |
| [project-panel-service-seam-adr.md](project-panel-service-seam-adr.md) | Phase A 已落地、A0 纯 stat 已修；S 契约已冻结（并行交接 §8.2），B 的 UI 迁移待 F/G |
| [remote-project-parallel-handoff.md](remote-project-parallel-handoff.md) | 远程多项目并行入口：A0/P/S/T 已整合（§8），S 契约冻结、F/G 可开工、V 未核验；含基线同步（§8.4）与可复制提示词 |
| [remote-access-plan.md](remote-access-plan.md) | 远程/多设备访问对标 t3code：A 身份与幂等、B 路由与重连、C 自建 relay；A/B 纯开发，C 需账号 |
| [skill-sedimentation-plan.md](skill-sedimentation-plan.md) | 技能沉淀（Skill Sedimentation）提案制设计方案（Draft，基于 skill-sedimentation-research.md，待评审按 Wave 实施） |

## 4. 代码/测试引用与归档

本轮归档已把 `src/`、`tests/`、`scripts/`、`e2e/` 里指向历史文档的路径同步改到 `docs/archive/`，并在移动后校验了所有站内 Markdown 链接（仅余 3 条外部仓库链接，均不在本仓库）。

**保留在根的历史文档**（因测试、源码或现行文档引用路径，暂不移动；均应视为历史勘界图/检查点）：

- [markdown-image-rendering-plan.md](markdown-image-rendering-plan.md)（`tests/localImageWhitelist.test.mjs` 读取）
- [virtualization-audit.md](virtualization-audit.md)（`tests/scrollContainerGuard.test.mjs` 读取）
- [main-index-split-plan.md](main-index-split-plan.md) / [app-tsx-split-plan.md](app-tsx-split-plan.md) / [agent-manager-split-plan.md](agent-manager-split-plan.md)（已被 `mega-file-split-plan.md` 取代，保留作历史勘界图；`tests/agentStartupDiagnostics.test.mjs` 等引用）
- [remote-release-readiness.md](remote-release-readiness.md)（`tests/remoteChannelGate.test.mjs` 与 `remote-acceptance-55dd5b702.md` 引用）
- [remote-ui-unification-wave-3-plan.md](remote-ui-unification-wave-3-plan.md) / [review-remote-wave3.md](review-remote-wave3.md)（`src/main/files/DirectoryIgnore.ts` 与 `rebind-ui-design.md` 引用）

如果以后要移动上述文件，必须同时更新引用路径；改完可一起归档。

**2026-12-26 归档**（已完成/已过期且零代码引用）：`release-0.13-readiness.md`、`release-0.14-readiness.md`、`release-0.14.1-readiness.md`、`release-0.14.4-readiness.md`、`mac-isolated-upgrade-test.md`、`git-panel-phase-c-plan.md` → `docs/archive/plans/`；`cloud-sync-research.md` → `docs/archive/research/`。

**2026-11-02 归档**（状态行已过期、内容已交付或被取代）：`ui-unification-plan.md`（Wave 0–4 全部完成，标准已进 `DESIGN.md`）、`root-pooling-handoff.md`、`v-review-2026-10-31.md`。

## 5. 归档（Historical）

- 归档清单与旧路径映射：[archive/README.md](archive/README.md)
- 已删除（无引用、内容已覆盖）：`remote-merge-to-dev-plan.md`、`mcp-page-refresh-plan.md`
- 2026-11-02 清理零引用素材（全仓库含 docs-site / archive / e2e / scripts 均无引用）：`docs/images/` 下 7 张旧截图、`docs/prototypes/` 2 个 HTML 稿、`docs/mockups/` 5 个效果稿（`process-group-scroll.html` 被过程组契约引用，保留）

## 6. 关于“文档是怎么来的”

这些文档多数由历代 AI 会话按“读代码 → 写计划 → 执行 → 再写交接”的节奏生成，**计划/意图/现状常常混在一起**，且执行后没有回写状态。治理原则：

- 读文档先看 `Status:`；没有状态就当历史；
- 任何“已实现/已修复”必须有代码位置或验证记录；
- 新计划落文档前先查重，完成后必须归档，不再新增“一次性总结”。
