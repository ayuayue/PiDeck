---
name: pideck-ui-feature
description: "PiDeck 桌面端 UI 与交互需求的端到端设计、原型、落地与视觉验收流程——新增或重构侧边栏、抽屉、多 Tab、弹窗、工具栏、时间线卡片、设置页、窄宽自适应、主题/壁纸适配、微交互，或需要出单文件 HTML 交互原型拍板、用 Playwright 截图自查视觉回退时加载。吸收 Google Generative UI / DESIGN.md 方法论与外部视觉 QA 工具协作约定，但以 PiDeck 既有设计系统为准。Use when designing, prototyping, refactoring, or visually verifying PiDeck desktop UI features, layouts, themes, or narrow-width ergonomics."
---

# PiDeck：前端与交互需求（原型 → 落地 → 视觉验收）

> 路径一律相对 **PiDeck 仓库根**。先保证贴合既有桌面工作台设计语言，再谈细节惊艳。
> 适用范围：桌面端 renderer；**Web / 手机壳（`src/renderer/src/web/WebChatApp.tsx`、`src/renderer/src/web/web.css`、`mobile-capacitor/`）是独立设计轨道**，不硬套桌面 `foundation.css` 与 32/36px 高度。
> 参考文件：
> - `references/html-prototype-playbook.md`（单文件 HTML 交互原型标准、真实 `foundation.css` Token 模板、宽度滑块与对比交互）
> - `references/visual-qa-and-tools.md`（`build:fast` + Playwright 截图自查、8 点视觉审查表、外部开源工具协作边界）

## 红线

- **审美真源唯一**：一切颜色、字号、间距、圆角、阴影以 `DESIGN.md`（"The Ink Workbench"）与 `docs/ui-and-css.md` 为准；禁止引入外部“落地页风”渐变、玻璃拟态、彩虹图标墙或第二强调色。
- **零硬编码与字号/高度纪律**：
  - JSX 禁止硬编码中英文（走 i18n 四组词典）；禁止写 `emerald-500` / `amber-400` / `rose-500` 等字面状态色。
  - 界面字号严格复用 `11`（Tab / micro）/ `12`（caption）/ `13`（control）/ `14`（body）/ `16`（title / chat）`+ 20`（heading）轨道，禁止裸写 `text-[13px]`。
  - **表单输入/选择控件高度只用 36 / 32 两档**（`h-9` / `h-8`），按钮统一走 `Button` 的内置 `size` variant（`xs`/`sm`/`default`/`lg`/`icon`），禁止在调用处临时写 `h-7` / `h-10`。
- **CSS 双轨铁律**：新改动只写 Tailwind v4 + `src/renderer/src/components/ui-shadcn/` 原语；禁止新增手写 CSS class；禁止 `transition-all`；禁止用 `!important` 反转层序（`theme < base < components < vendor < legacy < utilities`）。
- **类型与体量**：禁止新增 `any` / 绕过检查的 `as` 强转；新文件目标 ≤ 400 行（hard ≤ 600）；存量巨文件（如 `src/renderer/src/App.tsx`）不得净增长。
- **协作与提交**：不自动 `git commit` / `push`；不触碰并行 agent 未提交文件；临时原型 HTML 与 `.pi-design/` 不留在仓库提交面。

## 0. 先读真源（不复制定义）

1. `DESIGN.md`：色板、排版轨道、4px 网格、阴影配给、Named Rules 与 Do's / Don'ts。
2. `.impeccable/config.json`：已登记的调色板豁免文件清单。
3. `docs/ui-and-css.md`：CSS 双轨、顶部 40px 拖拽热区、壁纸透明 Chrome 契约、样式 × 配色双维皮肤、`beUI` 迁移约定。
4. 目标域现有组件与测试（如抽屉域参考 `src/renderer/src/utils/rightSidebarTabs.ts`、`src/renderer/src/utils/rightSidebarQuickBar.ts`）。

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
   - **动效分工**：缓动曲线与弹簧参数从 `src/renderer/src/lib/ease.ts`（`@/lib/ease`）取；**三档时长（120 / 200 / 320ms）用 `src/renderer/src/styles/tailwind.css` 定义的 `duration-fast` / `duration-base` / `duration-slow`（或 `var(--duration-*)`）**；只动 `transform` / `opacity`。常驻循环动画用 CSS `@keyframes`（见 `tests/runStateAnimation.test.mjs`），禁用 Motion `repeat: Infinity`。
   - 副作用与监听（`ResizeObserver`、`keydown`、timer）放 hook 并确保卸载清理；禁用 React 条件调用 hooks（`npm run check:hooks` 会拦 #310 崩溃）。
4. **避免重复搬运**：新增块与已有块结构相同时合并为共享原语或配置表，不复制粘贴两套 JSX。

## 4. 桌面端七大暗坑自查清单

