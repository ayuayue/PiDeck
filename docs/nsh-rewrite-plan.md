# PiDeck → NSH（Native Shell）重构方案

状态：**第一版可用 + 核心对话工作台、工作区导航、Git 本地/远程同步、模拟更新、内置终端与工作区自动刷新（M0 + M1 + M1.6 完成，M2 文件/Git 面板、推送/拉取、行式多标签终端与自动刷新完成；M6 完成模拟更新链路；写路径、完整 PTY、真实更新发布与多后端待后续里程碑）**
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
│   ├── Sidebar.tsx           活动 / 聊天 / 项目三区导航、全局内容搜索、项目分组与固定会话
│   ├── WorkspaceDialogs.tsx  添加本地目录（含文件夹选择器）与创建/编辑项目分组弹窗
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
        ├── paths.rs          数据目录发现（PIDECK_DATA_DIR → PiDeck → PiDeck-dev）、NSH 独立状态目录、pi 会话目录编码
        ├── model.rs          旧数据模型反序列化与展示视图
        ├── store.rs          projects / sessions 查询、pi 会话扫描、ACP 归档索引、工作区与搜索路由分发
        ├── workspace.rs      NSH 独立工作区（本地项目、项目分组、固定会话、设备标识）
        ├── index.rs          后台会话内容索引、JSON 缓存、增量扫描与内容搜索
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
| 会话历史 | pi JSONL + ACP 归档 + DSH host | Rust `history.rs`：`sessions.history`（`filePath` 或 `archivePath`，支持 `beforeIndex` 向前分页） | pi 直连 + 新旧 ACP 归档已完成；分页已接入；DSH 待 M4 |
| pi 会话运行时 | pi stdio RPC | Rust `chat.rs`：`pi --mode rpc --no-themes --offline --approve` 长进程 + 事件轮询 | 第一版已完成 |
| 原生 ACP 运行时 | 外部 ACP CLI + 交互式审批 | Rust `acp.rs`：JSON-RPC over stdio（initialize/session/new/load/prompt/cancel），默认策略下发 `permission_request` 事件到前端确认卡片，用户选择后 `chat.permission` 回写；bypass/read-only 自动代答；归档 + registry 可恢复；`session/list` 外部会话发现与导入 | M1.8 已完成交互式审批；M1.10 已完成外部 session/list 发现/导入 |
| 外部会话导入 | 各工具 catalog 转换 | Rust `imports.rs`：13 类来源只读扫描 → pi JSONL + `nsh-imports.json`；前端单页设置内扫描/筛选/导入/报告 | M1.7 已完成（13 类来源；7 类本机缺样本，需真实环境补验） |
| 设置 | Electron settings 页 | Rust `settings.rs` 独立 `nsh-settings.json` + `SettingsModal.tsx` 单页桌面设置（通用/ACP 工具/导入/数据与索引/软件更新/关于） | M1.7 已完成；M1.18 新增软件更新分类（旧版代理/备份/编辑器/通知等尚未支持项后置） |
| 终端 | `node-pty`（完整 PTY） | 当前：Rust `terminal.rs` 行式 shell 管道 + NSH 抽屉多标签终端；后续：`portable-pty` / ConPTY 完整 TUI | 行式终端 M2.0 已完成（多标签/命令输入/流式输出/停止重启清空关闭/标签缓存）；PTY 与全屏 TUI 后置 |
| 会话内容索引 | SQLite / FTS 索引 | Rust `index.rs`：后台线程增量扫描 pi JSONL + ACP 归档，提取 user/assistant 文本，内存倒排扫描 + `session-index.nsh.json` 指纹缓存 | 后台内容索引与 `/search` 已完成；SQLite 持久化/更强相关性排序待 M2 |
| 文件监听 | `chokidar` | Rust `notify` | M2 后续 |
| SSH / 远程环境 | `ssh2` / 系统 ssh | Rust `russh` 或系统 `ssh` | M4 |
| 内置浏览器 / 预览 | Electron `webContentsView` | `nsh/desktop` WebView | M5 |
| 自动更新 | electron-updater | Rust `updater.rs` 本地模拟发布通道状态机（检测/下载进度/取消/就绪/安装/通道切换/自动检查与自动下载偏好，状态落盘 `nsh-update-sim.json`，不改真实程序） | M1.18 模拟链路已完成；真实发布源、签名校验与安装替换在真实发布阶段接入 |
| 打包分发 | electron-builder + release.yml | `nsh package` + `nsh-app/scripts/package.mjs` + `.github/workflows/release-nsh.yml` | Windows/macOS/Linux 安装包与签名/公证、GHA 触发已完成（M6 部分） |
| 移动端 Capacitor | 现有 `mobile/` | 不在本轮范围；桌面 parity 后再评估 | 明确排除 |

## 5. 分期 parity 表与退出条件

