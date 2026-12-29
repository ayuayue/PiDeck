# 单文件 HTML 交互原型手册（PiDeck 桌面工作台版）

> 吸收自 Google Generative UI（单文件交互微件、语义变量、响应式紧凑布局）与 Google Stitch `DESIGN.md`（Token 驱动一致性），去掉了任何单一宿主的私有 API 锁定。
> 产出物在 **PiDeck 内置浏览器、任意桌面浏览器、或支持 HTML 内嵌的 Agent 宿主** 里都能零依赖直接打开操作。

## 1. 什么时候出原型，产出到哪

- **触发**：多方案取舍、窄宽自适应手感、拖拽/溢出/折叠交互、重构高频区域布局。
- **存放位置**：
  - 在支持 artifact 目录的宿主中，写入对话 artifact 目录（如支持 `<agent-embed>` 可按宿主规则内嵌紧凑预览）。
  - 在 Pi / PiDeck 中，写入系统临时目录或 `.tmp/`，再提示用户用 **PiDeck 内置浏览器**直接打开（切记不要把临时原型提交进仓库，除非明确要留作设计档案）。

## 2. 七条硬约束

1. **零外链离线可用**：不依赖 CDN（Tailwind CDN / Google Fonts / 图标 CDN 全部禁用，否则内网或 CSP 环境直接白屏）。CSS + 内联 SVG 图标 + 原生 JS 全写在单个 `.html` 文件里。
2. **1:1 对齐真实 `src/renderer/src/styles/foundation.css` 变量与色值**：禁止自造 `--bg-app` / `--text-muted` / `--accent` 等假变量名，切换属性严格使用 `:root[data-theme="dark"]`、`:root[data-bg-image="on"]` 与 `:root[data-appearance="terminal"]`。
3. **真实宽度与状态控件（核心价值）**：
   - 必带**真实容器宽度滑块**（如右侧边栏 `240px–560px`），旁边用 `font-variant-numeric: tabular-nums` 显示实时像素值与当前断点档位（窄/宽）。
   - 必带**场景切换**（如“2 个 Tab” vs “6 个 Tab 溢出” vs “超长中英文混排”）。
   - 必带**明 / 暗 / 壁纸 / `terminal`（等宽 + 直角）**切换开关，用来检验等宽撑爆、暗色 400 档状态色与壁纸双层白。
4. **真交互而非假图片**：Tab 切换、关闭（`×` + 中键）、溢出 `N ▾` 下拉菜单、Esc 关闭、Tooltip、激活项自动滚入视口都要真能点、真能触发状态变化。
5. **字号与防滚动打架**：
   - 与 `DESIGN.md` 一致：`11px` 允许用于会话 Tab 标题与计数微标，`caption`/`body`/`control` 等阅读与操作文字保持 `>= 12px`。
   - 避免固定高度的嵌套 `overflow-y: auto` 相互抢滚动；对比视图优先并排或切换器，紧凑一屏看完核心差异。
6. **少解释多展示**：控制栏控制在 1–2 行，不要在原型里写大段设计作文——说明留在对话里。
7. **真实内容与去模板化**：使用真实字段与功能入口，不虚构指标或假按钮，不套用大居中 hero + 三张等宽特色卡模板；若必须放占位样例，需在对话说明为演示数据；容器内自适应优先用 CSS `@container` 而不是手写 JS 测宽。

## 3. 可直接复制的零外链 Token 起步模板（1:1 映射 `foundation.css`）

