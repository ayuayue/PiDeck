# PiDeck → NSH（Native Shell）重构方案

状态：**第一版可用（M0 + M1 完成，M2 只读文件/Git 面板完成；写路径、终端、多后端待后续里程碑）**
分支：`nsh`（独立 worktree：`C:\Users\14012\Projects\nsh`）
新应用目录：`nsh-app/`（旧 Electron 代码保留在仓库原有位置，只作参考与 parity 对照）

## 1. 结论

用 NSH 0.11（Rust 宿主 + QuickJS TSX 引擎）重写 PiDeck 的桌面壳与系统层：

- **界面**：NSH TSX（无 React/虚拟 DOM，signal 驱动原生视图）重写为 `nsh-app/ui/`，设计系统为 **Ink Workbench**（单色墨阶 + 可替换主题、透明墨线边框、白卡浮于画布、紧凑字号、静默界面）。
- **系统能力**：Rust nshm（`ext/pideck-core`）承担文件、进程、Git、pi RPC 等，取代 Electron 主进程与 Node 原生模块。
- **Agent 运行时**：不重写 Agent 协议。`pi` 继续作为外部进程，通过 `pi --mode rpc` 接入；Rust 持有长生命周期进程与帧解析，TSX 只发命令、订阅事件。
- **数据兼容优先**：直接只读复用现有 `%APPDATA%\PiDeck` 的 `projects.json`（v2）、`session-catalog.json`、`acp-sessions/*.json` 与 pi 原生 JSONL；不复制、不改写旧数据。写路径（设置、Git 提交、会话编辑）待后续里程碑，必须可回退。

不做「逐文件翻译 Electron 代码」。旧树规模约：主进程 1,224 个 TS 文件 / 23.6 万行，渲染层 1,519 个 TS 文件 / 24.5 万行，`src/shared/ipc.ts` 一个文件就有 800+ 通道键。策略是**垂直线切片 + 领域端口化**：每个里程碑交付一个能从真实数据走到界面的完整闭环，Electron 树在 parity 达标前不删除。

## 2. 目标架构（第一版实际落地）

```text
nsh-app/
├── App.tsx                   入口：Window + 颜色方案
├── nsh.json                  应用 id（沿用 com.ayuayue.pi-desktop）、图标、macOS Info.plist、appearance/token、nshm 依赖
├── scripts/package.mjs       各平台安装包构建器（nsh package → setup.exe / dmg / AppImage / deb + SHA256SUMS）
├── ui/                       TSX 层：只做视图、交互与本地状态
│   ├── theme.ts              Ink Workbench 调色板（LIGHT/DARK）、字体、相对时间/路径格式化
│   ├── icon.tsx              nsh-icon-lucide 封装：调色板色值 → text-* class
│   ├── api.ts                pideck-core 的 JSON 路由封装与类型
│   ├── workbench.ts          全部 signals 与异步编排（项目/会话/时间线/pi RPC/文件/Git/命令面板）
│   ├── AppShell.tsx          标题栏、三栏布局、命令面板挂载、toast
│   ├── Sidebar.tsx           项目列表、会话搜索与列表
│   ├── ChatView.tsx          首页总览、新会话 Hero、会话头部、只读归档提示
│   ├── Timeline.tsx          用户气泡、Markdown 流式文本、思考块、工具行（可展开参数/结果）
│   ├── Composer.tsx          多行输入、模型/思考选择、停止/发送
│   ├── Drawer.tsx            文件树与预览、Git 状态/diff、上下文信息
│   ├── CommandPalette.tsx    命令面板、会话/模型/思考选择
│   ├── widgets.tsx           Pill、Dot、Spinner、IconButton、tip() tooltip helper
│   └── ShellPreview.tsx      仅测试用的固定数据外壳
└── ext/
    └── pideck-core/          Rust nshm：PiDeck 原生域模块
        ├── lib.rs            模块注册与 `Core.request` 入口
        ├── paths.rs          数据目录发现（PIDECK_DATA_DIR → PiDeck → PiDeck-dev）、pi 会话目录编码
        ├── model.rs          旧数据模型反序列化与展示视图
        ├── store.rs          projects / sessions 查询、pi 会话扫描、ACP 归档索引、路由分发
        ├── history.rs        pi JSONL 活动分支投影 + ACP 归档投影
        ├── files.rs          文件树与只读文本预览（限制在项目根内）
        ├── git.rs            git status / diff（CLI 子进程 + 解析）
        └── chat.rs           pi --mode rpc 进程管理、帧切分、事件轮询
```