| 里程碑 | 范围 | 状态 | 退出条件 / 缺口 |
|---|---|---|---|
| **M0 外壳 + 只读数据面** | 三栏壳、真实项目/会话数据、只读数据目录 | 已完成 | `nsh check`/`nsh test` 绿；`nsh run` 显示真实项目与会话；不写旧数据目录 |
| **M1 pi 会话运行时 + 设计系统第一版** | Ink Workbench 主题/组件、三栏工作台、首页/新会话/时间线/Composer、命令面板、文件与 Git 只读抽屉；Rust 持有 pi RPC；pi JSONL 与 ACP 归档历史 | 已完成 | 真实窗口浅/深色验证通过；真实 pi 对话 smoke 成功（发送 `ok` 收到回复）；`nsh check` 通过；`nsh test App.test.tsx` 3/3；`cargo test` 9 passed / 1 ignored |
| **M1.5 核心对话工作台 2.0** | 项目切换器与全局会话搜索、日期分组侧栏、聚焦首页、历史分页与阅读锚点、智能跟随/回到最新、只读归档修复、官方 keymap 快捷键（Ctrl K/P/N/B） | 已完成 | 真实窗口与 1280×820 无头测试验证；`nsh check`、`nsh test`、`cargo test` 全绿 |
| **M1.6 工作区与内容索引** | 活动/聊天/项目三区导航；后台会话内容索引与跨项目内容搜索；NSH 独立工作区（本地目录、项目分组、固定会话、设备标识）；添加目录/分组弹窗与文件夹选择器 | 已完成 | `nsh check`、`nsh test` 3/3、`cargo test` 12 passed / 2 ignored；真实窗口验证内容搜索（1525 文档）、活动/聊天/项目、固定会话与添加本地目录持久化；不写旧 PiDeck 数据 |
| **M1.7 ACP 运行时、全量会话导入与单页设置** | Rust 原生 ACP 运行时（会话新建/恢复/续聊、流式事件、自动审批、归档）；18 个 ACP 预设与工具管理；13 类外部工具只读扫描与导入；单页桌面设置（5 分类）；标题栏齿轮与 `Ctrl+,` | 已完成 | `nsh check` 通过；`nsh test` 3/3；`cargo test` 17 passed / 4 ignored；ACP mock 往返与真实导入源 smoke 实跑通过；真实窗口验证设置 5 分类、预设添加/持久化、导入扫描（Codex 47 条）与索引状态 |
| **M1.8 交互式审批与 Git 写操作** | ACP 默认审批在聊天内弹出确认卡片（允许本次/始终允许/拒绝），`chat.permission` 回写 JSON-RPC；中止自动拒绝挂起请求；Git 单文件/全部暂存、取消暂存、提交（含无提交仓库回退）；Git 面板默认停留在变更列表（不自动选中首个 diff） | 已完成 | `nsh check` 通过；`nsh test` 5/5（App 3、Palette 1、Features 1）；`cargo test` 18 passed / 4 ignored；ACP mock 往返 smoke 覆盖 `permission_request → 用户响应 → permission_resolved → settled`；Git 临时仓库单测覆盖暂存/取消暂存/提交/空消息拒绝；无头 Features 测试覆盖审批卡片点按、设置分类、ACP 预设添加、导入扫描/导入、全部暂存/提交；真实窗口验证 Git 面板正常渲染 |
| **M1.9 Git 分支切换与丢弃改动** | 本地分支列表与切换（`git for-each-ref` / `git checkout <branch>`，校验分支存在与参数合法性）；丢弃工作区改动（已跟踪 `git restore --worktree`、未跟踪 `git clean -f -d`）；UI 分支下拉面板与两步确认丢弃按钮（列表行 + diff 视图头部） | 已完成 | Rust 临时仓库单测覆盖分支列举/切换/非法分支拒绝、已跟踪恢复/未跟踪删除/无可丢弃改动报错；Features 无头测试覆盖切换 main→nsh、两步确认丢弃、剩余文件全部暂存并提交；`nsh check` 与 `cargo test` 18 passed / 4 ignored 全绿 |
| **M1.10 外部 ACP session/list 发现与导入** | `acp.rs` 轻量发现进程（分页 `session/list`、协议/能力校验、项目 cwd 过滤、去重、错误隔离）与 registry 导入（稳定 id、原 cwd 续聊、重复补全）；`acp.discover`/`acp.importSessions` 路由；设置 → 会话导入「外部 ACP 会话」卡片（扫描/勾选/导入/报告/已导入标记）；`session/load` 使用会话原始 cwd | 已完成 | `cargo test` 20 passed / 5 ignored（新增时间戳/cwd/导入 registry 单测与 `acp_discovery_mock_smoke` 实跑通过）；`nsh check` 通过；`nsh test Features.test.tsx` 覆盖扫描→取消勾选→导入→重扫已导入；真实窗口尚未单独截屏 |
| **M1.11 ACP `session/load` 历史重放** | `acp.rs` 在 `session/load` 握手中累积重放的 `user_message_chunk`/`agent_thought_chunk`/`agent_message_chunk`/`tool_call`/`tool_call_update`，按回合边界落成归档消息；握手完成后写 ACP 归档并回填 registry `archive_path`；前端 `selectSession` 对可恢复但无归档的 ACP 会话先 attach 再刷新归档路径与时间线 | 已完成 | `cargo test` 21 passed / 5 ignored；`acp_mock_roundtrip_smoke` 覆盖外部会话重放两轮历史（用户/思考/工具/回答）、registry 归档路径与 `history::read_acp_archive` 读回；`nsh check` 通过 |
| **M1.12 会话重命名 / 归档 / 删除墓碑** | `workspace.rs` 增加 `session_titles` / `archived_sessions` / `deleted_sessions` 与 `rename_session` / `set_session_archived` / `delete_session`；`store.rs` 路由 `sessions.rename/archive/delete`，列表/按 id/搜索/项目计数统一过滤已归档与墓碑并套用标题覆盖，归档自动取消固定、固定自动取消归档；ChatView 头部操作按钮与重命名/删除弹窗；Sidebar 已归档折叠区支持恢复/删除 | 已完成 | `cargo test` 单测 `session_rename_archive_and_delete_overrides` 覆盖重命名/归档可见性/取消固定/恢复/删除墓碑与旧目录文件保留；`nsh test Features.test.tsx` 覆盖打开会话→重命名→归档→已归档恢复→删除；`nsh check`、`App/Palette` 基线通过 |
| **M1.13 项目重命名 / 固定 / 移除确认** | `workspace.rs` 增加 `project_names` / `project_pins` 覆盖与 `rename_project`（本地项目直接改名，旧版项目只写覆盖）；`set_project_pinned` 支持任意项目并排序置顶；`store.rs` 新增 `projects.rename` 并校验项目存在、`projects.pin` 写入覆盖；Sidebar 项目行新增「…」打开项目设置弹窗（重命名、固定到顶部/取消固定、两步确认移除）；移除本地项目只删 NSH 登记、旧版项目只隐藏，不触碰磁盘与旧 `projects.json` | 已完成 | `cargo test` 22 passed / 5 ignored（`project_rename_and_pin_overrides_keep_legacy_file_readonly` 验证旧版与本地项目改名/固定、固定排序、旧 `projects.json` 字节不变）；`nsh test Features.test.tsx` 覆盖项目重命名→固定→取消固定→两步确认移除 |
| **M1.14 Git 新建分支与全部丢弃** | 本地新建分支并立即切换（`git checkout -b`，校验空名/前导 `-`/重名/`check-ref-format --branch`）；“全部丢弃”重置已暂存与未暂存改动到 HEAD 并删除未跟踪文件与目录（`git reset --hard HEAD` + `git clean -f -d -- .`，保留 ignored；无提交仓库拒绝并提示逐文件丢弃）；Git 面板分支下拉内嵌新建输入与按钮，头部新增两步确认“全部丢弃”危险区 | 已完成 | `cargo test` 22 passed / 5 ignored（`stages_and_commits_in_temp_repo` 追加新建分支、重名/非法名拒绝、全部丢弃清理已暂存+未暂存+未跟踪目录与干净仓库报错）；`nsh check` 通过；`nsh test Features.test.tsx` 2/2（新增新建分支→取消/确认全部丢弃端到端用例） |
| **M1.15 测试基建与端到端操作测试** | 新增 `testing/e2e.ts`（`openPideck`/`createDriver`/`e2eTest` 统一驱动与失败诊断）、`scripts/test.mjs`（check → rust → ui 串行门禁、JUnit 输出、过滤与 `--only/--list`）、`E2E.test.tsx` 6 条用户旅程（导航/抽屉/主题、项目分组生命周期、设置分类与 ACP 预设/后端/索引、内容搜索、Git diff、命令面板执行）、`settings.rs` 配置不变量测试、`store.rs` 全链路路由操作测试、`.github/workflows/ci-nsh.yml` 与 `docs/nsh-testing.md`；测试驱动自查并修复 `update_prefs` 关闭 ACP 未回退 `defaultBackend` 与夹具索引文件名漂移 | 已完成 | `nsh check` 通过；`cargo test` 25 passed / 5 ignored；`nsh test E2E.test.tsx` 6/6；全量 UI 12/12；`node scripts/test.mjs` 完整门禁通过 |
| **M1.16 Git 远程状态、推送与拉取** | `git.rs` 解析 `status -b` 的 upstream/ahead/behind/gone 并加入 `status`；新增 `push`（有上游 `git push`，无上游但有 `origin` 时自动 `push -u origin <branch>`，无提交/无远程/分离头指针给出清晰错误）与 `pull`（仅 `git pull --ff-only`，无上游拒绝）；Git 子进程禁用交互式凭据提示；`store.rs` 新增 `git.push`/`git.pull`；Git 面板新增远程同步条（上游名、已同步/领先/落后/远程分支已删除、拉取/推送按钮）与成功/失败 toast；夹具与 Features 端到端用例覆盖领先落后、推送、拉取 | 已完成 | `cargo test` 27 passed / 5 ignored（新增 `parses_tracking_headers` 与本地 bare 仓库 `pushes_and_pulls_with_bare_remote`，覆盖首次推送关联上游、fetch 后落后、快进拉取、领先、再次推送与另一克隆拉取）；`nsh check` 通过；UI/E2E 13/13；`node scripts/test.mjs` 全量通过 |
| **M1.17 模拟应用更新与发布通道** | `updater.rs` 本地模拟发布状态机（稳定/beta 通道、版本推进、检测、下载进度、取消、就绪、安装、重置、自动检查/自动下载偏好，状态落盘 `nsh-update-sim.json`，不下载真实安装包也不替换程序）；`store.rs` 新增 7 条 `updater.*` 路由与 `app.info.updateFile`；设置页新增「软件更新」分类（状态机区域、通道切换、更新内容、自动开关、版本记录、重置模拟）；夹具补齐 updater 与 Features 端到端用例 | 已完成 | `cargo test` 31 passed / 5 ignored（updater 4 个单测）；`nsh check` 通过；Features 模拟更新用例覆盖检测→取消→下载→安装→自动下载→beta 通道→重置；`node scripts/test.mjs` 全量通过 |
| **M1.18 会话右键菜单** | `Sidebar.tsx` 的 `SessionRow` 接入 NSH `ContextMenu`/`MenuItem`/`MenuSeparator`：重命名、固定/取消固定、停止回答、关闭 Agent、复制会话路径、归档/恢复、删除；按状态启用/禁用；`workbench.ts` 新增 `hasLiveAgent`/`closeAgent`，权限待审批也计入运行态；`nsh.json` 开启 `capabilities.clipboard`；`ShellPreview.tsx` 夹具停止回答补齐 `permission_resolved` + `settled(aborted)`；Features 端到端用例覆盖各菜单项与禁用态 | 已完成 | `nsh check` 通过；Features 右键用例通过；`node scripts/test.mjs` 全量通过（UI/E2E 15/15）；重命名后侧栏行以标题复合 key 重新挂载，确保无障碍标签与右键菜单使用新标题 |
| **M2 工作台补齐** | 文件监听自动刷新、Git 远程分支/推送/合并、内置终端（PTY 多标签）、托盘/全局快捷键 Windows 实测 | 部分完成（只读文件/Git + 暂存/提交/分支切换、新建、丢弃与推送/拉取；远程状态显示领先/落后；后台文件/Git/会话指纹自动刷新；行式多标签终端含 shell 选择/停止/重启/清空/关闭） | 合并/远程分支管理、完整 PTY/全屏 TUI、托盘与全局快捷键未开工 |
| **M3 写路径与设置** | 模型供应商（models/auth）、项目增删改、会话重命名/归档/删除墓碑、context_edit | 部分完成（设置与 ACP 工具管理已在 M1.7 完成；会话重命名/归档/删除墓碑已在 M1.12 完成；项目重命名/固定/移除已在 M1.13 完成） | 其余写操作使用独立新存储并可导出回旧格式；每个写入口有确认与回滚 |
| **M4 多后端与扩展** | DSH sidecar、交互式 ACP 审批与外部会话发现、imagegen/videogen、MCP 管理、提示词/技能/扩展商店 | 部分完成（核心 ACP 运行时 + 交互式审批 + 外部 session/list 发现导入 + 13 类导入已完成） | 后端矩阵逐项 parity；协议层复用既有 host-boundaries 约束 |
| **M5 增强面** | 内置浏览器/预览、文件图标、快捷键体系、移动端评估 | 待开工 | 与旧版逐项对照验收；性能与内存基线达标 |
| **M6 打包发布** | `nsh package` 各平台安装包、签名/公证复用、GitHub Actions 触发、更新器、崩溃上报；移除 Electron 树 | 部分完成（安装包 + CI + M1.17 模拟更新链路；真实发布源/下载安装替换、崩溃上报/移除旧树待办） | 安装包可覆盖升级；旧数据迁移一次性完成且有回退；CI 门禁切换 |

