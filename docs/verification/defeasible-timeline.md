# 可废止推理驱动的会话时间线重构

本文是本次重构的**唯一说明**：以可废止推理（非单调逻辑 + TMS + AGM）为元理论，按
「信念库 → 优先序 → 导出 → 修订」梳理，过程记录在 `decisions.jsonl`（append-only）。

## 1 元理论与本仓库的映射

| 元理论要素 | 本仓库对应物 |
| --- | --- |
| 信念库 K（有限、可枚举、可序列化） | `docs/verification/decisions.jsonl`（每条带证据与时间戳）+ 本文件的 §2 |
| 特异性优先 ≺ | 候选路线的 priority；互斥路线用 defeater + 优先级决胜 |
| 非单调导出 ⊢_d | `asp_bdi/delp.py`（Gunray，DeLP，BLOCKING 语义）的 `judge()` 输出四态：承诺/阻断/待定/落选 |
| TMS 的 IN/OUT | 每个改动要么进（保留，附取证）要么出（撤回，附推翻它的证据），只增不覆写 |
| AGM 六公理 | Success（新证据必须能进 K）/ Consistency（不引入第二真值）/ Preservation（不静默丢已有结论） |
| 「修订的代价来自读」 | 定位与取页压到跳表 O(log n)，并用基准度量（§6） |
| 「截断式优先 + 异步审计」 | 快门禁（check:all、单测）与全量 e2e 分层执行 |

## 2 信念库 K：本次成立的事实

| 编号 | 信念 | 证据 |
| --- | --- | --- |
| K1 | 会话正文的唯一真值必须是磁盘 JSONL | JSONL 由 pi 追加写（append-only、崩溃安全、外部进程也写）；搬进 Redis 会引入第二真值 |
| K2 | 拖慢体验的是「读」不是「存」 | 定位/取页在渲染帧里被调用；数组 `indexOf` 是 O(n)（基准：20000 条 × 20000 次 = 517.6ms） |
| K3 | 跳表足以替代数组线性定位 | `SkipListIndex.scoreOf/rangeByRank` O(log n)，同一基准 13.6ms（38.1x） |
| K4 | 缺口占位与插入内容可能同高相抵 | e2e `timeline-scroll-sweep` 向上翻第 N 步恒定 41px 位移，且内容总高不变 |
| K5 | 浏览器原生 `overflow-anchor` 在本应用不可用 | 接管保位后 e2e 2 通过 / 3 失败，单步耗时 2.2 分钟 |
| K6 | 复用已有几何订阅优于自造观察器 | `MessageScrollerGeometryContext.subscribeGeometry` 已观察 scroll + content；接入后该类失败由 3 项降到 1-2 项 |

## 3 优先序 ≺：候选路线

```
ok_store   ← jsonl_single_truth_ok, skiplist_index_built      （priority 4，承诺）
ok_window  ← window_slice_ok                                   （priority 4，承诺）
ok_redis   ← redis_available, dual_write_consistent            （priority 1，被 store 压过）
ok_test    ← e2e_harness_ok                                    （priority 3）
ok_pr      ← unit_green, e2e_green                             （priority 2，e2e_green 未成立 → 阻断）
ok_pack    ← pr_updated, build_ok                              （priority 1，pr_updated 未成立 → 阻断）
```

裁决（Gunray，`clashes=[redis_body, store])`）：`redis_body` 缺 `redis_available` / `dual_write_consistent` → **阻断**；
`store_skiplist` 与 `window_virtual` → **承诺**。这解释了为什么正文仍在 JSONL：不是省事，而是 K1 与 AGM 一致性公理的结果。

## 4 结构（承诺的落地）

| 层 | 文件 | 在 K 中的作用 |
| --- | --- | --- |
| 跳表 | `src/shared/indexing/skipList.ts` | Redis ZSET 语义（score 升序、同分按 member），O(log n) 定位与区间 |
| 跨进程镜像 | `src/main/indexing/orderedIndex.ts` | 本地读 + 可选 Redis 写穿；三态不假报（off / connected / degraded） |
| 会话顺序镜像 | `src/main/indexing/sessionPositionIndex.ts` | 每会话一份 ZSET，最多 32 个句柄 |
| 时间线索引/存储 | `src/shared/timeline/*` | run 边界、固定轮次滑动窗口（`tailWindow/moveWindow/slice*`） |
| 主进程顺序表 | `src/main/pi/sessionReader/sessionDisplayPaging.ts` | `e:<entryId>` / `m:<messageId>` → 序号，对外仍是 `.get/.has/.size` |
| 插入保位 | `useTimelineScrollOwnership.ts` + `SessionMessageTimeline.tsx` | 复用 MessageScroller 几何订阅，尺寸变化帧按实测补 |

