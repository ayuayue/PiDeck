# PiDeck · NSH 重构版（第一版）

用 [Native Shell](https://nsh.dev)（NSH 0.12.0，Rust 宿主 + QuickJS TSX）重写 PiDeck 的桌面应用。
总体方案、能力对照与分期 parity 表见仓库 `docs/nsh-rewrite-plan.md`。

当前是核心功能完整可用的第一版（M0 + M1/M1.5/M1.6/M1.7，含 M2 的只读文件/Git 面板、核心对话工作台、工作区导航、原生 ACP 运行时、全量外部会话导入、ACP 历史重放与会话重命名/归档/删除、项目重命名/固定/移除、Git 新建分支与全部丢弃、Git 远程同步（显示上游/领先/落后，推送与拉取）、单页桌面设置、模拟应用更新、内置终端与工作区自动刷新、会话右键菜单与会话复制/HTML 与 Markdown 导出、消息级复制与按消息分叉、会话内查找（Ctrl+F 匹配已加载消息、上下跳转并高亮定位）、组件与动效升级（品牌靛蓝强调色、官方 ToggleGroup/Tabs/Switch/Progress/Toast、Lucide 图标补全与 Hero/Toast 入场动效）、右侧抽屉视觉升级（文件/Git/上下文图标瓦片、品牌焦点与分支/同步卡片，文件预览与 Git diff 支持复制文件路径））：**可以直接打开真实 PiDeck 项目和会话干活**——活动 / 聊天 / 项目三区统一切换、跨项目按标题与**会话内容**搜索、按日期分组浏览会话、加载更早历史、通过真实 `pi --mode rpc` 或原生 ACP 代理新建/续聊会话、交互式审批 ACP 工具调用、切换模型与思考档位、看文件树/文件内容/Git 状态与 diff 并直接暂存/取消暂存/提交、新建本地分支并切换、丢弃单个文件或全部改动、查看远程同步状态并推送/拉取；支持本地目录、项目分组与固定聊天；可在设置中管理 18 个 ACP 预设与自定义工具、从 13 类外部工具只读扫描并导入历史会话、维护内容索引与本地存储目录、在本地模拟发布通道里检测/下载/取消/安装更新；会话列表支持右键重命名、复制会话、导出 HTML/Markdown、固定、停止回答、关闭 Agent、复制路径、归档/恢复与删除，会话头部也提供复制/导出快捷按钮；每条消息下方支持复制正文，助手回复还支持「从此处分叉」出只保留截至该消息历史的新会话；会话内可用 Ctrl+F 或头部搜索按钮按关键词查找消息、循环跳转并高亮当前命中。

## 设计系统：Ink Workbench

- 品牌标识：沿用 Electron 版精修后的 PD 字标（浅色 D `#15222E` / 橙芯渐变 `#F56534→#E04A1D`，深色 D `#FFFFFF→#F6F3EC` / 橙芯 `#FF8657→#F35C2B`，见 `assets/pideck-mark-*.svg`）；标题栏用 18px 透明底字标加 Geist 字标，不再挂 DepartureMono。
- 墨阶中性色 + 品牌靛蓝强调色（`ui/theme.ts` 与 `nsh.json` 同步定义 `brand / brand-hover / brand-soft / brand-border / on-brand`，浅色 `#4f46e5`、深色 `#818cf8`，默认跟随系统）。
- 透明墨线边框、白卡浮于画布、紧凑字号、静默界面：没有渐变、玻璃拟态和彩色图标墙，品牌色只用于当前范围、选中会话、主操作与焦点描边。
- 组件基于 NSH 官方 `nsh/base`（View/Text/Scroll/Input/ResizablePanelGroup/TitleBar、`ToggleGroup` + `Toggle` 范围切换、`Tabs` + `Tab` 原生弹簧指示条、`Switch`、`Progress`、`Toast`、`Tooltip`）与 `nsh/desktop`，社区 `nsh-icon-lucide` 图标；`ui/widgets.tsx` 提供项目内的 Pill、Dot、Spinner、IconButton、IconTile、Tooltip 封装。统一交互过渡（`EASE_OUT` / `SPRING_SOFT`）覆盖按钮、卡片、列表与折叠箭头；新会话 Hero 与轻提示使用 `createMotion` 的 `fadeInUp` 入场，命令面板选中行与设置分类指示条使用官方组件原生动效。
- 三栏工作台：左侧为「活动 / 聊天 / 项目」三区统一切换 + 全局会话搜索（标题 + 内容）+ 对应内容区；中间为聚焦的项目总览或会话时间线与 Composer；右侧可开合抽屉（文件 / Git / 终端 / 上下文）。标题栏带命令面板（Ctrl K）、新建会话（Ctrl N）、抽屉开关（Ctrl B）与主题切换；`Ctrl 1/2/3` 切换活动 / 聊天 / 项目，会话内 `Ctrl F` 开关查找条；快捷键用 NSH 官方 `keymap.bind` 注册，焦点在输入框里也生效。
- 侧栏三区：**活动**显示当前运行中会话与最近历史；**聊天**承载 PiDeck 的 Chat 项目（最近会话 + 全局固定会话 + 新建聊天）；**项目**显示项目分组与未分组目录，可添加本地目录、移除登记（不删磁盘）、折叠/编辑分组；底部显示设备名与项目数，为后续多桌面设备链接预留统一设备标识。

## 目录

```text
App.tsx                 入口：Window + 颜色方案
nsh.json                应用配置：外观、主题 token、nshm 依赖
assets/                 原版品牌资产：P 字标 SVG（浅/深）、应用图标（512px PNG + SVG 源）、DepartureMono 字标字体
scripts/package.mjs     各平台安装包构建器（nsh package → setup.exe / dmg / AppImage / deb + 校验和）
scripts/test.mjs        统一测试入口（check → Rust → 无头 UI/E2E，JUnit 输出；详见 docs/nsh-testing.md）
testing/e2e.ts          E2E 操作测试驱动层（openPideck / createDriver / e2eTest）
App.test.tsx / Palette.test.tsx / Features.test.tsx / E2E.test.tsx  无头 UI 与端到端操作测试
ui/                     界面层（TSX）
  theme.ts              Ink Workbench 调色板、字体、时间/路径格式化
  icon.tsx              nsh-icon-lucide 封装，把调色板色值映射成 text-* class
  api.ts                pideck-core 路由封装与类型
  workbench.ts          全部 signals 与异步编排（项目/会话/时间线/pi RPC/ACP/设置/导入/文件/Git）
  AppShell.tsx          标题栏、三栏布局、命令面板挂载
  NotificationCards.tsx 应用内提示与 Windows 桌面通知共用的卡片
  SettingsModal.tsx     单页桌面式设置（通用 / 模型与供应商 / ACP 工具 / 远程连接 / 会话导入 / 数据与索引 / 软件更新 / 关于 / 支持作者）
  ModelCapabilityEditor.tsx  模型能力、档位映射、阶梯计费及高级参数
  Sidebar.tsx           活动 / 聊天 / 项目三区导航、内容搜索、项目分组、固定会话与会话右键菜单
  WorkspaceDialogs.tsx  添加本地目录（含系统文件夹选择器）与创建/编辑项目分组弹窗
  ChatView.tsx          聚焦项目总览、新会话 Hero、会话头部与只读归档提示
  Timeline.tsx          用户气泡、Markdown 流式文本、思考块、工具行；分页加载更早、智能跟随与回到最新
  Composer.tsx          多行输入（Enter 发送 / Shift+Enter 换行）、模型/思考选择、停止/发送
  Drawer.tsx            文件树与预览、Git 状态/diff、上下文信息
  FilePreview.tsx       图片、Markdown/HTML、源码与二进制预览
  LinkActions.tsx       回复和预览中的链接操作与右键菜单
  CommandPalette.tsx    命令面板、项目切换器、模型/思考选择
  widgets.tsx           Pill、Dot、Spinner、IconButton、tip() tooltip helper
  ShellPreview.tsx      仅测试用的固定数据外壳
ext/pideck-core/        Rust nshm
  src/lib.rs            模块注册与 Core.request 路由入口
  src/paths.rs          数据目录发现、NSH 独立状态目录、pi 会话目录编码
  src/model.rs          projects.json / session-catalog.json 视图模型
  src/store.rs          项目/会话查询、pi 会话扫描、ACP 归档索引、会话复制/分叉/HTML 与 Markdown 导出、工作区与搜索路由分发
src/export.rs         会话导出纯渲染：HTML（转义、折叠块、暗色与打印）与 Markdown（代码围栏、思考/工具详情块）
  src/workspace.rs      NSH 独立工作区：本地项目登记、项目分组、固定会话、设备标识
  src/index.rs          后台会话内容索引（内存 + JSON 缓存）、增量扫描与内容搜索
  src/history.rs        pi JSONL 活动分支投影 + ACP 归档投影
  src/files.rs          文件树与只读文本/二进制预览（限制在项目根内）
  src/git.rs            git status / diff（CLI 子进程 + 解析）
  src/chat.rs           pi --mode rpc 长生命周期进程、帧解析、事件轮询
  src/settings.rs       NSH 独立设置存储、ACP 工具 CRUD/状态检测/18 个预设/偏好更新
  src/acp.rs            原生 ACP 客户端运行时（initialize/session/new/load/prompt/cancel、交互式权限审批与策略自动代答、归档与 registry）
  src/imports.rs        13 类外部工具会话只读扫描与导入（统一转 pi JSONL 并登记）
  src/updater.rs        本地模拟应用更新状态机（通道、版本推进、下载进度、安装、偏好与持久化）
```

## 能力

- **MCP 与扩展**：在设置中管理本机 Pi 用户级的 MCP 服务、扩展来源、技能和提示词。默认目录为 `~/.pi/agent`，可用 `PI_CODING_AGENT_DIR` 指定。重启 Agent 后生效；项目配置可能覆盖用户配置。
- **Pi 扩展 → 发现 Pi 包**：打开后向 npm 查询带 `pi-package` 标签的包，按月下载量展示；搜索词会发送至 npm。也可输入 `npm:@scope/name` 或公开 GitHub 仓库地址直接安装。确认后调用本机 Pi CLI，安装和加载可能执行第三方代码。仅将 Pi 用户目录下检测到的副本标为已安装，可启停、更新未指定版本的包或卸载；有自定义筛选的包请用 `pi config` 管理。仅配置来源可用「添加扩展」，不启动 WSL。
- **内置服务**：「MCP 服务 → 内置服务」收录原版目录的 25 个第三方服务，可按开发、协作、出行、搜索、商业数据和设计筛选。免密钥服务可直接添加；GitHub、飞书等提供凭证表单；OAuth 服务保存后需在终端运行 `pi mcp login <服务名>`。不包含原版的 PiDeck 本机 MCP 宿主。
- **权限与凭证**：添加才写入 `mcp.json`，不覆盖同名服务。输入框遮蔽凭证，文件以明文保存，编辑 JSON 时可见。远程服务会接收查询内容；本地 npx / uvx 会下载并执行第三方软件，需要 Node.js / uv。可在已配置列表中禁用或移除。

- **输入模式**：在思考强度右侧切换常规、计划和目标。pi 的计划模式只读分析，批准后执行，暂不执行则保持只读。ACP 不提供此入口。切换不发送草稿。
- **会话用量**：输入框右下圆环固定表示上下文，70% / 90% 分级提醒；点击展开，齿轮可设置跨会话常驻指标，窄栏仅保留圆环。累计输入、输出和缓存读写与最近一次成功模型调用分列。命中率为本次缓存读取 ÷（未缓存输入 + 缓存读取 + 缓存写入）。首字延迟从 pi 本轮开始到首个非空输出片段（含思考、工具参数）；生成速度为模型报告的输出 Token ÷ 首末流式片段间隔，不计工具执行或末尾等待。两项按本地收到的流测量，调用结束后更新；单包不估算速度，缺失数据和未记录流式时序的历史显示「—」。
- **目标模式**：新会话以目标内容作为默认标题。当前会话收到最终回复后自动推进，压缩或重试时等待就绪；需要人工处理、达到轮次上限或执行失败时，目标横幅和历史会显示原因。切到后台不会主动发起下一轮。

- **跨后端记忆**：「设置 → 记忆」默认关闭。开启后，桌面和手机聊天共用 NSH 状态目录下的 `memory.sqlite3`，按当前项目和全局范围检索中英文关键词，每次最多向当前 Pi 或 ACP 后端发送 5 条。可搜索、新增、编辑、确认删除；选中「优先带入」的条目不要求关键词匹配。
  - 开启自动记忆后，成功回复才从用户的明确短句提取项目记忆，例如「记住：部署用 pnpm」「暂时记住：本周冻结部署」（7 天）和「我偏好简短回答」（优先带入）。全局共享需手动设置。命令和定时任务不参与，不额外调用模型。
  - 记忆库为本地明文，请勿保存敏感信息。关闭后保留记录；删除、过期或关闭不会撤回已发给后端的内容，第三方 ACP 工具可能将其保留在自身的会话历史中。
- **新建会话**：点击侧栏搜索框下方的「新建会话」，在当前项目中开始空白会话，与 `Ctrl N` 一致。
- **定时任务**：侧栏「新建会话」下方点击「定时任务 → 新建任务」，指定本地项目、pi 模型与指令，选择工作日、每天、自选星期、固定间隔（1–43200 分钟）或仅一次。可暂停、启用、立即运行、编辑和删除。手动运行不改变原计划。
  - 按本机时间执行，需保持桌面端运行；重启时每个过期计划仅补跑一次。任务串行执行，每次新建独立 pi 会话，执行前核对项目路径和模型。需要交互或超时（30 分钟）会记录失败。工具调用可能修改文件并产生模型费用。
  - 指令与最近 10 次执行摘要保存在 NSH 状态目录的 `scheduled-tasks.json`，请勿在指令中填写密钥。删除任务不删除 pi 会话。

- **真实数据只读接入**：读取 `%APPDATA%\PiDeck` 的 `projects.json`、`session-catalog.json` 与 `%USERPROFILE%\.pi\agent\sessions` 下的 pi JSONL；不复制、不改写旧数据目录。支持发现 pi 直接写入磁盘、Electron catalog 尚未收录的新会话。新版工作区和设置写入独立目录 `%LOCALAPPDATA%\PiDeck`（可用 `PIDECK_NSH_STATE_DIR` 覆盖）：`nsh-workspace.json`（本地项目、分组、固定会话、设备）、`session-index.nsh.json`（内容索引缓存）与 `nsh-update-sim.json`（模拟更新状态与偏好）。
- **后台会话内容索引**：启动后在 Rust 后台线程增量扫描 pi JSONL 与 ACP 归档，只提取 user / assistant 文本（跳过 toolResult / thinking，单文档上限 32 万字符），按 `mtime:size` 指纹复用 JSON 缓存；搜索支持多 token（标题权重 8 + 内容命中计分），返回标题/内容命中类型与上下文片段。首次完整建索引在当前机 1525 个真实会话文档上约 26 秒（debug 构建），之后秒开；索引构建期间侧栏显示进度并自动重搜。
- **历史会话**：
  - pi 直连会话：沿 `parentId` 链还原活动分支，渲染 user / assistant（thinking + text + toolCall）/ toolResult / 压缩提示；工具行可展开看参数与结果。
  - 历史分页按用户发言划分轮次，pi 和 ACP 每页最多 24 轮，通常不超过 200 条消息。单轮超长时每次最多读取 1,000 条，剩余部分可继续加载。
  - 桌面端自动识别的 ACP 会话：打开时只读旧归档；输入时用原工具、原生会话 ID 和原工作目录执行 `session/load`，无需手动导入，缺少本地归档也可尝试恢复。找不到已启用的原标准 ACP 工具或缺少会话身份时只读；恢复失败不会另建会话或切换到 pi。续聊产生的归档仅写入 NSH 状态目录。
- **核心对话工作台**：
  - 导航：侧栏顶部为「活动 / 聊天 / 项目」三 tab（Ctrl 1/2/3），下方固定全局搜索框（标题 + 会话内容，跨项目，带命中片段；结果可直接跳转并切换项目）；三区内容互不干扰，搜索时统一展示结果。
  - 首页：聚焦项目总览头部（Git 分支 chip 可打开 Git 面板）、新建会话与继续最近会话两张主动作卡、最近会话列表；Composer 在首页即可直接输入，模型/思考控件会自动进入新会话草稿。模型下拉按模型 ID、显示名、供应商依次识别品牌；中转站未识别的分组用分组图标，不再显示站名缩写。
  - 临时切换后端：首页或新会话输入框左下角默认跟随「设置 → 通用」。首条消息发出前，点击 `pi` / `ACP` 可选 pi 或已启用的标准 ACP 工具，保留输入内容。选择仅对当前项目的这份草稿生效，不修改默认设置。首发成功后会话沿用所选后端，下次新建恢复默认。
  - 快捷回复：仅在最新一条已完成、可续聊的回复下显示，按结尾语境给出最多两个选项，例如「提交 / 提交并推送」「看预览 / 换个风格」「举个例子 / 展开讲讲」。悬停预览完整提示词，点击即作为新消息发送，不带入输入框的草稿或图片，也不直接执行 Git 命令。`ui/quickReplies.ts` 负责清理文本并按顺序选取第一组命中项，内置场景和提示词在 `ui/quickReplyRules.ts`。
  - 后台发送：在已有 pi 会话中提交普通消息（含图片）后，即使 Agent 仍在启动，也可以立即切到其他会话。消息只发往原会话；启动完成前切回仍可取消发送。切换不会自动发送排队中的后续消息。
  - 输入草稿：已打开的会话各自保留未发送的文字和图片；首页和新会话共用当前项目的草稿。启动中切换标签不会取消已提交的首条消息。取得会话标识后，原标签就地更新，后续草稿、图片和队列随它迁移。发送失败时原文退回原会话；若已有新输入，失败的普通消息放到暂停队列的最前面。草稿和排队消息只在内存中保存，重启后不保留。
  - 模型恢复：打开 pi 历史会话时，按当前分支最后一次模型切换或助手回复预览模型及供应商，不需要等待 Agent 启动。未启动时手选的模型和思考强度按会话或项目草稿保留，发送前先同步到运行时。
  - 文本粘贴：光标停在粘贴内容末尾。单次达到 5000 个字符时，原文保存到 NSH 状态目录下的 `paste-files/`，输入框和队列只显示可编辑的 `@paste-….txt`。发送时将完整引用替换为原文（合计最多 25 MiB），不发送本机路径。保存失败时直接插入原文；引用文件不可读时停止发送并提示重新粘贴。
  - 文件引用：输入 `@` 搜索，按 `Tab` / `Enter` 确认，`Esc` 关闭；也可从文件抽屉拖到输入框，或粘贴、拖入当前项目中的非图片文件。插入的是可编辑的相对路径，例如 `@src/main.ts`、`@"文 档.md"`，不上传文件内容。项目外路径会跳过。
  - 图片附件：点击「添加图片」、粘贴截图或从系统拖入 PNG、JPEG、WebP，支持预览、移除、纯图或图文发送。每条最多 4 张，单张不超过 4 MiB，合计不超过 8 MiB。图片按内容发送，不要求位于项目内；只想引用图片路径时用 `@`。ACP、已知纯文本模型和斜杠命令不接受图片。发送失败时若已有新草稿，原图文回到暂停队列。重新加载历史时只显示图片数量，点「查看历史图片」后再读取原图，不把原图常驻时间线；导出时正文追加「[图片 ×N]」标记。
  - 输入历史：在输入框中按 `Alt+↑` / `Alt+↓` 浏览当前会话已加载的用户消息，按 `Esc` 或向下回到末尾恢复草稿。直接发送或排队历史消息会保留原稿；修改历史消息则将编辑结果作为新草稿。`Shift+Enter` 换行。
  - 上下文压缩：在 pi 会话发送 `/compact`，可在命令后附加压缩重点。输入框上方显示压缩状态，可点「取消压缩」。成功后继续发送队列中的消息；取消或失败时恢复命令并暂停队列。
  - 消息排队：生成或压缩期间按 `Enter` 或点「排队」，默认「下轮发送」，每次正常结束后按顺序发送一条。提交前可逐条编辑文字或撤回，不影响附件和输入框草稿；斜杠命令不排队。队首仍在编辑时不会自动发送，保存或放弃修改后可点「继续发送」。
  - 生成中想优先发送某一条：pi 点「下次调用」，将这条消息交给 pi，在下次模型调用前插入，不强停正在执行的工具；ACP 点「打断并发送」，先停止当前回复，等工具结束本轮后再发这条。其余消息保留原顺序。手动停止、出错、漏事件或切换会话会暂停队列，回到原会话空闲时点「继续发送」恢复。
  - 会话进度：输入框上方显示待办和子代理（已完成数 / 总数），点击展开。pi 按当前分支恢复最后一份待办快照，实时更新，不受分页影响。兼容旧版 v3 快照的只读展示；没有快照时从已加载的工具记录推算。后台委派只有收到明确的完成通知或查询结果后才计入完成数。
  - Todo：让 AI 用 `todo` 增删、更新状态或批量替换待办。`/todo` 查看，`/todo clear` 清空，`/todo restore` 恢复上一次被清空或替换的列表（最多 64 项）。
  - Plan：单独发送 `/plan`，再描述任务。规划中仅允许模型调用内置只读工具、提问、查看待办和提交计划。批准后用计划步骤替换待办并恢复执行；暂不执行则保持只读，可继续提出修改或发送 `/plan off` 退出。限制针对模型工具调用，不是系统沙箱。
  - **通知**：提问、计划确认、ACP 授权以及任务完成或失败时，右上角会显示通知。点正文返回对应会话，点复制可取回完整正文，包括预览中省略的多行错误。鼠标停留时暂停计时，最多显示三条。窗口失焦或最小化时，Windows 优先在桌面右下角显示同款浮窗，不抢焦点。其他平台或浮窗不可用时使用系统通知，仅显示事件类型和会话名。系统不允许通知时尝试任务栏提醒。
  - Ask：模型调用 `ask_question` 时，在当前会话中选择或填写答案，可多题、多选、取消。取消会阻止队列和 Goal 自动续发。计划确认和提问都只发回原运行时，切回还在等待的会话可继续处理。
  - 以上工具由 Rust 核心随包携带的独立 pi 扩展提供，不注入 ACP，不迁移 Electron 的内置扩展、路径或启停设置，不改全局 pi 配置。pi 仍会自动发现用户扩展；若曾手动安装旧版，请检查 `PI_CODING_AGENT_DIR/extensions`（默认 `~/.pi/agent/extensions`）及 pi 设置中的扩展来源。加载时遇同名第三方工具或命令，NSH 的名称分别加 `nsh_` 或 `nsh-` 前缀（例如 `/nsh-plan`）。
  - **电脑操作（实验性，Windows 11 x64 原生 pi）**：在本机 pi 会话输入区点「电脑操作」→「启用电脑操作」，再发送任务。例如先打开空白记事本，发送「用电脑操作找到记事本，读取控件树，输入“你好”，不要保存」。开关默认关闭，只随当前运行时保留。WSL、ACP、定时任务和远程发起的对话不启用此功能。
    - 每次操作都要在桌面核对目标和参数，点「仅允许一次」；拒绝或 90 秒未批准会停止本轮电脑操作。点击「停止并关闭」或已开启的开关可撤销授权，不能撤回已经输入的内容。切换会话不等于停止。
    - 首次批准时从 [pi-roam-computer-use](https://github.com/badlogic/pi-roam-computer-use/releases/tag/driver-windows-v3) 下载固定的 Windows 驱动到 NSH 状态目录 `computer-use/driver-windows-v3/`，每次启动前校验 SHA-256。无需安装 Roam 或额外配置 MCP。驱动通过本地标准输入输出通信，不开远程桌面端口。
    - 可检查状态、列出窗口、读取控件树、按控件、输入、发送按键、点击、滚动、关闭菜单。截图需要支持图片的模型；可点「查看截图」预览最新一张。窗口标题、控件文字、输入参数和截图可能发给模型并写入 pi 会话；关闭功能不会删除历史。请关好敏感窗口，勿输入密码。优先使用控件而非坐标；不支持控制 PiDeck 自身或提升权限操作。这是工具级审批，不限制其他 pi 扩展或命令行工具。
  - 工具调用：回复结束时保留展开状态和调用记录，失败时也显示已上报的耗时。结果默认展示前 12 行，可展开或直接复制本次收到的全部输出（不含后端已截掉的部分）。
  - 生成中断：进程退出后解除发送和停止状态，保留已显示的回复。尚未收到消息回显或回复时，若输入框为空，会放回原稿供核对后手动重发，不自动重发。切回仍在生成的后台会话时，即使漏掉结束事件，也会在检测到空闲就绪后重新读取历史。
  - 阅读体验：打开历史会话时自动定位到最新消息，内容重新排版或可视区域变小时仍保持底部对齐。向上翻阅时暂停跟随，点「回到最新」恢复；会话内查找滚动到命中消息，关闭后可在该处继续阅读。悬停 Markdown 代码块可单独复制代码；手动展开或折叠思考过程后，后续增量不会重置选择。右侧刻度显示当前轮次和总轮数，长会话按视口高度采样。点击轮次数字打开完整目录，选择尚未加载的轮次可直接跳转。顶部和中间的加载按钮可以分批补齐正文，加载后同时显示新旧消息的交界处；只读归档会话禁用 Composer 并给出明确横幅。
  - 重新编辑：最后一条为回复错误或失败提示时，可在会话空闲、可编辑且输入框为空时将最近一条已加载的用户消息放回输入框，历史图片会一并按需读入，核对后手动发送，不自动执行。
- **NSH 独立工作区**：
  - 本地项目：在「项目」区点「添加目录」登记任意本地文件夹（支持系统文件夹选择器或粘贴路径），显示「本地」标记，会话数按目录内 pi JSONL 统计；项目行右侧「…」打开项目设置，可重命名项目、固定到顶部/取消固定、两步确认从工作区移除。本地项目直接更新 NSH 本地记录，旧版 PiDeck 项目只写名称与固定状态覆盖；移除只从工作区移除或隐藏登记，不删磁盘、不修改旧 `projects.json`。
  - 项目分组：原生分组可包含多个项目目录，可折叠、重命名、增删成员；一个项目归属一个分组；旧项目通过 `hiddenProjectIds` 隐藏复用，不触碰旧 `projects.json`。
  - 固定聊天：在「聊天」区把常用会话固定到顶部（全局固定列表）；下方复用 PiDeck 的 Chat 项目最近会话；「新建聊天」切到 Chat 项目拉起新会话。
  - 设备字段：`workspace.device` 记录本机标识，为后续多桌面设备链接与统一切换预留数据结构。
- **TokenDance（词元跳动）**：在「模型与供应商 → 接入 TokenDance」通过浏览器、一次性授权码或 API Key 连接。确认后写入本机 pi 配置，不切换默认模型；可以同步目录、查询余额或充值。核对密钥尾号和金额后创建订单，扫码或手动打开支付宝，只有服务端确认支付才提示到账。关闭支付页会停止查询，不撤销订单。
- **支持作者**：在「关于」下方。微信赞赏码内置，选择「支付宝 · 爱猹收」后才使用独立的本机随机标识请求支付码并查询到账。打赏自愿，不增加 TokenDance 余额，不解锁任何功能。
- **中转站推荐**：「模型与供应商 → 添加供应商」的「全部」和「聚合与中转」首位展示作者自营的 [猫猫API](https://api.caoayu.eu.org)。可访问官网，或点「开始配置」预填可编辑的 OpenAI 兼容地址和协议，不会自动保存或带入其他供应商的密钥。
- **模型与供应商**：手动新增或拉取模型时自动补全；已有配置点编辑 →「补全缺失能力」，保存前可修改。已填值优先，容量按相同模型 ID 补全，日期版差异可点「参考同系列容量」选择，不跨供应商复制价格。档位映射中隐藏写入 `null`，`xhigh` 和 `max` 需显式启用；模型默认档位保存在 `settings.json` 的 `modelThinkingLevels`。费率按美元/百万 tokens 计，输入（含缓存读写）严格超过阈值时，整次请求按命中的最高档计费。已运行的 Pi 进程需重载模型目录或新开进程才能应用能力变更。
- **真实 pi 对话**：Rust 持有 `pi --mode rpc --no-themes --offline --approve` 进程，支持新建会话、续聊已有 pi 会话、流式文本/思考/工具事件、通知卡片、停止、切换模型与 thinking 档位；进程退出/失败有错误态且不崩壳。
- **后台进程与内存**：默认最多保留最近使用的 4 个后台空闲 pi 进程，闲置满 30 分钟后自动回收。当前会话和正在生成的会话不计入上限。可在「设置 → 通用」调整，已保存的设置不变。
- **ACP 自动配置**：启动时从旧版数据目录的 `settings.json`（损坏时尝试 `.bak`）一次性导入 ACP 开关和工具到 `nsh-settings.json`，保留工具 ID、命令、参数、环境变量、启用状态和审批策略。新版已有项优先，不回写旧版。便携版或自定义目录可用 `PIDECK_DATA_DIR` 指定来源。全新安装默认启用 ACP，不自动切换默认后端。
- **本机工具发现**：启动、打开设置和窗口重新聚焦（聚焦间隔至少 15 秒）时，从进程 PATH 查找 CodeBuddy、Claude Agent、Codex ACP、OMP 等标准 ACP 命令，仅检查可执行文件，不启动工具或下载依赖。发现项默认询问权限，可直接从输入框选择；已保存的工具优先。未编辑的发现项随卸载消失，手动禁用或删除不会自动恢复，可从预设库重新添加。
- **原生 ACP 运行时**：Rust 内置标准 Agent Client Protocol v1 客户端（JSON-RPC over stdio），支持 `initialize` / `session/new` / `session/load` / `session/prompt` / `session/cancel`，流式展示 assistant 文本、思考增量与工具调用；权限请求按工具审批策略处理：**默认在聊天输入框上方弹出确认卡片**，由你选择允许本次 / 始终允许 / 拒绝（后端 `chat.permission` 回写 JSON-RPC 响应）；“跳过审批”自动允许（优先允许本次），“只读”自动拒绝。工具列表点击即保存，已有进程的新审批会读取最新策略，不替你处理已弹出的卡片；会话归档到 `%LOCALAPPDATA%\PiDeck\acp-sessions\` 并登记 registry，重启后可按 ACP 会话恢复续聊；旧版 PiDeck 的 ACP 归档不回写。外层 `codex-app-server` 协议暂仅登记不支持运行。
- **ACP 可靠性**：首次发送会自动等待工具启动，不必先手动启动 Agent。切到 pi、另一个 ACP 会话或项目首页不会关闭原进程，切回已连接会话时复用进程并接回最新正文、工具记录及待审批卡片；每个桌面最多保留 8 个 ACP 进程，可通过「关闭 Agent」或「释放空闲进程」释放，不会为腾位中断运行中的任务。并行工具审批按接收顺序逐条显示，重复通知与迟到响应不会覆盖或解锁其他请求。显式关闭运行中的 Agent 会保存已收到的正文、思考及工具记录，未完成的工具标记为中断；进程退出或回合响应超时后，下一次发送重新连接，避免旧回合输出混入新回复。
- **ACP 会话预设**：点击输入框工具名加载预设，按代理声明显示模型、思考强度、权限及其他参数。CodeBuddy 支持主代理、任务与多任务等选项，已锁定的项目显示原因；Codex ACP 只下发实际支持的模式；Antigravity 支持旧式模式切换，没有原生跳过档时由 PiDeck 逐次代答。新建、恢复和工具策略变更后的下一轮会同步原生权限模式，输入框内单独选择只影响当前会话。
- **外部 ACP 会话发现与导入**：设置 → 会话导入底部可对目标项目执行外部 ACP `session/list` 扫描：逐个启动已启用的标准 ACP 工具，握手校验 `protocolVersion=1`、`loadSession` 与 `sessionCapabilities.list`，分页（最多 100 页、每页最多 1000 条）枚举并仅保留 `cwd` 位于目标项目目录内的会话，按 `sessionId` 去重；列表展示工具名、标题、cwd、时间与导入状态，支持全选未导入/清空/批量导入。导入时以稳定 id（`acp-ext-<hash>`）登记进 ACP registry（`archive_path` 为空、保留会话原始 `cwd` 与标题），打开后通过 `session/load` 使用原目录恢复续聊，握手阶段重放的历史通知会累积并转换为本地时间线（用户消息、思考、工具调用与回答），自动写出 ACP 归档并回填 registry；重复导入按 `toolId + acpSessionId` 识别并补全缺失标题/cwd，不会重复登记；单工具失败以错误列表展示且不阻断其他工具。
- **会话操作**：选中会话后，聊天头部保留查找和「⋯」菜单。可续聊的会话可在「⋯ → 重启 Agent」中重启当前会话的 Agent，正在回复时需确认中断。菜单还可复制会话文件、导出 HTML、重命名（仅改 NSH 工作区显示标题）、归档（移出活动/聊天/搜索结果并自动取消固定）或删除；归档会话在侧栏底部「已归档」折叠区列出，可恢复或删除。删除写入 `nsh-workspace.json` 删除墓碑，不物理删除旧版 PiDeck 会话文件；重命名/归档/删除对旧版数据保持只读。复制会话仅支持本地 pi 会话文件：在同目录生成新 UUID 命名的 JSONL 并把首行 `id` 改写为新 id，标题写为「原标题 副本」；从消息分叉（`sessions.fork`，同样仅本地 pi 会话）只把目标消息及其 `parentId` 祖先链写进新文件，标题写为「原标题 · 分叉」，原文件不变；导出 HTML / Markdown 读取最近 1000 条记录写入 `%LOCALAPPDATA%\PiDeck\exports\` 并自动复制路径（Markdown 保留代码围栏，思考过程与工具输出折叠进 `<details>`）。消息时间线中每条用户消息可复制正文，每条助手回复可复制纯文本正文（不含思考与工具输出），并可从该回复分叉新会话；回答生成中分叉按钮禁用。侧栏会话行支持右键菜单：重命名、复制会话（仅本地 pi 会话可用）、导出 HTML / 导出 Markdown（有文件路径/归档的会话可用）、固定到聊天/取消固定、停止回答（准备中禁用；等待审批也视为运行中）、关闭 Agent（结束当前进程/解绑但保留会话记录）、复制会话路径（需 `capabilities.clipboard`）、归档/恢复与删除确认；不可用项按会话状态明确置灰，归档行不允许固定。
- **Git 写操作**：Git 面板支持单文件/全部暂存（`git add -A`）、取消暂存（`git reset HEAD`，无提交仓库回退 `git rm --cached`）、填写提交信息并提交、切换本地分支（分支下拉列表）、在分支面板内新建本地分支并立即切换（`git checkout -b`，校验重名与 `check-ref-format --branch`）、丢弃单个文件的工作区改动（已跟踪文件 `git restore --worktree`，未跟踪文件 `git clean -f -d`；两步确认“丢弃 → 确认丢弃”防止误触）、以及两步确认的“全部丢弃”（`git reset --hard HEAD` + `git clean -f -d -- .`，重置已暂存/未暂存改动并删除未跟踪文件与目录，保留 ignored 文件；无提交仓库会拒绝并提示逐文件丢弃）；列表区分已暂存文件名颜色，diff 视图头部可直接暂存/取消暂存/丢弃当前文件并复制当前文件完整路径，提交后自动刷新状态与文件树；分支下拉、同步卡片、提交信息输入框与干净空态均采用品牌色与图标瓦片视觉。
- **Git 远程同步**：Git 面板顶部同步条显示上游分支（如 `origin/nsh`）、`已同步` 或 `领先 N · 落后 M`；没有上游时提示首次推送会关联 `origin`；上游已被删除时提示可重新推送；「推送」对已有上游执行 `git push`、对无上游但有 `origin` 的分支自动 `git push -u origin <branch>`；「拉取」要求已设置上游并只执行快进 `git pull --ff-only`（拒绝会产生合并提交的复杂情况，错误信息直接展示）；禁用交互式凭据提示，推送/拉取后自动刷新状态、分支与文件树。
- **单页桌面设置**（标题栏齿轮 / `Ctrl+,` / 命令面板）：中心大弹窗，左侧分类包括**通用**（默认聊天后端 pi / ACP、启用 ACP、默认 ACP 工具）、**插件系统**（内置主题与动效插件、本地扩展、开放能力与开发指南）、**模型与供应商**、**远程连接**（见下文）、**ACP 工具**（已添加工具卡片：状态点与徽标、默认标记、设为默认、编辑、两步确认删除、启用开关、审批策略即时保存；18 个官方/社区预设库带搜索与一键添加；自定义 CLI 表单）、**会话导入**、**数据与索引**（内容索引状态与刷新/重建、自定义 pi 会话目录、Kimi Work 共享目录、本地存储位置）、**软件更新**（当前/真实版本、稳定/测试版通道、检测更新、模拟下载进度与取消、就绪后重启安装、更新内容、启动自动检查/自动下载、版本记录与重置模拟更新）、**关于**（版本、架构说明、运行环境）。
- **模拟应用更新（不真实发布/替换程序）**：Rust `updater.rs` 维护本地模拟发布通道状态机并落盘 `nsh-update-sim.json`；启动时按偏好自动检查/自动下载，稳定版与 beta 版按规则推进模拟版本（如 `0.1.0 → 0.2.0`、beta `0.2.0-beta.1 → beta.2`、切回稳定版 `0.2.0`），下载进度由已耗时推导且可取消，安装仅更新模拟的已安装版本/构建号，不改真实二进制，不做任何网络请求或 GitHub 发布；重置回到真实版本并保留通道/自动开关偏好，切换通道会清空旧通道待安装版本；真实版本变化时旧模拟记录自动失效。
- **外部会话导入**：按目标项目只读扫描并导入 13 类来源——Codex CLI、Claude Code、Qoder、Cursor Agent、OpenCode、ZCode、WorkBuddy、CodeBuddy、Kimi Code、Kimi Work、MiniMax Code、豆包工作、PiDeck 外置目录；扫描结果支持全选/清空、按 `新增 / 已是最新 / 有更新` 状态筛选、预览摘要与消息数，导入后统一转成 pi JSONL 写入 `%LOCALAPPDATA%\PiDeck\imported-sessions\` 并登记 `nsh-imports.json`，可在 PiDeck 中继续浏览、搜索与续聊；导入报告列出成功/跳过/失败明细。项目归属按 `cwd` 归一化匹配（兼容重复横线 slug），无项目归属的来源（如豆包工作）在 Chat 项目中列出。同一设置页底部还提供上述「外部 ACP 会话（session/list）」独立卡片，与 13 类来源共用目标项目选择。
- **文件位置**：右侧「文件」栏的「打开」下拉菜单可直接打开项目目录。预览文件时，Windows 在文件资源管理器中选中文件，macOS 在访达中选中文件，Linux 用文件管理器打开所在目录。此操作不更改默认编辑器。
- **文件预览**：点击图片可放大（单张上限 20 MiB）；Markdown、HTML 可切换预览和源码，HTML 只展示文档内容，不执行脚本。文档相对链接按所在目录解析。文本最多展示前 512 KiB，二进制展示前 1 KiB 的十六进制和可打印字符，不解压或执行文件。
- **回复链接**：点击本地图片可放大，文件按编辑器偏好打开并携带行列号。右键文件链接或文件树条目可预览项目文件、选择编辑器、定位文件、复制路径或链接。网页链接支持 Alt + 单击或右键用默认浏览器打开，也可右键复制。
- **分屏编辑器**：点击 Git 工作区变更或提交中的文件，在独立标签查看 diff，右侧列表保留。点击会话末尾的修改文件，有差异时显示该轮快照，没有差异时打开完整文件；快照工具栏可另开完整文件。窗口放不下四栏时暂时收起左侧导航，关闭编辑器或右侧抽屉后恢复。
- **工作台抽屉**：文件树（懒加载、只读预览、二进制/超大文件保护，展开图标旋转过渡、按文件类型着色、预览头部与 Git diff 头部均可一键复制文件完整路径；头部「自动刷新」开关，开启后每 3 秒后台比对项目文件 / Git 元数据 / 会话目录指纹并静默刷新文件树、Git 与会话列表）、Git 面板（分支、干净/改动状态、逐文件 diff）、终端面板（按项目维护多标签行式 shell 会话，支持 pwsh / Windows PowerShell / cmd 等类型切换、命令输入与流式输出、停止/重启/清空/关闭、进程退出码提示与标签缓存）、上下文面板（项目路径、会话统计、模型等）。
- **快捷键 / 命令面板 / 主题**：Ctrl K 命令面板（含打开内置终端、在当前会话中查找入口）、Ctrl P 项目切换器、Ctrl N 新建会话、Ctrl F 会话内查找、Ctrl B 右侧抽屉、Ctrl `,` 打开设置；工作台快捷切换浅色/深色（同主题插件共用持久化偏好）；系统窗口按钮自动避让。

## 插件系统

打开 **设置 → 插件系统**。页面内置开放能力说明、开发步骤与可复制清单模板；更改立即生效，保存失败时提示并回滚，停用插件保留已选选项。

- **工作台主题**：亮白色、亮色、羊毛纸、暗色。首次使用继承原来的主题，停用后基础配色回到亮白色。
- **界面动效**：关闭、一般（默认）、极致。打字时输入框边缘短暂高亮（极致档同时启用弹性平滑光标与柔和拖影），主窗口内容淡入淡出，对话框淡化或滑动，会话、编辑器、抽屉与设置分类切换时内容淡入。系统「减少动态效果」、停用动效插件或选择「关闭」均优先于本地动效。系统要求退出时不等待动画。

### 安装本地插件

在插件页显示的 `ui-plugins` 目录中创建 `ink.json`，以 UTF-8 保存以下内容，点击「重新扫描」并启用「墨蓝标记」。修改或移除文件后再次扫描即可更新，不用重启。

```json
{
  "apiVersion": 1,
  "id": "demo.ink",
  "name": "墨蓝标记",
  "description": "调整强调色，标记开发环境，可单独关闭标签过渡。",
  "choices": [
    { "id": "ink", "label": "墨蓝", "colors": { "brand": "#305788", "onBrand": "#FFFFFF" }, "titleBadge": "DEV" },
    { "id": "quiet", "label": "静态标签", "colors": { "brand": "#305788" }, "titleBadge": "DEV", "motion": { "tab": "off" } }
  ]
}
```

每个文件声明一个插件，首次发现默认停用。清单必填字段见示例。插件和选项 ID 以小写字母开头，限小写字母、数字、点、短横线，共 1–64 字符；保留 `constructor`、`prototype` 和插件前缀 `pideck.`。名称、描述、选项标签分别最多 32、120、24 个字符。每个插件提供 1–8 个 ID 唯一的选项，每项至少声明以下一项：

- `colors`：可覆盖 `brand`、`brandHover`、`onBrand`、`brandSoft`、`brandBorder`、`rail`、`canvas`、`paper`，仅接受 `#RRGGBB`。
- `titleBadge`：标题栏短文本，最多 16 个字符。
- `motion`：为 `typing`、`window`、`tab` 分别指定 `off`、`normal` 或 `ultimate`。

内置插件先应用，本地插件按文件名排序，插件 ID 重复时只注册首个有效清单，同一颜色、动效通道或标题标记以后应用的为准。停用或移除会重新计算界面，不残留覆盖。未知字段、版本或无效值会使该清单被跳过，错误显示在插件页。

Rust 端 `ext/pideck-core/src/settings/ui_plugins.rs` 只读取非链接普通 `.json` 文件，不递归；目录超过 256 项会跳过，上限 64 个文件、每个 64 KiB、合计 1 MiB。偏好保存在 `uiPluginPrefs`。NSH 端 `ui/plugins/registry.ts` 校验并合并声明，`host.ts` 管理偏好，`motion.ts` 调用原生动画。插件不能执行脚本、加载动态库或调用宿主命令。

## 远程连接与移动 Web

电脑保持开机并运行 PiDeck。打开 **设置 → 远程连接**，服务默认关闭。手机、平板或另一台电脑只需浏览器，页面由 Rust 核心内嵌提供，不需要另开 Web 服务、配置路由器端口转发或安装 PiDeck 手机应用。

1. **跨网络推荐 Tailscale**：两端安装 [Tailscale](https://tailscale.com/download) 并登录同一 tailnet，确认访问策略允许连接电脑的 TCP 18443。首次使用请在 [DNS 设置](https://login.tailscale.com/admin/dns) 开启 MagicDNS、HTTPS 证书并授权 Serve。证书透明度日志会公开电脑完整域名，不会公开页面。个人使用可查看 [免费套餐条件](https://tailscale.com/pricing)。可在远程连接设置中按步骤打开下载页、登录页和 DNS 设置，再点击「检测 Tailscale」和「启用远程连接」。PiDeck 只对回环服务使用前台 Serve，不启用 Funnel；已有端口规则冲突时会停止，不覆盖配置或自动切换到局域网。
2. **仅在可信局域网临时使用**：改选「局域网」，选择电脑与手机同一网络的私网 IPv4 地址并启用。不需要登录 Tailscale。HTTP 明文传输，包括凭据、文件和聊天内容；不要在公共 Wi-Fi 使用。无法打开时确认地址、设备间隔离及系统防火墙的专用网络权限。
3. 用手机相机扫桌面二维码，或打开复制的地址并输入 **8 位一次性配对码**（2 分钟内有效）。在 60 秒内核对两端 **6 位数字**和设备名。只有匹配才选择「仅查看」或「允许」。新设备点「刷新配对码」；刷新也会取消未完成的配对。
4. 「仅查看」可读桌面可见的本地项目、未归档会话历史、项目文件和 Git 差异，**其中可能含有敏感内容**。「允许」还可新建、续聊、停止 pi / 标准 ACP 会话，选择模型和思考强度、回答问题、批准工具请求。图片发送限支持图片的 pi 模型。Agent 按电脑的工具权限执行，可修改文件或运行命令，只应授权本人可信设备。移动端不接管桌面终端标签，也不能修改电脑设置。额外权限默认全部关闭。
5. 支持在浏览器中添加到主屏幕，也可通过电脑图标收藏、切换地址或退出登录。授权绑定浏览器和服务地址；Tailscale 最长 30 天，重启电脑端后需重新启用服务；局域网最长 1 小时，停用即失效。点设备旁的「撤销」并确认可禁止后续请求，**不会取消已提交的任务**。需要终止生成时先点停止。网络地址或 Serve 映射改变后请检查连接并重新启用。

**设备与权限**　在电脑的「已配对设备」中查看最近活动和授权到期时间。点「编辑」可填写备注、改为只读或允许对话、分别开启「文件上传」「编辑文件」「Git 写入」「Git 同步」「本地终端」。核对后点「确认保存」。改为只读会清除这五项权限，恢复对话后需重新开启。开关仅限制手机界面直接操作，不能限制已授权的 Agent 工具。服务端对新请求立即执行权限检查，手机前台约每 15 秒同步，也可切回页面刷新。更改权限会保留当前页面里的聊天草稿。

**连接排查**　「检测局域网」检查所选地址是否仍属于本机网卡，不能验证手机到电脑的链路。无法打开时请检查两端 Wi-Fi、设备隔离和防火墙。切换网络后可能需要重新启用服务并扫码。Tailscale 模式下，请核对登录状态、DNS、HTTPS 和 TCP 18443 访问策略。手机「管理电脑」可查看授权范围和到期时间。授权已失效时，在电脑上刷新配对码并重新配对。

**项目文件**　在当前目录搜索时，系统会区分大小写，在子目录中查找包含原文的行，最多显示 100 条。仅检索不超过 512 KiB 的 UTF-8 文本，遇到扫描上限时提示结果不完整。点搜索结果可定位预览中的对应行。文本预览支持显示或隐藏行号、文件内查找、上下一处和跳行，定位只覆盖已加载的内容。「最近文件」按项目保存在当前工作台内存中，重新打开时读取最新内容。支持预览 PNG、JPEG、WebP、GIF 和下载文件。上传需选择一个文件并核对目标路径，同名时请先在手机上改名。单个文件传输上限为 8 MiB。新版 Android 和 iOS 客户端可使用系统文件选择器保存。旧版内置浏览器若限制下载，可改用系统浏览器配对后下载。

**编辑文件**　在文件预览中点「编辑文件」，支持不超过 256 KiB 的已有 UTF-8 文本。点「查看差异」核对后再保存。保留原有 BOM 和换行格式，混合换行的文件不能增删行。文件版本已变化或保存回执丢失时，请复制草稿，重新打开文件核对。撤销编辑权限会关闭编辑器，未保存的内容会丢失。

**Git**　开启写入权限后，可逐个暂存或取消暂存文件。取消暂存会保留工作区改动。提交前请核对提交信息和**全部暂存文件**，其中可能包含电脑端已暂存的内容。分支或暂存内容变化时必须刷新后再次确认。只支持普通仓库根目录，遇到本机提交钩子、冲突或特殊仓库时请在电脑上处理。手机的提交按钮只创建本地提交，不推送。连接中断时请先刷新核实结果，写操作不会自动重试。

**分支与同步**　在 Git 面板点「分支与同步」查看本地分支及最近 30 条提交。领先和落后数量来自本地跟踪记录。允许 Git 同步后，在工作区干净且当前分支已配置上游时可以确认拉取或推送。仅支持快进，分叉、上游变更或需要交互认证时请在电脑上处理。推送会影响远端仓库，确认前请核对上游、提交和数量。

**跨项目任务**　点顶部任务图标，查看电脑当前保留的 pi 和 ACP 任务。待确认任务排在前面，可按「待确认」「运行中」「已结束」筛选。耗时从本轮请求开始计算，含等待审批时间。点一项可切到对应项目和会话。面板在前台每 5 秒刷新一次，返回前台时同步，并提示本次刷新发现的任务结束情况。只读设备可查看状态和历史，无法处理审批。

**本地终端**　仅在本人可信设备上开启，建议使用 Tailscale。**命令以电脑当前用户身份运行，权限不限于项目目录**。点项目旁的终端图标打开独立会话，按行输入命令，勿输入密码。关闭面板后可在 15 分钟内重新打开，每台设备最多保留 4 个项目终端。回执丢失后先核对输出，手机不会自动重发。要结束会话，请点「结束终端」并确认，或在电脑上撤销授权。已执行的操作无法撤回。

**快捷输入和听写**　点输入框旁的工具按钮，选取快捷指令或常用提示词，内容会插入光标处或替换所选文字。语音输入优先使用本机中文听写。若浏览器可能将音频发给第三方，需要每次明确同意。也可以使用系统键盘的麦克风。以上操作只修改草稿，发送前可继续编辑。

**项目与对话切换**　点项目名，在列表右侧置顶常用项目。当前配对最多置顶 30 个，重新打开工作台时优先进入最后置顶且仍可访问的项目。置顶只保存在当前浏览器或 App，不影响电脑排序。点聊天标题可切到其他任务和草稿，或从本页最近打开的 30 条记录中返回对话。项目名可帮助区分同名对话。

**会话查找**　「全部、收藏、最近」均按当前项目筛选，可用空格组合搜索标题、模型和后端（如 `ACP 登录`）。点星标收藏，当前配对最多保存 100 个收藏和 30 条最近访问，只在浏览器本地保存配对专属标识。退出登录或换配对后清空。长回复折叠时只渲染正文预览，展开或复制可取完整正文。

**长对话**　点聊天顶部的「查找消息」，可在已加载的消息正文中逐条跳转。要查更早的内容，先加载更早消息。收起查找后可留在当前位置阅读，点「回到最新」恢复跟随。部分已完成的回复下方会出现一到两个快捷回复，点选只把文字追加到草稿，核对后再发送。

**连接检测**　打开「管理电脑」可查看传输方式。点「检测连接」会向当前电脑核验配对和权限，显示检测时间与往返耗时。检测失败会自动重试，连续失败时逐步延长间隔，最长 30 秒。

**恢复连接**　会话列表翻页中断时保留已加载的内容，恢复后接着加载失败的那一页。切换搜索条件会取消上一次查询。手机页面冻结或网络断开时，会取消未完成的连接检测。唤醒后重新核验授权，再恢复任务同步。从浏览器历史缓存返回时，先验证配对再显示旧页面。若 Tailscale 仍处于运行状态且原节点、域名和私网映射均未改变，短暂离线时会暂停访问并等待最多 3 次离线检查，下一次仍离线则停服。电脑每隔约 10 秒检查一次网络。如果上次检查距今已满 30 秒，或系统时钟回拨到上次检查之前，服务会暂停访问，直到重新确认连接有效。节点或映射改变、局域网地址失效时需重新启用。

**断线与任务提醒**：保留工作台页面时，断线会暂停发送和审批，恢复网络或切回前台时先核验配对和权限，再从原游标同步聊天。未收到回执不自动重发，请先查看回复和审批状态再操作。在当前页面切换对话或项目时，工作台按项目和会话保留文字、图片和运行中的任务，最多保留 8 个对话。会话列表底部可返回单个对话，或打开「任务与草稿」优先处理待确认任务。聊天顶部也会提示其他任务的确认请求和结果。草稿只保存在当前页面内存中，刷新、退出登录或系统回收页面后会丢失。

**消息和图片**：可复制正文、展开长消息、切换代码折行。重新编辑会将原消息文字追加到当前草稿，不自动发送或附加历史图片。浏览器禁止访问剪贴板时请手动选择文字复制。支持 PNG、JPEG、WebP，每次最多 4 张。超过单张 4 MiB 或合计 8 MiB 时尝试在本地将新图片压缩为 JPEG，点击缩略图可预览。支持直接拍摄的手机浏览器可选「拍照」，也可用系统相机拍好后从相册选取。配对页和「管理电脑」内提供连接与安装指南。

支持通知的 HTTPS 浏览器可在「管理电脑 → 任务提醒」手动开启系统提醒。同一窗口有多项任务时，待审批提醒优先于普通完成提醒。点击通知会打开对应任务，仍需手动审批。提醒只显示固定状态，不附会话内容、设备名或项目路径，不订阅云端推送。仅在页面仍能后台运行时有效；局域网 HTTP、未授权或不支持通知的 WebView 使用页面内提醒。只读设备不接收聊天提醒。

**可选原生客户端**：[Android 11+](mobile-native/android/README.md) 和 [iOS 16+](mobile-native/ios/README.md) 提供扫码、最近电脑、系统选图和设备锁。可为最近电脑设置仅在本机显示的名称，真实地址仍会显示。可手动检查电脑能否访问，再点地址重连。检测不使用登录信息，不能证明配对仍然有效。Android 首次连接时会显示网络选择和配对说明，之后可从首页打开「连接帮助」。Android 支持系统相机拍照和可选的本机后台任务提醒，WebView 挂起或退出后无法提醒。工作台使用电脑内嵌的移动 Web，App 与浏览器分开配对。构建和设备验收说明见各自目录。

实现位于 `ext/pideck-core/src/remote/` 和 `mobile-web/`。静态资源在编译时嵌入，修改后需重编核心。桌面本地控制面和手机 HTTP 接口分离，长期设备只在 NSH 状态目录的 `remote-devices.json` 保存授权摘要及设备元数据，不保存令牌明文。

针对性验证：`nsh test RemoteSettings.test.tsx`、`node --test mobile-web/tests/*.test.mjs`、`cargo test --offline --manifest-path ext/pideck-core/Cargo.toml --lib remote::`。手动局域网回归需 Playwright Chromium、Node 和 Git；将环境变量 `PIDECK_REMOTE_LAN_TEST` 设为本机可信私网网卡 IPv4，再运行 `cargo test --offline --manifest-path ext/pideck-core/Cargo.toml --lib store::remote::tests::lan_browser -- --ignored --exact`。测试仅使用临时项目、模拟 pi / ACP 和临时监听端口，不连接模型或 Tailscale。

## 命令

原生命令在 `nsh-app/` 下执行，不另加 npm 或自定义命令包装：

| 场景 | 命令 |
| --- | --- |
| 查看帮助 | `nsh --help`、`nsh run -h`、`nsh package -h` |
| 日常开发 / 压缩代码预检 | `nsh run` / `nsh run --release`（仍是开发宿主） |
| 离线类型检查 | `nsh check --offline` |
| 单个测试 | `nsh test --offline Updater.test.tsx` |
| Windows 正式版打包 | `nsh package --target windows`（输出 `.nsh/out`，不安装、不发布） |

普通 `nsh run` 不自动隔离正式版数据；与正式版并行开发时，只给开发进程设置 `PIDECK_NSH_STATE_DIR` 指向独立目录，例如 Windows `%LOCALAPPDATA%\PiDeck-NSH-Dev`。不要让两个进程同时修改同一份工作区或会话。真实更新验收使用下文的本地基座，修改 Rust、编译时嵌入的 `mobile-web/` 或宿主权限后需要重打基座。

```powershell
# 本机需先有 NSH 0.12.0 与 Rust 工具链；NSH 会调用 cargo
$env:PATH = "$env:LOCALAPPDATA\nsh\bin;D:\Rust\cargo\bin;$env:PATH"

nsh check            # TSX 类型检查 + Rust check
node scripts/test.mjs # 统一门禁：check → Rust 核心测试 → 全部无头 UI/E2E（JUnit 写入 .nsh/test/junit.xml）
node scripts/test.mjs --only ui --filter "设置各分类" # 只跑指定 UI/E2E 用例
nsh test App.test.tsx  # TSX 无头测试（覆盖三区导航/内容搜索/项目分组/添加目录/分页/只读/快捷键/Enter 发送）
nsh test ChatIsolation.test.tsx # 切换会话时的草稿、发送、轮询与迟到响应隔离
nsh test Reading.test.tsx # 时间线跟随、查找定位、思考折叠、代码复制与失败后重新编辑
nsh test Palette.test.tsx  # 命令面板搜索过滤回归测试
nsh test Features.test.tsx # 设置/ACP 预设/会话导入/ACP session/list 发现导入/权限审批/Git 分支切换+新建分支+丢弃单个/全部改动+暂存提交+远程领先落后/推送/拉取/会话复制与 HTML+Markdown 导出+消息复制与分叉+会话内搜索（Ctrl+F、命中计数、上下跳转、无匹配与关闭）+重命名归档恢复删除/项目重命名固定与移除/模拟更新/会话右键菜单/内置终端多标签与文件自动刷新端到端无头测试
nsh test E2E.test.tsx # E2E 操作测试：导航/抽屉/主题、项目分组生命周期、设置分类与 ACP 预设筛选/后端切换/索引、全局搜索、Git diff、命令面板执行
nsh run              # 启动桌面窗口（热重载；改 Rust 后点 Reload / Ctrl+R）
cd ext\pideck-core; cargo test   # Rust 单元/路由操作测试（39 passed + 5 个 #[ignore] 开发 smoke：真实会话/索引/导入源/ACP mock 往返/ACP 发现导入 mock）
```

测试分层、E2E 驱动写法、夹具契约与踩坑约定见 [`../docs/nsh-testing.md`](../docs/nsh-testing.md)；CI 门禁为 `.github/workflows/ci-nsh.yml`（`nsh` 分支 `nsh-app/**` 变更或 PR 时运行 `node scripts/test.mjs` 并上传 JUnit）。

数据目录优先级：`PIDECK_DATA_DIR` 环境变量 > `%APPDATA%\PiDeck` > `%APPDATA%\PiDeck-dev`（旧版 PiDeck 数据只读复用）。
新版工作区、设置与索引缓存：优先使用 `PIDECK_NSH_STATE_DIR`，默认目录为 Windows `%LOCALAPPDATA%\PiDeck`、macOS `~/Library/Application Support/ayuayue/PiDeck`、Linux `$XDG_DATA_HOME/PiDeck` 或 `~/.local/share/PiDeck`。默认与旧版 Electron 数据目录分开，不迁移测试版数据。
pi 可执行文件定位：`PIDECK_PI_NODE` + `PIDECK_PI_CLI` 环境变量优先；Windows 下依次查 mise 安装的 node + `cli.js`、PATH 各目录中的 `pi.exe` 或 npm 全局 `pi.cmd` + `cli.js`（还原为 node 直启 `cli.js`，不经过 `pi.cmd` / cmd.exe）、`%APPDATA%\npm` 下的同套布局，都没有才回退裸 `pi`。

## 本地热更新服务（Windows）

在 `nsh-app` 目录执行，使用 Node 22+、NSH 0.12.0 和 Rust。首次使用、升级 NSH 运行时或从没有 `base-runtime.json` 的旧基座升级时，先执行 `base`。之后日常开发只需运行第一条命令。

```powershell
node scripts/local-updater.mjs         # 启动本机更新源，立即发一版，之后监听保存。Ctrl+C 停止
node scripts/local-updater.mjs hot     # 单次生成并归档签名更新包
node scripts/local-updater.mjs serve   # 只提供已生成的更新包
node scripts/local-updater.mjs base    # 首次使用或原生扩展、外壳变化时打包，验证后切换
node scripts/local-updater.mjs base --retry  # 只重试切换已打好的基座，跳过编译
```

`base` 用同一份源码生成临时签名清单，把所需的可选运行时模块（`package.parts`）和基座 EXE 的 SHA-256 记录到 `.nsh-update-feed/windows/base-runtime.json`。重打时基座 build 不低于本机已发布的最高 build，避免启动时旧缓存包覆盖新代码，不额外消耗热更 build 号。密钥保存在 `.nsh-updater-keys/local/`，打包副本、更新源和历史包放在 `.nsh-update-feed/`。这两个目录已忽略，保留它们以便后续复用签名和 build 号。正式版 `nsh.json` 保持不变。

**重打前先用 Ctrl+C 停止监听，PiDeck Dev 和正式版都可以继续使用。** 同一工作区的 `base`（含 `--retry`）、`watch` 和 `hot` 互斥。`base` 复用 `target/` 编译缓存，在独立目录打包，打包或验证失败不会请求旧版退出。

- 如果 `.nsh-update-feed/windows/PiDeck Dev/PiDeck Dev.exe` 正在运行，新包就绪后终端会询问是否切换。保存工作、结束运行中的会话再输入 `y`。脚本核对完整路径、进程 ID 和启动时间，请求正常关窗，最多等 15 秒。退出后替换目录，重新启动开发版。成功后上一版保存在 `.nsh-update-feed/windows.previous/`。
- 回车、非交互终端、退出超时或文件仍被占用时，脚本不会强制结束进程。新包保存在 `.nsh-update-feed/windows.pending/`。如果开发版隐藏在托盘，先显示主窗口，或从托盘选择「退出 PiDeck」，再执行 `node scripts/local-updater.mjs base --retry`。重试会重新验证新包，若期间发布了更高 build 的热更新，请重新执行 `base`。
- 开发版未运行时直接切换，不自动启动。双击桌面的 **PiDeck Dev** 即可打开。替换失败或新版进程创建失败时，脚本尝试恢复旧目录。`base` 不启动更新服务，不替换已安装的程序，也不覆盖指向其他目标的同名快捷方式。

新版开发包统一命名为 **PiDeck Dev**（正式版仍为 **PiDeck**），输出目录、EXE 和安装包使用新名称。应用 ID、签名密钥、更新源和数据目录不变。脚本仍识别旧名称的基座及待切换包，已有包可继续 `base --retry`，但不会因此改名；新名称需下次重打 `base` 才生效。切换后会更新指向被替换基座的受管桌面快捷方式，不改动指向其他程序的同名快捷方式或已安装的旧版本。

新版 `base` 在编译时将开发版工作区、设置和索引的默认目录设为 `%LOCALAPPDATA%\PiDeck-NSH-Dev`，正式版仍用 `%LOCALAPPDATA%\PiDeck`。旧开发版需重打一次，不迁移或复制正式版数据。显式设置的 `PIDECK_NSH_STATE_DIR` 优先于两者，不要给两个版本指定同一目录。Pi 的模型配置和历史会话仍默认共用 `~/.pi/agent`，避免两个窗口同时操作同一个会话。

自动重启需要 `nsh.json` 的 `capabilities.application: true`，仅有 `windows` 不够。`base` 检查打包产物，`hot`、监听和 `serve` 也会拒绝缺少权限的旧基座。旧基座请先停止监听，再执行 `base`。已下载的热更若 10 秒后仍未重启，请保存工作并手动退出、重新打开应用，不必再次下载。

`hot` 和自动监听会在归档、递增 build 和切换更新源前检查模块，`serve` 启动前也检查已有清单。例如基座只有 `editor`，新包还需要 `crypto`，脚本会列出缺项并停止本次发布，避免客户端静默跳过更新。遇到缺项时停止监听，运行 `base`，再运行 `hot` 和 `serve`。检查不覆盖原生扩展实现变化，修改 Rust 代码后仍需重打基座。

服务仅监听 `http://127.0.0.1:4173/latest.json`。`base` 生成的应用可以接收热更新，但不会自行监听源码或启动更新服务；需要更新时单独运行 `node scripts/local-updater.mjs`（立即发一版并持续监听），或运行 `node scripts/local-updater.mjs hot` 后 `node scripts/local-updater.mjs serve`。客户端开启「自动检查」时在启动时检查，开启「自动下载」时发现更新后下载；持续运行期间不定时检查新包，需到「设置 → 软件更新」手动检查，下载后仍需确认重启，不会自动打断工作。只想保存即预览可用 `nsh run`。

保存 `App.tsx`、`ui/` 或 `assets/` 后，连续改动合并发布，自动递增 build、验签并生成增量补丁。自动构建只轮换当前版和上一版。构建失败时继续提供上一版，修正后保存即可重试。一个工作区同时只启动一个监听进程，单次发包前先停止监听。

在本机版的「设置 → 软件更新」检查更新，按提示下载并确认重启生效。只需保存后立即预览界面时用 `nsh run`。脚本测试运行 `node --test scripts/local-updater.test.mjs`。

## 打包与发布

`nsh package` 只能在目标系统本机执行（Rust runner 与原生平台库无法交叉编译），因此由 `scripts/package.mjs` 在 Windows / macOS / Linux 各自主机上补齐原生安装包；GitHub Actions 工作流 `.github/workflows/release-nsh.yml` 用矩阵把五套产物并行构建并发布。

### 本机打包

前置：NSH 0.12.0、Rust 工具链、Node 22+；Windows 另需 Inno Setup 6（`winget install JRSoftware.InnoSetup`），Linux 需 `libgtk-4-dev`、`clang`、`pkg-config`（以及可选 WebView 依赖 `libwebkitgtk-6.0-dev`）和 `appimagetool`（或通过 `NSH_APPIMAGETOOL` 指定路径，需设 `APPIMAGE_EXTRACT_AND_RUN=1`）。

```powershell
# Windows（输出到 nsh-app/dist）
node scripts/package.mjs --platform windows --arch x64 --version 0.1.0 --build 1 --out dist

# macOS（Developer ID 证书在钥匙串时；本机无证书会回退 ad-hoc）
MAC_CSC_NAME="Your Developer ID Application cert name" \
APPLE_ID="you@example.com" APPLE_APP_SPECIFIC_PASSWORD="app-specific-password" APPLE_TEAM_ID="TEAMID" \
node scripts/package.mjs --platform macos --arch arm64 --version 0.1.0 --build 1 --out dist

# Linux
NSH_APPIMAGETOOL="$HOME/appimagetool-x86_64.AppImage" APPIMAGE_EXTRACT_AND_RUN=1 \
node scripts/package.mjs --platform linux --arch x64 --version 0.1.0 --build 1 --out dist
```

产物统一命名为 `PiDeck-<version>-<平台>-<架构>...`，并生成对应 `SHA256SUMS-<平台>-<架构>.txt`：

| 平台 | 产物 | 说明 |
|---|---|---|
| Windows x64 | `PiDeck-<v>-win-x64-setup.exe`、`PiDeck-<v>-win-x64.zip` | Inno Setup 安装包（含卸载器、开始菜单/桌面快捷方式）与免安装 zip；`nsh.json` 中的 `icon` 已嵌入 exe/安装包 |
| macOS arm64 / x64 | `PiDeck-<v>-macos-<arch>.dmg`、`.zip` | 正式模式为 Developer ID 签名 + Hardened Runtime + Apple 公证 + staple；无证书本地构建为 ad-hoc |
| Linux x64 / arm64 | `PiDeck-<v>-linux-<arch>.AppImage`、`PiDeck-<v>-linux-<arch>.tar.gz`、`PiDeck_<v>_<debArch>.deb` | `debArch` 为 `amd64` / `arm64`；AppImage/归档不捆绑 GTK 与 WebKitGTK，目标系统需要 GTK 4.14+ 与 WebKitGTK 6.0（如 Ubuntu 24.04+），deb 会自动拉取依赖 |

常用参数：`--version` / `--build` 覆盖 `nsh.json`（工作流会用 tag 版本与 `github.run_number` 覆盖）；`--require-signing` 让 macOS 缺证书/公证凭据时提前失败；`--skip-installer`（仅出 Windows zip）与 `--skip-appimage` 用于快速验证。

### 签名与证书复用

脚本读取与 Electron 发布链路相同的 Apple 环境变量（工作流只注入到 macOS job）：

- `MAC_CSC_LINK`（base64 `.p12` 或文件路径）+ `MAC_CSC_KEY_PASSWORD`：构建时导入临时 keychain，结束自动清理；也支持 `MAC_CSC_NAME` 选择钥匙串里已有的 Developer ID Application 身份。
- `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`（或 `MAC_TEAM_ID`）；另支持 `APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` 与 `APPLE_KEYCHAIN_PROFILE`。
- `require-signing` 下会校验主程序为 `Developer ID Application:` 签名、TeamIdentifier 与固定 Team 一致、公证 `Accepted`、`stapler validate` 与 `spctl --assess` 通过，DMG 也会签名并公证。
- 仓库当前没有 Windows 代码签名证书（旧 Electron 版 Windows 产物也一直未签名）；脚本预留了可选的 `WINDOWS_CSC_LINK`（base64 `.pfx` 或路径）+ `WINDOWS_CSC_KEY_PASSWORD`，配置后会签名 exe、重建 Inno 安装包并签名安装包。

### GitHub Actions 触发

工作流：`.github/workflows/release-nsh.yml`

- **push tag `nsh-v*`**（如 `nsh-v0.1.0`）：自动构建全部平台（Windows x64、macOS arm64/x64、Linux x64/arm64），强制 macOS 签名/公证，并创建/更新 GitHub Pre-release（tag 为 `nsh-v<version>`）。
- **Actions → Release NSH → Run workflow**：可填 `ref`、`platforms`（all/windows/macos/linux）、`version`、`publish_release`、`require_signing`；无论是否发布，产物都上传到 Actions Artifacts（保留 14 天），适合先在分支上验收。
- 复用的 Secrets / Variables：`MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`MAC_CSC_NAME`（可选）、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`、`vars.MAC_TEAM_ID`（可选固定 Team）、`RELEASE_PAT`；Windows 可选 `WINDOWS_CSC_LINK` / `WINDOWS_CSC_KEY_PASSWORD`。
- NSH 的 Release 固定为 `prerelease=true` 且不更新 `/releases/latest`，避免抢占 Electron 客户端仍在使用的 `latest.yml`/`/releases/latest` 更新通道；等 NSH 版完全替代 Electron 后再切换。
- 打包不捆绑 `pi` / Node：装完仍按上面的定位规则使用本机 pi（与 Electron 版一致）；NSH 桌面包面向 Windows、macOS 和 Linux。手机可用内嵌移动 Web 或单独构建的 Android / iOS 客户端远程访问。

## 第一版边界

- 旧数据只读：项目增删改、分组、项目重命名/固定、固定会话、会话重命名/归档/删除墓碑、设置、ACP 归档、会话导出与会话复制副本都只写在 NSH 独立状态目录（不写回旧 `projects.json` 或旧设置）；Git 已支持推送/拉取/领先落后状态，暂未支持合并/变基、远程分支管理与分支删除；内置终端目前为按行执行的 shell 管道（非完整 PTY / 全屏 TUI 交互），后续可换 `portable-pty`；会话复制/导出暂不支持 ACP 归档与外部导入会话（导出支持 ACP 归档，复制仅限本地 pi 会话文件）。
- 软件更新目前是本地模拟发布通道：不会联网检测 GitHub Release，也不会真实下载、校验签名或替换安装包；模拟状态单独落盘 `nsh-update-sim.json`，后续接入真实发布源时复用同一状态机与设置页交互。
- 内容索引当前为内存全文扫描 + JSON 缓存（非 SQLite/倒排索引）；首次全量构建需数十秒，后续由缓存与后台增量刷新加速。
- ACP 默认审批已支持聊天内交互式确认卡片（允许本次/始终允许/拒绝），中止生成时会自动拒绝挂起请求；外部 ACP `session/list` 发现与导入已接入（导入后通过 `session/load` 恢复续聊，握手阶段重放 `session/load` 历史并自动生成本地归档）；DSH、imagegen/videogen 等其余后端尚未接入。
- 会话导入为单向只读导入；Cursor/Qoder/ZCode/WorkBuddy/Kimi/Kimi Work/PiDeck 外置目录等来源已实现解析与测试，但本机缺少部分来源的真实数据样本，端到端实跑以 Codex/Claude/OpenCode/MiniMax/豆包工作为主。