## 6. 合并门禁（每个里程碑）

- `nsh check`（类型 + Rust check）零错误。
- `nsh test App.test.tsx`、`nsh test Palette.test.tsx`、`nsh test Features.test.tsx`（TSX 无头测试）全绿；`ext/pideck-core` 的 `cargo test` 全绿；不得用跳过/弱化断言换绿。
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

## 8. 当前进度（第一版 + 核心对话工作台 2.0 + 工作区与内容索引 + ACP/导入/单页设置）

- **工具链**：NSH 0.11.0（`%LOCALAPPDATA%\nsh\bin`）；Rust 1.99.1（`D:\Rust\cargo\bin`）；VS Build Tools 可用。
- **应用**：`nsh-app/`（id `com.ayuayue.pi-desktop`，默认 1440×900、最小 960×620）。
- **pideck-core 路由**：`app.info`、`projects.list/add/remove/pin`、`projectGroups.create/update/delete`、`sessions.list/history/search/pin/byIds`、`index.status/rebuild`、`files.tree`、`files.read`、`git.status`、`git.diff`、`pi.status`、`chat.open/poll/state/send/abort/set_model/set_thinking/sync/close`。
- **真实数据**：`%APPDATA%\PiDeck` → 6 个项目：Chat 120（扫描到 pi 新会话后 121）、pi-desktop-dev 1247、magpie-codebuddy-import 2、pbdeck 1、chat 13、chat-workspace 48。ACP 归档目录 `%APPDATA%\PiDeck\acp-sessions` 54 个 `.json`，索引后可只读恢复最近 ACP 会话。
- **核心对话工作台 2.0（本轮，未提交）**：
  - **导航重做**：侧栏顶部为当前项目切换按钮（显示项目名、会话数、路径尾部，Ctrl P 打开可搜索的 ProjectPicker），下方为全局会话搜索（跨项目按标题/模型/provider 匹配，带项目名，可点击跳转并切换项目）与按「今天 / 昨天 / 最近 7 天 / 更早」分组的会话列表；刷新项目会话时保留当前选中会话。
  - **首页聚焦**：去掉装饰条和三张统计卡，改为项目总览头部（项目名、置顶/目录缺失标记、可点击的 Git 分支 chip、路径）、新建会话/继续最近会话两张主动作卡、最近 8 条会话；首页 Composer 自动聚焦，点击模型或思考控件会先进入新会话草稿再打开选择器。
  - **历史分页**：`sessions.history` 支持 `beforeIndex` 绝对索引分页并返回 `start`，每页 200 条；时间线顶部「加载更早消息」前插时保持阅读锚点；`hasMore = start > 0`；Rust 增加分页单测。
  - **阅读体验**：用户上翻时自动停止跟随并出现「回到最新消息」悬浮按钮；切换会话/视图通过 `linkedSignal` 重置跟随；工具结果截断上限提高（历史 4000 字符、实时 1200/4000 字符）。
  - **只读归档修复**：仅当会话来自 pi 且存在 `filePath` 时可续聊；ACP 归档存在/缺失、DSH、其他后端分别显示准确横幅并禁用 Composer。
  - **快捷键**：改用 NSH 官方 `keymap.bind`（`when: "always"`），焦点在 Composer 输入框内也能触发 Ctrl K / Ctrl B / Ctrl N / Ctrl P；对话框统一居中并留顶部 76px 间距。
  - **验证**：`nsh test App.test.tsx` 3/3（含全局搜索「Beta 规划」、加载更早并确认按钮消失、项目切换、ACP 只读横幅、首页选模型自动进入新会话、Ctrl P/Esc/Ctrl N、键盘 Enter 发送）；真实窗口验证新版首页、真实会话与居中项目切换器。
- **工作区与内容索引（M1.6）**：
  - **侧栏三区**：顶部「活动 / 聊天 / 项目」（`Ctrl 1/2/3`）；活动显示运行中会话 + 最近历史；聊天显示 Chat 项目最近会话、全局固定会话与新建聊天；项目显示项目分组/未分组目录、添加目录与新建分组按钮；底部显示设备名与项目数。
  - **内容索引**：`index.rs` 后台扫描 pi 会话目录（最多 3 层 `*.jsonl`）与 ACP 归档，仅提取 user/assistant 文本并折叠空白，跳过 toolResult/thinking；`mtime:size` 指纹缓存 `session-index.nsh.json`，每 240 个变更落盘；搜索按 token AND 匹配（标题权重 8 + 内容命中计分），返回 `snippet/matchIn/score`。真实数据 smoke：1525 个文档全部索引、0 错误、debug 首次 26.4s；`"测试"` 命中 850 条（limit 20），真实窗口搜索「pack」显示命中片段与“已索引 1525 个会话文件的内容”。
  - **独立工作区**：写操作只写 `%LOCALAPPDATA%\PiDeck\nsh-workspace.json`（`PIDECK_NSH_STATE_DIR` 可覆盖），旧 `%APPDATA%\PiDeck` 保持只读；本地目录经 `projects.add` 登记、去重、支持移除登记与隐藏旧项目；项目分组支持创建/改名/成员增删/折叠；固定会话写入 `pinnedSessions`；`workspace.device` 预留多设备标识。
  - **验证**：`nsh check` 通过；`nsh test App.test.tsx` 3/3（三区导航、内容搜索与片段、分页、固定/取消固定、新建聊天、分组折叠/创建、添加目录、ACP 只读）；`cargo test` 12 passed / 2 ignored；真实窗口验证三区切换、真实内容搜索、固定会话写入、添加本地目录并持久化、Chat 新建会话。
