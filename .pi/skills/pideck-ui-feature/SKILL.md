---
name: pideck-ui-feature
description: "新增、修改或检查 PiDeck 任何前端页面、组件或样式前加载，包括 Electron 工作台与独立窗口、Web、手机壳、文档站。按 DESIGN.md 选用设计 Token、栅格、留白和响应式策略；覆盖侧栏、多 Tab、弹窗、时间线、设置、主题、交互原型及 Playwright 实拍验收。Use when designing, implementing or visually testing PiDeck interfaces and responsive layouts."
---

# PiDeck：前端与交互需求（原型 → 落地 → 视觉验收）

> 路径一律相对 **PiDeck 仓库根**。先保证贴合既有桌面工作台设计语言，再谈细节惊艳。
> 所有前端改动先执行 §0，交付前执行 §5–6。§1–4 的桌面规则只适用于桌面 renderer；Web / 手机壳沿用 `src/renderer/src/web/web.css`，文档站沿用本站主题，不套桌面控件高度、热区和皮肤。
> 参考文件：
> - `references/html-prototype-playbook.md`（单文件 HTML 交互原型标准、真实 `foundation.css` Token 模板、宽度滑块与对比交互）
> - `references/visual-qa-and-tools.md`（`build:fast` + Playwright 截图自查、25 条设计品质核对矩阵 + 12 点视觉审查表、外部开源工具协作边界）

## 红线

- **设计语言与工程约束唯一真源**：色板、字号轨道、间距、圆角、阴影、控件高度与 Named Rules 见 `DESIGN.md`；CSS 双轨、层序、标题栏热区、壁纸透明、皮肤与 `beUI` 约定见 `docs/ui-and-css.md`（不在本文件重复定义）。
- **零硬编码**：JSX 禁硬编码中英文（走 i18n）；禁写 `emerald-500` / `amber-400` / `rose-500` 等字面状态色；禁新增 `transition-all` 或手写 CSS class。
- **类型与体量**：禁止新增 `any` / 绕过检查的 `as` 强转；新文件目标 ≤ 400 行（hard ≤ 600）；存量巨文件（如 `src/renderer/src/App.tsx`）不得净增长。
- **协作与提交**：不自动 `git commit` / `push`；不触碰并行 agent 未提交文件；临时原型 HTML 与 `.pi-design/` 不留在仓库提交面。

## 0. 先读真源（不复制定义）

1. `DESIGN.md`：色板、排版轨道、4px 网格、阴影配给、Named Rules 与 Do's / Don'ts。
2. `.impeccable/config.json`：已登记的调色板豁免文件清单。
3. `docs/ui-and-css.md`：CSS 双轨、顶部 40px 拖拽热区、壁纸透明 Chrome 契约、样式 × 配色双维皮肤、`beUI` 迁移约定。
4. 目标域组件、样式入口与测试。先说明页面服务谁、主任务、最窄可用宽度及会被折叠的次要项；**改既有响应式断点或导航行为前先查 `git log`**，区分「历史有意约定」（如 `SettingsModal` 在 `≤820px` 上下横排）与「新引入回归」，勿盲目推翻。从 `DESIGN.md` 的 Token 表选取字号、留白、圆角、控件档。改共享 Token 时检查直接消费者和长文本；不把六套参考系统的原始尺寸带进组件。

## 1. 痛点拆解与桌面工作台定调

动手前先写清 4 件事（短表即可）：

| 维度 | 要回答的问题 |
|---|---|
| 核心痛点 | 用户当前觉得“土 / 固定 / 挤 / 难找 / 跳动”的具体场景是什么？ |
| 对象归属 | 状态跟谁绑定？（全局 / 项目 / 主会话 `sessionId` / 单个面板实例）切主会话时应该保留、切换还是收起？ |
| 状态与外观矩阵 | 默认 / 空 / 加载 / 错误 / 禁用、超长中英文、窄宽（抽屉 240–320px）、亮 / 暗、`data-appearance="terminal"` + `tui` 配色、彩色 `data-accent`、壁纸开启、四轨字号缩放（`data-ui/tab/chat/input-font-size`）。 |
| 复用边界 | 哪些现有 `ui-shadcn` 原语、图标（`lucide-react`）、工具函数和交互习惯直接复用？ |

- 桌面工作台参考心智：Antigravity / Alma / VS Code / Linear 的**克制、高密度、低噪音、可预测**。
- **不要把新需求焊在旧结构上**：若发现交互模型本身不对（如“全局单例侧边会话”vs“主会话绑定侧边提问”），先提炼目标模型并分片改。
- 涉及跨后端能力、IPC、持久化或迁移变更时，先走 `pideck-feature-spec` 冻结契约。

## 2. 交互分歧 → 先出单文件 HTML 原型拍板

