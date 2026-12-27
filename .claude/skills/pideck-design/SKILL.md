---
name: pideck-design
description: 新建、修改、审查 PiDeck 前端页面、组件、主题、布局、响应式样式时使用。覆盖 NSH、Electron、React Web 和手机壳。开发前读规范，开发后实际渲染、截图审查、修复并复验。
---

# PiDeck 前端设计与视觉验收

1. 以本目录向上三级为仓库根。改动前读 `DESIGN.md`、`PRODUCT.md` 和目标组件。原生端再读 `nsh-app/DESIGN.md` 与 `nsh-app/ui/theme.ts`。React 端读 `docs/ui-and-css.md` 和 `src/renderer/src/styles/foundation.css`。识别主操作、长文本、用户调节的尺寸和目标平台，保留已有视觉语言。先截取可复现问题的基线。
2. 用已有原语和语义令牌。固定导航边界、弹性正文、父容器控制间距。先确认列边界和内容最小宽度，再选换行或折叠。字号、间距、圆角、控件尺寸与两套主题都从本平台的令牌取值。禁止为单页引入其他组件体系。
3. 运行相关类型检查和针对性测试。截图必须来自实际组件，使用本地夹具。禁止带真实会话、密钥或私人路径。按实际改动导航到页面、打开浮层或切换状态，默认首页截图不能代替目标页面。

## 渲染步骤

在 `nsh-app/` 运行 `nsh check --offline` 和相关 `nsh test`。Windows 用 Bash 通过 `scripts/win-isolated-nsh.mjs` 在独立隐藏桌面执行（避免宿主窗口弹出或抢占输入焦点），其他桌面改用可用的原生 target。按需在截图前加入 `await app.press('label:…')` 并等待目标可见。普通的无图形测试只验证行为。

```bash
node scripts/win-isolated-nsh.mjs test --offline --target windows --headless ui/ShellPreview.tsx <<'EOF'
await app.setViewport(1040,640)
await app.waitFor('label:新建会话')
await app.wait(500)
await app.screenshot('.nsh/design-compact.png')
await app.setViewport(1440,900)
await app.wait(350)
await app.screenshot('.nsh/design-wide.png')
await app.press('label:切换主题')
await app.hover('当前项目')
await app.wait(400)
await app.screenshot('.nsh/design-dark.png')
EOF
```

React 在仓库根运行 `npm run typecheck` 与相关测试。Electron 用对应 `e2e/` 夹具和 Playwright 的 `page.screenshot` 检查最窄、默认窗口及双主题。移动适配从仓库根运行 `node .claude/skills/pideck-design/web-preview.mjs`，用真实 `src/renderer/web.html` 与本地模拟数据生成 `test-results/design/web-*.png`。脚本覆盖普通聊天，其他页面要扩展操作。涉及移动端思考块、工具卡展开或折叠时，复用 `e2e/web-visual-snapshot.spec.ts` 的 mock pi 交互场景，核对当前选择器和主题变量后检查 `e2e/.snapshots/` 产物。

至少检查 320×640、390×844 和 760/761 分界。检查横向溢出、触控、软键盘缩短可用高度与固定输入区。原生桌面独有控件记录平台限制，独立检查 Web 对应任务。涉及安全区或原生键盘时补真机或模拟器验证，标清未覆盖项。

## 逐张打开 PNG 后验收

- 对齐列边和文字基线，核查组内小于组间，标题比说明醒目，主要动作完整。检查截字、遮挡、重叠、页面横滚、悬浮层越界与滚动末尾。
- 核查明暗对比、键盘焦点、禁用与点击区域。用长名称、空态、加载、失败等与改动相关的状态复查。拖动分栏或改变视口并往返，确认布局可恢复。
- 发现问题就修复源组件或共享令牌，按原尺寸和操作重拍并重新打开，补可自动验证的回归断言。截图保存在 `.nsh/` 或 `test-results/`，不提交。
- 交付时列明具体页面、视口、主题、已修问题、验证结果和截图路径。渲染失败或缺少目标设备时明确说明缺口，不用类型检查或静态样稿代替截图。
