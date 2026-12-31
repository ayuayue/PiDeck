# 视觉拍照自查与外部开源工具协作指南

> 目标：让 Agent 不只是“盲写 CSS”，而是能**真看到渲染结果、抓到控制台报错、对照清单修正像素级缺陷**；同时合理借力社区开源包，不污染 PiDeck 既有设计语言。

## 1. 仓内首选：Playwright 实拍 + 读图审查

> **硬性前置**：Playwright 直接启动 `out/main/index.js` 编译产物（非 Vite dev 热更）。**每次修改 `src/` 后、执行 `npx playwright test` 前，必须先跑 `npm run build:fast`**（禁跑全量 `npm run build`），否则截出来的全是改动前的旧包画面。

### 常用截图 / 几何验收命令

```bash
# 0) 每次改完 src/ 先增量重编（必须）
npm run build:fast

# 1) 全站主要页面明暗双主题巡检（输出到 test-results/visual/*.png）
npx playwright test e2e/visual-tour.spec.ts

# 2) 桌面 + Web 同轮实拍，避免第二次运行清掉上一轮 test-results；用例使用本机 8765 端口
npx playwright test e2e/visual-tour.spec.ts e2e/web-mobile-ui.spec.ts -g "visual tour|responsive layout" --workers=1

# 3) 按域跑相关 UI 回归（示例）
npx playwright test e2e/drawer.spec.ts
npx playwright test e2e/titlebar-floating-menu.spec.ts
npx playwright test e2e/session-titlebar-drag.spec.ts
npx playwright test e2e/todo-strip-scrollbar.spec.ts
npx playwright test e2e/browser-html-preview.spec.ts

# 4) 需要亲眼看真实窗口时（可选）
# Bash:
PIDECK_E2E_WINDOW_MODE=visible npx playwright test e2e/drawer.spec.ts
# PowerShell 5.1:
$env:PIDECK_E2E_WINDOW_MODE="visible"; npx playwright test e2e/drawer.spec.ts
```

> 未进 CI 的部分 e2e 存在历史环境问题，先查 `docs/e2e-known-failures.md`；时间线专项人工验收清单见 `docs/timeline-manual-qa.md`；红灯时用改动前基线判定归属。

### 选取证据

- 桌面看 `test-results/visual/`。确认实际主题和内容，不凭文件名判断；窄抽屉要在目标面板打开后实拍，不能用首页替代。
- Web 看 `test-results/web-mobile-ui-responsive-*/web-*.png`：375×812 输入草稿，760 / 761 对照项目树抽屉与常驻栏，900 宽屏。核对页面无横向溢出、输入和发送未被裁切，读图检查标题和操作行对齐。涉及键盘、安全区或原生壳时还需设备或模拟器验证；浏览器窄视口不代表真机。
- 其他窗口和文档站用各自页面入口、实际样式和适用的宿主，至少截宽窄各一张。通用用例没有触达目标时，补相应操作和截图。仅使用隔离数据，避免把个人会话或凭据带入截图。
- 失败时记录视口、状态和受影响的控件，用 `boundingBox()` 或计算样式核对尺寸、基线、间距与 Token；修复后按相同条件复拍。先记录或另存需对照的截图，Playwright 会清理输出目录。

### 必看截图矩阵（至少覆盖本次改动触及的面）

- 默认宽度 vs **窄宽**（如抽屉 240–280px、小窗口）
- **浅色** vs **暗色**
- **`terminal` 样式 + `tui` 配色**（等宽 + 0 圆角最容易撑爆紧凑行）与至少一套彩色 `data-accent`
- **壁纸开启**（凡涉及背景、标题栏、抽屉、弹框、浮层）
- **交互态**：hover（侧栏必须肉眼可见）、focus-visible、下拉菜单展开、空态、超长中英文标题

生成 PNG 后，**用图像读取工具逐张打开检查**（不要只看 Playwright exit code = 0）。

## 2. 十二点视觉审查表（看图必查）

