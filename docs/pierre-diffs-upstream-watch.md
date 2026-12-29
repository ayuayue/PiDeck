# @pierre/diffs 上游巡检与能力对照

> **Status: Current（2026-12-28 核对；以代码与上游实时状态为准）**

> 配套脚本：`scripts/checkPierreDiffsWatch.mjs`（只读、约 3 秒、可重入）
> 配套单测：`tests/pierreDiffsWatch.test.mjs`
> 定时任务：「@pierre/diffs 上游更新巡检」（每天 10:00 本地时间，无发现自动静默）

## 1. 为什么需要这份账本

PiDeck 在 2026-12-28 用 `@pierre/diffs@1.7.3` 全量统一了文件查看/编辑与 Diff（`fc394f0e2`），
随后在库缺口上自建了三语汉化、只读/Diff 查找、行内批注与划选引用（`ceb0e3751`）。
上游的「代码折叠」仍在 PR / Issue 阶段，且其他自建能力也有对应的上游提案。
这份文档把「上游盯什么、当前装什么、缺什么、命中后怎么评」沉淀为可重复执行的流程，
避免每天由定时任务重新摸索。

## 2. 当前基线（2026-12-28 巡检快照）

- 已安装：`@pierre/diffs@1.7.3`（`package.json` 范围 `^1.7.3`，`package-lock.json` 锁定 1.7.3）
- npm `latest`：`1.7.3`（2026-12-08 发布）；无更新的稳定版
- 已发布但未采用：无
- 上游主线 `packages/diffs` 已合入但尚未发版的提交（巡检脚本自动按安装版本发布日筛选）：
  - `3b63d4e1` `[misc] Make Tests Faster... (#1454)`（2026-12-28）
  - `0e2e2a12` `feat(diffs): add blood and justfile language mappings (#1451)`（2026-12-27）
  - `c212667c` `fix(diffs): render unsupported languages as plain text (#1453)`（2026-12-27）
  - `a6e7b939` `fix(diffs): honor positional cache prefixes and strict parsing (#1440)`（2026-12-20）
  - `5fd8159e` `[diffs] Keep custom file headers mounted while scrolling (#1444)`（2026-12-18）
  - `b058642a` `[diffs] Unmount items pushed out of view by CodeView.setItems() (#1443)`（2026-12-18）
  - `b1114f8a` `fix(diffs): measure non-ASCII text through the DOM so carets align (#1427)`（2026-12-13）
  - `a29d9939` `[diffs] Keep non-Latin words whole in word diffs (#1390)`（2026-12-12）

### 2.1 长期跟踪项（脚本每次比对状态）

| 项 | 主题 | 当前状态（2026-12-28） | 与 PiDeck 关系 |
|---|---|---|---|
| PR #999 | `[diffs] add folding support` | open · 2026-10-20 更新 · 评论 8 · 评审 1 · 提交 15 | 为 `File` / `FileDiff` 增加 `folding: true`，编辑态与分栏/单栏均支持 |
| PR #1346 | `[diffs] Add host-defined folded line ranges` | open · 2026-11-26 更新 · 评论 2 · 评审 10 · 提交 1 | 宿主指定 `foldedRanges`（含 `onFoldToggle` / `renderFoldSeparator`），把任意行段折成一行 |
| issue #1146 | `Feature: host-defined folded line ranges inside a FileDiff` | open · 2026-12-20 更新 · 评论 4 | #1346 的提案来源；维护者尚未表态是否接受 |

### 2.2 当前相关开放 PR / Issue（按能力关键词命中）

- PR #1350：`feat(diffs): name added and removed lines for screen readers` → i18n（新增 `addedLine` / `removedLine` 文案键）
- issue #1378：`Feature: mark more than one line range as selected` → 划选引用 / 侧边提问
- issue #1347：`Feature: support full-width file-level annotations` → 行内批注与汇总

## 3. 能力对照表（上游更新 → PiDeck 自建实现）

