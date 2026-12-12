# 导轨刻度重复与跳转/性能判据

Status: Historical · 最后更新 2026-12-11（本次审查补登）

本文记录一次具体修复：运行时导轨出现重复刻度（用户描述为「倒数第二个消息时间线会乱」
「Ralph 模式下跳转时间线会乱」），以及为「切换页面卡 / 第一次加载卡」建立的耗时基线。

## 1. 缺陷：同一条提问在导轨上出现两根刻度

实测（`e2e/rail-tick-dedup.spec.ts`，新会话连发 8 条提问）：

```
["去重第1问","去重第2问","去重第3问","去重第4问",
 "去重第1问","去重第2问","去重第3问","去重第4问", …,"去重第8问"]
```

12 根刻度对应 8 次提问：前 4 条各出现两次。点重复那根会跳到同一轮的另一份刻度上，
用户看到的就是「时间线乱、跳转会乱」。

### 根因

导轨由两份数据合并而成：**索引目录**（已写盘的消息）与 **live 提问**（当场渲染的消息）。
同一条提问两侧的时间戳来源不同：

| 提问 | live `persistedTimestamp` | 目录 `messageTimestamp` | 差 |
|---|---|---|---|
| 第 1 问 | 1796556269626 | 1796556269630 | 4ms |
| 第 2 问 | 1796556269982 | 1796556270625 | 643ms |
| 第 3 问 | 1796556270176 | 1796556271645 | 1469ms |

旧实现（`mergeOutlineRailItems`）只把**毫秒完全相等**当同一条。配不上就「目录给一条占位
（`outline-pending:<entryId>`）+ live 追加一条」，于是同一提问两根刻度。

### 修法

`src/renderer/src/components/session/timeline/outlineRailTicks.ts`：只在**目录项少于 live 项**
时做补配——目录是已写盘的子集，写盘必然落后。补配规则：

- 保序（目录按时间升序，单向游标，不交叉）；
- 一对一（两个集合都记已认领，不重复使用）；
- 窗口 5000ms（与 `SessionHistoryReader` 把写盘条目配回内存消息的既有窗口一致，不新造数值）；
- 标题必须相等或前缀一致；
- 任一侧同一时间戳出现两次时视为歧义，一律不参与补配。

数量相等时不猜，保留「同一秒两条真实消息仍是两条刻度」的保守语义。

### 判据

| 判据 | 结果 |
|---|---|
| 应用启动（boot overlay 消失） | 970–973ms |
| `tests/outlineRailDuplicate.test.mjs` 新增真实数字用例（8 live / 3 目录 → 8 根） | 12 pass |
| 变异：窗口 5000 → 0 | 11 pass / 1 fail（新用例红），恢复后 12 pass |
| `e2e/rail-tick-dedup.spec.ts`（fixme 转正式） | 1 passed |
| 相关单测 31 项（Duplicate / TurnCountParity / Contract / TitleClean） | 全绿 |

## 2. 性能：把「卡」变成数字

`e2e/perf-boot.spec.ts`（200 轮、每轮 40 行的种子会话）输出：

| 指标 | 实测（多次运行区间） |
|---|---|
| 冷打开大会话（含测试夹具等待） | 566–1983ms |
| 其中：会话壳出现 `.message-timeline` 可见 | 91ms |
| 其中：会话壳 → 时间线画出第一行 | 4ms |
| 再打开同一会话 | 100–365ms |
| 首次打开设置页（含等待） | 651–1324ms |
| 其中：设置 chunk 加载 | 40–76ms |
| 其中：设置首帧挂载 | 200–345ms |
| 从设置切回会话 | 59ms |

**读法**：总量里包含 Playwright 的点击、元素可见性轮询与 tab 切换渲染，不等于用户感知时长。
真正属于会话渲染的只有 91ms（壳）+ 4ms（首行）——会话渲染本身不是瓶颈；
设置页首帧 200–345ms 与 chunk 40–76ms 才是应用侧可归因的部分。

结论：用户说的「切换页面卡」落在设置页首次挂载，不是切回会话（切回只要 59ms）。

据此去掉一次重复的 `deepClone`：设置页原先对同一份 `props.settings` 深克隆两次
（`draftSettings` 初始化 + `baseSnapshotRef` 基准）。`draft` 的所有写入都走不可变展开，
所以两者共享同一棵刚克隆的树是安全的。首帧挂载 345ms → 318ms。

**未做**：会话冷开 1021ms 的成本归属（读文件 / 解析 / 建索引尚未拆开）。要拆需要渲染层
performance 标记与一次完整构建 + e2e，且当前 e2e 抖动达 ±50%（同一代码 1021ms 与 1983ms
都出现过），所以没有在此基础上做微优化。

## 3. 仍然是 fixme 的两条判据（不是已修好的缺陷）

- `e2e/ralph-card-jump.spec.ts`：卡在**前置条件**——本机 Ralph 会话样本经 `seedSessionFiles`
  截断后活动分支只剩 1 根刻度（`toBeGreaterThan(1)` 超时），量不到落位。落位本身由
  `e2e/session-find-jump.spec.ts` 的「3000px 回答尾部命中」覆盖（2 passed）。
- ~~e2e/outline-rail-streaming.spec.ts 的「跳旧轮后视口不动」~~：2026-12-06 复核已通过并转正式，
  连跑两次 2 passed（14.9s / 13.6s）。此前 ratio 0 更可能是「刻度重复时期点到了重复刻度」。

## 4. 复核命令

```bash
cd C:/Users/15066212pp/src/PiDeck/jump-rw2
npx tsc --noEmit
node --test tests/outlineRailDuplicate.test.mjs tests/outlineTurnCountParity.test.mjs tests/outlineRailContract.test.mjs
node_modules/.bin/playwright.cmd test e2e/rail-tick-dedup.spec.ts e2e/session-find-jump.spec.ts --workers=1 --reporter=line
```