1. **Tailwind v4 颜色映射陷阱（头号隐身坑）**：
   - 主题强调色 `--color-accent` 对应 **`bg-primary` / `text-primary`**；
   - **`bg-accent` / `text-accent` 对应 `--color-bg-active`（悬停灰面）**——写 `text-accent` 会亮暗双色字底同色消失（守卫 `tests/storeSuggestionChipContrast.test.mjs`）！
   - 侧栏（`#f7f7f7`）上的行 hover **必用 `hover:bg-bg-hover`**（禁用 `hover:bg-muted`，后者 `#f4f4f4` 亮度更接近白纸会反向发亮看不见；守卫 `tests/lightNeutralBackground.test.mjs`）。
2. **顶部 40px 拖拽热区**：压在标题栏上的 Radix portal 浮层靠 `foundation.css` 的 `no-drag` + `titlebarCollisionPadding()`（`src/renderer/src/lib/titlebarInset.ts`）；**非 Radix 的自定义 `createPortal(..., document.body)` 浮层不在默认选择器内，必须自带 `no-drag`**，右上角 `fixed` 浮层须夹紧 `top >= 52px` 防止遮住窗口关闭键；禁止对表单控件加全局 `no-drag`（守卫 `tests/titlebarFloatingHitTest.test.mjs`、`e2e/session-titlebar-drag.spec.ts`）。
3. **壁纸透明 Chrome**：新增带背景的 chrome/卡片/弹窗/浮层时，核对 `:root[data-bg-image="on"]` 下是否在正确层透明化（utility 背景必须在 `src/renderer/src/styles/tailwind.css` 的 `@layer utilities` 内压制，放 legacy 层会静默失效；守卫 `tests/wallpaperChromeTransparency.test.mjs`）。
4. **限高滚动容器**：`overflow-y-auto` + `max-h-*` 内的带 `overflow-hidden` 子项必加 `shrink-0`；新增滚动容器必须二选一：
   - 接 `src/renderer/src/components/ui-shadcn/virtual-stack.tsx`，且容器上的 `ref={x}` 与 `<VirtualStack scrollRef={x}>` **标识符名必须完全相同**；
   - 在容器**上方**写 `scroll-ok: <类别>`，且 `<类别>` 必须是 6 个白名单值之一：`bounded | transient | nested | flip | probe | text`（写其他词会 `exit 1`，见 `npm run check:scroll-containers`）。
5. **外观双维与视觉克制**：切到 `data-appearance="terminal"` + `tui` 配色确认等宽字体 + 0 圆角下不撑爆；Flat Timeline（时间线行不加 `box-shadow`）；One Accent Rule（一屏最多一个强调色、占比 ≤ 10%）；状态色与身份色不混用。
6. **无障碍与微交互**：图标按钮必有 `aria-label` 与 tooltip；折叠态保留 `sr-only` 文本；Tab / 列表支持 `focus-visible` 焦点环、Esc 关闭浮层并归还焦点、中键关闭（如适用）、窄宽溢出菜单含完整标题与逐项关闭；激活项自动滚入视口。
7. **四组词典 i18n 同步**：覆盖 `src/renderer/src/i18n/rendererCopy.zh-CN.ts`（+ `en-US`）、`src/shared/i18n/mainProcessCopy.ts`、`src/main/web/WebI18n.ts`、`src/main/feishu/FeishuI18n.ts`。改任何 `zh-CN` 词典后**必跑 `node scripts/genZhTwCopy.mjs`**（禁止手改 `*.zh-TW.ts`）。注意 `genZhTwCopy.mjs` 是严格行正则翻译器，**词典内只许 Tab 缩进的纯单/双引号字符串字面量，禁止反引号模板字符串与三元表达式**。

## 5. 视觉拍照自查与外部工具协作

完整步骤见 `references/visual-qa-and-tools.md`：
- **每次修改 `src/` 后、执行 Playwright 前，必须先跑 `npm run build:fast`**（Playwright 启动的是 `out/main/index.js` 编译产物，不是 Vite dev 热更）。
- 跑对应域 E2E 或 `e2e/visual-tour.spec.ts` 产图到 `test-results/visual/`，再用图像读取工具**亲眼检查**截图。
- **外部工具借力（按需）**：未安装 `pi-frontend-check` / `pi-design-mode` 等外部包时，**严禁在任务中擅自 `pi install`**，直接回退仓内 Playwright；外部 `stitch-skills` / `pi-frontend-create` 仅限从 0 到 1 独立新页面（如 `docs-site/`），禁覆盖桌面端 `DESIGN.md`。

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
node --test tests/cssCascadeLayers.test.mjs tests/appearanceThemes.test.mjs tests/themeContrast.test.mjs tests/lightNeutralBackground.test.mjs tests/storeSuggestionChipContrast.test.mjs tests/wallpaperChromeTransparency.test.mjs tests/titlebarFloatingHitTest.test.mjs tests/zhTwCopy.test.mjs tests/rendererProductCopyI18n.test.mjs
```

收尾时列出：① 本任务改动文件；② 行为变化与交互决策；③ 验证命令与结果（含截图自查结论）；④ 询问用户是否提交，停手不自动 commit。
