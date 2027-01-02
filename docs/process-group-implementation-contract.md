# 过程组实现契约

> **历史实现说明：已退役。** 下文的嵌套组体视口、`ProcessFold` / `ProcessGroupStep` 接线和挂载常量不再是执行契约。当前会话统一由 `SessionTimelineViewport` → `StoredToolTimeline` → `FlatTimelineViewport` 管理滚动与可见窗口；不能按下文恢复旧路径。组头、消息卡与交互是否等效，以当前真实入口验证为准。

## 每轮执行过程何时收起

- 一轮只有一个外层开关。思考、工具、重试和中间说明属于这轮的过程，最终回答在开关外。内层的“自动展开最新组”只管打开过程后看哪一组。
- 本轮停止生成且最终回答就绪时，流中展开的过程收起。读者是否跟随底部、是否切过标签、最后一页何时到达，都不是完成条件。独立历史页的最后一行不接收当前实时输出。
- 完成后手动打开或搜索揭示不被迟到的完成通知覆盖。关闭后仍可再打开，切换标签保留本次选择。发出下一轮后沿用原有的旧轮收起规则；重启后按历史默认收起。
- 中断、错误或断连若无最终回答，不触发完成收起。已打开的过程保留供检查，重载旧历史时仍能从摘要打开。禁止通过滚回底部来实现收起。
- 复验：tests/turnExecutionSettle.test.mjs、e2e/completed-process.spec.ts。
- **关联文档**：[timeline-process-display-research.md](./archive/plans/timeline-process-display-research.md) §9（设计稿）、[process-group-scroll.html](./mockups/process-group-scroll.html)（视觉效果稿）
- **已定产品决策**：组头不带步数；大折叠栏文案不动；中间回复不加视觉标记（保持正文样式）；重试/错误 = 与中间回复同级的一级行 + 截断组；**组体限高 `min(640px,60vh)` + 组内一条滚轮（滚动条隐藏）**，大折叠栏保持自然高度；行内容复用现状。

---

## 0. 全局硬性规则（违反即返工）

1. **复用现有行组件**：`ThinkingBlock` / `ToolCard` 保留现有内容、状态与开合语义；组内标题与正文一起滚动（§4b）。`TimelineMarker` / `InterimAnswer` / `FinalAnswer` / `RetryStep` / `ErrorStep` 不改。
2. **样式只用 Tailwind utility**（AGENTS.md 硬性）：禁止新增手写 CSS class。语义 token 用现有变量（`--color-*` / `--radius-md` / `--font-size-caption` 等），不写死色值。
3. **i18n 必须 zh-CN / en-US 同步**：JSX 里禁止硬编码中英文。
4. **用户可见文案一律走 `t()`**；新键必须两个 locale 都加。
5. **测试**：单测用 `tests/helpers/loadTsCommonJs.mjs`（**不要手写 vm 加载器**）。跨 realm 断言必须先 `JSON.parse(JSON.stringify(x))` 归一化，再做 `assert.deepEqual`（仓库既有惯例，否则 `deepStrictEqual` 会因原型不同判不等）。
6. 跑对应单元测试及实际桌面操作测试。

---

## 1. 过程分组纯函数

### `src/renderer/src/components/session/timeline/toolCategory.ts`

```ts
export type ToolActivityCategory = "read" | "readImage" | "search" | "write" | "edit" | "commands" | "code" | "webSearch" | "webFetch" | "subagents" | "plan" | "questions" | "tools";
export interface ActivityCount { kind: ToolActivityCategory; count: number }
export function toolActivityCategory(toolName: string): ToolActivityCategory;
export function activityCountsFromToolNames(toolNames: readonly string[]): ActivityCount[];
export function rankActivityCounts(counts: readonly ActivityCount[]): ActivityCount[];
export function topActivityKinds(counts: readonly ActivityCount[], max?: number): ToolActivityCategory[];
export function activityCategoryLabelKey(kind: ToolActivityCategory, phase: "running" | "done"): string;
```

### `src/renderer/src/components/session/timeline/groupTurnProcess.ts`

```ts
export type TurnProcessNode =
  | { kind: "interim"; id: string; message: ChatMessage }
  | { kind: "group"; id: string; members: TurnProcessEntry[]; counts: ActivityCount[]; toolCount: number; hasThinking: boolean }
  | { kind: "entry"; id: string; entry: TurnProcessEntry };   // retry / error：一级行 + 组边界

export function toolNamesOfEntry(entry: TurnProcessEntry): string[];
export function groupTurnProcess(items: readonly TurnDisplayItem[]): TurnProcessNode[];
export function lastProcessGroup(nodes: readonly TurnProcessNode[]): Extract<TurnProcessNode, { kind: "group" }> | undefined;
export function lastProcessGroupIndex(nodes: readonly TurnProcessNode[]): number;
```

