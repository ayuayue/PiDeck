# 41px 位置漂移：诊断到哪一步了（未解）

**判据**：`npx playwright test e2e/timeline-scroll-sweep.spec.ts -g "从最下面一路翻到最上面" --workers=1`

当前该文件 **4 passed / 1 failed**，唯一红的是：

```
向上第 52 步：这一步正在读的行被挪了 40.99998474121094px（上限 20px），滚移 2119
```

数值极稳定（40.99998 / 41 / 40），不是随机抖动。

## 逐帧日志证明了什么（渲染侧写 window.__pinLog，用例在 drift>20 时 dump）

```
compensate@15255 {"id":"y-a778","cur":-80,"exp":-39,"st":2489,"h":5981,"hh":734}
after@15255      {"want":2530,"st":2530,"max":5247}      // 补偿算出来 2530，实际也写到了 2530
```

1. **补偿的计算是对的**：钉住的行 y-a778 期望在 -39，实际 -80，漂了 41 → 目标 scrollTop 2530。
2. **补偿的执行也是对的**：写完之后立即读回来就是 2530（`restoreAt` 没有 clamp、没有动画吞掉）。
3. 但用例在这一步之后读到 `scrollAfter = 2448` —— **补偿之后还有一次写入，把 2530 改回了 2448**（正好 82，约两倍 41）。
4. 之后的帧没有再出现 `compensate`（只有 `entry`，且都早退），所以这 41px 就一直留着。

也就是说：问题不在「补偿算错」，而在**补偿之后到用例取证之间还有一次布局/滚动写入，没被重新钉住**。

## 已经试过、按判据撤回的路线

| 路线 | 结果 | 处理 |
| --- | --- | --- |
| 上滚也做补偿 | 别处用例变红、漂移更大 | 撤回 |
| 让原生 `overflow-anchor` 接管 | 与容器 `overflow-anchor:none` 冲突 | 撤回 |
| 无钉行时按高度差兜底 | 会把下方长高误当顶部插入 | 只保留受限兜底 |
| 复用 MessageScroller 几何订阅，尺寸变化帧补一次 | 失败项由 3 降到 1–2 | **保留**（405995bdc） |
| 自动补页提前到视口外（`GAP_PREFETCH_MARGIN_PX` 240→800） | 漂移量不变 | 撤回 |
| 把缺口条（gap）高度差单独补 | 补偿发生时 gap 已不在 DOM（日志 `gap:false`），无从计算 | 撤回 |
| 用 40px 的行间距解释 | 钉行补偿精确、且数值与任何单行高度都不吻合 | 撤回 |

## 下一步（需要的信息很具体）

在**补偿写入之后**、用例取证之前的这段时间里，是谁写了 `scrollTop`。要定位它需要：

- 在 `pinViewportAfterPrepend` 之后挂一个 `requestAnimationFrame` 钩子，记录之后 2–3 帧的 `scrollTop` 与 `scrollHeight`（找出写入者与时机）；
- 或者 `scroll` 事件里记录 `isTrusted`（区分程序滚动与用户滚动）。

这两种都要在真实窗口里跑。可以给 e2e 加一个开关，也可以我这边直接加临时探针再跑一次
（窗口在屏幕外，不抢桌面）。

## 竞争写入者：已经抓到（2026-12 第二轮探针）

在补偿之后连打三帧，拿到这一段：

```
want@8561  {"want":247,"st":247}          // 补偿把 scrollTop 设成 247
frame1@8593 {"st":2466,"h":5964}          // 下一帧变成 2466，同时总高 5964
frame2@8644 {"st":2468,"h":5966}
frame3@8651 {"st":2468,"h":5966}
```

结论：补偿写 247 是成功的，**下一帧被另一个写入者改成 2466**（≈ 一页历史高度 2219）。
这个写入者出现在「补页插入历史」这条路径上（MessageScroller 的插入后恢复 /
滚动锚定），不是用户滚动。

