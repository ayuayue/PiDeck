# 交接：PiDeck 会话时间线（2026-12-11）

写给下一个接手的会话。**你不必读历史对话**，读完本文就能继续。所有结论都附了「命令 + 输出」形式
的证据；没证据的地方明确写「未验证」。

---

## 0. 一句话状态

跳转链已经能**把正确的名次送到主进程**（`before rankBefore=500`），主进程取页正确；
但**渲染层把这一页铺进窗口**这一步还没打通，界面表现为「目录输入第 N 条后，视口停在末尾或跳错位置」。
UI 上另外两个可见缺陷：右下角两个圆形悬浮按钮叠着、消息区顶部常驻「加载失败」。

---

## 1. 环境与分支

- 仓库：`C:/Users/15066212pp/src/PiDeck/jump-rw2`
- 分支：`backup-local-skiplist`
- HEAD：`e5d4b0a60`（`fix(timeline): 跳转按页首名次取页、上界收口、跳转不被游标/序列表决丢弃、取页先清失败提示`）
- 基线：已合并上游 GitHub `ayuayue/PiDeck` 的 `dev`（`ebb2dd560`），本地 = dev + 本分支
- PR：https://github.com/ayuayue/PiDeck/pull/681 （**草稿**，等人工确认；用户明确要求「全部完成后再一次性更新正文」）
- 远端：`fork` = github.com/op15066212/PiDeck（可推）；`atomgit` 推送需要人工授权一次，镜像失败不影响 GitHub
- 提交守卫：`git commit` 会跑 `check:file-size` + `check:test-shape` + biome 格式。
  存量巨文件（>600 行）**行数只准降不准升**；新逻辑放新模块。

### 回滚记录（重要）

用户曾要求回滚。回滚目标 `84f92a724`，其后 5 个提交被 reset 掉但保留在 tag `rollback-safety-*` 与 reflog：

```
42816e02c refactor: 虚拟列表 count 改为滑动窗口轮数（WINDOW_TURNS=200）
b015b125e fix: 跳转一次带 40 条上下文
e6d9eb0ee refactor: 虚拟列表 count 改为全量轮数
799e8ee06 refactor: 删除分页层（useTimelineHistoryPaging / prepend+append atom / 滑窗裁剪）
7051b8da5 refactor: 删除分页窗口裁剪（512 条/8MB 上限）
```

**回滚理由（留痕）**：`7051b8da5` 起「删除分页层」后，真实会话窗口塌成 2 轮、滚动条消失，
是 regression。而且 `session-history-window.ts`（512 条/8MB 有界窗口）**是 PR #625 有意引入的设计**，
不是"旧分页内存"，删它等于删掉别人做过的正确设计。

**教训**：这个仓库的分页/窗口代码不是"历史包袱"，每一处都对应过真机 bug（见第 7 节 PR 文献）。
要动它之前先读那几份文档。

---

## 2. 当前未提交改动（7 个文件，全部已 `typecheck` 通过、`build:fast` rc=0）

```
M src/main/pi/sessionReader/sessionDisplayPaging.ts           ← 名次通道 + 3 处临时探针
M src/renderer/src/atoms/session-history-atoms.ts             ← replace 守卫放开 + 1 处临时探针
M src/renderer/src/components/session/SessionSurfaceStage.tsx  ← 名次直接交给跳转链，不再等 DOM
M src/renderer/src/components/session/timeline/useJumpPageFetch.ts ← 新增名次通道（beforeRank）
M src/renderer/src/hooks/session/timeline/sessionTimelineControllerContract.ts ← jumpToMessage 第三参
M src/renderer/src/hooks/session/timeline/useTimelineHistoryPaging.ts ← atRank=页首语义 + 上界收口 + 清失败提示 + 2 处探针
M src/renderer/src/hooks/session/timeline/useTimelineJumpNavigation.ts ← jumpRank 进 pendingJump
```

**收尾时必须删掉的临时探针**（3 处主进程 + 3 处渲染层）：

```bash
grep -rn 'appendFileSync("C:/tmp/probe.log"' src --include=*.ts   # 3 处，都在 sessionDisplayPaging.ts
grep -rn '__probe' src/renderer/src --include=*.ts                 # session-history-atoms.ts / useTimelineHistoryPaging.ts
```

---

## 3. 跳转链（改这里之前必读）

```
目录面板输入数字
  → SessionOutlinePanel.commitJump()            plan.index = N-1
  → ConversationOutlineView.onJump(id, rank)    ← 早期版本在这里把 rank 丢了，务必确认还在传
  → SessionSurfaceStage.pendingRailJump(id, rank)
  → sessionTimeline.jumpToMessage(target, undefined, rank)
  → useTimelineJumpNavigation：pendingJump.value.jumpRank = rank
  → useJumpPageFetch：jumpRank 有值 → readRecordMessagePage(sessionId, rank+1, 32, { beforeRank: rank+1, includeBeforeEntry: true })
  → 主进程 readSessionDisplayTurnPage → rankBefore → boundedBefore → readTurnPageCore(start, 32 轮)
  → 回渲染层：prependHistoryPage({ ..., replace: true })   ← 关键：必须 replace，不能增量 prepend
  → prependSessionHistoryPageAtom（session-history-atoms.ts）
```

