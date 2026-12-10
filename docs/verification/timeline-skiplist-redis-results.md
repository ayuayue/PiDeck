# 时间线重构验证结果（最近一次）

工作目录：`C:/Users/15066212pp/src/PiDeck/jump-rw2`

## 门禁

```
npm run check:all   → exit 0（格式 / IPC 接线 / 文件大小 / jump-ids / lean-build / typecheck 全过）
```

文件大小：`src/main/pi/SessionHistoryReader.ts` 1471 行（等于基线，无净增长）；新逻辑在
`src/main/indexing/sessionPositionIndex.ts`、`src/main/indexing/orderedIndex.ts`、`src/shared/indexing/skipList.ts`。

## 单测

```
npm test            → tests 18559 / pass 18189 / fail 0（exit 0）
```

覆盖本次改动的用例：`skipList`、`orderedIndex`、`timelineIndex`、`timelineStore`、`outlineRailOrder`、
`outlineTurnCountParity`、`turnPageStart`、`turnPageStartBackwardScan`、`turnRenderWindow`、`jumpPageRequest`。

## 动态测试（Playwright + 真实 Electron）

```
npx playwright test e2e/mid-gap-paging.spec.ts e2e/jump-far-unloaded.spec.ts e2e/timeline-scroll-sweep.spec.ts \
  e2e/session-scroll-anchor.spec.ts e2e/timeline-gobottom-lock.spec.ts e2e/session-search-jump.spec.ts \
  e2e/timeline-jump-rail-bump.spec.ts e2e/rail-count-match.spec.ts
```

- 并行（默认 2 workers）：24 passed / 1 failed。失败项 `session-scroll-anchor.spec.ts:150` 在 4.2s 内失败，
  单跑与串行复跑均通过（并行资源竞争，非语义失败）。
- 串行复核：`npx playwright test e2e/session-scroll-anchor.spec.ts --workers=1` → 6 passed，exit 0。
- 滚动到顶的真实证据：`timeline-scroll-sweep` 输出 `[top] reach=true top=0 view=734`（浏览器原生锚定版本是 `reach=false top=2605`）。
- 刻度与轮次同源：`rail-count-match` 输出 `{"ticks":31,"hasLine":true,"lineText":"40 轮","turns":40}`。

## 已知失败（非本次引入）

- `e2e/agent-flow.spec.ts:208 queued prompt can be discarded`：第二条消息没有进入排队区。
  基线验证：`git stash push -u` 后在 HEAD 上重新 `npm run build:fast` 并单跑该用例，仍然失败（同一断言）。
  结论：既有失败，与本轮时间线改动无关，未修。

## wish-machine（用户愿望机制目录）

```bash
cd C:/Users/15066212pp/AppData/Roaming/PiDeck/chat-workspace/wish-machine
python -m pip install "langgraph-checkpoint-sqlite>=3.1,<4"   # requirements.txt 里已声明但未安装
python -m pytest asp_bdi -q      # 130 passed
node checks/asp-bdi-check.mjs    # 130 passed, 6/6 通过
```