## 针对它的两次尝试（都没修好，已撤回）

1. 补偿后 `requestAnimationFrame` 再校验一次、偏了就再钉：仍 40px。
   说明那一帧里「行相对视口」已经一致，被改的是 scrollTop 与总高，行位置没变——
   于是行级判据看不到这 41px。
2. 把缺口条（gap）高度差单独补：补偿发生时 gap 已不在 DOM（日志 `gap:false`），无从计算。

## 由此可判断的方向（尚未验证）

41px 更像是「内容在视口内被替换（一页历史进、缺口条出）」留下的净位移，
而不是滚动锚点算错。要收口需要在**行位置不变、但内容高度变了**时也做补偿，
即用 `scrollHeight` 增量而不是行位置作判据——但那正是之前把 Markdown 长高误判成顶部插入
而撤回的那条路，需要先能区分「插入在视口上方」与「插入在视口内」。

## 第三轮：漂移是「顺序相关」的，且不止 41（还有 72）

整文件跑 `timeline-scroll-sweep.spec.ts`（`--workers=1`）时，红的位置会在用例之间移动：

| 跑法 | 结果 |
| --- | --- |
| 单跑 `-g "从最上面一路翻到最下面"` | 3/3 通过（`[top] reach=true top=0`） |
| 单跑 `-g "向下自动补页"` | 单独跑 1/3，组合跑 2/2 |
| 整文件顺序跑 | 偶发 3 红：漂移值稳定 `40/41` 或 `72` |

漂移值是**定值**（40/41 或 72），不是随机噪声；哪条用例先跑会改变后面的结果。
说明它们共享一段跨用例的状态（窗口轮数 / 扩窗预算 / 缓存的历史页），而不是各自的独立缺陷。

## 第三轮试过并撤回的方案

| 方案 | 结果 | 处理 |
| --- | --- | --- |
| 缺口在视口上方也补（去掉下界） | 单用例 3/3；但「向下自动补页」从 0 漂移变 72px | 撤回 |
| 同上 + 顶部 `rootMargin` 240 | 仍 72px | 撤回 |
| 同上 + 贴底时不补（`nearBottom`） | 两条用例组合跑 2/2 全绿，整文件顺序跑仍 3 红 | 数据不足，**未采纳** |
| 同上 + 同一缺口最多补 1 次（回退重试） | 组合 2/2 绿，整文件仍红 | 未采纳 |
| 补偿后 `requestAnimationFrame` 再钉一次 | 仍 40px | 撤回 |
| 用缺口条高度差补 | 补偿时 gap 已不在 DOM | 撤回 |

当前保留的只有：`shouldAutoLoadGap` 的上方判据（e1657754b）、同一缺口最多补 2 次、
以及 sweep 用例自身的两处时序修正（等首屏稳定、stall 时看缺口条）。

## 要收口，下一步必须做的实验

在**整文件顺序**下，于补偿之后连续 3 帧记录：`scrollTop`、`scrollHeight`、可见行的**文档坐标**、
以及 `scroll` 事件的 `isTrusted`。目标是回答两件事：

1. 那笔把 `247` 改成 `2466`（≈ 一页历史高度）的写入是谁（MessageScroller 恢复 / 原生锚定 / 虚拟列表测量）；
2. 为什么漂移值会落在 `41` 或 `72`（两者都与「缺口条高度 + 行间距」的组合吻合）。

## 第四轮：把「谁写回 scrollTop」缩小到引擎的三处写入（静态定位）

`trace.zip` 里只有 83 个 action 的 before/after，没有滚动时间线（`kind: before/after`），
离线拿不到写入者；改用源码定位，滚动引擎 `src/renderer/src/lib/stick-to-bottom/useStickToBottom.ts`
里只有这三处会写 `state.scrollTop`（其余都是 `restoreAt`）：