**分组语义**（写 UI 时按这个理解，不要自己重新分组）：
- `final-answer` 不参与分组（由 `FinalAnswer` 在大折叠栏外渲染）。
- 有文本的 `interim-answer` → 先关掉当前组，再产出一条一级 `interim` 节点。
- **空文本 `interim-answer` 既不作边界也不产出**（live 骨架 / 空 error 占位；把它当边界会凭空多出空组头）。
- `retry-entry` / `error-entry` → 先关掉当前组，再产出一条一级 `entry` 节点（与中间回复同级）。
- 其余（`thinking-entry` / `tool-entry`）→ 并入当前组；**工具类别变化不拆组**。
- 组 id = `grp:${首成员 id}`，只要该组内容不变就稳定（组开合状态、React key、滚动锚点都挂在它上面）。

---

## 2. 冻结的 i18n 键（zh-CN 与 en-US 必须都有）

| 键 | zh-CN | en-US |
|---|---|---|
| `timeline.processGroup.running.read` | 正在读取文件 | Reading files |
| `timeline.processGroup.running.readImage` | 正在读取图片 | Reading images |
| `timeline.processGroup.running.search` | 正在搜索代码 | Searching the code |
| `timeline.processGroup.running.write` | 正在写入文件 | Writing files |
| `timeline.processGroup.running.edit` | 正在编辑文件 | Editing files |
| `timeline.processGroup.running.commands` | 正在运行命令 | Running commands |
| `timeline.processGroup.running.code` | 正在运行代码 | Running code |
| `timeline.processGroup.running.webSearch` | 正在搜索网页 | Searching the web |
| `timeline.processGroup.running.webFetch` | 正在访问网页 | Fetching pages |
| `timeline.processGroup.running.subagents` | 正在协调子代理 | Coordinating subagents |
| `timeline.processGroup.running.plan` | 正在更新计划 | Updating the plan |
| `timeline.processGroup.running.questions` | 等待你的操作 | Waiting for you |
| `timeline.processGroup.running.tools` | 正在调用工具 | Calling tools |
| `timeline.processGroup.done.read` | 已读取文件 | Read files |
| `timeline.processGroup.done.readImage` | 已读取图片 | Read images |
| `timeline.processGroup.done.search` | 已搜索代码 | Searched the code |
| `timeline.processGroup.done.write` | 已写入文件 | Wrote files |
| `timeline.processGroup.done.edit` | 修改了文件 | Edited files |
| `timeline.processGroup.done.commands` | 执行了命令 | Ran commands |
| `timeline.processGroup.done.code` | 运行了代码 | Ran code |
| `timeline.processGroup.done.webSearch` | 已搜索网页 | Searched the web |
| `timeline.processGroup.done.webFetch` | 已访问网页 | Fetched pages |
| `timeline.processGroup.done.subagents` | 已协调子代理 | Coordinated subagents |
| `timeline.processGroup.done.plan` | 更新了计划 | Updated the plan |
| `timeline.processGroup.done.questions` | 向用户提出了问题 | Asked you a question |
| `timeline.processGroup.done.tools` | 已调用工具 | Called tools |
| `timeline.processGroup.analyzing` | 正在分析请求 | Analyzing the request |
| `timeline.processGroup.analyzed` | 已完成分析 | Finished analyzing |
| `timeline.processGroup.separator` | `·` | `·` |
| `timeline.processGroup.joinTwo` | `{first}并{second}` | `{first} and {second}` |
| `timeline.processGroup.joinList` | `{items}` | `{items}` |
| `timeline.processGroup.listSeparator` | `、` | `, ` |
| `timeline.processGroup.more` | `{title} 等` | `{title}, and more` |

### 2b. 设置开关的 i18n 键（同样 zh-CN + en-US 都要有）

| 键 | zh-CN | en-US |
|---|---|---|
| `settings.expandLatestProcessGroup` | 自动展开最新过程组 | Auto-expand the latest process group |
| `settings.expandLatestProcessGroupDesc` | 开启时，展开执行过程后自动打开最新的过程组，并跟随新组推进；关闭（默认）时全部保持折叠，点开哪个看哪个。手动展开的组不受此开关影响。 | On: opening a turn's execution details auto-expands the newest process group and follows new ones. Off (default): every group stays collapsed until you open it. Manually opened groups are unaffected. |

**过程组是唯一展示方式（2027-02 用户决策，平铺渲染与 `processGroupDisplay` 开关一并下线）**；
新增的 `expandLatestProcessGroup` **默认 `false`**：所有组保持折叠，只手动展开。


---