- **视觉验证（Win32 PrintWindow，125% DPI 1818×1135）**：浅色首页、新版三区侧栏（活动/聊天/项目）、真实内容搜索结果与索引状态、添加本地目录弹窗、新建会话 Hero、真实 pi 会话时间线（工具行、思考块、Markdown 表格）、深色主题、pi-desktop-dev + Git 面板（branch dev、工作区干净）、旧版 ACP 归档会话（只读提示 + 禁用输入框 + 历史渲染）。
- **真实 pi smoke**：在 Chat 项目发送 `ok`，成功创建 pi 会话并收到回复「请告诉我需要做什么。」；MCP 超时以 warning notice 卡片展示；停止/重启应用进程正常。
- **测试**：`nsh check` 通过（仅 nsh-icon 系无 API record 的提示）；`nsh test App.test.tsx` 3/3 通过（主题/格式化、项目与会话渲染、三区切换、内容搜索与片段、项目分组、添加目录、README 预览、pi 历史、工具行展开、Composer 键盘 Enter 流式回放、分页加载更早、ACP 只读、首页选模型与快捷键）；`cargo test` 12 passed / 2 ignored（真实数据 smoke + 真实索引 smoke + 搜索/工作区单测）。
- **打包与发布（M6 部分）**：
  - `nsh.json` 已配置 `icon: assets/pideck-app-icon.png`（512×512 P 字标，另留 SVG 源）、macOS `LSApplicationCategoryType` 与 `NSLocalNetworkUsageDescription`（避免本地网络权限弹窗缺失）。
  - `nsh-app/scripts/package.mjs` 按目标系统本机打包：Windows 输出 Inno `setup.exe` + zip；macOS 输出 Developer ID 签名/公证（可 ad-hoc 回退）的 dmg + zip；Linux 输出 AppImage + deb + tar.gz，统一命名并生成 `SHA256SUMS-*.txt`。
  - `.github/workflows/release-nsh.yml`：push `nsh-v*` tag 或 `workflow_dispatch`（可选 ref/平台/版本/是否发布）触发，矩阵为 Windows x64、macOS arm64/x64、Linux x64/arm64；复用现有 `MAC_CSC_LINK/MAC_CSC_KEY_PASSWORD/APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID/RELEASE_PAT`，Windows 预留可选 `WINDOWS_CSC_LINK/WINDOWS_CSC_KEY_PASSWORD`（当前仓库未配置，保持未签名，与 Electron 版一致）。
  - NSH Release 固定 `prerelease=true` 且不更新 `/releases/latest`，不干扰 Electron 自动更新通道。
  - 本地验证（Windows x64）：脚本生成 `PiDeck-0.1.0-win-x64-setup.exe`（14.01 MB）+ zip（17.49 MB）；静默安装到临时目录后启动 `PiDeck.exe` 正常显示真实项目/会话，卸载器清理干净。macOS/Linux 分支与签名/公证需在对应 runner 上首次实跑验证。
- **M1.7 ACP 运行时、全量会话导入与单页设置（本轮，未提交）**：
  - **设置存储与路由**：`settings.rs` 在 `%LOCALAPPDATA%\PiDeck\nsh-settings.json` 持久化偏好与 ACP 工具，提供 `settings.get/update`、`acp.presets/tools`、`acp.tools.addPreset/addCustom/update/remove`；`settings_payload` 将 `presets`/`acp` 提升为顶层；停用默认工具时自动回退默认工具（或回退 pi 后端）。
  - **ACP 工具管理**：18 个预设（Claude Agent、Codex ACP、Gemini CLI、Kimi CLI、Qwen Code、OpenCode、CodeBuddy 等，含 npx 就绪/已安装/未找到状态检测）、自定义 CLI 表单、工具启停/审批策略/编辑/两步确认删除、默认工具切换。
  - **原生 ACP 运行时**：`acp.rs` 实现 initialize / session/new / session/load / prompt / cancel 与流式增量、工具调用、权限自动代答（bypass/ask/read-only）、归档与 registry；恢复会话先载入本地归档消息再尝试 `session/load`，失败时回退新会话不丢历史；`history::read_acp_archive` 可读新归档。前端 `chatOpen` 支持按 `backend/sessionId/acpToolId` 打开，默认后端可在设置切换为 ACP；ACP 可恢复会话支持续聊。
  - **外部会话导入**：`imports.rs` 支持 13 类来源，按 `cwd` 归一化匹配项目（折叠重复 `-` 兼容 CodeBuddy/Claude slug）；导入产物为 `imported-sessions/imp-<source>-<id>-<hash>.jsonl` 并登记 `nsh-imports.json`，状态区分 `new/current/outdated`；Chat 项目补 `includeUnscoped=true` 列出无项目归属来源（如豆包工作）。
  - **单页桌面设置**：`SettingsModal.tsx` 940×648 居中弹窗，左侧 196px 分类栏 + 右侧滚动内容 + 顶部 notice 条；通用（后端卡片/ACP 开关/默认工具/主题）、ACP 工具（已添加/预设库分段与筛选）、会话导入（项目/来源 chips、扫描/全选/清空/导入/报告）、数据与索引（索引状态与重建、自定义 pi 目录与 Kimi Work 共享目录、存储路径）、关于（版本/架构/运行环境）。标题栏新增齿轮按钮，`Ctrl+,` 切换，命令面板增加“管理 ACP 工具”“导入外部会话…”入口并定位到对应分类。
  - **验证**：`nsh check` 通过（Rust 零 warning）；`nsh test App.test.tsx` 3/3；`cargo test` 17 passed / 4 ignored；ACP mock 进程往返 smoke（事件序列、归档与 registry、可读回）实跑通过；真实来源导入 smoke 实跑通过（Codex 3 条、Claude 35 条、OpenCode 4 条、MiniMax 1 条、豆包工作 49 条扫描并可导入）；真实窗口验证设置五个分类界面、从预设库添加 Claude Agent 并写入 `nsh-settings.json`（自动设为默认并启用 ACP）、会话导入扫描 Codex 47 条、索引 1525/1525 就绪。
- **M1.8 交互式审批与 Git 写操作（本轮，已提交）**：
  - **ACP 交互式权限审批**：`acp.rs` 为默认（ask）策略维护 `PENDING_PERMISSIONS`（内部 id → JSON-RPC 请求 id、工具标题、选项、stdin、shared）；收到 `session/request_permission` 时不再自动放行，而是向协商事件流推送 `permission_request` 并等待前端；新增 `chat.permission` 路由校验选项后回写 JSON-RPC selected 结果，推送 `permission_resolved` 与“已允许/已拒绝：标题”通知；生成中止或进程退出时自动拒绝/清理挂起请求；bypass 与 read-only 仍自动代答。前端 Workbench 增加 `chat.permission`/`permissionSending` 与 `respondPermission`，`ChatView` 在输入框上方渲染确认卡片（允许本次 / 始终允许 / 拒绝 / 始终拒绝按钮，发送中禁用并显示 Spinner），设置页授权策略说明同步改为“默认停止并询问”。ACP mock smoke 改为 ask 策略并实际响应权限请求，事件序列验证 `permission_request → permission_resolved → tool_end → settled`。
  - **Git 写操作**：`git.rs` 新增 `stage`（`git add -A --`）、`unstage`（`git reset -q HEAD --`，无提交仓库回退 `git rm --cached -r -q --`）、`commit`（`git commit -m`，拒绝空消息并返回摘要）；`store.rs` 新增 `git.stage/git.unstage/git.commit`；`api.ts`/`workbench.ts` 增加 `gitStage/gitUnstage/gitCommit` 与 `git.actionBusy/commitMessage`、`stageFiles/unstageFiles/commitStaged`，操作后刷新状态、选中 diff 与文件树；`Drawer.tsx` Git 页新增“全部暂存”按钮、单文件暂存/取消按钮、已暂存文件名着色、diff 头部暂存/取消按钮、提交信息输入与提交按钮。
  - **验证**：`nsh check` 通过；`nsh test App.test.tsx` 3/3；`cargo test` 18 passed / 4 ignored；`acp_mock_roundtrip_smoke` 实跑通过（含 permission_request/resolved）；`git::tests::stages_and_commits_in_temp_repo` 通过（暂存/取消暂存/提交/空消息拒绝）；真实窗口验证 Git 页正常渲染（当前项目工作区干净）。
- **已知取舍/后续**：
  - 真实窗口超宽（最大化）时首页中央内容仍限宽居中，留白较大（有意的阅读宽度约束，后续可评估超宽布局）。
  - Enter 发送已通过无头测试的 `app.keyboard.press("enter")` 验证；真实窗口人工 Enter 与全局快捷键仍可按一次确认，Ctrl P/Esc/Ctrl N 已通过无头测试。
  - 深色主题下 toast danger 图标颜色 fallback 与 Tailwind `animate-spin/pulse` 动画未单独截图验证。
  - 只读归档会话不能续聊；DSH 历史暂不支持；写路径、终端、自动更新/崩溃上报在 M2+/M6 后续。
  - 安装包不捆绑 pi/Node；首次 mac 公证与 Linux/arm64 构建尚需在 GitHub Actions 实跑一次验收。
  - 内容索引当前为内存全文扫描 + JSON 缓存；后续可升级 SQLite FTS、分词与标题/时间加权，并补充工作区单元测试与多设备同步。
  - M1.9 后续：Git 写操作已支持暂存/取消暂存/提交/切换本地分支/丢弃单文件工作区改动，尚未支持丢弃全部改动、新建/删除分支、远程分支、推送/拉取/合并；交互式审批卡片与设置/导入/Git 写操作已由 `Features.test.tsx` 无头端到端覆盖，仍待真实窗口用 mock ACP 工具逐键点按与真实 dirty 仓库截屏。命令面板过滤已由 `Palette.test.tsx` 证明在正常输入事件下有效（此前真实窗口 SendKeys 键入未触发 change 事件属输入模拟限制）。