### 已验证事实

| 事实 | 证据 |
| --- | --- |
| 名次能送到主进程 | `C:/tmp/probe.log`：`[before] raw=500 rankBefore=500 bounded=500 turnCount=32 total=23325` |
| 主进程按名次取页是对的 | 单测 `tests/turnPageRankWindow.test.mjs` 4/4 通过（40 轮 → 80 条，口径正确） |
| 页面返回的 `_piDeckMsgSeq` 正确 | 探针 `[page] start=2458 end=2880 n=374 firstSeq=2458 lastSeq=2879` |
| 窗口没被替换 | 跳转后 DOM 仍是 `turn=550..554 / seq=23189..23290`（会话末尾） |

### 未打通的那一步

`prependSessionHistoryPageAtom` 里有 4 道守卫，已经放开 3 道（`replace` 容 revision 漂移、
`replace` 跳过首屏游标检查、跳转不被 `getLatestLoad` 序列表决），第 4 道是：

```ts
if (!current || current.source !== "runtime") return false;   // atoms/session-history-atoms.ts
```

真实会话首屏后 `current.source` 可能是 `"disk"`，此时会直接 return false。
**下一步就是给这道守卫加 `input.replace` 例外**，然后立刻用脚本复验（见第 5 节）。

---

## 4. 两个 UI 缺陷（独立于跳转）

1. **右下角两个圆形按钮叠着**
   - `SessionSurfaceStage.tsx:136` 渲染「转到底部」（`sessionTimeline.showScrollToBottom`）
   - `SessionMessageTimeline.tsx:989` 另有一段 `isLoadingMoreMessages && controller.showScrollToBottom` 的浮层
   - 条件不同 → 特定状态同时出现。需要确认第二个是谁引入的，二选一。

2. **消息区顶部常驻「加载失败」**
   - 来源：`controller.loadMoreError`（`SessionMessageTimeline.tsx:998` 那段）
   - 已在每次取页开始时 `setLoadMoreError(null)`，但**失败后没有自动清除**；
     真正原因还是第 3 节那道守卫导致页没落地 → 每次跳转都算失败。

---

## 5. 可复用的验收脚本（真实会话 + 真实 UI）

| 脚本 | 作用 | 用法 |
| --- | --- | --- |
| `scripts/timeline-acceptance.cjs` | 逐名次跳转（1/10/50/…/500）+ 上下各滚 10 次，输出 JSON 判据 | `timeout 580 node scripts/timeline-acceptance.cjs` |
| `scripts/_dump.cjs` | 单次跳 rank=500 后 dump 前 10 条 `data-turn-index`/`data-msg-seq` | `(node scripts/_dump.cjs > /tmp/d.json 2>&1 &) ; sleep 135; tail -2 /tmp/d.json` |
| `scripts/turn-index-check.cjs` | 跳 50 + 上下各滚 6 次，打印每次视口 turns 与 gaps | `timeout 290 node scripts/turn-index-check.cjs` |
| `scripts/turn-bounds-check.cjs` | 只验首尾（1 与末轮） | `timeout 290 node scripts/turn-bounds-check.cjs` |
| `scripts/turn-reach-check.cjs` | 向上连滚 40 次，看能到第几轮 | `timeout 290 node scripts/turn-reach-check.cjs` |