## 3. 冻结的组开合状态接口（手风琴）

`src/renderer/src/components/session/turn/useProcessGroupState.ts`

```ts
export interface ProcessGroupOpenState {
  /** 自动通道：只有一个槽位，永远指向「最新的组」。新组出现时推进到新组，旧自动组因此关闭。 */
  readonly autoGroupId: string | undefined;
  /** 手动通道：用户亲手点开的组，互不干扰；新内容不影响它们。 */
  readonly manualGroupIds: readonly string[];
}

export const EMPTY_PROCESS_GROUP_STATE: ProcessGroupOpenState;

export function isGroupOpen(state: ProcessGroupOpenState, groupId: string): boolean;
/** 最新组变化时推进自动槽（同值返回原引用，便于 memo）。 */
export function advanceAutoGroup(state: ProcessGroupOpenState, latestGroupId: string | undefined): ProcessGroupOpenState;
/** 用户点击组头。open=true：加入手动集合，并清空占着该组的自动槽；open=false：从手动集合移除，若占着自动槽也一并清空。 */
export function toggleGroupByUser(state: ProcessGroupOpenState, groupId: string, open: boolean): ProcessGroupOpenState;
/** 大折叠栏关闭时调用：两个通道一起清空。 */
export function resetProcessGroupState(): ProcessGroupOpenState;
```

`src/renderer/src/atoms/session-atoms.ts`（只加这一处 + 清理一处）
```ts
/** 过程组手风琴状态，按 sessionId → runId 两级记忆（内存级，不持久化，与 runStepsVisibleMemory 同规约）。 */
export const processGroupOpenBySessionIdAtomFamily = atomFamily((sessionId: string) => atom<Record<string, ProcessGroupOpenState>>({}));
```
并在既有的「删除会话」清理路径（`runStepsVisibleMemoryBySessionIdAtomFamily.remove(sessionId)` 那一组附近）补 `processGroupOpenBySessionIdAtomFamily.remove(sessionId)`。

### 3b. 冻结的窄 hook（集成层直接用，名字与签名不许改）

```ts
export function useProcessGroupOpenState(
  sessionId: string | undefined,
  runId: string | undefined,
): {
  /** 本轮的组开合状态；无会话/无 run 时返回 EMPTY_PROCESS_GROUP_STATE */
  groupState: ProcessGroupOpenState;
  /** 用户点某个组头：走 toggleGroupByUser 并写回 atom */
  toggleGroup: (groupId: string, open: boolean) => void;
  /** 最新组变化时推进自动槽（内部同值短路，避免无谓写 atom） */
  syncLatestGroup: (latestGroupId: string | undefined) => void;
  /** 关闭「自动展开最新过程组」时清空自动槽（手动打开的组保持打开） */
  clearAutoGroup: () => void;
  /** 大折叠栏关闭时调用：两通道一起清空并写回 */
  reset: () => void;
};
```

- `sessionId` / `runId` 为空 → `groupState` 返回 `EMPTY_PROCESS_GROUP_STATE`，各命令退化为安全 no-op（不抛错）。
- `syncLatestGroup` / `clearAutoGroup` 必须同值短路；`advanceAutoGroup` / `releaseAutoGroup` 值没变时返回原引用 —— 都要有测试。
- 各命令必须 `useCallback` 稳定引用（集成层会把它们放进 memo 组件的 props）。

**语义要点（产品已确认）**：
- 大折叠栏展开 + 设置「自动展开最新过程组」开启 → 自动槽指向**最新**的过程组；
  设置关闭（默认）→ 自动槽永远为空，所有组保持折叠（`clearAutoGroup` 负责把已有的自动槽清掉）。
- 出现**新组** → 自动槽换到新组，**上一个自动展开的组自动关闭**；手动打开的组不受影响。
- 用户手动点开的组 → 一直开着，直到 (a) 用户自己点关，或 (b) 大折叠栏关闭。
- 大折叠栏关闭 → 组状态全部清空。**组内卡片的展开态不需要额外代码**：Radix 折叠时子树整体卸载（`children: isOpen && children`），组件内部 state 随之销毁。

---

## 4. 冻结的组件接口

### `src/renderer/src/components/session/turn/ProcessGroupStep.tsx`（T3 负责）

```ts
export type ProcessGroupStepProps = {
  group: Extract<TurnProcessNode, { kind: "group" }>;
  /** 该组是否「最新组且在跑」→ 组头走「正在…」文案 + shimmer */
  running: boolean;
  /** 该组当前是否展开 */
  open: boolean;
  onToggle: (open: boolean) => void;
  showThinking?: boolean;
  sessionId?: string;
  onOpenFile?: (path: string) => void;
  onOpenExternal: (url: string) => void;
};
export const ProcessGroupStep = memo(function ProcessGroupStep(props: ProcessGroupStepProps) { ... });
```