- **M1.10 外部 ACP 会话发现与导入**：
  - **发现**：`acp.rs` 新增轻量 `DiscoveryProc` 与 `discover_sessions`：启动已启用标准 ACP 工具（`protocol="acp"`）执行 `initialize` + 分页 `session/list`（最多 100 页/每页 1000 条，cursor 非空 ≤8192 且不重复）；要求 `protocolVersion=1`、`loadSession=true` 与 `sessionCapabilities.list`；只保留 `cwd` 属于项目目录（含子目录，canonicalize + 路径归一化/Windows 小写前缀）且 `sessionId` 非空 ≤1024 的会话，按 `sessionId` 去重；时间戳支持 ISO8601 字符串与数字（秒/毫秒）；单工具错误收进 `errors` 不阻断其他工具。
  - **导入**：`import_sessions` 校验项目目录与 `cwd` 范围，按 `toolId + acpSessionId` 查重（重复时补全空标题/空 cwd 并取最大 `updatedAt`，计入 `skipped`）；新会话以 FNV-1a 64 位稳定 id `acp-ext-<hex>` 登记进 ACP registry（`archive_path` 为空、`cwd` 保留原始目录、空标题回退 `ACP 会话 <前8位>`）；`spawn_engine` 恢复时使用 registry 记录的 `cwd` 调用 `session/load`，使导入会话可直接续聊。新增路由 `acp.discover` / `acp.importSessions` 与 `api.acpDiscover/acpImportSessions`。
  - **UI**：设置 → 会话导入滚动区底部新增「外部 ACP 会话（session/list）」卡片，复用目标项目选择；支持扫描、逐条勾选、全选未导入/清空、批量导入、成功/跳过/失败报告、逐工具错误展示与已导入标记（`Each` key 包含导入状态以在重扫后刷新行）。
  - **验证**：`cargo test` 20 passed / 5 ignored（新增 `parses_acp_timestamps_and_project_cwds`、`imports_discovered_sessions_into_registry`，`acp_discovery_mock_smoke` 实跑通过）；`nsh check` 通过；`nsh test Features.test.tsx` 覆盖扫描→取消勾选第二项→导入 1 项→重扫显示“已导入”；`App.test.tsx`、`Palette.test.tsx` 基线保持通过。
  - **已知边界**：`codex-app-server` 非标准协议不参与发现；未实现 codebuddy 磁盘头回退。
- **M1.11 ACP `session/load` 历史重放**：
  - **后端**：`acp.rs` 抽出通用工具块函数与 `archive_messages_from_blocks`，新增 `ReplayState` 与 `handle_replay_update`：`spawn_engine` 调用 `session/load` 前开启重放标记，期间收到的 `user_message_chunk` / `agent_thought_chunk` / `agent_message_chunk` / `tool_call` / `tool_call_update` 累积为归档消息并在回合边界 flush；握手完成后用重放消息替换归档、置 `replay_updated` 并在状态就绪后 `persist_archive`，导入的外部 ACP 会话由此获得本地归档与 registry `archive_path`。重放失败或无内容时保留本地旧归档/清空。
  - **前端**：`workbench.ts selectSession` 识别 ACP 可恢复但无归档的会话，先置加载态并 attach 引擎，attach 成功后重新拉取会话元数据、回填归档路径再调用 `history` 读取时间线。
  - **验证**：`cargo test` 21 passed / 5 ignored；`acp_mock_roundtrip_smoke` 的 mock `session/load` 重放两轮历史（含思考、工具调用与更新、回答），断言归档消息与 `history::read_acp_archive` 读回结果。
- **M1.12 会话重命名 / 归档 / 删除墓碑**：
  - **存储与路由**：`workspace.rs` 新增 `session_titles`、`archived_sessions`、`deleted_sessions` 与 `rename_session`（trim、非空、≤200 字符、已删除拒绝）、`set_session_archived`（归档自动取消固定、已删除拒绝）、`delete_session`（写墓碑并清理固定/归档/标题覆盖）；`store.rs` 新增 `sessions.rename/archive/delete` 路由，`sessions.list` 支持 `archived` 过滤，`sessions.byIds`/`sessions.search` 与项目计数统一剔除已归档/墓碑并套用标题覆盖，`pinSession` 自动取消归档。
  - **前端**：`workbench.ts` 增加归档列表状态、会话弹窗状态与 `renameSession`/`archiveSession`/`deleteSession` 动作（运行中阻止、当前选中会话归档/删除时先清空视图，同步刷新活动/固定/聊天列表）；`ChatView` 头部新增重命名/归档/删除按钮与两个独立确认弹窗（重命名显示当前标题并输入新标题，删除说明写入墓碑）；`Sidebar` 在活动/项目视图底部新增「已归档」折叠区，支持恢复与删除；`ShellPreview` 夹具补齐对应 API 与过滤。
  - **验证**：`cargo test` 单测 `session_rename_archive_and_delete_overrides` 通过；`nsh check` 通过；`nsh test Features.test.tsx` 端到端覆盖重命名→归档→已归档恢复→删除，以及原有设置/导入/审批/Git 流程。
- **M1.13 项目重命名 / 固定 / 移除确认**：
  - **存储与路由**：`workspace.rs` 新增 `project_names`、`project_pins` 覆盖字段与 `rename_project`（本地项目直接改名并清理覆盖；旧版 PiDeck 项目只写名称覆盖；trim、非空、≤100 字符）；`set_project_pinned` 写入任意项目固定覆盖并同步本地 `pinned` 字段；`store.rs` 的 `project_entries` 合并名称与固定覆盖（固定项目仍排在未固定项目前），新增 `projects.rename` 路由并校验项目存在，`projects.pin` 改为校验后写覆盖。
  - **前端**：`api.ts` 新增 `renameProject`；`workbench.ts` 增加 `projectDialog` 状态与 `openProjectDialog/closeProjectDialog/renameProject/pinProject`，`removeProjectById` 返回布尔并关闭弹窗；`WorkspaceDialogs.tsx` 新增项目设置弹窗（当前名称/路径/来源/会话数，重命名输入、固定到顶部/取消固定、两步确认从工作区移除）；`Sidebar.tsx` 项目行把直接移除按钮改为「…」打开项目设置，并改为按 id 从 `wb.projects()` 读取项目，确保重命名/固定后列表即时刷新；`ShellPreview.tsx` 夹具补齐 `renameProject` 并允许任意项目固定。
  - **验证**：`cargo test` 22 passed / 5 ignored（`project_rename_and_pin_overrides_keep_legacy_file_readonly` 覆盖旧版/本地改名、固定/取消固定、固定排序与旧 `projects.json` 字节不变）；`nsh check` 通过；`nsh test Features.test.tsx` 覆盖项目重命名→固定→取消固定→两步确认移除。
- **M1.14 Git 新建分支与全部丢弃**：
  - **后端**：`git.rs` 新增 `create_branch`（校验目录、空名、前导 `-`、仓库有效、分支重名与 `git check-ref-format --branch`，随后 `git checkout -b`）与 `discard_all`（校验仓库与存在改动、`git rev-parse --verify HEAD` 拒绝无提交仓库，执行 `git reset --hard HEAD` 与 `git clean -f -d -- .`）；`store.rs` 新增 `git.branchCreate` 与 `git.discardAll` 路由。
  - **前端**：`api.ts`/`workbench.ts` 新增 `gitCreateBranch`/`gitDiscardAll`、`branchCreateName`/`discardAllConfirm` 状态与 `createBranch`/`discardAllChanges` 动作（失败保留分支面板并展示错误，成功刷新状态、分支与文件树并清空旧 diff）；`Drawer.tsx` Git 页分支下拉底部新增新建分支输入与「创建并切换分支」按钮，头部新增「全部丢弃」及内联两步确认危险提示区（取消丢弃 / 确认丢弃全部）；`ShellPreview.tsx` 夹具补齐动态分支列表、新建分支与全部丢弃；`Features.test.tsx` 新增独立端到端用例验证新建分支、取消丢弃与确认全部丢弃后工作区干净。
  - **验证**：`cargo test` 22 passed / 5 ignored（`git::tests::stages_and_commits_in_temp_repo` 追加新建分支与全部丢弃断言）；`nsh check` 通过；`nsh test Features.test.tsx` 2/2 通过。