| 能力 | PiDeck 当前实现 | 上游现状 / 可关注关键词 | 若上游补齐的评估要点 |
|---|---|---|---|
| 代码折叠 | 无（仅 Diff 未变化段由库原生折叠，`collapsedContextThreshold` / `expandUnchanged`） | PR #999（`folding`）、PR #1346（`foldedRanges`）、issue #1146 | 若合并并随版本发布：`PierreCodeEditor` / `CodeDiffView` 接入 `folding`；自建行段折叠需求优先用 `foldedRanges`，删除自写 DOM/虚拟化 workaround；跑 `tests/pierreDiffsSetup.test.mjs`、`tests/editor*.test.mjs` |
| 只读 / Diff 查找 | `src/renderer/src/components/app/PierreReadOnlySearchBar.tsx` + `src/renderer/src/utils/editorFindBridge.ts`（只读模式与 Diff 无原生查找面板） | `find and replace`、`renderSearchPanel`、`openSearch`、`read-only search` | 若库给只读 `File` / `FileDiff` 提供原生查找 API：删自建扫描与高亮，改接库搜索面板，保留 Ctrl+F 桥与 `tests/pierreReadOnlySearch.test.mjs` 行为 |
| 三语汉化 / i18n | `src/renderer/src/utils/pierreI18n.ts`（`DiffsMessageKey` 映射到 PiDeck 词典） | `i18n`、`DiffsMessageKey`、`translation`、新增文案键 | 每次升级后核对 `DiffsMessageKey` 是否新增键：补 `PIERRE_MESSAGE_KEYS`、三份 `rendererCopy` 词典、`tests/pierreI18n.test.mjs` 的 `EXPECTED_KEYS` |
| 行内批注与汇总 | `CodeReviewAnnotationCard.tsx` + `CodeReviewSummaryBar.tsx` + `code-review-annotations-atoms.ts`（基于 `lineAnnotations` / `renderAnnotation`） | `lineAnnotations`、`renderAnnotation`、`annotations`、`decorations`、`full-width annotation` | 若上游提供完整批注 UI / 多行注释 / 文件级批注：评估替换卡片与汇总条，保留 PiDeck 原子状态与 prompt 汇总格式 |
| 划选引用 / 侧边提问 | `EditorSelectionPill.tsx` + `pierreDiffsSetup.ts` 的 Shadow DOM 浮条（Scheme B） | `selection action`、`renderSelectionAction`、`selected line ranges`、`line selection` | 若上游选区浮条支持自定义动作/多行范围：替换 Shadow DOM 手写浮条，保留 PiDeck 动作回调与主题 |

## 4. 每日巡检流程（脚本已沉淀，不要每天重新探索）

1. 读安装版本：`package-lock.json` → `node_modules/@pierre/diffs/package.json` → `package.json` 兜底。
2. 并行请求（约 3 秒）：
   - npm registry `@pierre/diffs`（install-v1 精简 packument）：`dist-tags` 与版本列表；
   - GitHub Releases（`per_page=100`）：`diffs-v*` 发布说明；
   - GitHub `packages/diffs` 提交（`since` = 已安装版本的发布日期，排除 `chore: update @pierre/diffs` 版本号提交）；
   - 跟踪项 PR #999 / #1346、issue #1146 的状态快照；
   - 最近更新的 20 条开放 PR/Issue，过滤 bot 与 `test:`/`docs:`/`chore:`/`ci:` 标题，按能力关键词命中。
3. 与本地状态文件 `.pi/pierre-diffs-watch-state.json`（已 gitignore）比对，只报告：
   - 新发布的版本（含匹配的发布说明与能力标签）；
   - 新合入主线的 `packages/diffs` 提交（标注是否已随 latest 发布）；
   - 跟踪项状态/合并/评论/评审/提交数变化；
   - 相关开放 PR/Issue 新增或更新。
4. 无新增 → 首行只输出 `无发现`；有新增 → 输出固定小节（新版本 / 新增上游提交 / 跟踪项变化 / 相关开放 PR/Issue / 能力对应 / 建议）并原子更新状态。
5. 状态可重入：同一天重跑不会重复告警；`--all` 可强制输出当前完整快照，`--no-save` 不落盘，`--json` 供程序消费。

### 4.1 命令

```bash
node scripts/checkPierreDiffsWatch.mjs                # 日常巡检（写状态）
node scripts/checkPierreDiffsWatch.mjs --all          # 强制输出完整当前快照（写状态）
node scripts/checkPierreDiffsWatch.mjs --no-save      # 只检查不写状态（试跑）
node scripts/checkPierreDiffsWatch.mjs --json         # JSON 输出
node --test tests/pierreDiffsWatch.test.mjs           # 巡检脚本单测（不联网）
```

可选环境变量：`GITHUB_TOKEN`（提高 GitHub API 配额；未设置时脚本自动取本机 `gh auth token`，`gh` 未装/未登录则退回未认证 60 次/小时）、
`PIERRE_WATCH_STATE`（覆盖状态路径）。

## 5. 命中后的处理约定（供定时任务执行）

- **有新稳定版**：读发布说明 → 对照 §3 能力表 → 在 `docs/` 更新本账本基线 → 升级 `@pierre/diffs` → `npm run typecheck` → 跑 `tests/pierre*.test.mjs`、`tests/editor*.test.mjs`、`tests/codeDiffViewCapabilities.test.mjs`、`tests/fileEditorSaveSafety.test.mjs`；不自动提交，列改动等用户决定。
- **折叠 PR 合并**：确认是否已随版本发布；若已发布，评估用 `folding` / `foldedRanges` 替换或简化自建方案；未发布则等版本。
- **其他能力命中**：判断是「能力补齐可替换自建」还是「仅新增文案键 / 修复」；前者给出替换评估，后者只提示升级即可。
- **纯修复/语言映射提交**：仅在报告中列出，不单独升级。
- 每次报告只给增量，不重复历史项；首次运行（无状态文件）会输出当前全量快照，之后收敛为增量。