**触发条件**（命中任意一条就必须先出原型，不直接改 React）：
- 存在 2 种以上合理交互方案（如“标签折行 vs 图标压缩 vs 下拉溢出菜单”）。
- 窄宽缩放手感、拖拽/折叠过渡、信息密度很难靠文字描述对齐。
- 重构用户高频路径的布局结构（标题栏、多 Tab 栏、右侧边栏、输入区、主导航）。

执行细则见 `references/html-prototype-playbook.md`：
1. 产出**零外链、单文件、1:1 对齐 `foundation.css` 语义 Token** 的可交互 HTML。
2. 必带**真实宽度滑块**（如 `240px–560px` + 像素读数）、**数据密度切换**（少量 / 溢出 / 超长中英文）、**亮 / 暗 / 壁纸 / `terminal` 等宽直角**切换。
3. 多方案放在同一页面直观对比或一键切换；确认后再写生产 React 代码。

## 3. 分层落代码

1. **纯策略抽离（先写可测核心）**：尺寸阈值、压缩算法、排序/过滤、溢出分组、持久化序列化等规则放 `src/renderer/src/utils/*.ts`（零 React 依赖），同步补 `tests/*.test.mjs`。
2. **状态归属清晰**：跨组件状态只用 Jotai（`src/renderer/src/atoms/`）；多栏/多会话订阅按 `sessionId` atom family 隔离，不订全局 `currentSession*`。
3. **视图与组件组装**：
   - 复用 `src/renderer/src/components/ui-shadcn/`（`DropdownMenu` / `Tooltip` / `Dialog` / `Tabs` / `ScrollArea` / `Button` / `Input` 等），不用原生 `<select>` 或裸 `<input>`。
   - 图标默认 `lucide-react`。
   - **动效分工**：缓动曲线与弹簧参数从 `src/renderer/src/lib/ease.ts`（`@/lib/ease`）取；**三档时长（120 / 200 / 320ms）使用 `src/renderer/src/styles/tailwind.css` 通过 `@utility` 注册的 `duration-fast` / `duration-base` / `duration-slow`（非 `@theme` duration token，因 Tailwind v4 duration utility 仅接受裸数字；CSS 运行时仍由 `:root` 兜底 `--duration-*`）**；只动 `transform` / `opacity`。常驻循环动画用 CSS `@keyframes`（见 `docs/ui-and-css.md`）。
   - 副作用与监听（`ResizeObserver`、`keydown`、timer）放 hook 并确保卸载清理；禁用 React 条件调用 hooks（`npm run check:hooks` 会拦 #310 崩溃）。**局部容器宽度自适应优先用 Tailwind v4 `@container` + `@max-[*]`**（如 `SettingBox` + `SettingRow` 在 `<460px` 单列堆叠），只有必须按容器宽做 JS 行为切换时才用 `ResizeObserver`。
   - **真实内容与克制表达**：用真实数据、真实状态与真实操作入口，不编造指标或假按钮；不默认套用营销型首页模板。
4. **避免重复搬运**：新增块与已有块结构相同时合并为共享原语或配置表，不复制粘贴两套 JSX。
5. **仓内标杆样板（Golden References，写前先对照）**：
   - **设置行与 `@container` 窄列堆叠**：`src/renderer/src/components/app/settings/SettingRows.tsx` + `SettingsSearchBox.tsx`
   - **工作区统一页头**：`src/renderer/src/components/common/PageHeader.tsx`
   - **无框签名工具行 / 扁平时间线**：`src/renderer/src/components/agents/tool-result.tsx` + `src/renderer/src/styles/timeline.css`
   - **多 Tab 右抽屉窄宽压缩与纯策略分离**：`src/renderer/src/utils/rightSidebarTabs.ts` + `src/renderer/src/components/workspace/RightSidebarLauncher.tsx`
   - **双维外观与稳定 ViewTransition 依赖键**：`src/renderer/src/hooks/appearance/useAppAppearance.ts` + `appearanceTransition.ts`
   - **虚拟化滚动容器接线**：`src/renderer/src/components/ui-shadcn/virtual-stack.tsx`

## 4. 桌面端九大暗坑自查清单

1. **Tailwind v4 颜色映射陷阱**：`bg-primary` / `text-primary` 对应 `--color-accent`，而 `text-accent` 会解析成悬停灰面；侧栏 hover 必用 `hover:bg-bg-hover`（细则与守卫见 `docs/ui-and-css.md` 与 `tests/lightNeutralBackground.test.mjs`、`tests/storeSuggestionChipContrast.test.mjs`）。
2. **顶部 40px 拖拽热区**：非 Radix 自定义 `createPortal(..., document.body)` 浮层须自带 `no-drag`；右上角 `fixed` 浮层按 `calc(var(--window-drag-height, 0px) + 16px)` 等写法让开热区（如 `src/renderer/src/components/overlays/ImportOverlayHost.tsx`；目前无单测硬编码断言 `52px`）；禁止给表单控件加全局 `no-drag`（机制与守卫见 `docs/ui-and-css.md`）。
3. **壁纸透明 Chrome**：新增带背景的 chrome/卡片/弹窗/输入框时核对 `:root[data-bg-image="on"]` 透明化与 `[data-slot="input"]` 玻璃底所在层（细则见 `docs/ui-and-css.md`）。
4. **限高滚动容器**：`overflow-y-auto` + `max-h-*` 内带 `overflow-hidden` 的子项必加 `shrink-0`；新增滚动容器二选一：
   - 接 `src/renderer/src/components/ui-shadcn/virtual-stack.tsx`，且容器上的 `ref={x}` 与 `<VirtualStack scrollRef={x}>` **标识符名完全相同**；
   - 在容器**上方**写 `scroll-ok: <类别>`，且 `<类别>` 必须是 6 个白名单值之一：`bounded | transient | nested | flip | probe | text`。
   注意：`npm run check:scroll-containers` 默认仅对 `measureElement` 清理违例 `exit 1`，未判定滚动容器仅 warn 并 `exit 0`；专项审计需传 `--strict` 才会对未判定项 `exit 1`。