| 检查项 | 典型缺陷 |
|---|---|
| 1. 截断与裁剪 | 图标或关闭 `×` 被挤出容器、中文下半边切掉、圆角处阴影/焦点环被 `overflow-hidden` 裁掉 |
| 2. 窄宽退化 | 标签竖排换行、多行工具条抢走正文高度、单字竖列、`Select` 溢出卡片右缘、横向滚动条丑陋出现、`terminal` 等宽下折行 |
| 3. 对比度与层次 | `text-accent` 字底同色消失、侧栏 `hover:bg-muted` 反向变亮、辅助文字被 `muted/50` 或低 `opacity` 压糊、Borders 用实色灰 |
| 4. 暗色漏浅底 | 暗色主题下状态 soft 底、badge、tooltip 或弹窗内部仍漏出浅灰/白块 |
| 5. 壁纸双层白 | 壁纸模式下出现 ≈50% 磨砂白补丁（弹窗内外两层背景叠加，或透明化规则错放在 legacy 层） |
| 6. 热区与遮挡 | 顶部 40px 拖拽热区压住菜单导致点不动；非 Radix portal 漏 `no-drag`；右上角浮层未按 `calc(var(--window-drag-height, 0px) + 安全间距)`（如 `+ 16px`）避让关闭键（无单测硬编码 `52px`） |
| 7. 焦点与状态 | 缺少 `focus-visible` 环；禁用态看不出不可点；加载/空/错态只有空白没有引导文案 |
| 8. 中英混排与字体 | 核心数字未突出或未用 `tabular-nums` 对齐；11px 中文糊成一团；英文长单词撑破布局；未走 i18n 漏出硬编码文案 |
| 9. 几何、图标与层级纪律 | 嵌套圆角偏离同心公式（`terminal` 0px 豁免）；同类组件圆角不统一或按钮/标签误用胶囊；混用非 `strokeWidth=2`/不一致尺寸与间距的常规图标；图标普遍套彩色底盒；状态只靠颜色区分；连续带边框容器超过 2 层（盒中盒） |
| 10. 焦点、字重与形态节奏 | 一屏缺少视觉重点；所有文字同时加粗或元信息比标题更粗；菜单未用缩进表达层级；主次内容全做成等大卡片 |
| 11. 留白、装饰与真实性 | 文字紧贴卡片边缘；宽屏出现无意义大留白；默认使用蓝紫渐变/彩光 glow/厚重阴影；千篇一律营销模板；编造数据、指标或假按钮 |
| 12. 双轨响应与重复控件 | `@layer legacy` 媒体查询被 `@layer utilities` 盖死；`display: contents` 或 `hidden` 态 `clientWidth === 0` 误判窄屏；紧凑模式在可见搜索框旁重复放无新功能的放大镜按钮 |

发现任何 P1 视觉缺陷：修完重新 `npm run build:fast` + 截图再看一次，直到清单全过。

## 2.5 PiDeck 25 条设计品质核对矩阵（改 UI / 评审逐项对照）

> 对应 `DESIGN.md` 的项目落地口径，避免“提示词只读一遍、落地漏一半”。

| 维度 | 核对项 | PiDeck 落地口径 / 守卫 |
|---|---|---|
| 一、圆角与形状 | 1 不同大小组件用不同圆角；2 内层按外层圆角与间距调整；3 不把所有按钮/标签做成胶囊；4 同类组件圆角统一 | `xs(4)/sm(6)/md(8)/lg(10)/xl(12)/pill(999)`；`R_inner = max(0, R_outer - padding)`（`terminal` 归零豁免）；pill 仅限 Git ref/计数/圆点/pin；守卫 `storeSuggestionChipContrast` |
| 二、间距与留白 | 5 优先 `4/8/12/16/24/32/48`；6 组内小于组间；7 文字不贴卡片边缘；8 避免无意义大留白 | `--space-1/2/3/4/6/8/12`；禁新增半步 `gap-1.5/px-2.5`；卡片常规 `p-3/p-4`；宽屏控阅读宽度（如 `max-w-[1200px]`，窄屏铺满）+ 合理分栏；守卫 `spacingRhythm` |
| 三、对齐与布局 | 9 标题/正文/图标/按钮严格对齐；10 统一图标大小、粗细与图文间距；11 缩进区分菜单层级；12 不把所有内容做成等大卡片 | `SettingRow` 左说明右控件共享边线（`@max-[460px]` 单列堆叠）；图标默认 `lucide-react` `strokeWidth={2}`、`12–14/16/18–20px`、`gap-1/gap-2`；菜单按级 `pl-3/pl-4`；区分列表行/摘要条/主焦区 |
| 四、字体与信息层级 | 13 每区明确视觉重点；14 避免所有文字同时加粗；15 辅助文字弱化但清晰可读；16 突出核心数字并统一对齐 | 四档 `11/13/14/16` + `12` 说明 + `20` 标题（守卫 `fontSizeDiscipline`）；正文保持 `400`，禁止倒置加粗；禁用 `muted/40..70` 压阅读字，走 `text-text-secondary/tertiary`；数字统一 `tabular-nums` + 表格右对齐 |
| 五、颜色与装饰 | 17 不默认蓝紫渐变与发光；18 不给每个图标加彩色背景；19 减少卡片套卡片与重复边框；20 阴影轻柔自然；21 不只靠颜色区分状态 | 遵循 One Accent / Ink Line / Flat Timeline / Non-Color-Only Status 四大规则；图标默认裸放；边框嵌套 ≤ 2 层；阴影仅配给 Composer 与浮层；状态配图标/形状/文本；守卫 `themeContrast` / `appearanceThemes` / `lightNeutralBackground` |
| 六、产品辨识度 | 22 避免千篇一律首页模板；23 根据产品用途定风格；24 使用真实内容不编造数据功能；25 品牌、字体与交互一致 | 开发者高密度制图台（`The Ink Workbench`）；字标 `PiDeckDepartureMono`、强调衬线 `PiDeckPlantin`、正文系统 CJK 栈；空态只展示真实状态与真实入口；不加多余重复控件 |