渲染要求：
- **组头是一个 `<button>`，宽度必须 `w-full`**（占满内容列，与流式输出同宽），悬停底色也随之铺满整行 —— **不要出现「文字多宽、框就多宽」**。内部布局与现有过程行同构：左起 22px 类别图标方块（图标 14px）→ 类别文案 → chevron。
- **组头尺寸不得小于组体里的行**（2026 用户反馈修正）：成员行是 `text-control`(13px) / `min-h-7`(28px) / 图标 16px，所以组头取 `text-control` + `h-7` + `font-semibold`。**禁止退回 `text-caption`(12px) + `h-6`(24px)**——那会造成「容器比内容小」的倒置层级，用户一眼就觉得组头偏小。层级改由**字重（600 vs 400）与颜色（`text-secondary` vs `text-faint`）**承担，而不是缩小容器。回归守卫：`tests/processGroupRendering.test.mjs` 的「组头不得小于组体里的行」。
- 组头文案：
  - `running === true`：`t(activityCategoryLabelKey(topKind, "running"))` + 若有实时详情则追加 `t("timeline.processGroup.separator")` + 详情；文案走 `<ShimmerText>`（复用 `src/renderer/src/components/session/ShimmerText.tsx`）。
  - 已结束：`topActivityKinds(group.counts, 3)` → 分别取 `done` 文案，按 `joinTwo` / `joinList` + `listSeparator` 组装；超过 3 类用 `more` 包裹；**`counts` 为空且有思考时**用 `t("timeline.processGroup.analyzed")`。
  - 实时详情仅在**最后一个成员是 `tool-entry`** 时取其工具名 + 参数 → 复用 `timeline/toolPhrase.ts` 的 `getToolPhraseFromArgs(toolName, args).object`（**只取作用对象**：命令 / 路径 / 查询词），不拼 `loadingLabel`：类别标签已经说了在做什么，再拼「正在执行 …」是同一句两个「正在」，而没有可读参数的（如 `ask_question`）只会把原始工具名重复一遍。切回思考或取不到对象时不显示详情。**且仅在组体收起时显示**：展开后组体里那条运行中的工具行已经带命令 + 状态 + 秒表，组头再报一遍同一命令等于同一行「执行 …」一屏出现两次，长命令还会铺满整行挤压右侧 chevron（2026-11 用户截图反馈）。布局分工固定：标签 `shrink-0`（状态词永远完整可读），详情 `flex-[1_1_auto] truncate`（吃剩余宽度、尾部截断）——两者不参与同一场收缩竞争，长命令不得把标签压成省略号。回归守卫：`tests/processGroupRendering.test.mjs` 的「组头实时详情必须在组体收起时才显示」「组头实时详情只取作用对象，且标签不参与收缩」。
- **组体限高视口（2026-11 回归，用户决策）**：组体是 `max-h-[min(640px,60vh)] overflow-y-auto [scrollbar-width:none]` 的限高窗（行高 28px ≈ 22 行，滚动条隐藏），外层仍包 `ml-5 border-l-2 border-border-subtle pl-3` 的缩进与折叠语义。三条约束不可拆：
  1. **禁止 `overscroll-behavior: contain`**：到边后让浏览器把滚轮继续交给会话。外层时间线的 `resolveGestureOwner` 已按「内层有余量 → nested（不动外层跟随态）／内层到边 → timeline（正常滚会话）」判定归属，所以既没有旧版「组体到底、会话一像素不动」的死区，也不会幽灵改写跟随态。
  2. **整组只有一条滚轮**：组内工具卡/差分继续通过 `ProcessGroupBodyScrollContext` 让位（`maxHeight=null` → 不限高、不自转纵向滚轮），宽代码/diff 仍可横向滚动。
  3. **限高 flex 列里的子项一律 `shrink-0`**（AGENTS.md 记录过的高度塌陷事故）。