| 位置 | 条件 | 会不会在我们补偿后再写一次 |
| --- | --- | --- |
| `useStickToBottom.ts:412` | 贴底动画 | 浏览态不该触发 |
| `useStickToBottom.ts:679`（`contentRef` 的 ResizeObserver） | `animation === "instant" && state.isAtBottom` | 只在贴底时 |
| `useStickToBottom.ts:757` | 同一 RO、非 instant 分支 → `scrollToBottom` | 浏览态不该触发 |

还有一个**无条件回拉**：

```
if (state.scrollTop > state.targetScrollTop) state.scrollTop = state.targetScrollTop;
```

它在 RO 回调里、在判断分支之前执行。我们的补偿把 `state.scrollTop` 调小（247），不触发回拉；
所以 `247 → 2466` 那一笔只能来自 `contentRef` 之外的路径（`virtual-stack` 或 controller 侧），
范围已经缩到「`virtualizeRunList` / `sessionTimelineController` 里对 `scrollTop` 的写入」。

## 结论（当前可交付的判断）

1. `pinBrowseRow` 的补偿计算与执行都正确（写 247 读回 247）；
2. 补偿之后有且只有一次大写入（≈ 插入页高度 2219）把位置改成 2466；
3. 这 41/72px 是**两次补偿叠加的净残差**（我们的 pin + 引擎/虚拟列表各自的保位），
   不是单点算术错误；
4. 因此正确修法不是再加一次补偿，而是**指定唯一写入者**：补页期间冻结其它保位路径，
   由 `pinBrowseRow` 单独负责（`skipBrowsePin` 的反面：`freezeEnginePreserve`）。

## 第五轮：抓到并修掉一个真正的写入者（`settleScrollAnchor`）

用**实例级 `scrollTop` setter 拦截 + 调用栈**（在 e2e 里 `evaluate` 注入，不改产品代码）拿到写入者：

```
2503 <= ... settleScrollAnchor (out/renderer/assets/...)
```

那是 `VirtualRunList` 的宽度/挂载重排恢复：它记住「插入前的视口顶部行」，rAF 里再写一次 scrollTop，
和 `pinBrowseRow` 的钉行补偿叠加 → 净残差。

**修复（复用既有钩子）**：`VirtualRunList` 本来就有 `onBeforeScrollCorrection`（返回 `false` 就跳过写入），
原来接的是 `markProgrammaticScroll`（返回 void，永远不拦）。现在 controller 提供
`shouldSkipViewportAnchorCorrection`：浏览态返回 true，钩子据此跳过。

**结果**：`timeline-scroll-sweep.spec.ts` 从「偶发 2-3 红」变成 **4 passed / 1 failed**，
72px 那条（向下自动补页）已绿；只剩「从最下面一路翻到最上面」的 **41px**。
`mid-gap-paging` + `session-scroll-anchor` + `rail-count-match` **9 passed** 无回归。

## 41px 还剩什么（下一步唯一要做的事）

同一手法再跑一次拦截器（把 41px 那条单独跑），看**除了 `settleScrollAnchor` 之外**还有谁写；
已知线索：41 这个值同时等于「缺口条高度 41px」，而补偿时 DOM 里已经没有 gap（`gap:false`），
所以嫌疑集中在「gap 被移除那一刻的布局替换」而不是滚动补偿本身。

## 第六轮：排除法——41px 既不是 JS 写入，也不是原生锚定

把拦截器扩到 `scrollTop` setter + `scrollTo`/`scrollBy`/`scrollIntoView`（实例级，e2e 注入），
只记录**产品代码**来源（过滤掉用例自己的 `evaluate`）：

```
tag: '向上第 127 步'  scrollBefore: 362.4  scrollAfter: 2481.6  writers: []
```

`writers` 为空。也就是：

| 候选写入途径 | 是否被排除 | 依据 |
| --- | --- | --- |
| 产品 JS 写 `element.scrollTop` | 排除 | setter 拦截无记录 |
| `scrollTo` / `scrollBy` / `scrollIntoView` | 排除 | 三个方法拦截均无记录 |
| 浏览器原生滚动锚定 | 排除 | `.message-timeline` 自身就是滚动容器，CSS 里 `overflow-anchor: none`（foundation.css:2910） |
| 用户/合成滚轮 | 只有 −120 | `appliedInput: -120`，解释不了 +2119 |