## 2.6 Web 手机壳与独立小窗（`floater` / `selection-tool`）专项核对

> 桌面 32/36px 控件高度与 40px 拖拽热区不直接套 Web 手机端，但以下 4 条硬约束必查：

1. **手机端触控与无 hover 可达（`≤760px`）**：主操作、抽屉开关、发送键点击热区 ≥ `40–44px`，相邻可点元素间距 ≥ `8px`；严禁把删除、菜单、复制等动作做成仅 `:hover` 才显示。
2. **动态视口、安全区与断点草稿保持**：容器高度优先 `100dvh` 并避让 `env(safe-area-inset-bottom)`，底部输入框不被移动端地址栏或底部横条裁切；在 `375×812`、`760px`、`761px`、`900px` 实拍验证横竖屏与抽屉/常驻栏切换不丢草稿（`e2e/web-mobile-ui.spec.ts`）。
3. **Web 样式边界**：`src/renderer/src/web/` 只走 `web.css` 自有 alias token，不混入桌面 `--window-drag-height` 或皮肤 CSS 块，同时同样禁止 `transition-all`（守卫 `uiDesignDisciplineGuard`）。
4. **独立悬浮小窗（`floater` / `selection-tool`）**：复用 `foundation.css` + `tailwind.css` 同一层序；极小视口（`240–360px`）下工具条单行不折行、不撑爆高度；划词工具栏的自然语言结果显式 `font-sans` 覆盖外层 `font-mono`（守卫 `fontSizeDiscipline`）；拖拽区与按钮 `no-drag` 互不抢热区。

## 3. 外部开源工具与 Google 资源选型（按需接入）

把外部包当**工具插件**而不是“审美老板”，按场景取用：

| 工具 / 仓库 | 典型安装 / 获取 | 适合 PiDeck 的用法 | 禁用场景 / 边界 |
|---|---|---|---|
| **`pi-frontend-check`** | `pi install npm:pi-frontend-check` | 在独立原型 HTML 或 Vite 页面中让 Pi 用无头 Playwright 点击操作（`frontend_act`）、拍响应式截图（`frontend_screenshot`）、抓控制台/网络报错（`frontend_console`）。 | **注意**：对 `npm run dev` 打开无头浏览器时缺少 Electron `preload`，实际运行在 `src/renderer/src/previewApi.ts` 桩模式；测不到真实 IPC、原生 `WM_NCHITTEST` 热区与真实项目数据，不得替代仓内 Playwright E2E。 |
| **`pi-design-mode`** | `pi install npm:pi-design-mode` | 想用 `/design` 起本地可视化设计面板、管理多版本原型修订（`.pi-design/`）与导出交互 HTML 时使用。 | `.pi-design/` 已加入 `.gitignore`（仍勿强行提交临时原型）；导出产物进 PiDeck 前需转成 Tailwind + `ui-shadcn` 并对齐 `DESIGN.md`。 |
| **`google-labs-code/stitch-skills`** | GitHub 官方开源（标准 `SKILL.md` 放到 `~/.pi/agent/skills`），配合 Google Stitch MCP | 适合**从 0 到 1 独立新页面**（如 `docs-site/` 官网、宣传页、新活动专题）或批量抽离 `DESIGN.md` 结构。 | 不要用它改 PiDeck 桌面工作台内部面板——易与既有 Token/双轨/Electron 约束冲突。 |
| **`pi-frontend-create`** | `pi install npm:pi-frontend-create` | 做官网/演示页面时用来规避千篇一律的“AI 模板味”（默认暗黑渐变 + 居中 hero）。 | 同上，仅用于 greenfield 页面，不覆盖桌面工作台规范。 |

## 4. 外部工具接入时的安全与工程底线

- **未安装禁止擅自安装**：若本机未安装 `pi-frontend-check` / `pi-design-mode` 等外部包，**严禁在任务中擅自执行 `pi install`**（违反 `AGENTS.md` 铁律 6/8），直接回退仓内 Playwright E2E 流程。
- 涉及需要 API Key 或云服务的 MCP（如 Stitch），遵循安全配置方式，凭据不得写入仓库或日志。
- 若要把外部 HTML/SVG 原型搬进 PiDeck 渲染层：剥离所有外链 CDN、将硬编码色值映射回 `DESIGN.md` / `foundation.css` 语义 Token、补齐 i18n 与暗色/壁纸态、并清理临时文件。
- 不把带隐私信息/Token 的真实会话截图提交进仓库（`test-results/` 默认不入库）。