- **组内跟底与展开定位**：视口限高后外层 ResizeObserver 收不到增高通知，所以组体复用会话同一个跟底引擎（`lib/stick-to-bottom`，`{ initial: "instant", resize: "instant" }`），**不传** `reportUserIntent`（组内滚动不改外层跟随态）。展开定位只在「关 → 开」沿执行一次：自动通道（流式最新组）和手动点开都 `scrollToBottom({animation:"instant"})` 直接落底到最新内容并继续跟随；开着期间不重新定位。手动点开还会处理**外层会话视口**：点开前在跟底的读者保持外层跟底（引擎随增高贴底，组底始终停在输入框上方）；在浏览历史的读者只按 `processGroupReveal` 做最小向下滚动把组底露进视口（保留 8px 呼吸间距、不重新锁底），并订阅外层几何直到展开过渡与虚拟器测量落定，用户滚轮/触摸/键盘介入立即停止校正。
- **暂停跟底只挂在「会当场长高」的动作上（2026-11 修正）**：不在组体/折叠栏根节点挂 `onClickCapture`——整块捕获等于「点一下就永久停掉实时跟随」，点外链、划选、复制都被误伤。现在的暂停点是：组体「显示更早的 N 条步骤」（`usePauseGroupFollow`）、大折叠栏「显示更早」（停会话跟随）、以及成员展开（`ToolCard` / `ThinkingBlock` / `ExtensionEntryRow`）；**组头展开不再停跟底读者**（浏览态才先停外层并交给 `processGroupReveal` 最小滚动）。这些入口都调各自的 `restoreAt`（定位 + 解锁 + 取消在途动画），不裸写 `scrollTop`。
- **可发现性（滚动条隐藏后）**：组体左侧竖线上带上下两条渐隐提示（`data-process-group-overflow="up|down"`，只有方向、没有文字/计数、不占高度），由 `useProcessGroupBodyOverflow` 从组体既有几何订阅派生；仅当确有可滚内容时组体进入 Tab 顺序（隐藏滚动条的键盘入口）。
- **跳转落位要先露出组内目标（2026-11）**：会话跳转只移动会话这一层，组内成员可能被组体裁掉（Chromium 实测可见高度 0px，`getClientRects()` 非空所以不会退到轮次行 → 「跳到一条空白」）。因此 `scrollJumpTargetIntoView` 在算会话偏移**之前**调 `revealInNestedScrollers`（nearest 对齐、由内向外），收敛帧也每帧重露一次；内层必须走组体注册的 `restoreAt`（`registerNestedScrollerRestore`），裸写 `scrollTop` 不解锁锁底、下一帧增长又会拽回底部。
- **DOM 预算**：一级节点默认仅挂最近 16 个，组内成员 32 个；各自提供按批显示更早内容的入口。`ProcessFold` 保持自然高度、不设内部虚拟栈。会话轮次的外层虚拟化保留。
- **验证**：`tests/processFoldScroll.test.mjs` 验证自然布局、顺序、live 去重及分批挂载；`e2e/process-fold-scroll.spec.ts` 验证滚轮穿过长输出时只滚会话、流式增长跟随与上滚阅读保持。
- **组体内容 = 复用现有组件**：`thinking-entry` → `<ThinkingStep hidden={false} .../>`；`tool-entry` → `<ToolStep stopped={!running} hidden={false} .../>`。
- **扩展输出成员（2026-10 新增）**：appendEntry 投影卡（`meta.type === "customEntry"`）按用户决策折进过程组、不再单独成块：`groupToolMessages` 吸为 run 内 `extension-entries` 组员（连续条目合并且不拆组，run 未开始时保持独立卡兑底），`groupTurnProcess` 里与思考/工具同层入组（不截断、不计入 toolCount），组节点新增 `extensionCount` 字段。组头已结束文案追加扩展段 `t("timeline.processGroup.extension", { count })`（与工具段用 `joinTwo` 连接；纯扩展组只报扩展段、图标用 Puzzle）；组员行渲染 `turn/ExtensionEntryStep.tsx`（折叠行 + 展开看 data 字段）。`customMessage`（子代理完成通知）不受影响：仍是回合边界 + 独立通知卡。
- **组内挂载预算（必须做，否则会 OOM 回归）**：一个组可能有几百个成员，全挂进 DOM 就是当年 `turnMountBudget` 要治的事故（2026-08 渲染进程 OOM）。所以组体必须对 `group.members` 套 `boundMountedSteps(group.members, PROCESS_GROUP_MEMBER_LIMIT)`（`timeline/turnMountBudget.ts`，limit=32，从尾部保留）。**不要复用 `TIMELINE_MOUNTED_STEP_LIMIT`（单轮档 120）**：组体默认不挂载（`{props.open && (...)}`），点开才付，风险面是「一个被展开的组」，与「一轮的全部步骤」是两种风险面；两档并成一个常量的写法已在 2026-10 审查中判定为缺陷，`tests/processGroupRendering.test.mjs` 有反向守卫钉住（运行时比较两者大小，不从源码抠字面量）。`hiddenCount > 0` 时在**组体顶部**渲染与 TurnRow 同款的 ghost 入口按钮，文案用现有键 `t("timeline.showEarlierSteps", { count })`；点击后按「下界锚点 + 批次」追加挂载，不是一把梭的 `showAll` 全量挂载。**三档预算别搞混**：`group.members` 这一档的展开态在 `ProcessGroupStep.tsx`（`useState<{ groupId, anchor, batches }>`，取用时按 `expandedMembers?.groupId === props.group.id` 判定，组 id 变化自动回到未展开）；大折叠栏一级节点那一档是 `PROCESS_FOLD_NODE_LIMIT`（16），自然布局、不设内部虚拟滚动，展开态在 `ProcessFold.tsx` 且**只存 `{ anchor, batches }`**——那里整块挂在按 run id 的 key 上，留存 id 是冗余的。
- `aria-expanded` / `aria-controls` 必须有；组体 `id` 用 `useId()`。