边界规则：

1. **TSX 不直接碰 Node 生态**：没有 `node:fs`、`node:child_process`、`node:pty`。需要系统能力时经 `pideck-core` 的类型化路由调用；TSX 标准库只用于纯文本、URL、路径与请求。
2. **长生命周期任务在 Rust**：pi 子进程、文件读取、Git 子进程都归 Rust；TSX 只持有视图状态。QuickJS 事件循环不承担背压控制。
3. **协议即契约**：pi RPC 的帧格式与用途遵循 `docs/host-boundaries.md`，重构不新增「第二条通用桥」；不改写 pi 活跃会话文件。
4. **旧数据只读**：迁移期任何写操作先写新路径（`nsh-app` 自有数据目录或 `*.nsh.json`），确认 parity 后再接管旧文件名。

## 3. 设计系统与技术参考

- **设计参考**：X 推文 `https://x.com/lwssfxhj/status/2135463881267110356` 整理的 17 个开源 UI/UX 资源（以单色工作台、紧凑信息密度、清晰层级为主），结合 NSH 官方组件（`nsh/base`、`nsh/desktop` 的 Window/TitleBar 等）与社区生态（`shadcn-nsh` 的 token 约定、`nsh-icon-lucide` 图标）落地为 Ink Workbench。
- **主题**：`ui/theme.ts` 是真源，`nsh.json` 同步声明 light/dark token（shadcn 语义 token + 自定义 `paper/charcoal/slate/mist/success/warning/info/thinking`）；标题栏提供浅色/深色切换。
- **NSH 响应式要点**（本项目踩坑后固化）：
  - 组件函数只执行一次，信号是函数；动态数据一律写 accessor（`() => wb.timeline()` 等），不能把 `wb.xxx()` 的快照存进局部变量。
  - `Each` 行按 key 复用，行内文本/样式用 accessor 或直接读 signal；子组件传 accessor prop 并在 JSX 中调用。
  - `Tooltip` 必须作为元素传给 `tooltip` prop（`tip(p, ...)` helper）；`TitleBar` 内不要给根节点设置左右 padding，否则会覆盖系统窗口按钮的避让区域。
  - `ResizablePanel` 面板必须是 group 直接子节点；`Editor` 的 fontSize/lineHeight/fontFamily 是 props 不是 style。
  - 无 Fragment 支持；`If` 的 callback 收到 accessor。
- **测试视口**：headless 默认 390×844 手机视口，桌面三栏测试必须 `open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" })`。

## 4. 能力对照（NSH 0.11）

| 能力 | Electron 现方案 | NSH 方案 | 状态 |
|---|---|---|---|
| 窗口 / 标题栏 / 主题 | BrowserWindow、自定义 titlebar | `Window` + `TitleBar` + appearance token | 第一版已完成 |
| 菜单 / 托盘 / 全局快捷键 | Menu、Tray、globalShortcut | `nsh/desktop` 对应模块 | M2 后续（Windows 实测中） |
| 文件树 / 只读预览 | Node fs + IPC | Rust `files.rs`：`files.tree` / `files.read`（限制项目根、二进制/截断保护） | 第一版已完成 |
| Git 面板 | git 子进程 + 解析 | Rust `git.rs`：`git.status` / `git.diff` | 第一版只读完成；暂存/提交待 M2 |
| 会话历史 | pi JSONL + ACP 归档 + DSH host | Rust `history.rs`：`sessions.history`（`filePath` 或 `archivePath`） | pi 直连 + ACP 归档已完成；DSH 待 M4 |
| pi 会话运行时 | pi stdio RPC | Rust `chat.rs`：`pi --mode rpc --no-themes --offline --approve` 长进程 + 事件轮询 | 第一版已完成 |
| 终端 PTY | `node-pty` | Rust `portable-pty` / conpty | M2 后续 |
| SQLite 会话索引 | `better-sqlite3` | Rust `rusqlite`（bundled） | M2（当前直读 JSON + 扫描 pi 目录） |
| 文件监听 | `chokidar` | Rust `notify` | M2 后续 |
| SSH / 远程环境 | `ssh2` / 系统 ssh | Rust `russh` 或系统 `ssh` | M4 |
| 内置浏览器 / 预览 | Electron `webContentsView` | `nsh/desktop` WebView | M5 |
| 自动更新 | electron-updater | `nsh/updater` 或自建下载器 | M6（未开工；安装包/CI 已完成） |
| 打包分发 | electron-builder + release.yml | `nsh package` + `nsh-app/scripts/package.mjs` + `.github/workflows/release-nsh.yml` | Windows/macOS/Linux 安装包与签名/公证、GHA 触发已完成（M6 部分） |
| 移动端 Capacitor | 现有 `mobile/` | 不在本轮范围；桌面 parity 后再评估 | 明确排除 |