- **M1.15 测试基建与端到端操作测试**：
  - **测试驱动**：新增 `testing/e2e.ts`（`openPideck`/`createDriver`/`e2eTest`），统一夹具打开与视口、按标签/裸选择器点按、按 placeholder/当前值输入与清空、快捷键、三区/设置/抽屉常用路径、等待（附带屏幕文本的失败诊断）、`step` 阶段标记与 45s 用例超时；`e2eTest` 每条用例独立无头引擎。
  - **统一门禁**：新增 `scripts/test.mjs`，按 check → rust → ui 串行执行（避开 `.nsh/rust/.describe.lock` 竞争），自动发现 `*.test.ts(x)`、输出 JUnit、支持 `--only`/`--filter`/`--junit`/`--verbose`/`--keep-going`/`--list`；新增 `.github/workflows/ci-nsh.yml` 在 `nsh` 分支 `nsh-app/**` 变更与 PR 时运行并上传 JUnit 制品。
  - **操作测试**：新增 `E2E.test.tsx` 6 条用户旅程（导航/文件预览/抽屉/主题、项目分组重命名折叠删除与重复目录提示、设置各分类/ACP 预设筛选与后端切换/索引操作/设置内切换主题、全局内容搜索与空结果、Git diff 查看与暂存/取消暂存、命令面板回车执行）；`settings.rs` 新增 `disabling_acp_falls_back_to_pi_backend_and_persists` 与 `backend_acp_requires_enabled_default_tool`；`store.rs` 新增全链路路由操作测试 `full_workspace_operation_flow_is_consistent_and_legacy_readonly`。
  - **自查修复**：测试发现 `settings::update_prefs` 在只传 `acpEnabled:false` 时未把 `defaultBackend` 从 `acp` 回退到 `pi`，已修复并覆盖；发现 `ShellPreview.tsx` 设置页夹具 `indexFile` 与真实后端 `session-index.nsh.json` 漂移，已修正并在 E2E 中断言。
  - **文档与验证**：新增 `docs/nsh-testing.md`（分层、驱动约定、输入框选择器/同名控件/搜索片段/夹具契约踩坑、Rust 路由测试写法与基线）；`nsh check` 通过；`cargo test` 25 passed / 5 ignored；UI/E2E 12/12（`node scripts/test.mjs` 全量通过）。
- **M1.16 Git 远程状态、推送与拉取**：
  - **后端**：`git.rs` 新增 `parse_tracking` 从 `## branch...upstream [ahead N, behind M|gone]` 提取 `upstream`/`upstreamGone`/`ahead`/`behind` 并写入 `status`；`git_command` 增加 `GCM_INTERACTIVE=never` 防止凭据管理器弹窗阻塞；新增 `push(root)`（校验目录/仓库/HEAD；已有上游直接 `git push`，无上游但有 `origin` 时自动 `push -u origin <branch>` 并返回 `published`；无远程/分离头指针/失败给出可读错误）与 `pull(root)`（要求已设置上游，执行 `git pull --ff-only`，失败返回 git 摘要）；`store.rs` 新增 `git.push` / `git.pull` 路由。
  - **前端**：`api.ts` 扩展 `GitStatus`（`upstream/upstreamGone/ahead/behind`）与 `gitPush/gitPull`；`workbench.ts` 新增 `pushBranch`/`pullBranch`（成功更新状态与分支/文件树、拉取后清空旧 diff、toast 提示；失败写入 `git.error` 并 toast）；`Drawer.tsx` Git 页头部下方新增远程同步条：上游名、同步状态（已同步 / 领先 N · 落后 M / 远程分支已删除 / 未关联远程）、拉取与推送按钮（无上游或上游已删除时禁用拉取）；`ShellPreview.tsx` 夹具补齐远程状态与 push/pull；`Features.test.tsx` 新增独立用例覆盖领先落后 → 推送 → 拉取 → 已同步。
  - **验证**：`cargo test` 27 passed / 5 ignored（`parses_tracking_headers` 覆盖 ahead/behind/gone/无上游，`pushes_and_pulls_with_bare_remote` 用本地 bare 仓库与第二克隆覆盖首次推送自动关联 origin、fetch 后显示落后、快进拉取、本地提交领先、推送后同步与另一克隆拉取）；`nsh check` 通过；UI/E2E 13/13；`node scripts/test.mjs` 全量通过。
- **M1.17 模拟应用更新与发布通道**：
  - **后端**：新增 `ext/pideck-core/src/updater.rs`（`nsh-update-sim.json` 持久化、稳定/beta 版本推进、下载进度由 `started_at` 推导、安装只更新模拟版本、重置保留通道与自动开关偏好；`ACTUAL_VERSION` 取自 `CARGO_PKG_VERSION`）；`store.rs` 接入 `updater.status/check/download/cancelDownload/install/reset/updatePrefs` 与 `app.info.updateFile`；4 个 updater 单测覆盖版本推进、生命周期、通道与偏好往返、未就绪不可安装。
  - **前端**：`api.ts`/`workbench.ts` 接入 updater 状态、动作、下载轮询、启动自动检查与自动下载；`SettingsModal.tsx` 新增「软件更新」分类（当前/真实版本卡、模拟发布说明、通道切换、状态机区域、更新内容列表、自动检查/自动下载开关、版本记录、重置模拟更新）；`ShellPreview.tsx` 夹具补齐完整模拟状态机；`Features.test.tsx` 覆盖检测→取消→下载→安装→自动下载→beta 通道→重置。
  - **验证**：`cargo test` 31 passed / 5 ignored；`nsh check` 通过；`node scripts/test.mjs` 全量通过（UI/E2E 15/15）。
- **M1.18 会话右键菜单**：
  - **前端**：`Sidebar.tsx` 的 `SessionRow` 用 NSH 原生 `ContextMenu` 包住整行，菜单项按会话状态启用/禁用：重命名、固定/取消固定、停止回答（准备中禁用；等待审批也视为运行中）、关闭 Agent、复制会话路径（无本地路径禁用）、归档/恢复、删除；`Sidebar.tsx` 新增 `SessionMenuItem` 统一图标/危险态/禁用态；`workbench.ts` 新增 `hasLiveAgent`/`closeAgent`，`busy` 纳入待审批权限；`nsh.json` 开启 `capabilities.clipboard`；`ShellPreview.tsx` 的 `chatAbort` 事件序列补齐 `permission_resolved` + `settled(aborted)`；重命名后侧栏行 key 带标题，避免行组件保留旧标题与旧无障碍标签。
  - **验证**：`nsh check` 通过；Features 右键菜单端到端用例覆盖无路径禁用态、复制路径与剪贴板、固定/取消固定、重命名、归档/恢复（归档行固定禁用）、审批中停止回答、关闭 Agent 后运行控制禁用、删除确认；`node scripts/test.mjs` 全量通过（UI/E2E 15/15）。
- **M2.0 内置终端与工作区自动刷新**：
  - **终端后端**：新增 `ext/pideck-core/src/terminal.rs`，按项目启动系统 shell 子进程（Windows 优先 `pwsh -NoLogo -NoProfile -NonInteractive -Command -`，回退 `powershell.exe` / `cmd`；Unix `bash`/`zsh`/`sh`），合流 stdout/stderr 到按 `seq` 分块、上限 180k 字符并支持 dropped 标记的输出缓冲；清理 ANSI CSI/OSC 与 `\r`，处理 UTF-8 跨块；保持 shell 会话状态（变量/cd）；支持多标签、停止、重启（复用标签 id）、关闭、清空；Windows 加 `CREATE_NO_WINDOW` 无控制台闪窗；`shells()` 返回可用 shell 与默认项；3 个 Rust 单测覆盖创建/输入/轮询/退出/关闭、停止重启同 id、缓冲裁剪与大读量。
  - **自动刷新后端**：新增 `ext/pideck-core/src/watch.rs` 返回 `filesKey/gitKey/sessionsKey` 指纹（项目文件深度 ≤8、最多 6000 项并跳过构建/依赖目录与符号链接；`.git` 关键元数据与 refs；`session-catalog.json` 与项目 pi 会话目录 `*.jsonl` 的 mtime/size），`projects.watch` 路由与 1 个单测覆盖文件/Git/会话变化。
  - **前端**：`api.ts`/`workbench.ts` 新增全部 `terminal.*` 与 `projects.watch` 接线；`Drawer.tsx` 新增第 4 个「终端」标签（多标签条、shell 类型选择、命令输入与 Enter 提交、输出自动滚底、清空/停止/重启/关闭及退出码提示），文件面板头部新增「自动刷新」开关；`workbench.ts` 每 3 秒轮询指纹，静默刷新文件树/预览、Git 状态与 diff、会话列表并保留展开目录，终端每 140ms 轮询输出并按项目缓存标签；`ShellPreview.tsx` 补齐终端会话与指纹夹具；`CommandPalette.tsx` 与 `testing/e2e.ts` 增加终端入口；`Features.test.tsx` 新增终端多标签 + 停止/重启/关闭 + 写文件触发文件树与 Git 自动刷新端到端用例。
  - **验证**：`cargo test` 35 passed / 5 ignored（terminal 3 + watch 1）；`nsh check` 通过；`nsh test Features.test.tsx` 6/6（含新增终端与自动刷新用例）；`node scripts/test.mjs` 全量通过（UI/E2E 16/16）。