5. **外观双维与视觉克制**：切 `data-appearance="terminal"` + `tui` 配色实测等宽 + `0px` 圆角；遵守 `DESIGN.md` 的 Flat Timeline、One Accent Rule、同心圆角、盒中盒 ≤ 2 层与状态不只靠颜色。
6. **无障碍与微交互**：图标按钮必有 `aria-label` 与 tooltip；折叠态保留 `sr-only` 文本；Tab / 列表支持 `focus-visible` 焦点环、Esc 关闭浮层并归还焦点、中键关闭（如适用）、窄宽溢出菜单含完整标题与逐项关闭；激活项自动滚入视口。
7. **四组词典 i18n 同步**：覆盖 `src/renderer/src/i18n/rendererCopy.zh-CN.ts`（+ `en-US`）、`src/shared/i18n/mainProcessCopy.ts`、`src/main/web/WebI18n.ts`、`src/main/feishu/FeishuI18n.ts`；改 `zh-CN` 后必跑 `node scripts/genZhTwCopy.mjs`（格式约束见 `docs/engineering-standards.md` §i18n 文案）。
8. **双轨响应式、测宽与重复控件陷阱**：`@layer legacy` 的 `@media (max-width: ...)` 会被 TSX 上的 `@layer utilities`（`flex-row`/`flex-col`）静默压死，必须在 TSX 同步补齐 `max-[820px]:*`；严禁把 `ResizeObserver` / `clientWidth` 测宽挂在 `display: contents` 元素上（恒为 `0`），并守卫 `node.clientWidth > 0` 防 `forceMount + hidden` 误判；紧凑模式下勿在可见搜索框旁重复放无新功能的放大镜按钮。
9. **ViewTransition 对象引用陷阱**：调用 `document.startViewTransition()` 的 effect（如 `useAppAppearance`）不得直接依赖 IPC 回读的新对象引用（`customTheme` / `customThemeOverrides`），须先转成稳定原始值 key，避免切会话或保存无关设置时整窗过渡吞掉指针命中（见 `docs/ui-and-css.md`）。

## 5. 视觉拍照自查与外部工具协作

- 每次修改 `src/` 后、执行 Playwright 前必先跑 `npm run build:fast`。
- 实拍命令、证据选取、必看矩阵、**25 条设计品质核对表 + 12 点视觉审查表**及外部工具协作边界统一见 `references/visual-qa-and-tools.md`（未安装外部包严禁擅自 `pi install`）。
- 交付记录：`页面 / 视口 / 主题与状态 / 截图路径 / 问题与复验结果`；未实拍的范围不能报通过。

## 6. 必过验证门禁 & 收尾

门禁命令直出，禁止管道吞退出码（PowerShell 5.1 用 `;` + `$LASTEXITCODE`）：

```bash
npm run typecheck
npm run check:hooks
npm run check:file-size
npm run check:test-shape
npm run check:scroll-containers   # 新增/改动滚动容器时
node --test tests/<相关>.test.mjs
# 跨平台且支持忽略 CSS（勿传未忽略全仓目录，防污染并行脏工作树）
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

涉样式、主题、壁纸、热区或 i18n 时，加跑对应守卫：

```bash
node --test tests/uiDesignDisciplineGuard.test.mjs tests/fontSizeDiscipline.test.mjs tests/spacingRhythm.test.mjs tests/motionTokenDiscipline.test.mjs tests/cssCascadeLayers.test.mjs tests/appearanceThemes.test.mjs tests/themeContrast.test.mjs tests/lightNeutralBackground.test.mjs tests/storeSuggestionChipContrast.test.mjs tests/wallpaperChromeTransparency.test.mjs tests/titlebarFloatingHitTest.test.mjs tests/zhTwCopy.test.mjs tests/rendererProductCopyI18n.test.mjs
```

收尾时列出：① 本任务改动文件；② 行为变化与交互决策；③ 验证命令与结果（含截图自查结论）；④ 询问用户是否提交，停手不自动 commit。