## 5. 分期 parity 表与退出条件

| 里程碑 | 范围 | 状态 | 退出条件 / 缺口 |
|---|---|---|---|
| **M0 外壳 + 只读数据面** | 三栏壳、真实项目/会话数据、只读数据目录 | 已完成 | `nsh check`/`nsh test` 绿；`nsh run` 显示真实项目与会话；不写旧数据目录 |
| **M1 pi 会话运行时 + 设计系统第一版** | Ink Workbench 主题/组件、三栏工作台、首页/新会话/时间线/Composer、命令面板、文件与 Git 只读抽屉；Rust 持有 pi RPC；pi JSONL 与 ACP 归档历史 | 已完成 | 真实窗口浅/深色验证通过；真实 pi 对话 smoke 成功（发送 `ok` 收到回复）；`nsh check` 通过；`nsh test App.test.tsx` 3/3；`cargo test` 9 passed / 1 ignored |
| **M2 工作台补齐** | 文件监听自动刷新、Git 暂存/提交、内置终端（PTY 多标签）、托盘/全局快捷键 Windows 实测 | 部分完成（只读文件/Git） | 终端与写操作未开工 |
| **M3 写路径与设置** | 设置页、模型供应商（models/auth）、项目增删改、会话重命名/归档/删除墓碑、context_edit | 待开工 | 写操作使用独立新存储并可导出回旧格式；每个写入口有确认与回滚 |
| **M4 多后端与扩展** | DSH sidecar、ACP CLI 续聊、imagegen/videogen、MCP 管理、提示词/技能/扩展商店 | 待开工 | 后端矩阵逐项 parity；协议层复用既有 host-boundaries 约束 |
| **M5 增强面** | 内置浏览器/预览、文件图标、快捷键体系、移动端评估 | 待开工 | 与旧版逐项对照验收；性能与内存基线达标 |
| **M6 打包发布** | `nsh package` 各平台安装包、签名/公证复用、GitHub Actions 触发、更新器、崩溃上报；移除 Electron 树 | 部分完成（安装包 + CI；更新器/崩溃上报/移除旧树待办） | 安装包可覆盖升级；旧数据迁移一次性完成且有回退；CI 门禁切换 |

## 6. 合并门禁（每个里程碑）

- `nsh check`（类型 + Rust check）零错误。
- `nsh test App.test.tsx`（TSX 无头测试）全绿；`ext/pideck-core` 的 `cargo test` 全绿；不得用跳过/弱化断言换绿。
- 真实数据 smoke：用本机 `%APPDATA%\PiDeck` 只读跑一次 `nsh run`；测试与开发不得写入该目录。
- 跨域改动才跑旧仓库门禁（`npm run typecheck` 等）——`nsh` 分支不修改旧 Electron 代码时无需。
- 每个里程碑结束时更新本文件的「状态」、parity 表与已知缺口。

## 7. 已识别风险与处置

| 风险 | 处置 |
|---|---|
| NSH 0.11 较新，Windows 上托盘/全局快捷键/多窗口可能有行为差异 | M2 第一项做 Windows 实测清单；不可用项先在 Rust 里用 Win32 API 兜底，并记录到能力表 |
| QuickJS 生态与 Node 不兼容 | 一开始就禁止在 TSX 引入 Node 内置；系统能力全部走 nshm；标准模块只用于纯计算 |
| pi/DSH 是 Node 程序，无法消除 | 把它们当外部 runtime（与 Electron 版一致），Rust 只做进程与协议层；后续是否重写 DSH 单独立项 |
| 会话时间线渲染复杂（工具卡、Markdown、流式） | 已用 TextView streaming + accessor 化 Block 组件完成；流式增量由 `chat.poll` 事件驱动 |
| 旧数据被破坏 | 迁移期只读；写路径 M3 才启用，且写新文件/新目录，提供导出与回退 |
| 大重构失焦 | 每个 M 必须能独立交付与验收；不允许「全部搬完再跑」 |

## 8. 当前进度（第一版可用版本）

