# 时间线重构验证结果（最近一次）

工作目录：`C:/Users/15066212pp/src/PiDeck/jump-rw2`
基线：已合入 upstream `dev`（25b5597ce），分支 `fix/timeline-run-identity-20261203`（PR #681）。

## 门禁

```
npm run check:all   → exit 0
```

含：package.json / IPC 接线 870 通道 / 测试形态 / 滚动容器 / hooks / 格式 / 文件大小（SessionHistoryReader 1471 行 = 基线）/ 版本不低于基线（0.14.4）/ 扩展与技能清单 / jump-ids / lean / typecheck。

## 单元测试

```
npm test → tests 18613 / pass 18242 / fail 0（exit 0）
```

覆盖本次重构：`skipList`、`orderedIndex`、`timelineIndex`、`timelineStore`、`turnPageStart`、`turnPageStartBackwardScan`、
`turnRenderWindow`、`outlineTurnCountParity`、`browsePinFallback`、`sessionRuntimeUi`、`sessionCatalogSelectors`。

## 性能基准（可复跑）

```bash
node scripts/bench-timeline-index.mjs 20000
# 条目 20000，定位 20000 次，取页 2000 次（每页 15 条）
# 按 id 定位      旧 517.6ms  新 13.6ms  快 38.1x  命中 20000/20000
# 定位 + 取页      旧  84.9ms  新 13.5ms  快  6.3x  条目 29994/29994
```

旧 = 数组 `indexOf` + `slice`；新 = `SkipListIndex.scoreOf` + `rangeByRank`（渲染层与主进程顺序表同一套实现）。

## 动态测试（真实 Electron，模拟人操作）

```bash
npx playwright test e2e/mid-gap-paging.spec.ts e2e/jump-far-unloaded.spec.ts e2e/session-scroll-anchor.spec.ts \
  e2e/timeline-gobottom-lock.spec.ts e2e/session-search-jump.spec.ts e2e/timeline-jump-rail-bump.spec.ts \
  e2e/rail-count-match.spec.ts --workers=1
# 20 passed / 0 failed（exit 0）
```

覆盖：缺口中间补页、远距离未加载轮跳转、跨会话恢复历史视口、底部锁定、搜索命中落位、刻度条键盘操作与计数同源。

```bash
npx playwright test e2e/timeline-scroll-sweep.spec.ts --workers=1
# 3 passed / 2 failed
#  x 从最上面一路翻到最下面（偶发）
#  x 从最下面一路翻到最上面 —— 向上第 N 步：正在读的行被挪 41px（判据 ≤ 20px）
```

**未完成**：向上逐页补历史时偶发 41px 位移（判据 20px）。恒定 41px，疑似「插入内容与缺口占位同高度相抵」，
总高不变导致高度差量不到。已尝试并撤回三条路线（见 `decisions.jsonl`）：上滚期间也补偿、浏览器原生
`overflow-anchor` 接管、无钉行时用可见行锚点补偿。保留的一条（复用 MessageScroller 几何订阅，让尺寸变化帧越过
「跳转中不补」）把该类失败从 3 项降到 1-2 项。

## 已知失败（非本次引入）

- `e2e/agent-flow.spec.ts:208 queued prompt can be discarded`：第二条消息没有进入排队区（`.queued-track` 不出现）。
  基线证据：把本 PR 改动全部 `git stash` 后在改动前的提交上重新 `npm run build:fast`，同一用例仍然失败。