- **M1.19 会话复制/导出与会话工作区视觉升级**：
  - **后端**：`store.rs` 新增 `sessions.copy`（仅本地 pi 会话：同目录生成新 UUID 命名的 JSONL、改写首行 `id`、原文件只读、标题覆盖为「原标题 副本」）与 `sessions.exportHtml`（读取最近 1000 条历史，ACP 归档亦可导出，写入状态目录 `exports/<slug>-<ts>.html`，不写旧数据目录）；新增 `ext/pideck-core/src/export.rs` 负责 HTML 渲染（全部转义、user/assistant/notice、思考与工具折叠块、`hasMore` 截断提示、暗色适配与打印样式）并提供 2 个单测。
  - **前端视觉**：参考 NSH 官方 showcase 的简洁原生壳层、紧凑信息密度与浮起输入区：`ChatView.tsx` 会话头部改为 66px 带图标瓦片的双行标题区，元信息拆成项目名 / 来源 chip / 固定图标 / 只读 Pill / 相对时间，Git、状态与操作收纳进统一胶囊与按钮组，新增复制会话、导出 HTML 快捷按钮；`Timeline.tsx` 助手消息增加连续消息只显示首个头像标识的 27px 列、用户气泡圆角与通知胶囊微调；`NewSessionHero` 增加「新会话 · 项目」eyebrow、就绪状态点、26px 标题与带图标瓦片的开场建议卡；`Composer.tsx` 输入卡圆角收紧到 14、底部工具栏加分隔线与发送按钮阴影。
  - **侧栏菜单/夹具/测试**：`Sidebar.tsx` 右键菜单增加「复制会话」「导出 HTML」（按会话类型与路径可用性禁用）；`ShellPreview.tsx` 夹具实现复制副本（复制历史）与 HTML 导出路径；`Features.test.tsx` 覆盖禁用态、导出 toast/剪贴板路径、复制副本生成与内容保留、头部快捷按钮；无头与真实窗口截图确认新会话页、会话页与右侧抽屉排版。
  - **验证**：`cargo test` 38 passed / 5 ignored；`nsh check` 通过；`node scripts/test.mjs` 全量通过（UI/E2E 16/16）。
- **M1.20 消息级操作、会话分叉与 Markdown 导出**：
  - **后端**：`store.rs` 新增 `sessions.fork`（仅本地 pi 会话：按目标 `messageId` 沿 `parentId` 回溯祖先链，写入新会话文件（会话头改写新 id + 链上记录），标题为「原标题 · 分叉」，原文件只读，使用新的 `allocate_pi_clone_path` 统一分配文件名）与 `sessions.exportMarkdown`；抽出 `collect_export_payload`/`export_meta`/`write_export_file` 共用 HTML 与 Markdown 导出，返回 `format` 字段；`export.rs` 新增 `render_markdown`（User/Assistant 分节、代码围栏按实际反引号长度自适应、思考过程与工具参数/输出收进 `<details>`、错误引用与截断提示）与 1 个单测。
  - **前端**：`Timeline.tsx` 为用户消息与助手回复增加时间 + 图标操作条（`复制消息 N` / `复制回复 N` / `从此处分叉 N`，仅本地 pi 会话显示分叉，生成为回答时禁用），助手复制仅拼接 text 块；`workbench.ts` 新增 `forkSessionAt`（刷新列表、记住分叉会话并自动打开）、`exportSessionMarkdown`、`copyText`；`Sidebar.tsx` 右键菜单新增「导出 Markdown」；`api.ts`/`ShellPreview.tsx` 同步接口与夹具。
  - **测试/验证**：`cargo test` 39 passed / 5 ignored；`nsh check` 通过；`Features.test.tsx` 扩展断言覆盖 Markdown 导出路径、消息复制正文、分叉后只保留截至当前消息的历史且不包含后续消息，6/6 通过；真实窗口截到项目总览但本机自动化点击未命中窗口，视觉核对以无头布局断言为准。
- **M1.21 会话内查找与定位**：
  - **前端**：`ChatView.tsx` 新增 `SessionFindBar`（搜索输入框、命中计数、上一个/下一个、清空、关闭；历史未全部加载时提示仅搜索已加载消息）与会话头部「在会话中查找」按钮；搜索状态用 `linkedSignal` 随会话/视图重置，匹配仅统计用户文本与助手 text 块（不含思考与工具输出）；`AppShell.tsx` 注册 `mod+f` 开关查找条，`CommandPalette.tsx` 在会话视图新增「在当前会话中查找」；`Timeline.tsx` 导出 `searchableMessageText`，为每条消息记录 `onLayout` 偏移，当前命中变化时滚动到该消息并将用户气泡/助手正文以 warning 色高亮，搜索期间自动跟随暂停且不显示「回到最新」；`workbench.ts` 新增 `chatSearchOpen` 并在切换/新建会话时关闭。
  - **测试/验证**：`nsh check` 通过；`Features.test.tsx` 覆盖 Ctrl+F 打开、输入「继续」得到 `1 / 2`、下一个/上一个切换、清空后「无匹配」、关闭按钮、头部搜索按钮与 Ctrl+F 再次关闭；全量 `node scripts/test.mjs` 通过（Rust 39 passed / 5 ignored，UI/E2E 16/16）。
- **M1.22 组件、图标与动效升级（界面美化）**：
  - **主题与基础件**：`ui/theme.ts` 与 `nsh.json` 同步新增靛蓝品牌令牌（`brand/brandHover/onBrand/brandSoft/brandBorder`，浅色 `#4f46e5` / 深色 `#818cf8`）、统一过渡 `EASE_OUT` 与卡片弹簧 `SPRING_SOFT`；`widgets.tsx` 新增 `IconTile`（neutral / brand / solid 三态，直接读取 `props.tone` 保持响应式），`IconButton` 与 `tip` 增加过渡与 Tooltip 入场/退场缩放淡入。
  - **官方组件与图标**：侧栏范围切换改用 `ToggleGroup` + `Toggle`（品牌实心选中态）；设置分类改用 `Tabs` + `Tab` 原生弹簧指示条，开关改用 `Switch`（滑块 `spring` 位移），更新进度改用 `Progress`；轻提示改用 `Toast` 语义 + `createMotion({ enter: "fadeInUp" })` 入场并增加状态图标瓦片；命令面板与项目/模型/思考选择器补全 Lucide 图标、选中行品牌浅底（`focus:bg-brand-soft`）与勾选态；标题栏、侧栏、会话头部、时间线操作条、抽屉标签与 Composer 统一过渡与品牌焦点色，品牌发送按钮带按压缩放。
  - **会话体验**：`ChatView.tsx` 头部图标瓦片随视图切换品牌/实心/中性态，来源 chip 使用品牌浅底；`NewSessionHero` 整块 `fadeInUp` 入场，开场建议卡品牌图标瓦片 + 悬停上浮；项目总览主卡品牌化；`Timeline.tsx` 助手头像品牌瓦片、工具与思考折叠箭头 90° 旋转过渡、消息操作按钮品牌悬停；`Composer.tsx` 聚焦时品牌描边 + 3px 柔光环。
  - **验证**：`nsh check` 通过；全量 `node scripts/test.mjs` 通过（Rust 39 passed / 5 ignored，UI/E2E 16/16）；真实窗口截图核对浅色/深色下的项目总览、活动范围、新会话 Hero、会话页、设置弹窗与命令面板，无错位与残影。