```html
<!doctype html>
<html lang="zh-CN" data-theme="light" data-bg-image="off" data-appearance="classic">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>PiDeck UI 原型对比</title>
<style>
  :root {
    --color-bg-app: #ffffff;
    --color-bg-sidebar: #f7f7f7;
    --color-bg-panel: #ffffff;
    --color-bg-page: var(--color-bg-panel);
    --color-bg-page-raised: color-mix(in srgb, var(--color-bg-sidebar) 62.5%, var(--color-bg-panel));
    --color-bg-popover: #ffffff;
    --color-bg-input: #ffffff;
    --color-bg-muted: #f4f4f4;
    --color-bg-hover: #eaeaea;
    --color-bg-active: #e4e4e4;
    --color-surface-ink-subtle: color-mix(in srgb, var(--color-text-primary) 3%, transparent);
    --color-text-primary: #202124;
    --color-text-secondary: #4a4a4a;
    --color-text-tertiary: #666666;
    --color-text-faint: #9a9a9a;
    --color-text-inverse: #ffffff;
    --color-border-subtle: rgba(13, 13, 13, 0.1);
    --color-border-default: rgba(13, 13, 13, 0.13);
    --color-border-strong: rgba(13, 13, 13, 0.17);
    --color-accent: #18181b;
    --color-accent-strong: #09090b;
    --color-accent-soft: #e5e7eb;
    --color-danger: #b42318;
    --color-danger-soft: #fdecea;
    --color-success: #14703a;
    --color-success-soft: #dcfce7;
    --color-warning: #854d0e;
    --color-info: #1d4ed8;
    --color-thinking: #6366f1;
    --color-identity-tool: #0369a1;
    --color-identity-agent: #6d28d9;
    --color-identity-source: #0e7490;
    --color-identity-source-alt: #4338ca;
    --radius-xs: 4px;
    --radius-sm: 6px;
    --radius-md: 8px;
    --radius-lg: 10px;
    --radius-xl: 12px;
    --radius-pill: 999px;
    --shadow-popover: 0 4px 6px -1px rgba(9, 9, 11, 0.1), 0 2px 4px -2px rgba(9, 9, 11, 0.1);
    --shadow-composer-lifted: 0 2px 12px rgba(9, 9, 11, 0.06), 0 1px 3px rgba(9, 9, 11, 0.04);
    --shadow-composer-focused: inset 0 0 0 0.5px color-mix(in srgb, var(--color-accent) 22%, transparent), 0 4px 18px rgba(9, 9, 11, 0.08), 0 1px 4px rgba(9, 9, 11, 0.05);
    --font-family-base: -apple-system, "Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif;
    --font-family-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Hiragino Sans GB", "Noto Sans CJK SC", monospace;
    --ease-out-quint: cubic-bezier(0.22, 1, 0.36, 1);
    --ease-standard: cubic-bezier(0.25, 0.1, 0.25, 1);
    --duration-fast: 120ms;
    --duration-base: 200ms;
    --duration-slow: 320ms;
  }
  :root[data-theme="dark"] {
    --color-bg-app: #121212;
    --color-bg-sidebar: #141414;
    --color-bg-panel: #1a1a1a;
    --color-bg-page: var(--color-bg-panel);
    --color-bg-page-raised: var(--color-bg-panel);
    --color-bg-popover: color-mix(in srgb, var(--color-bg-panel) 95%, white);
    --color-bg-input: var(--color-bg-panel);
    --color-bg-muted: #262626;
    --color-bg-hover: #262626;
    --color-bg-active: #333333;
    --color-text-primary: #ecece7;
    --color-text-secondary: #b8b8b2;
    --color-text-tertiary: #9a9a94;
    --color-text-faint: #a0a09a;
    --color-text-inverse: #121212;
    --color-border-subtle: rgba(255, 255, 255, 0.05);
    --color-border-default: rgba(255, 255, 255, 0.09);
    --color-border-strong: rgba(255, 255, 255, 0.14);
    --color-accent: #fafafa;
    --color-accent-strong: #e4e4e7;
    --color-accent-soft: #2a2a2a;
    --color-danger: #f87171;
    --color-danger-soft: #3a1d1d;
    --color-success: #4ade80;
    --color-success-soft: #14291c;
    --color-warning: #fbbf24;
    --color-info: #60a5fa;
    --color-thinking: #818cf8;
    --color-identity-tool: #7dd3fc;
    --color-identity-agent: #c4b5fd;
    --color-identity-source: #67e8f9;
    --color-identity-source-alt: #a5b4fc;
    --shadow-popover: 0 4px 6px -1px rgba(0, 0, 0, 0.4), 0 2px 4px -2px rgba(0, 0, 0, 0.3);
    --shadow-composer-lifted: 0 2px 16px rgba(0, 0, 0, 0.38), 0 1px 3px rgba(0, 0, 0, 0.3);
    --shadow-composer-focused: inset 0 0 0 0.5px color-mix(in srgb, var(--color-accent) 28%, transparent), 0 6px 22px rgba(0, 0, 0, 0.46), 0 2px 5px rgba(0, 0, 0, 0.32);
  }
  :root[data-bg-image="on"] {
    --color-bg-app: linear-gradient(135deg, #c9d6ff 0%, #e2e2e2 50%, #fbc2eb 100%);
    --color-bg-panel: rgba(255, 255, 255, 0.55);
    --color-bg-page-raised: rgba(255, 255, 255, 0.48);
  }
  :root[data-theme="dark"][data-bg-image="on"] {
    --color-bg-app: linear-gradient(135deg, #1f2937 0%, #111827 55%, #312e81 100%);
    --color-bg-panel: rgba(26, 26, 26, 0.58);
    --color-bg-page-raised: rgba(26, 26, 26, 0.52);
  }
  :root[data-appearance="terminal"] {
    --font-family-base: var(--font-family-mono);
    --radius-xs: 0px;
    --radius-sm: 0px;
    --radius-md: 0px;
    --radius-lg: 0px;
    --radius-xl: 0px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    background: var(--color-bg-app);
    color: var(--color-text-primary);
    font: 13px/20px var(--font-family-base);
    min-height: 100vh;
  }
  .controls {
    display: flex; flex-wrap: wrap; align-items: center; gap: 12px;
    padding: 8px 12px; margin-bottom: 12px;
    background: var(--color-bg-panel); border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-md);
  }
  .num { font-variant-numeric: tabular-nums; font-family: var(--font-family-mono); }
  .preview-frame {
    width: var(--rail-w, 300px);
    background: var(--color-bg-page-raised);
    border: 1px solid var(--color-border-default);
    border-radius: var(--radius-lg);
    overflow: hidden;
    transition: width var(--duration-fast) var(--ease-out-quint);
  }
</style>
</head>
<body>
  <div class="controls">
    <label>宽度 <input id="w" type="range" min="240" max="520" value="300" /></label>
    <span id="w-out" class="num">300px</span>
    <button id="theme" type="button">暗色</button>
    <button id="wp" type="button">壁纸</button>
    <button id="term" type="button">Terminal</button>
  </div>
  <div class="preview-frame" id="frame"><!-- 在此放方案 A / B / C 真实可操作 DOM --></div>
  <script>
    const root = document.documentElement;
    const w = document.getElementById("w");
    const out = document.getElementById("w-out");
    w.addEventListener("input", () => {
      root.style.setProperty("--rail-w", w.value + "px");
      out.textContent = w.value + "px";
    });
    document.getElementById("theme").onclick = (e) => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      e.target.textContent = next === "dark" ? "浅色" : "暗色";
    };
    document.getElementById("wp").onclick = () => {
      root.dataset.bgImage = root.dataset.bgImage === "on" ? "off" : "on";
    };
    document.getElementById("term").onclick = () => {
      root.dataset.appearance = root.dataset.appearance === "terminal" ? "classic" : "terminal";
    };
  </script>
</body>
</html>
```

> 迁回 React 时注意 Tailwind v4 的 accent/primary 映射规则（`bg-primary` / `text-primary` 与 `text-accent` 的区别），详见 `docs/ui-and-css.md`。

## 4. 交付给用户拍板时的汇报格式

- 一句话说清每个方案（如 A / B / C）各自**牺牲了什么、换来了什么**。
- 明确给出你推荐的一个方案及理由（如“默认宽度 280–320px 下 C 兼顾单行干净与完整标题找回”）。
- 提示用户重点试哪 2–3 个动作（例如：“把宽度滑到 `260px`，切 `6 个 Tab`，再切暗色和 `Terminal` 模式看是否撑爆”）。