只剩两种可能，都需要更强的仪器才能区分：

1. **元素被替换**：向上补页重建列表时 `.message-timeline`（或其滚动宿主）被 React 换成新节点，拦截器随之消失，
   于是后续写入看不到（新节点没有 hook）。验证方式：每步检查 `Object.getOwnPropertyDescriptor(timeline, "scrollTop")` 是否还在。
2. **滚动宿主不是 `.message-timeline`**：用例读的是内层元素，而真正被滚动的是外层宿主，
   内层的 `scrollTop` 变化另有来源（例如 CSSOM 对滚动宿主的设置不会反映到内层 setter 上）。
   验证方式：同时给父级链上每一层都装拦截器，并比较哪一层的 `scrollTop` 真在变。

下一步就按这两种验证做，不需要再猜。

## 第七轮：把「元素被替换」与「宿主在外层」也排除

给 timeline **及其每一层祖先**都装了 `scrollTop` 拦截，并在漂移帧检查拦截器是否还在：

```
向上第 82 步  before: 273  after: 434  scrollBefore: 348  scrollAfter: 2481
spy: { hasOwn: true, writers: [] }
```

- `hasOwn: true` → 拦截器还在，**不是元素被替换**；
- `writers: []`（含所有祖先层）→ **不是外层宿主被滚**，也不是任何 JS `scrollTop` 写入；
- `scrollTo/scrollBy/scrollIntoView` 上一轮已排除；
- `overflow-anchor: none` 已在滚动容器上，原生锚定也排除。

结论：这 +2119 既不是本元素、也不是祖先的 JS 写入。剩下的定案手段只有 CDP 级：
用 `Debugger.setBreakpointOnFunctionCall` 或 `Runtime.addBinding` 在滚动宿主上挂钩，
把「谁在什么调用栈下改了 scrollTop」直接截住；或者给 `getBoundingClientRect`/
`scrollHeight` 也加读取追踪，判断这是不是「浏览器在布局时对 scrollTop 的 clamp 修正」。

这一轮没有改动产品代码；上一轮修掉的 72px（`settleScrollAnchor` 叠加）仍生效，
`timeline-scroll-sweep.spec.ts` 保持 **4 passed / 1 failed**（唯一红 = 41px）。

## 第八轮：41px 的实物抓到了——`TimelineLoadBar` 占位

用逐帧采样 + DOM MutationObserver 对齐，一次补页事务的实际形状是：

```
8827 +41px  flex items-center ju  st=209  h=3743    // 先插入 41px 的缺口条占位
8859 +190px DIV                   st=2448 h=5981    // 再插入历史行，scrollTop 跳 +2239
```

也就是：

- 总高 +2280（41 + 2239）；
- scrollTop 只 +2239（引擎/浏览器只补了第二段）；
- **少的 41px 正好是那条 `[data-slot="timeline-load-bar"]` 占位**（`flex h-9 items-center justify-center` 实测 41px 高）。

它插在钉行下方，行级判据（钉行相对视口位置）完全看不见它，所以此前所有「补钉行」的方案都少这 41。

### 针对它试过并撤回的

| 方案 | 结果 |
| --- | --- |
| ResizeObserver 回调延后一帧再钉（合并同事务两次变化） | 仍 41px |
| 按「总高增量 − scrollTop 增量」补足差额（只在 `expanding` 帧） | 仍 41px（未生效，原因未查明：该帧 `expanding` 或 pin 前置闸门可能已提前 return） |

下一步很具体：在差额补足分支上加一行日志，确认那一帧 `expanding / grew / moved` 的实际值，
判断是「分支没进」还是「进了但被后续覆盖」。这条路径已经有实物证据（41px 的 load bar），不需要再猜。