### 4b. 组内标题与阅读位置

- 工具和思考标题随本项内容滚出，不得吸顶遮挡正文。长思考的「回到本项开头」图标与收起入口同在正文末尾，保留 Tooltip 和可访问名称。
- 回到开头与从正文末尾收起都经组体跟底引擎的 `restoreAt` 定位，不直接写 `scrollTop`，以同时解除锁底并取消在途跟随动画。
- 展开组按拆分后的命令与思考行计数：不超过 20 行时按自然高度排版，超过后虚拟化，初始可见范围按 640px 上限预留。两种形态保留相同的行节点与稳定 key，切换不应重置展开状态。
- 切回会话时，长组首屏预渲染末屏（手动/自动展开都落底到最新内容）。首次跟底在 `ResizeObserver` 中写入滚动位置，不能等下一次 `scroll` 事件才挂载末屏。后续测量、跟底和手动上滚仍由原来的滚动控制器处理。
- 已保留的单栏标签切换只改变可见性，最近访问顺序只用于淘汰，不移动已挂载的会话节点。没有布局盒时，不用读到的零覆盖组体视口、行高和滚动位置；重新可见后继续接受真实测量（包括有布局盒的零高度）。切回首帧既要有内容，又要保持跟底或原阅读位置。
- 组体统一拥有滚动/尺寸通知（`useProcessGroupScrollGeometry`），组内所有行共享订阅；listener、ResizeObserver、requestAnimationFrame 必须在组体收起/卸载时配对清理。不新增持久化设置。
- 组体保持单个纵向滚动窗；切回会话时核对第一条实际内容相对组体的位置，不能只验证折叠栏外框。

### `src/renderer/src/components/session/turn/ProcessFold.tsx`（Lead 负责）

```ts
export type ProcessFoldProps = {
  nodes: readonly TurnProcessNode[];
  stepsVisible: boolean;
  agentRunning?: boolean;
  isStreaming?: boolean;
  showThinking?: boolean;
  sessionId?: string;
  /** 当前 live 中间回复 id（容器外渲染，这里跳过避免双份） */
  liveInterimId?: string;
  groupState: ProcessGroupOpenState;
  onToggleGroup: (groupId: string, open: boolean) => void;
  onOpenFile?: (path: string) => void;
  onOpenExternal: (url: string) => void;
  onCollapse: () => void;
};
```

---

## 5. 设置开关：自动展开最新过程组（平铺显示已下线）

**2027-02 用户决策：过程组是时间线唯一展示方式。** 原「过程组显示」开关（`processGroupDisplay`）与扁平渲染循环（`TurnStepRow`）一并删除，
TurnRow 只渲染 `<ProcessFold/>`；旧 `settings.json` 里的字段在加载时丢弃（`SettingsStore.load` 的 `delete ...processGroupDisplay`），
不会回读、也不会被下一次保存写回。

新增的 boolean 设置 `expandLatestProcessGroup` **默认 `false`**：执行过程展开后，组体全部保持折叠，只手动点开。
开启时自动槽跟随最新组（`syncLatestGroup`）；关闭时 `clearAutoGroup` 清掉自动槽但保留手动打开的组。

遵循项目既有的 boolean 设置通路（**不新增 IPC**），需同步改这几处（**按符号定位，不要按行号**）：

| 文件 | 要改什么 |
|---|---|
| `src/shared/types/settings.ts` | `Settings` 里 `expandLatestProcessGroup: boolean`（紧邻 `expandInterimDuringStream`） |
| `src/main/settings/SettingsStore.ts` | `defaultSettings.expandLatestProcessGroup = false`；`load` 里布尔回落 + 丢弃旧 `processGroupDisplay`；`update` 里只接受布尔值 |
| `src/renderer/src/atoms/app-ui-atoms.ts` | `TurnFlowSettings` 类型 + `turnFlowSettingsAtom` 初值（`false`） |
| `src/renderer/src/preview/settings.ts` | 预览默认设置同源（`false`） |
| `src/renderer/src/App.tsx` | 把 `settings.expandLatestProcessGroup` 同步进 `turnFlowSettingsAtom`（同一个 `useEffect` + 依赖数组） |
| `src/renderer/src/components/app/settings/CommonTab.tsx` | 原「过程组显示」那一行位置换成 `anchor="common-expand-latest-process-group"` 的 `SettingSwitchRow` |
| `src/renderer/src/components/app/settings/unsavedChangesSummary.ts` | 字段目录登记 `expandLatestProcessGroup` |
| `src/renderer/src/utils/settingsFieldAnchors.ts` | 锚点 `common-expand-latest-process-group`（command palette 可搜） |