- **工具链**：NSH 0.11.0（`%LOCALAPPDATA%\nsh\bin`）；Rust 1.99.1（`D:\Rust\cargo\bin`）；VS Build Tools 可用。
- **应用**：`nsh-app/`（id `com.ayuayue.pi-desktop`，默认 1440×900、最小 960×620）。
- **pideck-core 路由**：`app.info`、`projects.list`、`sessions.list`、`sessions.history`、`files.tree`、`files.read`、`git.status`、`git.diff`、`pi.status`、`chat.open/poll/state/send/abort/set_model/set_thinking/sync/close`。
- **真实数据**：`%APPDATA%\PiDeck` → 6 个项目：Chat 120（扫描到 pi 新会话后 121）、pi-desktop-dev 1247、magpie-codebuddy-import 2、pbdeck 1、chat 13、chat-workspace 48。ACP 归档目录 `%APPDATA%\PiDeck\acp-sessions` 54 个 `.json`，索引后可只读恢复最近 ACP 会话。
- **视觉验证（Win32 PrintWindow，125% DPI 1818×1135）**：浅色首页、新建会话 Hero、真实 pi 会话时间线（工具行、思考块、Markdown 表格）、深色主题、pi-desktop-dev + Git 面板（branch dev、工作区干净）、旧版 ACP 归档会话（只读提示 + 禁用输入框 + 历史渲染）。
- **真实 pi smoke**：在 Chat 项目发送 `ok`，成功创建 pi 会话并收到回复「请告诉我需要做什么。」；MCP 超时以 warning notice 卡片展示；停止/重启应用进程正常。
- **测试**：`nsh check` 通过（仅 nsh-icon 系无 API record 的提示）；`nsh test App.test.tsx` 3/3 通过（主题/格式化、项目与会话渲染、README 预览、pi 历史、工具行展开、Composer 流式回放、Beta 非 pi 提示）；`cargo test` 9 passed / 1 ignored（真实数据 smoke）。
- **打包与发布（M6 部分）**：
  - `nsh.json` 已配置 `icon: assets/pideck-app-icon.png`（512×512 P 字标，另留 SVG 源）、macOS `LSApplicationCategoryType` 与 `NSLocalNetworkUsageDescription`（避免本地网络权限弹窗缺失）。
  - `nsh-app/scripts/package.mjs` 按目标系统本机打包：Windows 输出 Inno `setup.exe` + zip；macOS 输出 Developer ID 签名/公证（可 ad-hoc 回退）的 dmg + zip；Linux 输出 AppImage + deb + tar.gz，统一命名并生成 `SHA256SUMS-*.txt`。
  - `.github/workflows/release-nsh.yml`：push `nsh-v*` tag 或 `workflow_dispatch`（可选 ref/平台/版本/是否发布）触发，矩阵为 Windows x64、macOS arm64/x64、Linux x64/arm64；复用现有 `MAC_CSC_LINK/MAC_CSC_KEY_PASSWORD/APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID/RELEASE_PAT`，Windows 预留可选 `WINDOWS_CSC_LINK/WINDOWS_CSC_KEY_PASSWORD`（当前仓库未配置，保持未签名，与 Electron 版一致）。
  - NSH Release 固定 `prerelease=true` 且不更新 `/releases/latest`，不干扰 Electron 自动更新通道。
  - 本地验证（Windows x64）：脚本生成 `PiDeck-0.1.0-win-x64-setup.exe`（14.01 MB）+ zip（17.49 MB）；静默安装到临时目录后启动 `PiDeck.exe` 正常显示真实项目/会话，卸载器清理干净。macOS/Linux 分支与签名/公证需在对应 runner 上首次实跑验证。
- **已知取舍/后续**：
  - 真实窗口超宽（最大化）时首页中央内容仍限宽居中，留白较大，待评估超宽布局。
  - Enter 发送已在 Composer 绑定 `multiline + submitBehavior="submit" + onSubmit`，headless 发送按钮流程通过；真实窗口自动化 SendKeys 未触发（疑似焦点问题），需人工按一次 Enter 确认。
  - 深色主题下 toast danger 图标颜色 fallback 与 Tailwind `animate-spin/pulse` 动画未单独截图验证。
  - 只读归档会话不能续聊；DSH 历史暂不支持；写路径、终端、自动更新/崩溃上报在 M2+/M6 后续。
  - 安装包不捆绑 pi/Node；首次 mac 公证与 Linux/arm64 构建尚需在 GitHub Actions 实跑一次验收。