轮次口径（判据纠正）：**每条 user 一轮**。旧的「连发 user 合并成一巡」会把 `/goal resume` 并进上一轮，
时间线少一条、刻度与轮次对不上。产线（`countUserTurns`、`findTurnPageStart`、`collectTurnStartIndices`）与判据同步改。

## 5 修订记录（IN / OUT）

| 状态 | 命题 | 推翻它的证据 |
| --- | --- | --- |
| OUT | 上滚期间也按实测补偿 | e2e 4 通过 / 2 失败（原 4/1），向下补页用例转红 |
| OUT | 浏览器原生 `overflow-anchor` 接管 | 2 通过 / 3 失败，单步 2.2 分钟（K5） |
| OUT | 无钉行时用可见行锚点补偿（置于 pin 检查前） | 3 通过 / 2 失败，401 回归 |
| IN | 复用 MessageScroller 几何订阅，只让尺寸变化帧越过「跳转中不补」 | 该类失败由 3 项降到 1-2 项，其余用例不回退 |
| IN | 前向分页按「条目预算 + 4MiB 字节预算」双重收口 | `sessionHistoryReader` 27 项全通过 |
| IN | sidecar 表先过 `validateCompleteIndexTable` 再 parse；末尾缺完整行即弃用 | `sessionStoreChain` 9 项全通过 |

## 6 判据与实测（本轮最后一次）

```bash
npm run check:all      # exit 0（格式 / IPC 870 通道 / 文件大小 1471 = 基线 / typecheck）
npm test               # tests 18616 / pass 18245 / fail 0（exit 0）
node scripts/bench-timeline-index.mjs 20000
# 按 id 定位   旧 517.6ms → 新 13.6ms（38.1x）
# 定位 + 取页 旧  84.9ms → 新 13.5ms（6.3x），两边条目数 29994 = 29994
```

动态测试（真实 Electron）：

| 规格 | 结果 |
| --- | --- |
| mid-gap-paging / jump-far-unloaded / session-scroll-anchor / timeline-gobottom-lock / session-search-jump / timeline-jump-rail-bump / rail-count-match（`--workers=1`） | **20 passed / 0 failed** |
| timeline-scroll-sweep（`--workers=1`） | 3 passed / 2 failed |

**未完成（IN 未成立）**：`timeline-scroll-sweep` 向上逐页补历史时偶发「正在读的行被挪 41px」（判据 ≤20px）。
按 K4，41px 恒定且总高不变，疑似插入内容与缺口占位同高相抵，高度差量不到；四条尝试见 §5。

**已知失败（非本轮引入）**：`e2e/agent-flow.spec.ts:208 queued prompt can be discarded` —— 把本轮改动全部
`git stash` 后在改动前的提交上重新构建，同一用例仍失败。


## 7 行为缺陷的候选解释与修复（本轮）

用户可见的缺陷按「原话 → 候选解释 → 判据 → 结论」处理，判据一律是 e2e/单测里的可执行断言。

| 原话（证据） | 候选解释 | 判据 | 结论 |
| --- | --- | --- | --- |
| 「没有自动加载，也没有按钮」（截图：时间线中间只有一条「还有未加载的历史」） | H1 缺口自动加载接错方向（接了更新方向的 hasNewerMessages/loadNewerMessages） | 滚到缺口 → 触发一次更早方向补页；`mid-gap-paging` 两条走真滚轮 | H1 IN：改接 `hasMoreMessages` + `loadMoreMessages("scroll")`，`mid-gap-paging` 2/2 |
| 同上 | H2 缺口条没有动作，只是纯文本 | 缺口条必须是可点按钮（保底），文案复用 `timeline.loadMoreTurns` | H2 IN：`TimelineLoadBar` 传 `onClick`（复用其按钮分支）+ `testId=timeline-gap-load` |
| 同上 | H3 没有更多可拉时仍显示这条占位 | 无更多页时不渲染该占位 | H3 IN |
| 「跳转过去上下文不连续」 | H4 跳转只做落位，不补上下文 | 落位后若还有更早历史，自动补一页，且视口保持 | H4 IN：`backfillEarlier` → `loadMoreMessages("backfill")`；`jump-far-unloaded` 1/1、`session-scroll-anchor` 6/6 |
| 「加载未加载的轮次时页面乱跳」 | H5 插入补偿时机早于 DOM 更新 | 尺寸变化帧按实测补（复用 MessageScroller 几何订阅） | H5 部分成立：`timeline-scroll-sweep` 由 3 失败降到 1-2，仍有 41px 未解 |
| 「轮次不连续」 | H6 目录拼接 history + messages 未去重，重叠区把同一轮算两次 | 刻度数与轮数同源（`rail-count-match`、`outlineTurnCountParity`） | H6 未验证：现有判据全绿，但缺「433 轮真实会话」的重叠复现样本，不凭猜改代码 |