i18n 键见 §2b（zh-CN + en-US 手改，zh-TW 由 `node scripts/genZhTwCopy.mjs` 生成）。

**验收**：
- 设置页不再有「过程组显示」；时间线在任何设置组合下都只有过程组一种形态。
- 默认（关）= 组体全部折叠，点组头才展开；打开后最新组自动跟进，关掉即收回自动通道。
- 设置项在刷新后保持（走既有持久化通路）。

---

## 6. 验收与合并门禁（Lead 最终执行）

1. `npm run typecheck` 全绿。
2. 针对性测试：`tests/groupTurnProcess.test.mjs`、`tests/toolCategory.test.mjs`、`tests/processGroupState.test.mjs`、`tests/processGroupCopy.test.mjs`、`tests/turnDisplayStructure.test.mjs`、`tests/turnRowExecutionProcess.test.mjs`、`tests/timelineContentVisibility.test.mjs`、`tests/turnCollapsePolicy.test.mjs`、`tests/turnMountBudget.test.mjs`、`tests/selectionToolbarPolicy.test.mjs`、`tests/appSettingsDefaults.test.mjs`（若不存在则新建，断言 3 处默认值同源）全绿。
3. **唯一渲染路径**：TurnRow 里不得再出现 `processGroupDisplay` 二选一；`e2e/process-group-display.spec.ts` 的「默认不自动展开」用例守住了新默认（组体折叠 → 点组头才开）。
4. 视觉零回归：思考行 / 工具行 / 中间回复 / 最终回复 / 重试错误行**与改动前同款**（只有外层多了缩进与竖线）。
5. `TurnRow.tsx` 体量不得因本次改动继续膨胀（目标 ≤ 600 行；折叠区内容已抽到 `ProcessFold.tsx`）。
6. **滚轮与跟随归属（2026-11 回）**：组体是限高视口，但**不写 `overscroll-contain`**：组内还有余量时滚轮只滚组体（会话跟随态不变），到边后由浏览器把滚轮交还会话。组内工具输出继续让位，整组只有一条滚轮。`ProcessFold`（大折叠栏）保持自然高度。回归见 `e2e/process-fold-scroll.spec.ts`、`e2e/process-group-display.spec.ts`、`e2e/running-session-scroll.spec.ts`。

---

## 7. 实现结果与已知限制

### 落地清单

| 件 | 文件 |
|---|---|
| 工具活动归类（13 类） | `timeline/toolCategory.ts`（含 `ActivityCategoryLabelKey` 模板字面量联合，调用方零 `as`） |
| 分组纯函数 | `timeline/groupTurnProcess.ts`（含 `TurnStandaloneEntry`：把「一级行只有重试/错误」这条不变量写进类型） |
| 两级挂载预算 | `timeline/turnMountBudget.ts` 新增 `PROCESS_GROUP_MEMBER_LIMIT` / `PROCESS_FOLD_NODE_LIMIT` |
| 手风琴状态机 | `turn/useProcessGroupState.ts`（纯函数 + `useProcessGroupOpenState` 窄 hook） |
| 状态归属 | `atoms/session-atoms.ts`（`ProcessGroupOpenState` 定义在此 + family + 删会话清理） |
| 组组件 | `turn/ProcessGroupStep.tsx`（组头 `flex w-full`、组体限高视口 + 隐藏滚动条、组内预算） |
| 组体几何/跟底 | `turn/useProcessGroupScrollGeometry.ts`（组内一条 scroll 监听 + 尺寸观察）、`turn/processGroupScrollContext.ts`（让位标记 + 组体几何 context） |
| 大折叠栏内容 | `turn/ProcessFold.tsx` |
| 唯一渲染路径 | `turn/TurnRow.tsx`（直接渲染 `<ProcessFold/>`；原扁平渲染循环与 `TurnStepRow.tsx` 已于 2027-02 删除） |
| 设置开关 | `expandLatestProcessGroup`，默认 `false`（各层默认值同源 + 设置页开关行 + 未保存变更目录 + 锚点）；旧 `processGroupDisplay` 字段加载时丢弃 |
| i18n | 35 键 × 2 locale（过程组组头 33 + 设置项 2） |
| 测试 | `groupTurnProcess` / `toolCategory` / `processGroupState` / `processGroupCopy` / `appSettingsDefaults` / **`processGroupRendering`（结构契约）** |