- **M1.23 右侧抽屉（文件 / Git / 上下文）视觉与可用性升级**：
  - **文件树与预览**：`Drawer.tsx` 新增 `joinProjectPath`（按项目根路径自动选择 `\` 或 `/`）与按扩展名着色的 `fileIconColor`；目录行改为 28 高、6 圆角，展开时浅底 + 品牌文件夹图标，Chevron 统一为 `ChevronRight` 并按展开态做 90° 旋转过渡；文件行始终保留 1px 边框，选中时品牌描边 + 品牌浅底 + 品牌图标；文件树头部 36 高并加底部分隔线，「自动刷新」开启态改为品牌浅底/描边；空目录改为居中图标瓦片 + 提示；预览头部 42 高，加入品牌文件图标瓦片与「复制文件路径」按钮（写入完整路径并 toast「已复制文件路径」）。
  - **Git 面板**：`syncColor` 按远程状态（未关联/已同步/领先落后/上游已删除）映射品牌、成功、危险与弱化色，远程同步卡片改为带 24px 图标瓦片的圆角卡片并加轻阴影；分支选择器改为品牌浅底 pill，Chevron 按展开态旋转 180°；分支下拉容器加圆角 9 与投影，行高 28、当前分支品牌浅底 + 品牌边框「当前」徽标；新建分支输入框与提交信息输入框接入 `onFocus/onBlur` 品牌描边 + 2px 柔光环 + 品牌 caret；提交卡片加入状态图标瓦片（干净时成功绿勾）；工作区干净空态改为居中成功图标瓦片；变更文件行 30 高、mono 路径、按状态类型着色的 M/A/D/R 徽标、已暂存行品牌浅底描边；`GitMiniButton` 改为函数读取 `props.tone` 修复响应式，强调态使用品牌实心；diff 头部 42 高并加入文件图标瓦片、mono 路径与「复制文件路径」按钮。
  - **上下文面板**：三个小节标题统一为品牌/思考色竖条 + 分组标题，卡片统一圆角 10 与轻阴影。
  - **测试**：`App.test.tsx` 覆盖文件预览「复制文件路径」toast 与剪贴板内容；`E2E.test.tsx` Git diff 用例覆盖「复制文件路径」并校验剪贴板写入；全量 `node scripts/test.mjs` 通过（check 通过、Rust 39 passed / 5 ignored、UI/E2E 16/16）。
  - **真实窗口点击与截图核验**：通过桌面自动化在真实窗口点击文件抽屉、展开 `docs` 目录、打开 `acp-permission-levels-plan.md`、点击「复制文件路径」、切换 `pbdeck` 查看文件类型图标、切换 Git 标签并展开分支下拉/聚焦新建分支输入框，真实截图确认目录行/文件类型着色/预览头部/复制 toast/Git 同步卡片/分支当前徽标/输入框焦点环均正常。过程中发现并修复两个真实环境问题：① `files.rs` 的 `relative_string` 在 Windows 下因 `root.canonicalize()` 带 `\\?\` 前缀、而条目路径未 canonicalize 导致 `strip_prefix` 失败并返回绝对路径，前端展开子目录被 `resolve_inside` 拒绝（报「路径必须是项目内的相对路径」）；改为路径也先 canonicalize 并补充相对路径回归断言。② `Drawer.tsx` 的 `joinProjectPath` 未统一相对路径分隔符，Windows 下复制出 `C:\\...\\docs-site/changelog.md` 混用分隔符；改为按根路径分隔符归一化，并将 `App.test.tsx`/`E2E.test.tsx` 断言收紧为完整 Windows 路径。
- **M1.24 Composer 斜杠命令与 @ 文件引用**：
  - **后端**：`chat.rs` 在 pi 握手时请求 `get_commands` 并向 `open/poll/state` 暴露扩展/提示词/技能命令；新增 `compact(customInstructions)` 发送 `compact` RPC；`files.rs` 新增 `search_files`（跳过隐藏目录、源码目录优先、20k 扫描预算、按项目缓存 30s）；`store.rs` 新增 `chat.compact` 与 `files.search` 路由。
  - **前端**：`Composer.tsx` 增加 `/` 斜杠菜单与 `@` 文件引用菜单，内置 `/new`、`/compact` 强制置顶，支持草稿筛选、`↑↓ / Enter / Tab / Esc` 键盘接管与 80ms 防抖文件搜索；`E2E.test.tsx` 覆盖内置/扩展建议、键盘选中、压缩上下文与文件路径插入。
- **M1.25 借鉴 Alma：克制、细线、低噪声的对话工作区**：
  - **参考来源**：yetone/alma 开源仓库（Magpie 衍生设计令牌：浅灰底白卡、hairline 替代阴影、石墨文本与低饱和操作色）。
  - **Composer**：`Composer.tsx` 去掉输入区与底部工具栏之间的分隔线，改为统一圆角表面与轻微聚焦柔环；底部模型/思考强度改为中性 hover，发送按钮去掉彩色投影；斜杠与 `@` 建议改为 `position: absolute; bottom: 100%` 的浮层卡片（表头提示、无图标瓦片、普通行 + 品牌浅底选中），打开菜单不再挤压输入框或引起布局跳动。
  - **对话流**：`Timeline.tsx` 移除每条助手回复的头像列，助手正文以干净文档流展示；用户气泡改为无边框、无阴影的柔和底色（新增主题令牌 `bubbleBg`，浅色 `#f1f1f4` / 深色 `#2a2a2f`），圆角 18 并保留右下 6；消息间距放宽到 22。
  - **新会话 Hero 与头部**：`ChatView.tsx` 去掉开场大图标瓦片与建议卡的三块投影/悬停上浮，改为单张 hairline 容器内的安静建议列表；会话头部操作组去掉边框胶囊与底色，hover 改为中性浅灰。
  - **验证**：`nsh check` 通过；`node scripts/test.mjs --only ui` 20/20 通过；真实窗口验证 `/` 与 `@App.tsx` 浮层均浮在输入卡上方不推移布局，新建真实 pi 会话发送「只回复 ok」核对浅色/深色下的用户气泡与助手正文。
- **M1.26 多会话后台运行时服务（借鉴 Alma 后台分层）**：
  - **后端**：`chat.rs` 引入 `RuntimeRegistry`（`active_id` + 最多 8 个 `Arc<Engine>`），按「项目 + 工作目录 + 会话文件」复用 pi 引擎（草稿会话采用唯一 key，首次发送后回填的 `sessionFile` 也可命中），切换会话只移动 active 指针，旧引擎继续消费 stdout 事件；新增 LRU 淘汰（流式中的 runtime 永不淘汰，极端情况允许临时超出 1 个）、定向 `abort`/`close`、`runtimes` 快照（含 pid、状态、streaming、模型、cursor、bufferSize 等）、`staleHistory` 过期检测；并发打开同一会话时停止后到引擎并复用先到者。`store.rs` 新增 `chat.runtimes` 路由，`chat.open` 打开 ACP 时不再关闭 pi 后台运行时，`chat.abort` 与 `chat.close` 支持按 `runtimeId`/`engineId`/`sessionFile`/`sessionId` 定向操作，无参关闭仅关闭当前 active runtime。
  - **前端**：`api.ts` 新增 `ChatRuntime`/`ChatRuntimesResponse`/`ChatCloseTarget`、`chatRuntimes` 与定向 `chatAbort`/`chatClose`；`workbench.ts` 切换会话只解挂前端不再关闭 pi，新增 runtime 轮询（700ms 递归 `setTimeout` 且 `unref`）、`runtimeForSession`/`refreshRuntimes`、重连仍在流式的会话时先显示提示并忽略半截增量、结算后重载完整历史（`reloadSelectedHistory`），支持定向 `stopSession`/`closeAgent`，归档/删除前检查并关闭对应后台 runtime（生成中阻止）；`Sidebar.tsx` 活动区重做为多张运行中卡片（前景/后台标识、项目、模型、状态 Pill，可跨项目点击重挂载，状态变化时强制重建卡片避免旧快照残留），会话行圆点与右键菜单接入后台 runtime；`ShellPreview.tsx` 夹具新增后台 runtime 9100、runtime 列表、复用挂载、结算与定向停止/关闭模拟。
  - **测试与验证**：Rust `chat::tests::session_runtime_service_lifecycle`（内嵌 Node mock pi，覆盖切后台继续产出、重连复用与 cursor、staleHistory、LRU 淘汰、定向 abort/close 与 close_all）通过；`E2E.test.tsx` 新增「后台会话在活动面板可见，重新挂载后结算并刷新完整历史」「右键菜单可定向停止与关闭后台会话，不影响当前会话」；`nsh check` 通过；全部 UI 测试 22/22 通过（约 15.5s）；全量 `node scripts/test.mjs` 通过。