**这些脚本用 `--user-data-dir=C:/tmp/pideck-copy`**，那就是"复制的真实会话"（会话名 `bug组0*，530+ 轮、
23200+ 条消息）。不要换成空目录，否则 `conversations: []`。

**启动注意事项**
- 脚本内部会 `_electron.launch` 真实 Electron（`out/main/index.js`），**必须先 `npm run build:fast`**
- 主进程日志写在 `C:/tmp/probe.log`（`appendFileSync`，不是 console —— Electron 主进程 console 抓不到）
- 渲染层探针写 `globalThis.__probe`，由脚本 `win.evaluate` 读取
- 单个脚本约 2~4 分钟；`ctx_execute` 单次上限 600 秒，跑长脚本要 `(... &) ; sleep N`

---

## 6. 单测资产

```bash
npx tsx tests/renderMessageMerge.test.mjs      # 6/6  合并顺序（不猜，只按位置）
npx tsx tests/skipList.test.mjs                # 6/6  跳表与原语对照
npx tsx tests/sessionPageCache.test.mjs        # 4/4  进程内 Redis 页缓存（存在、已跟踪、sessionDisplayPaging 正在用）
npx tsx tests/turnPageRankWindow.test.mjs      # 4/4  按名次取页的条数口径（本轮新增，仍在）
npx tsx tests/turnPageRankPosition.test.mjs    # 2 失败，mock host 不完整，尚未跑通（本轮新增）
npm run typecheck                              # 必须 0 error
npm run check:all                              # rc=0
```

`tests/turnPageRankPosition.test.mjs` 报 `TypeError: Cannot read properties of undefined (reading 'length')`，
是 mock host 缺成员（`cards`/`contextEdits`），**要么补齐 mock，要么删掉这个测试**，别留着红的。

---

## 7. 这个仓库的时间线修复史（读 PR，别重复踩）

| PR | 主题 | 留下的东西 |
| --- | --- | --- |
| #473 | 时间线翻页与刻度导航重做：贴底翻页、按条跳转、历史预算、死循环 | `#474` 空页不变量（`clampTurnWindowStart` 必须严格小于 before） |
| #612 | 按分支快照定位、完整回合取页、跨页按文件顺序合并 | **未合并（CLOSED）**，产物不在主线 |
| #620 | 按 entryId 一次取页 | **未合并（CLOSED）**，产物不在主线 |
| #622 | 取页通道：按 entryId 一次定位与取页 | **未合并（CLOSED）**；主线只有后来独立加上的 IPC `beforeEntryId` |
| #623 | 渲染层落位链与锚点接线 | **未合并（CLOSED）**；主线里的 `pendingJump` 是后来另外实现的 |
| #625 | **有界历史滑动窗口与双向恢复** | `session-history-window.ts`（512 条/8MB）、`docs/jump-window-anchor.md` |
| #681 | 本分支（跳表名次通道） | 名次通道 + 探针 + 验收脚本 |

查全部：`gh pr list --repo ayuayue/PiDeck --state closed --author op15066212`

---


### 7.1 路径存在性核对（2026-12-11 实测，别去主线找不存在的东西）

```
exists  docs/jump-window-anchor.md                 （PR #625，已合并）
exists  src/renderer/src/atoms/session-history-window.ts   （PR #625，已合并，512 条/8MB 有界窗口）
exists  src/main/pi/sessionReader/sessionPageCache.ts      （4475a550a，进程内 Redis，正在被 sessionDisplayPaging 使用）
exists  tests/sessionPageCache.test.mjs                    （4/4 通过）

MISSING docs/session-jump.md                      （PR #612 未合并）
MISSING docs/session-jump-identity.md             （PR #612 未合并）
MISSING scripts/jumpReplay.probe.ts               （PR #612/#620 未合并）
MISSING src/main/pi/sessionReader/sessionEntryLookup.ts    （PR #620/#622 未合并）
MISSING src/renderer/src/atoms/historyPageCursor.ts        （PR #620 未合并）
```

上面 5 个 MISSING 的产物**只存在于已关闭未合并的 PR 分支里**。要看它们：

```
gh pr diff 612 --repo ayuayue/PiDeck | less
gh api repos/ayuayue/PiDeck/pulls/620/files --jq '.[].filename'
```

不要在主线里搜索它们——搜不到不是"被人删了"，是从来没合进来。
## 8. 下一步（按顺序，每步都要有证据）

1. **放开第 4 道守卫**：`session-history-atoms.ts` 里 `if (!current || current.source !== "runtime") return false;`
   → 加 `input.replace` 例外（跳转是显式用户动作，允许替换任意来源的窗口）。
2. `npm run build:fast` + `(node scripts/_dump.cjs > /tmp/x 2>&1 &); sleep 140; tail -1 /tmp/x`
   → 判据：`DUMP` 里出现 `turn≈500`（允许 ±4），不再是 550+。
3. 跑 `scripts/timeline-acceptance.cjs` → 判据：`ok:true`、每次跳转 `inDom:true`、滚动 `gaps:0`。
4. 修两个 UI 缺陷（第 4 节）。
5. 删掉全部临时探针（第 2 节命令），`npm run typecheck` + `npm run check:all` + 三个测试文件全绿。
6. `git fetch upstream dev` → `git merge upstream/dev` → 确认 `git diff --diff-filter=D --stat upstream/dev HEAD` 为空
   （即：没有删掉任何上游文件）。
7. **一次性**更新 PR #681 正文（用户明确要求不要每轮更新），推 `fork`，等 CI 3/3 pass。

---

## 9. 协作约定（用户明说过的）

- 用户只看结果，不看过程。汇报先给结论与入口，再列证据。
- **不要重复造轮子**：优先复用仓库已有实现（`SkipListIndex`、`@tanstack/react-virtual`、`ioredis-mock`、`SessionPageCache`）。
- **PR 不要每轮更新**，全部完成后一次性更新正文。
- 参考 `https://blog.lonae.com/posts/agent-2026-0hsZvO`（Agent 可废止推理的形式化）与仓库元理论：
  每条结论追到命令 + rc + 产物；新证据可推翻旧结论；撤回带理由并级联；缺证据记「未验证」。
- 主进程探针不要用 `console.log`（ESM 里 `require` 也不可用），用 `import { appendFileSync } from "node:fs"` 写文件。