### 设计上刻意做的三件事

1. **依赖方向**：`ProcessGroupOpenState` 定义在 `atoms`（atom 拥有该值），hook 从 atoms 取类型并 re-export —— 不是 atoms 反向 import components（那会层级倒置）。与 `RunStepsVisibleMemoryEntry` 的既有归属一致。
2. **不变量写进类型**：一级行只可能是重试/错误，用 `TurnStandaloneEntry` 表达，下游因此不需要「不可能分支」的兜底。
3. **不用 `as` 绕类型**：类别文案 key 返回模板字面量联合（26 个真实键），本身就是 `TranslationKey` 子集。

### 二次审计补丁（2026-08；滚动方案于 2026-11 更新）

| 缺陷 | 现象 | 修法 | 守卫 |
|---|---|---|---|
| 双层滚动条（2026-08） | 组体一层 + 组内工具卡/差分各一层，内层到边后像卡死 | 组内内层让位（`ProcessGroupBodyScrollContext` → `maxHeight=null`），整组只留组体一条滚轮 | `tests/processGroupNestedScroll.test.mjs`、`e2e/process-fold-scroll.spec.ts` |
| 到边死区（2026-11） | 组体写 `overscroll-contain`，到底后谁都不滚 | 去掉 `contain`，到边交还会话；外层按 `resolveGestureOwner` 判定归属 | `tests/processGroupNestedScroll.test.mjs`（禁 contain）、`e2e/process-fold-scroll.spec.ts` |
| 组体跟底（2026-11 回归） | 限高后外层收不到增高通知，新成员不再自动可见 | 组体复用同一跟底引擎（instant）；点击成员先 `restoreAt(当前)` | `e2e/process-fold-scroll.spec.ts` 的运行中贴底、展开不拽底用例 |
| 标题与切换会话 | 展开项标题遮挡正文或组内第一行前出现大段空白 | 标题随正文滚动，短组自然排版 | `e2e/process-layout.spec.ts`、`e2e/process-live-switch.spec.ts`、`e2e/process-fold-scroll.spec.ts` |
| 滚轮归属（D1） | 组内滚轮被误当成会话手势 | 组体只认领有余量的手势，到边后续由会话处理；宽 diff 仅保留横向滚动 | `e2e/process-fold-scroll.spec.ts` 的长输出、长 diff 用例 |
| 键入手势被截胡（D2） | 焦点在组体时 PageUp 把跟随态改掉而画面没动 | `handleKeyDown` 同样走 `resolveGestureOwner` 判定归属 | `tests/stickToBottomUserIntent.test.mjs` |
| running 判定过宽（D1'） | 尾部已追加中间回复，旧组仍转 shimmer 报「正在…」 | `running` 改为「最后一个节点就是这个组」 | `tests/groupTurnProcess.test.mjs` |
| 运行中组头类别滞后（D2'） | 组头写「正在搜索代码」，右侧详情却是「正在读取 xx」；工具后接思考时仍报旧工具 | `lastToolCategory()` 与详情只看最后一个成员：工具取当前类别，思考退回分析中 | `tests/groupTurnProcess.test.mjs` |

### 已知限制（v1）

1. **组体是唯一的内层视口**：组内还有余量时滚轮只滚组体（会话跟随态不变）；组体到边后继续滚才交还会话。`TurnRow` 的大折叠栏（`ProcessFold`）仍是自然高度，不放内部视口。
2. **长过程按批阅读**：默认挂载最近 16 个一级节点、每组 32 个成员，早期内容需要点「显示更早」；用户已展开内容的锚点语义不变。
3. **组体内目标的跳转**：`revealInNestedScrollers` 负责先把目标从组体露出（会话偏移在露出之后算、收敛帧每帧重露）；但目标若在**收起**的组里，仍按既有契约退到轮次行——不为了跳转一次展开几十个成员。
4. **隐藏滚动条的代价**：方向提示只有左侧竖线上的两条渐隐，没有「还有 N 条」这类定量信息；组体仅在确有可滚内容时进入 Tab 顺序，鼠标用户靠滚轮本身。
5. **`TurnRow.tsx` 变长**：两条渲染路径并存，文件已接近 AGENTS.md 的体量评估阈值。若后续要加第三种模式，应先把扁平路径也抽成独立组件。
6. **`hidden={!stepsVisible}` 分支是历史遗留**：Radix 折叠时子树整体卸载，该分支在当前结构下不可达（审计已确认），保留是为了不改变既有契约测试的语义。
