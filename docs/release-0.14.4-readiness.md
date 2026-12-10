# v0.14.4 发布准备记录

> 2026-12-10，Electron `dev`。这是候选验收记录，未合并 `main`、未打 tag、未创建 Release。

## 候选范围

- `6dd806a` 将应用及 lockfile 升至 `0.14.4`，同步中英文 CHANGELOG、README、文档站和五个工作流的版本选项。DSH runtime 保持 `0.2.1-rc.5`。
- 本版包含原生 Codex App Server 会话；需用户自行安装并登录 Codex CLI，不接管凭据或自动安装。
- `8e78b90` 修复 Windows 门禁发现的启动事件、Codex 品牌、会话 atom 依赖和 sidecar 构建契约测试。
- `a957e57` 修复 [#700](https://github.com/ayuayue/PiDeck/issues/700) 的向新翻页：有界分批读取、续页不跳过未读内容、恢复阅读位置，并加入约 35 MB 两轮 Electron 回归。该 issue 提到的 32 MiB RPC 丢帧不是这次修复的一部分；不提前关闭。
- [#681](https://github.com/ayuayue/PiDeck/pull/681) 仍未合并。不能把其中的时间线改动算入本次发行。
- 本机用当前源码重建 Electron 与 DSH 归档后，核心 E2E 加 35 MB 回归为 12/12。首次 DSH 冒烟失败时曾扫到真实用户会话；显式隔离 Electron home 后索引为空，Pi / ACP / DSH 均完成两轮。首次串行预检总时限不足，改为低并发 60 分钟并保留 CI 的逐测试超时。

## 验收清单

| 门禁 | 核对方法 |
| --- | --- |
| 本地完整 preflight | 核对 `release-preflight/` 报告中的候选 SHA，typecheck、全量单测、格式、发布一致性全部通过 |
| 核心 E2E 与大会话回归 | 重建 `out/` 和本平台 DSH runtime 后运行 [发版核心集](release-process.md#打包验证)及 `e2e/timeline-dense-history.spec.ts` |
| Linux remote/SSH | 最终候选 SHA 对应的 GitHub `CI / Linux unit tests (remote/SSH)` 必须成功；早期提交的成功不能替代 |
| Windows 单测与 NSIS | 在同一候选运行 Windows 单测，使用 `build-windows.yml` 的 `smoke=true` 实际安装 x64 版本并验证核心链路 |
| macOS 签名、公证 | 使用 `build-macos.yml` 的 `require_notarization=true` 验证候选的 arm64 / x64；仅上传 Actions 制品 |
| 真机流程 | 按 [时间线清单](timeline-manual-qa.md) 核对，另做目标平台安装、外部供应商和适用的 SSH/WSL、macOS 局域网/TCC 验收。自动化不证明这些外部链路 |

只在当次候选的门禁均有结果后确认可正式发布。合入 `main` 前重新预演树差异；若出现应用代码或依赖变化，则重验变更后的候选，不沿用旧证据。
