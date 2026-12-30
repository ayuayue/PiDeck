---
name: PiDeck
description: Multi-project desktop workbench for local coding agents
colors:
  ink: "#18181b"
  ink-strong: "#09090b"
  ink-soft: "#e5e7eb"
  paper: "#ffffff"
  rail: "#f7f7f7"
  canvas: "#ffffff"
  canvas-raised: "#fafafa"
  ash: "#f4f4f4"
  ash-hover: "#eaeaea"
  ash-active: "#e4e4e4"
  charcoal: "#202124"
  slate: "#4a4a4a"
  graphite: "#666666"
  mist: "#9a9a9a"
  ink-inverse: "#ffffff"
  hairline: "rgba(13, 13, 13, 0.1)"
  hairline-strong: "rgba(13, 13, 13, 0.13)"
  hairline-bold: "rgba(13, 13, 13, 0.17)"
  danger: "#b42318"
  success: "#14703a"
  warning: "#854d0e"
  info: "#1d4ed8"
  thinking: "#6366f1"
  code-surface: "#111418"
  code-ink: "#d1d5db"
typography:
  wordmark:
    fontFamily: "PiDeckDepartureMono, ui-monospace, monospace"
    fontSize: "18px"
    fontWeight: 700
    letterSpacing: "0.02em"
  accent-serif:
    fontFamily: "PiDeckPlantin, Georgia, Times New Roman, serif"
    fontSize: "14px"
    fontWeight: 400
  heading:
    fontFamily: "system UI stack with CJK fallbacks"
    fontSize: "20px"
    lineHeight: "28px"
    fontWeight: 600
  title:
    fontSize: "16px"
    lineHeight: "24px"
    fontWeight: 600
  body:
    fontSize: "14px"
    lineHeight: "22px"
    fontWeight: 400
  chat:
    fontSize: "16px"
    lineHeight: "1.6"
    fontWeight: 400
  control:
    fontSize: "13px"
    lineHeight: "20px"
    fontWeight: 500
  caption:
    fontSize: "12px"
    lineHeight: "18px"
    fontWeight: 400
  micro:
    fontSize: "11px"
    lineHeight: "16px"
    fontWeight: 400
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, \"Liberation Mono\", \"Microsoft YaHei UI\", \"Microsoft YaHei\", \"PingFang SC\", \"HarmonyOS Sans SC\", \"Hiragino Sans GB\", \"Noto Sans CJK SC\", monospace"
    fontSize: "13px"
    lineHeight: "1.7"
    fontWeight: 400
  dense-micro:
    fontSize: "10px"
    lineHeight: "12px"
    fontWeight: 500
  boot-wordmark:
    fontFamily: "PiDeckDepartureMono, ui-monospace, monospace"
    fontSize: "40px"
    fontWeight: 700
    letterSpacing: "0.06em"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
  pill: "999px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-inverse}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "color-mix(in srgb, #18181b 90%, transparent)"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.charcoal}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.charcoal}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.charcoal}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "4px 12px"
  badge-status:
    backgroundColor: "color-mix(in srgb, #14703a 15%, transparent)"
    textColor: "{colors.success}"
    rounded: "{rounded.md}"
    padding: "2px 6px"
---

# Design System: PiDeck

**开发入口**：新增、修改任何前端页面前先读本文、[工程约定](docs/ui-and-css.md) 和 [pideck-ui-feature](.pi/skills/pideck-ui-feature/SKILL.md)。交付前按[实拍流程](.pi/skills/pideck-ui-feature/references/visual-qa-and-tools.md)渲染目标页面，检查宽窄屏、对齐、留白、层级与移动端；发现问题修复后同条件重拍。不能只凭构建成功验收。

## 设计选型

个人开发者和小团队会在多个项目之间反复切换，长时间读会话、比较工具输出，再回到输入框。桌面优先保证阅读空间、操作位置稳定和键盘可达；手机优先让人看到当前会话并能继续发送。保留 Electron + React 19 + Tailwind v4 + shadcn 的现有实现。不引入第二套组件库。

| 官方参考 | PiDeck 取舍 |
|---|---|
| [Fluent 2 · Layout](https://fluent2.microsoft.design/layout) | 主规则：用 4px 步进和邻近关系分组；能用留白区分的内容不再加一层卡片。 |
| [Atlassian · Spacing](https://atlassian.design/foundations/spacing/) | 主规则：跨页共用有限的间距令牌；不再并列维护一份以 8px 命名的刻度。 |
| [Carbon · Spacing](https://carbondesignsystem.com/elements/spacing/overview/) | 日志、设置和数据表区分控件内部与区块之间的间距；不把微调值当通用间距。 |
| [Ant Design · Layout](https://ant.design/docs/spec/layout) | 数据列共用对齐线和固定栏沟，内容宽度弹性变化；不把可拖拽面板切成 24 等份。 |
| [Apple HIG · Layout](https://developer.apple.com/design/human-interface-guidelines/layout) | 尊重系统安全区、方向和字号变化；不照搬原生平台控件尺寸。 |
| [Google · Material 3 Adaptive](https://developer.android.com/develop/ui/compose/layouts/adaptive) · [窗口尺寸](https://developer.android.com/develop/ui/compose/layouts/adaptive/use-window-size-classes) | 根据可用窗口切换常驻栏与抽屉，不按设备型号判断，不叠加一套 dp 断点。 |

## Overview

**Creative North Star: "The Ink Workbench"**

PiDeck 的界面像一张摊开的制图台：纸是白的，线是墨的，工具放在手边而不是摆在橱窗里。它默认不使用彩色——浅色主题是白纸、灰轨、近黑的动作色，深色主题是把同一张纸反相成 `#121212` 的炭面。颜色只在有语义的时候出现：成功、警告、危险、工具、思考。

密度是它的性格。11px 的微标签、13px 的控件文字、14px 的界面正文、16px 的会话正文——四档各司其职，没有为了"显大气"而放大任何一档。层级靠底色阶梯（画布 → 白卡）和 0.1 透明度的墨线建立，而不是靠投影。整块时间线里唯一长期保留投影的元素是底部输入框：它需要"浮起来"，其它所有东西都应该"贴住"。

动效是功能性的，不是表演性的。三档时长（120 / 200 / 320ms）覆盖微反馈、常规、面板级切换，缓动统一，布局动画只动 transform 与 opacity。

**Key Characteristics:**
- 单色默认：中性灰阶 + 一个可替换的主题色，同一屏不出现两个强调色
- 墨线而非灰线：边框用 `rgba(13,13,13,.10/.13/.17)` 的透明墨水，随底色自动融合
- 白卡浮于画布：内容面比画布亮一档，深度靠色阶不靠阴影
- 紧凑四档字号：11 / 13 / 14 / 16，会话正文单独一轨
- 静默界面：无渐变装饰、无玻璃拟态、无彩色图标墙

## Colors

一套中性墨阶 + 一个主题色 + 四个状态色的克制调色板；颜色是信息，不是装饰。

### Primary
- **Ink Black** (#18181b): 默认主题色。主按钮底、选中态、focus ring 的外圈基准。它是"最重的墨"，不是品牌色。
- **Lamp Black** (#09090b): ink 的加深档，用于 hover、聚焦环、需要压过背景的描边。
- **Ink Soft** (#e5e7eb): 主题色的淡底，用于下拉 hover / 选中高亮。

主题色不再作为独立下拉暴露在设置页，而是随外观配色联动：切换 `PALETTE_PRESETS` 时自动写入 `settings.accent` 并落到 `data-accent`；`default`、`green` (`#4a7854`)、`blue` (`#2563eb`)、`purple` (`#7c3aed`)、`amber` (`#b45309`)、`rose` (`#e11d48`) 保留供 `themePalette="custom"` 与旧版数据兼容。换色只替换 `--color-accent` 家族，其它语义色不动。

内置配色（`PALETTE_PRESETS`）包括 `classic-green`（出厂中性黑白灰）、`fresh-green`、`graphite`、`sea-blue`、`warm-beige`、`parchment`（暖纸面 + 赤陶土主色 `#b0562f` / 暗色 `#c96442`，由 CSS 块直接接管 accent）、`tui`（移植 pi 终端主题色板）及用户自定义的 `custom`。

### Neutral
- **Paper** (#ffffff): 应用底、面板底、卡片底。浅色主题里"内容"就是纸。
- **Rail** (#f7f7f7): 左侧项目 / 会话栏。比纸暗一档，形成"轨道"而不是"另一个面板"。
- **Canvas** (`#ffffff`, 对齐 `--color-bg-page`): 会话画布。卡片与浮层通过细墨线和底色阶梯与画布分层。
- **Canvas Raised** (`color-mix(in srgb, var(--color-bg-sidebar) 62.5%, var(--color-bg-panel))`, 约 `#fafafa`): 右抽屉的提亮近白面，介于侧栏与主画布之间。
- **Ash** (#f4f4f4): 弱面——行内代码底、引用块、徽章底、空态底。
- **Ash Hover** (#eaeaea) / **Ash Active** (#e4e4e4): 悬停与选中。列表行默认无底，hover 才出现。
- **Soft Charcoal** (#202124): 主文字。不是纯黑——纯黑在长阅读里太硬。
- **Slate** (#4a4a4a): 次级文字、说明、时间戳。
- **Graphite** (#666666): 三级文字、元信息。
- **Mist** (#9a9a9a): 最弱文字、占位符、禁用。
- **Hairline** (`rgba(13,13,13,0.1)`) / **Hairline Strong** (0.13) / **Hairline Bold** (0.17): 三级描边。透明墨水叠在任意底色上都能自洽，这是它优于 `#e5e5e5` 的原因。

### Secondary
- **Tool Blue** (#1d4ed8): 工具调用行的图标与状态。工具不是"链接"，是"工具"。
- **Thinking Indigo** (#6366f1): 思考行的图标。与工具蓝刻意区分，两行并排时能一眼分开。

### Tertiary
- **Danger** (#b42318) / **Success** (#14703a) / **Warning** (#854d0e): 状态三色。暗色主题下整体提亮到 400 档（`#f87171` / `#4ade80` / `#fbbf24`），soft 底换成深色版本，不允许浅色 soft 底漏进暗色界面。
- **Code Surface** (#111418) / **Code Ink** (#d1d5db): 代码块固定深底，不随主题反转——代码永远是"另一块屏"。

### Identity
用来回答「这是哪类东西」，不回答「它状态如何」。四个角色固定，不允许新增第五个：

- **Tool** (`--color-identity-tool`): 工具、插件、预设、飞书等外部集成。
- **Agent** (`--color-identity-agent`): Agent 本体、生成物、子代理、侧任务。
- **Source** (`--color-identity-source`): pi 这类主来源的会话徽章。
- **Source Alt** (`--color-identity-source-alt`): 导入来源（codex 等）的会话徽章。

每个角色配 `-soft`（12% 淡底）与 `-line`（32% 描边），暗色随基础色自动派生，不需要 `dark:` 变体。

### Documented Exceptions

这些值**不属于**调色板漂移，已登记在 `.impeccable/config.json` 的 detector `ignoreFiles` 豁免里，改动它们时不需要同步 DESIGN.md：

- **Token 定义与预设源**：`foundation.css`（语义 token 与皮肤/配色色板块）、`tailwind.css`（Tailwind v4 `@theme` 桥接与兼容层）、`themePresets.ts`（预设色块预览）。
- **语法高亮与编辑器**：`codemirrorSetup.ts`（CodeMirror 主题色）、`components/session/markdown/piTuiShikiThemes.ts`（Shiki TUI 语法主题）—— 只在代码块 / 编辑器内生效，随主题切换。
- **第三方品牌与文件图标**：`file-icons.css`、飞书 `#3370FF`（含 `components/feishu/FeishuLinkIndicator.tsx`）、微信 `#2cb35c`、`config/mcpServiceBrandIcons.tsx`、`components/session/acpBrandLogos.tsx`、`components/session/SessionSourceBadge.tsx`、`components/session/sessionSourceLogos.tsx`、`components/workspace/ExternalEditorOverlay.tsx` —— 品牌原色与文件类型色不得随意改写。
- **用户调色板与主题色块**：`components/app/settings/CustomThemeSection.tsx`（自定义主题色块预览/拾色默认值）、`components/sidebar/SessionGroupsSection.tsx`（用户可选分组色板）。
- **二维码 / 画布 / 品牌图形 / 引导动画**：`components/app/PiLogoCanvas.tsx`、`PiTuiLogo.tsx`、`piTuiLogoData.ts`、`LogoMark.tsx`、`components/app/PiDeckGlyph.tsx`、`pet/PetOverlay.tsx`、`components/app/settings/useQrDataUrl.ts`、`config/TokenDanceTopUpDialog.tsx`、`components/app/SupportPiDeckDialog.tsx`、`components/onboarding/OnboardingOverlay.tsx`、`components/onboarding/OnboardingReelScenesTop.tsx`（黑白矩阵、Logo 渐变、宠物美术、赞助页与引导演示资产）。
- **终端配色**：`terminalThemes.ts` 是终端 ANSI 调色板，与 UI 调色板无关。
- **阴影与兜底**：`rgba(0,0,0,.08)` 这类阴影色、`var(--color-danger, #dc2626)` 里的兜底值不算调色板成员。
- **Web 远端界面**：`web/web.css` 是独立的第二套语言——逐字取自官方 `@deepseek-ai/dsh-web-frontend` 的 alias token（含自己的亮/暗值），只作用于 Web 页面。它与桌面端调色板**故意不同**，不要为了"统一"把它并入 foundation。
- **起始页强调词**：`SessionStartSurface.tsx` 标题中 `yours` 的 `#4d91b1`（浅）/ `#80bad4`（暗）为刻意保留的静态品牌点缀色，不跟随 `data-accent`；字体仍走 `--font-family-brand`（`PiDeckPlantin`，保留 `Georgia` 兜底）。

### Named Rules

**The One Accent Rule.** 一个界面里只有一个强调色。它由用户的主题设置决定，不能被局部覆盖成第二个品牌色。强调色占屏面积控制在 10% 以内。

**The Ink Line Rule.** 边框永远用墨水的 alpha（`.10/.13/.17`），不用不透明灰。同一屏里出现 `#e5e5e5` 这类实色边框就是错的。

**The Identity Is Not Status Rule.** 身份色只回答「这是哪类东西」，不能用来表示成功/失败/危险。反过来也成立：状态色不能拿来区分来源。两者混用会让"红色"同时意味着"失败"和"codex"。

**The Status Never Borrows Brand Rule.** 成功/警告/危险/信息只用自己的语义 token。禁止写 `emerald-500` / `amber-400` / `rose-500` 这类字面色——那会让同一状态在浅色、暗色、皮肤三套环境里长成三种颜色。

**The Non-Color-Only Status Rule.** 状态指示器必须搭配图标、形状或文本，不得只靠颜色区分（色弱与低对比环境下仍需一眼可辨）。

## Typography

**Wordmark Font:** PiDeckDepartureMono（打包的像素等宽字体）——只用于侧栏与关于页的品牌字标，不进正文。当前仅打包 `font-weight: 400`（`DepartureMono-Regular.woff2`），字标上的 `700` 为浏览器合成粗体，小字号像素字勿强行加粗。
**Accent Serif:** PiDeckPlantin（可变字重 300–900，`Georgia` 兜底）——只用于设置页数字读数与空态标题的斜体强调，是唯一允许的衬线用法。
**Body Font:** 系统 UI 栈，CJK 优先（`-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif`）。
**Mono Font:** `ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Hiragino Sans GB", "Noto Sans CJK SC", monospace`——中文在 11px 等宽小字里必须命中 UI 字体，落到宋体会糊；`Cascadia Code` 仅出现在错误边界样式（`surfaces.css`）的局部回退栈中。

**Character:** 系统原生、不加载 webfont。界面读起来应该像操作系统的一部分，而不是一个网页。中文优先意味着行高比西文排版更松：正文 22px 行高配 14px 字号。

### Hierarchy
- **Heading** (600, 20px / 28px): 页面级标题、设置分组标题。
- **Title** (600, 16px / 24px): 面板标题、会话标题、对话框标题。
- **Body** (400, 14px / 22px): 界面正文、设置项说明。
- **Chat** (400, 16px / 1.6): 会话正文。独立一轨，不随"界面字号"缩放，只随"会话字号"缩放——读代码解释和读设置项是两种阅读行为。
- **Control** (500, 13px / 20px): 按钮、输入框、下拉、菜单项。控件统一 13px，比正文小一档是刻意的。
- **Caption** (400, 12px / 18px): 元信息、时间戳、次要标签。
- **Micro** (400, 11px / 16px): 徽章、Tab 标题、极密集的辅助信息。
- **Dense Micro** (500, 9–10px): 只允许出现在徽章计数、行内 chevron、widget 弹层这类"一个字符也要塞进去"的位置。它随界面字号缩放，不是新的一档阅读字号。

字号不是固定像素：`data-ui-font-size`（紧凑/默认/宽松）整体缩放界面档，`data-chat-font-size` 单独缩放会话档（并派生 `text-chat-row` / `text-chat-detail`）。任何新字号都必须挂到已有 token 上，不能写裸 `text-[13px]`。守卫 `tests/fontSizeDiscipline.test.mjs` 的豁免项仅限：`9px`（折叠箭头等纯装饰符）、`10px`（`dense-micro` 徽标计数）、`>=20px`（展示型大标题/hero），以及 vendored 目录 `components/ui-shadcn/` 与 `components/motion/`。

**视觉重点、字重克制、可读底线与数字对齐**：
- 每个区域保留一个明确视觉重点（标题、关键状态或主操作），不把所有元素做成同等权重。
- **避免所有文字同时加粗**：`font-semibold` / `font-bold` 仅留给标题、强调读数与当前激活项；正文、描述与菜单未选中项保持 `400`/`500`；元信息 / 分组标签的字重不得高于其所属区段或卡片标题；元信息徽章使用淡底软色（`-soft`），不用高对比实色黑白粗体标签。
- **辅助文字弱化但必须清晰可读**：禁止用 `text-muted-foreground/40..70` 或低 `opacity` 压阅读文本与表单说明；次级说明走 `text-text-secondary`，三级元信息走 `text-text-tertiary`。
- **突出核心数字，统一数字对齐**：统计卡/汇总读数用字号与字重拉开层级，所有可比数字、计数、进度与时间戳统一 `tabular-nums`，表格数字列右对齐。

### Named Rules

**The Four-Step Rule.** 11 / 13 / 14 / 16 是主阶，12 只作说明，20 用于页级标题。先通过位置、间距和字重表达层级，不为单个页面增加字号。

**The Chat Is Its Own Track Rule.** 会话正文用 `text-chat`（CSS 用 `--font-size-chat`），不跟随界面字号设置。混用会让"把界面调大"变成"把聊天记录也调大"。

## Design Tokens

默认值见下表。运行时以 `src/renderer/src/styles/foundation.css` 为准，`styles/tailwind.css` 负责映射，`components/ui-shadcn/` 封装尺寸。文首是默认主题说明，不是另一份运行时配置。修改令牌时同步示例及相关测试；Web 入口只在本地覆盖自己的主题。

| 用途 | 令牌与调用 | 默认值 / 限制 |
|---|---|---|
| 界面字级 | `--font-size-*` 配 `--line-height-*`；`text-micro / caption / control / body / title / heading`（均带 `text-` 前缀） | 依次 11/16、12/18、13/20、14/22、16/24、20/28px。标题 600、控件 500、正文 400。 |
| 独立缩放 | `text-tab`、`text-chat`（派生 `text-chat-row` / `text-chat-detail`）、`text-composer` | 默认 11/16、16/1.6 倍、14/22；输入区映射 `--font-size-input`，不用 `text-input`（它是边框色）。 |
| 间距 | `--space-{1,2,3,4,5,6,8,10,12}`；新代码用 `gap-2`、`p-3` 等 | 4、8、12、16、20、24、32、40、48px。`--space-5`（20px）/ `--space-10`（40px）同时被既有标题/控件/字标字号行高与 `--window-drag-height`（40px）复用；新布局间距优先取 `4 / 8 / 12 / 16 / 24 / 32 / 48`（`space-1/2/3/4/6/8/12`）。 |
| 圆角 | `--radius-{xs,sm,md,lg,xl,pill}` | 4、6、8、10、12、999px。常规控件用 `rounded-md`，尊重 terminal 的方角覆盖。 |
| 结构高度 | `--control-height-{xs,sm,md,lg}` | 24、28、32、36px；名称不等于组件的 `size`。表单 `sm` 为 32、默认 36；按钮用下文变体。 |

## Layout

三栏可拖拽工作台，宽度以像素为单位而不是百分比：

- **列表栏（List）** 默认 221px，范围 208–440px，可折叠到 0。项目树 + 会话列表住在里面，底色是 Rail。
- **会话栏（Chat）** 最小 360px，占满剩余。内部是画布（Canvas）上的白卡序列：头部、时间线、底部输入框。正文列有最大阅读宽度并居中（文件预览 Markdown 内容列 `markdown-preview-column` 在窄面板铺满、超宽面板以 `max-w-[1200px]` 居中限宽）。
- **抽屉栏（Drawer）** 默认 320px，范围 240–880px（钉住时下限 260px），可折叠到 0。统一多 Tab 右侧边栏：启动页、文件、Git、浏览器、草稿本、活动流与主会话绑定的侧边提问都在这里多开切换；右上角提供可自定义的 `⋯` 快捷栏，窄宽下仅展开当前 Tab 短名、其余折叠为图标胶囊并收入溢出菜单。

密度是紧凑的：行高 28–32px，控件 32–36px，面板内边距 12–16px。间距走 4px 网格，新布局间距优先取 `4 / 8 / 12 / 16 / 24 / 32 / 48`（`space-1/2/3/4/6/8/12`）。新代码写 Tailwind `p-3`/`gap-2`，不写 `gap-1.5`/`px-2.5` 这类半步，也不另造 `--spacing-*`。嵌套时组内间距必须小于组间，至少差一个 token。**盒中盒嵌套上限**：连续带边框容器 ≤ 2 层，更深层次优先用留白、1px 分割线或底色阶梯（surface step）。高度预算不参与这次收拢：引用 chip 骨架、文件改动 chip 的 22px（`px-1.5 py-0.5`）、badge 的 default/sm 尺寸档、Git 顶栏 `py-1.5`（36px）。Web 和手机壳沿用间距网格，触控尺寸以各自原语为准。

### 对齐与留白

- 设置行采用「弹性说明列 + 操作列」：标题、说明和报错共用左边线；同组开关与下拉靠右对齐。单行按中心对齐，多行对齐首行；放不下时控件移到说明下方。
- 同一工具行的图标与控件垂直居中，标题列可缩（`min-w-0`），发送、关闭等必要操作不缩。表格文本靠左、可比数字靠右并用 `tabular-nums`；长代码只在局部滚动。
- 文字与说明间 4px，相邻操作间 8px，组内边距 12–16px，分组间距 16–24px，页面大段切换 32px。嵌套只让一层负责外边距。先保证正文和主操作，再安排元信息，低频操作收入可访问的菜单。
- **文字不贴边、不堆无效大留白**：文字不得紧贴卡片/面板边框（常规 `p-3`/`p-4`，紧凑行至少留 `px-2 py-1` 呼吸边）；宽屏内容列用阅读宽度上限与合理分栏避免空旷大留白，不在空壳卡片里留出无意义空白区。
- **缩进表达层级、打破等大卡片墙**：菜单、树形列表与子选项通过缩进（按级递增 `pl-3`/`pl-4`）区分层级，不靠逐层套边框；不要把主次不同的内容全部塞进等大卡片，列表行、摘要条与主焦区应按信息权重拉开形态与尺寸。

### 响应式断点

| 适用范围 | 约束与验收 |
|---|---|
| 桌面工作台 | 按容器剩余宽度分配，不用 Web 断点。列表和抽屉取当前宽度，中间留给会话。空间不足时优先保留会话与发送入口；在抽屉最窄、默认、拖宽三态检查 Tab 溢出。自定义标题栏与 Tab 共用底边，右侧为窗口控件留位。 |
| Web / 手机壳 ≤760px | 会话占主屏，项目树改为可关闭抽屉；底部操作避开安全区，不能依赖 hover。用 375×812 和 760px 检查草稿、发送及菜单。 |
| Web >760px | 项目树常驻，会话填充余宽；761px 检查刚切换时有无挤压，900px 作宽屏对照。横竖屏切换保留草稿。 |

断点按 CSS 视口宽度判断；375 和 900 是测试样本，不是额外断点。独立窗口和文档站按各自容器及导航的最小可用宽度验收，不套用工作台三栏。

## Elevation & Depth

混合体系，但以"色调分层"为主：画布比纸暗、白卡比画布亮，深度靠这两级色阶表达。阴影是被严格配给的资源。

- **时间线内的一切**（消息、工具行、思考行、用户气泡）没有投影。用户气泡靠 `border-color: color-mix(accent 16%, border)` 的淡描边和底色差浮起。
- **输入框** 是唯一常驻投影的内容元素：静置用 `--shadow-composer`，抬升用 `--shadow-composer-lifted`，聚焦用 `--shadow-composer-focused`（暗色同步加深）。
- **浮层**（popover / 菜单 / 对话框）用 `--shadow-popover`、`--shadow-modal`，暗色主题加深到 0.4/0.45 alpha。
- **抽屉** 用 `-4px 0 12px rgba(9,9,11,0.06)` 向左投，暗示它压在内容之上。

动效统一尊重系统 `prefers-reduced-motion` 与应用内 `data-motion="reduced"`（`tailwind.css` 把动画/过渡压到 `0.001ms` 而不是 `none`，保留 `animationend` / `transitionend` 收尾事件，并将 View Transition 时长归零）。

### Shadow Vocabulary
- **Composer** (`--shadow-composer`: `0 1px 2px 0 rgba(9,9,11,0.05)`): 底部输入框静置态。
- **Composer Lifted** (`--shadow-composer-lifted`: `0 2px 12px rgba(9,9,11,0.06), 0 1px 3px rgba(9,9,11,0.04)`): 输入框浮起 / 有内容时。
- **Composer Focused** (`--shadow-composer-focused`: `inset 0 0 0 0.5px color-mix(in srgb, var(--color-accent) 22%, transparent), 0 4px 18px rgba(9,9,11,0.08), 0 1px 4px rgba(9,9,11,0.05)`): 输入框聚焦态（暗色提亮内描边至 `28%` 并加深扩散阴影）。
- **Popover** (`--shadow-popover`: `0 4px 6px -1px rgba(9,9,11,0.1), 0 2px 4px -2px rgba(9,9,11,0.1)`): 下拉、菜单、tooltip。
- **Modal** (`--shadow-modal`: `0 10px 15px -3px rgba(9,9,11,0.1), 0 4px 6px -4px rgba(9,9,11,0.1)`): 对话框。
- **Drawer** (`--shadow-drawer`: `-4px 0 12px rgba(9,9,11,0.06)`): 右抽屉（向左投）。
- **Border** (`--shadow-border`: `0 0 0 1px rgba(9,9,11,0.06)`): 用阴影画 1px 描边，避免布局抖动。
- **Scale Utilities** (`--shadow-sm` / `--shadow-md` / `--shadow-lg` / `--shadow-xl` / `--shadow-2xl`): 经 `tailwind.css` 的 `@theme inline reference` 桥接给 `shadow-*` utility，暗色同步加深；`--shadow-2xl` 仅作为 Tailwind 桥接的 utility 档保留，自研组件优先用语义阴影。**禁止新增未被引用的阴影 CSS 变量。**

### Named Rules

**The Flat Timeline Rule.** 时间线里的任何一行都不加 box-shadow。工具行、思考行、消息卡都不例外。需要"这是一块东西"时，用底色差和左竖线，不用投影。

**The One Floating Element Rule.** 一屏之内最多一个元素"浮着"——通常是输入框。第二块浮起的东西出现时，界面就开始像仪表盘拼贴。

## Shapes

形状语言是克制的圆角矩形，没有斜切、没有大圆角胶囊（pill 只给 Git ref 这类真正的标签用）。

- **4px** (`xs`)：键帽、行内小方块、极紧凑的标签。
- **6px** (`sm`)：小徽章、头像容器、嵌套卡片。
- **8px** (`md`)：默认档。按钮、输入框、下拉、菜单项、卡片、工具行。
- **10px** (`lg`)：面板级容器、对话框。
- **12px** (`xl`)：大卡片、空态容器、底部输入框（Composer）。
- **999px** (`pill`)：Git 分支标签、状态胶囊。
- **2px**（无 CSS 变量，局部字面量）：8px 小方块（图表图例、主题色预览块）—— 小尺寸下 4px 会糊成圆形。
- **14px**（无 CSS 变量，局部字面量）：用户消息气泡专用，比 `xl` 大半档，因为它是全屏最大的内容容器。

**同心圆角公式**：嵌套圆角遵循 `R_inner = max(0, R_outer - padding)`；`data-appearance="terminal"` 将 `--radius-xs` 至 `--radius-xl` 全部归零为 `0px`（豁免本公式，`--radius-pill` 保持圆角）。

**胶囊（pill）克制清单**：
- 允许：Git branch/ref 标签、纯计数徽章、状态圆点、编号 pin 与极短状态胶囊。
- 禁止：常规按钮、长文本标签、表单输入控件、卡片或列表容器。

边框统一 1px 墨线；需要强调时加到 2px（只在聚焦环和选中态），不靠颜色加深。分割线一律 1px，不用 2px 以上的"重线"。

## Components

### Buttons
- **Shape:** 8px 圆角（`rounded-md`），默认高 32px（`h-8`）、横向内边距 12px。
- **Primary:** Ink Black 底 + 反白字，13px / 500。暗色主题下自动反相成近白底 + 深字。
- **Hover / Focus:** hover 时背景降到 90% 不透明；`focus-visible` 加 3px 半透明 ring + 1px 边框变色；按下 `scale(0.98)`，120ms。
- **Secondary:** Ash 底 + 主文字色，用于"次要但明确"的动作。
- **Outline:** 透明底 + 1px 墨线，hover 转 Ash Hover 底。
- **Ghost:** 完全透明，hover 才出现底色。侧栏行、图标按钮默认用它。
- **Destructive:** Danger 底 + 白字，只用于不可逆操作。
- **Sizes:** `xs` 24px（12px 文字）/ `sm` 32px / `default` 32px / `lg` 40px / `icon` 36×36 / `icon-xs` 24×24 / `icon-sm` 28×28 / `icon-lg` 40×40。

### Iconography
- 默认使用 `lucide-react`，统一 `strokeWidth={2}`（不混用细线/粗线风格）。
- **尺寸与间距档位**：`12–14px`（行内状态、徽章、辅助操作）、`16px`（默认按钮、导航、菜单、工具栏）、`18–20px`（弹窗关闭、区域标题强调）；图标与文字间距统一 `gap-1`（4px，紧凑徽章/行内）或 `gap-2`（8px，常规按钮/导航/菜单行）。
- **默认裸放不加彩色底盒**：图标直接随文字排布，不给每个图标都套彩色背景方块或圆形徽章；仅少数身份/品牌锚点保留克制的淡底。
- 刻意例外：极小尺寸关闭/加减符号微调（`2.2–2.4`）、大尺寸空态图标（`1.5`）、自定义 SVG（如 `LogoMark`、`GitGraph`、`todo-list` 勾线）、实心填充品牌图标及 Kubai 试点（见 `docs/ui-and-css.md`）。

### Chips
- **Style:** 8px 圆角、1px 同色系 30% 透明描边、15% 透明同色底、同色文字（用淡底软色，不用高对比实色黑白粗体标签）。状态 chip 只允许 success / warning / danger / info / neutral 五档，且状态含义须搭配图标或文本，不只靠颜色。
- **Size:** 行内 12px 文字配 2px/6px 内边距；表格状态列固定 20px 高 + 11px 文字。
- **State:** 可点击的筛选 chip 在选中时改用主题色淡底（`accent-soft`）+ 主文字，不换文字颜色。

### Cards / Containers
- **Corner Style:** 8px（内容卡）到 10px（面板）。
- **Background:** Paper；在画布上是"白卡"，在侧栏上是 Ash。
- **Shadow Strategy:** 默认无阴影，见 Elevation。
- **Border:** 1px Hairline；嵌套时降级到 `border-subtle`。
- **Internal Padding:** 12px 常规，16px 宽松，8px 紧凑。

### Inputs / Fields
- **Style:** 36px 高（`h-9`）、8px 圆角、1px 墨线、透明底（暗色下用 30% 输入底），13px 文字。紧凑场景固定 32px（`h-8`）。
- **Focus:** 边框转 ring 色 + 3px 半透明外环，不做发光、不做位移。
- **Error:** 边框转 Danger + 20% 透明外环；错误文字用 Danger 而不是红底块。
- **Contract:** 控件高度只有 36 / 32 两档，禁止在调用处写 `h-7`/`h-10`。

### Navigation
- **Style:** 侧栏是"裸行"——默认无底色、无边框，行高 28–32px，13px 文字。hover 才出现 `bg-hover`，选中用 `bg-active`。
- **Tabs:** 会话 Tab 栏 11px 文字，激活态用底色差 + 底边线，不用下划线动画。
- **Active:** 选中行左侧不加色条；层级靠底色和字重（500）表达。

### Tool Row (signature)
工具调用行是 PiDeck 最有辨识度的组件：**无外框、无面板底、无 hover 投影**。只有图标（Tool Blue）、标题、状态和一行摘要；运行时图标呼吸 + 扫光带（transform-only），展开时靠左侧 1px 竖线而不是卡片。它的存在是为了让一次长任务里的 30 次工具调用读起来像"日志"，而不是"30 个盒子"。

### Composer (signature)
底部输入框是全系统唯一常驻浮起的元素。白卡、12px 圆角（`rounded-xl`）、1px 墨线、静置微投影；聚焦时投影加深但不放大。内部工具条与输入区同底，不做"输入区 + 按钮条"的两段式分割。

## Do's and Don'ts

### Do:
- **Do** 用语义 token（`var(--color-text-secondary)`、`bg-bg-hover`），不写字面色。
- **Do** 用 11 / 13 / 14 / 16 四档字号，控件统一 13px。
- **Do** 用 1px 墨线做边框，透明度 0.10 / 0.13 / 0.17 三档。
- **Do** 用 120 / 200 / 320ms 三档时长和统一缓动；布局动画只动 transform 与 opacity。
- **Do** 让列表行默认无底，hover 才出现底色。
- **Do** 状态用 success / warning / danger / info / neutral 五档 badge，且搭配图标、形状或文本（不只靠颜色）。
- **Do** 嵌套圆角遵守 `R_inner = max(0, R_outer - padding)`（`terminal` 0px 豁免）；连续带边框容器 ≤ 2 层，更深层改用留白、分割线或底色阶梯。
- **Do** 尊重 `prefers-reduced-motion` 与 `data-motion="reduced"`（`0.001ms` 保 `animationend`）；预览长文用响应式阅读列：窄面板铺满，超宽面板按 `max-w-[1200px]` 居中限宽（上限放在内容列，滚动容器保持全宽）。

### Don't:
- **Don't** 在时间线行上加 box-shadow——需要分层就用底色和左竖线；禁止新增未被使用的阴影 CSS 变量。
- **Don't** 写 `emerald-500` / `amber-400` / `rose-500` 这类字面状态色。
- **Don't** 用 `transition-all`；把过渡属性写全（颜色、阴影、transform、opacity）。
- **Don't** 在调用处临时改控件高度（`h-7`/`h-10`），只能用 36 / 32 两档。
- **Don't** 把元信息标签加粗到高于标题，或把按钮/卡片做成胶囊（pill）。
- **Don't** 引入第二个强调色，或用蓝紫渐变、发光（glow）装饰、玻璃拟态、彩色图标墙（不要给每个图标加彩色背景）。
- **Don't** 套用千篇一律的首页模板（如大居中 hero + 三张等宽特色卡），也不要编造虚假数据、假指标或未实现功能入口；空态展示真实状态与真实操作。
- **Don't** 把文字贴近卡片边缘、制造无意义大留白、把不同权重的内容做成等大卡片、或让所有文字同时加粗。
- **Don't** 在可见搜索输入框旁再重复放一个无新功能的放大镜图标按钮。
- **Don't** 给会话正文套用界面字号缩放——它有自己的轨道。
