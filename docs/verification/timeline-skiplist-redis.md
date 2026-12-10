# 时间线底层重构：跳表 + Redis + 虚拟滚动 + 滑动窗口

结论：会话时间线的「第几条」这份顺序，从数组线性扫描换成跳表（`SkipListIndex`），可选写穿 Redis ZSET；
渲染窗口换成固定轮次滑动窗口 + 虚拟滚动。跳转、向下滚、向上滚三类操作由 Playwright 在真实 Electron 里驱动验证。

## 1 结构（谁负责什么）

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 有序结构 | `src/shared/indexing/skipList.ts` | Redis ZSET 语义的跳表：`add/remove/scoreOf/rankOf/at/rangeByRank/rangeByScore/asLookup`，O(log n) |
| 跨进程镜像 | `src/main/indexing/orderedIndex.ts` | 本地跳表读 + Redis 写穿（ioredis），状态 off/connected/degraded，失败不影响读写 |
| 会话顺序镜像 | `src/main/indexing/sessionPositionIndex.ts` | 每个会话一份 ZSET（`pideck:session:<path>:pos`），最多留 32 个会话句柄 |
| 时间线索引 | `src/shared/timeline/timelineIndex.ts` | run 边界、`positionOfId`、`sliceRunWindow/sliceTailWindow/sliceAroundRun` |
| 时间线存储 | `src/shared/timeline/timelineStore.ts` | `TimelineStore`：`tailWindow/clampWindow/moveWindow/windowAroundRun/slice*`，固定轮次滑动窗口 |
| 渲染窗口 | `src/renderer/.../turnRenderWindow.ts`、`virtualTimelinePolicy.ts` | 读 `TimelineStore` 算可见窗口与虚拟滚动区间 |
| 刻度条 | `src/renderer/.../outlineRailTicks.ts` | 每条 user 一个刻度，跳表索引同源排序 |
| 主进程顺序表 | `src/main/pi/sessionReader/sessionDisplayPaging.ts` | `indexActiveMessages` 用跳表建 `e:<entryId>` / `m:<messageId>` → 序号，`.get/.has/.size` 形态不变 |
| 读入口 | `src/main/pi/SessionHistoryReader.ts` | 索引重建后把顺序发布到 `sessionPositionIndexes`（缓存命中是空操作） |

降级契约：没配 `PIDECK_REDIS_URL` 时镜像为 `off`（这是默认形态，不算降级）；配了但连不上/写失败为 `degraded` 并带原因；
读路径永远走本地跳表，Redis 只共享顺序。

## 2 用户报告的问题 → 判据 → 证据

| 现象（原话） | 根因 | 判据（可核对） | 证据 |
| --- | --- | --- | --- |
| 向上滚不加载中间层、连保底按钮都不出现，断轮 | 缺口窗口只按已加载的最早轮裁剪，上滚时刻没有补页触发 | 从底部一路滚到顶部，中间每一段未加载区都被补上，最终 `scrollTop === 0` | e2e `timeline-scroll-sweep`「从最上面一路翻到最下面」日志 `[top] reach=true top=0` |
| 向下滚不加载中间层，断轮 | 同上，向下时窗口右边界不含缺口 | 同上，反向覆盖 | e2e `timeline-scroll-sweep`、`mid-gap-paging` |
| 跳很前面的未加载轮次跳不过去 | 跳转目标不在已加载窗口时没有按目标轮次取页 | 跳到第 1 轮、跳到远距离未加载轮都能落位 | e2e `jump-far-unloaded.spec.ts` |
| 刻度条轮次乱、goal 消息总在最后 | 轮次口径把「连发的 user」并成一轮，刻度与轮次两套算法 | 每条 user 一条刻度、一轮；`countUserTurns` 与导轨并集大小相等 | 单测 `outlineTurnCountParity`、`turnRenderWindow`、`turnPageStart`、`turnPageStartBackwardScan` |
| 搜索命中落位 | 命中的 entry 不在窗口内 | 命中后视口停在目标轮 | e2e `session-search-jump.spec.ts` |
| 底部锁定 | 流式输出把阅读位置拉到底 | 阅读历史时流式不抢滚动，回到底部才恢复 | e2e `timeline-gobottom-lock.spec.ts` |

## 3 判据纠正（连发 user 不再合并）

原判据写的是「连发 user 只算 1 轮（发言权语义）」，这会把用户在 `/goal resume` 这类指令后紧跟的一条消息并进上一轮，
时间线上少一条、刻度与轮次对不上。用户明确要求**不要过滤指令消息**，所以判据改成「每条 user 都是一轮」：

- 产线：`turnRenderWindow.countUserTurns`、`sessionTurnWindow.findTurnPageStart/collectTurnStartIndices`；
- 判据：`tests/turnPageStartBackwardScan.test.mjs` 的差分参照改成「每条 user 一轮」，`turnPageStart`、`turnRenderWindow`、`outlineTurnCountParity` 同步改；
- 保留的要求不变：指令消息必须出现在时间线、必须各占一轮。

## 4 被推翻的路线（保留证据，避免回头再试）

浏览器原生滚动锚定（`overflow-anchor`）看起来能零帧延迟保持可见行，但实测用户向上滚时插入的内容被浏览器锚住不动：
e2e `timeline-scroll-sweep` 日志 `[top] reach=false top=2605 view=734`，滚不到顶部。已改回 `overflow-anchor: none`，
插入保位仍由钉行补偿在同帧完成，改回后同一用例 `reach=true top=0`。

## 5 验证命令与结果

```bash
cd C:/Users/15066212pp/src/PiDeck/jump-rw2
npm run check:all          # 格式/门禁/typecheck
npm test                   # 单测（node --test）
npx playwright test e2e/mid-gap-paging.spec.ts e2e/jump-far-unloaded.spec.ts e2e/timeline-scroll-sweep.spec.ts \
  e2e/session-scroll-anchor.spec.ts e2e/timeline-gobottom-lock.spec.ts e2e/session-search-jump.spec.ts \
  e2e/timeline-jump-rail-bump.spec.ts e2e/rail-count-match.spec.ts
```

结果见 `docs/verification/timeline-skiplist-redis-results.md`（每次重跑后更新，数字以该文件为准）。

## 6 已知失败（不在本次重构范围）

`e2e/agent-flow.spec.ts:208 queued prompt can be discarded`：第二条消息没有进入排队区（`.queued-track` 不出现）。
判定为既有失败，不是本次改动引入：把本次全部改动 `git stash` 后重新构建，同一用例仍然失败（同一断言、同一位置）。