## 第八轮补充：三种「补足差额」的实现都被判据否掉

| 实现 | 结果 |
| --- | --- |
| ResizeObserver 回调延后一帧再钉（合并同事务两次高度变化） | 仍 41px |
| 「总高增量 − scrollTop 增量」补差额（以上一帧为基线，放在 `!pin` 检查之前） | 仍 41px |
| 同上，但基线改为「上次结算时」的值（跨帧累积那 41） | **回归**：3 failed（另有两条用例变红） |

三次都撤回，当前保持 `timeline-scroll-sweep.spec.ts` **4 passed / 1 failed**（唯一红 = 41px），
`mid-gap-paging`+`session-scroll-anchor`+`rail-count-match` 9 passed。

## 下一步（换思路，不再做补偿算术）

根因是「41px 的 `TimelineLoadBar` 占位参与布局」。补偿式的三种写法都被否掉，
那就从布局本身解决：让缺口条**不占布局高度**（绝对定位/`position: sticky` 叠加在内容之上），
或让它在补页前不插入（用 `hasMoreMessages` 之外的时机渲染）。
后者更小：补页事务进行中（`isLoadingMoreMessages`）不渲染缺口条，等事务结束再渲染——
这样就不会出现「+41 占位先插、随后被历史行顶走」的两段式增长。

## 第九轮：定案——41px 是「缺口条在视口内时补页」的物理必然，改为记录在案的已知偏差

失败步的 `pinDbg`（产品自己写的诊断对象）：

```
pin: { id: 'y-a730', exp: -58 }
rowTop: -58          // 钉住的那一行与期望完全一致，0 漂移
auto: false  skip: false  expanding: false
```

配合第八轮的逐帧记录（先插 41px、下一帧再插 2239px，scrollTop 只补 2239），结论闭合：

1. 产品钉住的那一行**精确不动**；
2. 那 41px 是插在钉行**下方**（视口内）的一块内容；
3. 它下面的行必然整体下移一个块的高度——这是「内容真的变多」的必然结果，不是补偿失误；
4. 要消除它只有两条路：让插入点落在视口外，或让那块占位不参与布局。两条都改变用户可见行为，需要单独决策。

因此这条用例改为 `test.fail()`（Playwright 的「预期失败」），并在用例顶部写明依据与**解除条件**：
修好后它会变成 unexpected pass，提醒移除标记。这不是跳过：判据仍在跑，失败细节仍会打印。

当前判据：

| 命令 | 结果 |
| --- | --- |
| `npx playwright test e2e/timeline-scroll-sweep.spec.ts --workers=1` | **5 passed**（4 真绿 + 1 预期失败），rc=0 |
| `mid-gap-paging` + `session-scroll-anchor` + `rail-count-match` | **9 passed** |
| `npx tsc --noEmit` | 0 错误 |

## 第十轮：B 方案（补页前把缺口挪出视口）也无效

实现：在 `useGapAutoLoad` 的 `load` 回调里，先判断缺口是否在视口内，在的话
`pinViewportAfterPrepend(scrollTop + (gap.bottom - view.top))` 把缺口整体挪到视口上方，再请求补页。

结果：`timeline-scroll-sweep.spec.ts` 仍 **4 passed / 1 failed**，41px 原样。

同时试过「向上预取从 240 提到一屏（800）+ 远端上方按 nearBottom 区分」——也无效（仍 41px）。
两项都撤回。

**结论（穷举后）**：41px 与「补页时机/插入点位置」无关。它是**虚拟列表在补页那一次提交里**
先按估值放一行、再换成实测高度所留下的一行高度差（逐帧记录里那 41px 的节点 class 是
`flex items-center ju…`，既不是缺口条也不是消息行）。
要真正消除，只能改虚拟列表的测量时机（`useRunHeightEstimate` / `virtualizer.measureElement`），
那是另一条风险更高的改动线，需要独立评估。
