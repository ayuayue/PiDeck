# 领域维护手册（改到哪读哪）

> **Status: Current（2026-11-02 核对；以代码与测试为准）**


> 领域运维的权威细节都在这份文件与它指向的专题文档里；根 `AGENTS.md` 只保留铁律与路由表。
> 动手改某个域之前，先在下面速查表找到对应小节，读完再改。

持久数据迁移统一登记在 [数据迁移台账](data-migrations.md)：新增、调整或退役迁移时，同次更新其触发条件、完成判据、失败/冲突行为、验证证据与退役条件。

## 速查：领域 → 底线 → 细节

| 领域 | 改之前必须知道的底线 | 细节位置 |
|------|------|------|
| README/官网共用图片 | 唯一数据源 `docs/images/`，不复制到 docs-site | 本文「README 与官网共用图片」 |
| 公告 | 只编辑 `announcements-md/*.md`，json 由脚本生成，禁止手写 | 本文「公告维护与发布」 |
| 提示词库 xueprompts.db | db 远程拉取双源成套（sha256 + db 同源）；**每次发版由 release.yml 自动上传**（漏传＝全员商店 404，finalize 断言资产齐全）；检索走 xue-index Go sidecar，缺失降级 sql.js（应用层 gunzip，SQL LIKE 中文恒不命中）；改 db 走 publish 脚本 | 本文「商店提示词库维护」 |
| 跨会话正文搜索 | session-index Go sidecar（纯标准库）；语料+快照落 `<userData>/session-index/`；roots = 全局 + 全局 sessionDir + **各项目项目级 sessionDir**（WSL 不支持）；查询多词 AND（每词必中）；任何失败 IPC 返回 null 降级标题过滤；**会话内查找绑定 Ctrl/Cmd+Shift+F（Ctrl+F 仍是「搜索会话」）**：IPC 入参是 SessionRecord.id，主进程按 catalog 后端分派——pi 走同 sidecar 的 `search-session`，DSH 走 host 历史投影（`DshAgentManager.searchSessionMessages`）；`SESSION_INDEX_OS/ARCH` 必须进三平台 workflow | 本文「跨会话正文搜索」 |
| 文件抽屉搜索 | 名字走 file-index Go sidecar（不可用回退 `FileSystemService.searchNames` 扫盘）；**拼音检索只存在于 sidecar 通道**：纯字母查询（2–24）按 首字母整名 > 首字母前缀 > 全拼 > 跳字 计分（含异读首字母：`cq`/`zq` 都能命中「重庆」），全拼不覆盖异读、内容检索不参与；正文搜索 `files:search-content` 失败/未就绪/WSL 返回 null、UI 隐藏内容分区；内容扫描有扩展名白名单/忽略目录/单文件 1MiB/总 64MiB 预算；`FILE_INDEX_OS/ARCH` 必须进三平台 workflow，`native/file-index/go.sum` 必须入库 | 本文「工作区文件搜索」 |
| 远程 SFTP（SFTP-0） | 系统 OpenSSH + 一次性 Go 执行器；只到 native/adapter/build 层，**未接 IPC/UI**；helper 继续负责 watch/search/Git/versioned write/trash；上传写入在提交语义冻结前不得接线 | `docs/remote-sftp-evaluation.md` §1.1 + 本文「远程 SFTP 执行器」 |
| 会话标题拼音 | 侧栏搜索是渲染层本地过滤（拿不到 sidecar 索引）：拼音表是**生成物** `src/renderer/src/utils/pinyinTable.ts`（`native/tools/pinyin-table` 从 go-pinyin 抽，改字典版本必须 `npm run gen:pinyin-table`，生成物禁手改）；分数与 file-index 逐值对齐（700/680/640/560），装配点 `SidebarContent` 的 `pinyin: pinyinKeys(title)`（漏喂＝拼音静默失效，`tests/morphingSearchFilter.test.mjs` 兜） | 本文「工作区文件搜索」 |
| 会话数据面 sidecar | session-store（`get-index` 条目表 + parity 双向全绿 + **条目录盘，默认开启**）：`settings.sessionStoreEnabled` 置 false 即回退纯 TS 解析（无 UI）；`state.bin` 只存文件级记账（`size` 只推进到完整行、行 > 64MiB 只探前缀），条目表落 `<userData>/session-store/tables/<sha1>.table`（256 文件/512MiB 上限，`size+mtimeMs` 版本键，变长且上次停在换行边界→尾扫增量）；重启首次打开大会话 14–20ms（TS 冷建表 99–188ms，见计划 §8.11）；roots 逐请求不带进 spawn；构建链 `npm run build:session-store` + `extraResources` + `SESSION_STORE_OS/ARCH` 三平台 workflow，缺一即打包后 binary-missing | 本文「会话数据面 sidecar」 |
| Go sidecar 宿主客户端 | 一律继承 `src/main/sidecar/GoSidecarClient.ts`；禁止复制 NDJSON 行泵/boot 计时器/pending Map/进程身份核对；新增 sidecar 必须有复用键、协议版本校验、fail-open 降级与共享层测试 | 本文「Go sidecar 宿主客户端」 |
| 技能商店安装 | 商店搜索必须走注入的 `fetchImpl`（Electron net.fetch），禁裸全局 fetch（undici 不读代理，境外 API 挂到超时）；安装用 spawn + 流式解析（禁 execFile 等终态输出）、进度走 `skill-hub:install-progress`、子进程必注入代理 env（CLI 内部 git 不读 npm proxy） | 本文「技能商店安装链路」 |
| 内置扩展热更新 | 判据是逐文件 sha256 不是版本号；覆盖层必须完整快照 + vendored 依赖；磁盘根统一走 `resolveBuiltInExtensionRoots()` | 本文「内置扩展热更新」 |
| 生图存储 | **base64 不进 JSONL**（只存 ref）；读取永远有字节上界；`<img src>` 只走 `imageContentSrc()` | 本文「生图会话存储」 |
| 二进制文件预览 | 只经 `FileDiffViewer` 调度：图片/PDF/音视频 → Blob URL（CSP `media-src` 必须含 `blob:`），docx/xlsx/zip → `BinaryFilePreview` + lazy chunk；docx 渲染后剥 `a[href]`/外链 `img`；读盘上限 docx/xlsx 32MiB、zip 64MiB；`.doc`/`.pptx` 明确不支持 | 本文「二进制文件预览」 |
| 主进程出网（模型/供应商 API、CDN、目录页） | 一律经 `src/main/modelHttp/`：要 JSON 文本走 `modelHttpRequest`，要 multipart/二进制响应体走 `modelHttpFetch`；**禁再直接写全局 `fetch`**（undici 不读代理）；本地子进程（whisper-server）例外 | 本文「出网传输（modelHttp 统一层）」 |
| 智能体 / 划词工具 | 配置只落 `<userData>/agent-profiles.json`（内置 `builtin-translate` / `builtin-pideck-helper` / `builtin-pideck-diagnostic` / `builtin-pideck-plugin-dev` 只补种不覆盖用户编辑）；一次性调用 `agent-profiles:invoke` 的 systemPrompt 只能由主进程按 agentId 解析（渲染层禁传），侧车必须**独立实例**（单飞语义，共用会打断输入框增强）；「使用」= 会话绑定（`sessionAgentBindings`），每次发送由主进程注入隐藏 `agentMessage`（DSH 退化为可见前缀），时间线只显示用户输入；「智能体」与「定时任务」都是**会话 Tab 栏里的页面式 Tab**（不是弹窗、不是会话 Tab：切会话只失活、关闭才卸载），标题固定走 i18n；系统级划词目前隐藏且默认关闭（`SYSTEM_SELECTION_TOOL_ENABLED=false`、默认设置 false；复制监听、原生捕获、快捷键全部不启动） | 本文「智能体与划词工具」+ `docs/host-boundaries.md` §例外四 |
| 内置浏览器 Agent | 只经 `pideck-cua` MCP host 暴露 `browser_*`；页面文本不可信、写动作默认自动放行（可关闭改为逐次审批）；guest 不缓存（抽屉/全屏会重建）；CDP 被 DevTools/内存探针占用时降级并标 degraded；不注入 preload、不改 webview 安全档位 | `docs/archive/plans/browser-agent-plan.md` §7/§9/§12 |
| ACP 会话链路（backend=acp） | 协议字段收口 `src/main/acp/acpProtocol.ts`；投影切段：工具卡隔断后新开 assistant 段，切段收口 `toolUse`（**只有 settleAcpTurn 能出 `stop/aborted/error`**，写 `stop` 会把一轮拆成多个 agent-run），**一回合多条 assistant 气泡是正常形态**；stall 看门狗豁免「挂起审批 + 在途工具调用」（省略 status 的 `tool_call_update` 是流式补丁帧，不得清豁免），阈值走 settings 读口；历史归档 `userData/acp-sessions/<sha1>.json`（只在回合结算/stop 写、**空快照不写**、base64 只留 ref、读写失败只记日志）；会话内查找与 pi/DSH 共用 `sessions/sessionFindMatches.ts`，入口要 `acpSessionId` | 本文「ACP 会话链路」 |
| 会话消息编辑/删除/重发 | 编辑/删除写 pi 原生 `context_edit`（原文不改写、费用不回退；被移出的条目界面直接不显示，原始文件仍保留）；重发仍用 `deleted` 墓碑截断分支；追加条目的 parentId 必须取当前 leaf，pi 活着禁改会话文件，三道闸不许放宽 | 本文「会话消息编辑/删除/重发」 |
| Markdown 渲染 | 唯一引擎 MarkdownStream，禁止再引 marked/react-markdown；流式与 settle 是两条路径，**复现要看最终态**；HTML 一律过 `markdownSanitize.ts`（raw→摘毒→sanitize，不开 harden），模型回复里的 `<style>` 会污染整页图标（#397） | 本文「会话 Markdown 渲染管线」 |
| 宿主插件 | 与 pi 扩展是两套系统（`src/main/plugins/`，不依赖 pi 进程）；授权按内容 sha256 指纹不按版本，指纹变即重新授权；历史读取 64MiB/10 万条硬预算；改 API/权限面必须同步 `src/preload/hostPlugin.ts` + `docs/host-plugin-dev-guide.md` + 脚手架；`service.local` 只给「点名权」（id 白名单 `src/shared/localServices.ts`）；插件不随包（示例在 `docs/examples/host-plugins/`，从文件夹安装）；卸载 = 删目录 + 清授权 + 清私有 storage；`.pideck-plugin` NDJSON 归档逐文件 sha256；GitHub 安装走 `codeload.github.com` 的 tar.gz + 自写 tar 解析，AtomGit 安装走 API v5 `file_list` + `raw` 逐文件取（先收敛包根），两条选包/预算共用 `hostPluginPackage.ts`，四条安装路径共用 `HostPluginManager.installFiles` 同一套预算与信任判定；插件市场（`hostPluginMarket.ts`）只产出「可交给 `downloadGitHubPlugin` / `downloadAtomGitPlugin` 的链接」不产出字节，官方索引 GitHub raw 失败自动回退 AtomGit API raw，官方条目可声明 `atomgitRepo` 供 UI 切下载源，社区源仍只有 GitHub topic 双源、单源失败不阻断、按 topic 拉一次再本地过滤（GitHub search 未认证 10 次/分钟） | 本文「宿主插件」 |
| Web 端智能体 / 斜杠命令 | 「智能体」只读 + 使用（`/api/agents` 投影含角色设定，`/api/agents/:id/use` = 建草稿 + 落绑定，绑定失败删草稿）；绑定会话的角色设定由 **Web 的 sendSessionPrompt 依赖**在首轮注入（与桌面 IPC 同走 `applyBoundAgentPersona` 纯语义）；`/` 菜单数据源优先级 runtime 命令表 > 草稿本地发现 > Web 接管 builtin，选中只替换 token 不发送；`/new`、`/compact` 由 Web 接管，其余桌面专属命令明确拒绝；侧栏「新建会话行 / 搜索框 / 新建项目钮」统一 36px + 10px 圆角 | 本文「Web 端智能体与斜杠命令」 |
| Web 端流式链路 | 流式事件源必须按后端分别注入 `WebEventStreamRouter`：pi 走 `subscribePiEvents`，DSH 走 `subscribeAgentChannelEvents`（`DshChannelToPiEvents`），ACP 走 `subscribeAcpChannelEvents`（`AcpChannelToPiEvents`，投影快照差分）；漏挂的后端在 Web 端退化成「轮询 + 磁盘重拉」；DSH 回合边界只认 `turnEnded: true`，ACP 只认 `agents:runtime-state` 的 `isStreaming` 翻 false | 本文「Web 端流式链路」 |
| i18n 文案 | 改任何 zh-CN 词典（rendererCopy / mainProcessCopy / WebI18n / FeishuI18n）后必须重跑 `node scripts/genZhTwCopy.mjs`；四份 `*.zh-TW.ts` 是生成物禁止手改（漏跑：先 typecheck 报 TS2739，改值不加键则由 `source-sha256` 指纹门禁拦下） | 本文「繁体中文」 |
| AI 协助（issue/PR） | 只评论不合并；未配 `ANTHROPIC_API_KEY` 静默跳过；**禁止 `pull_request_target`**（fork PR 会拿走写权限 token + secrets）；`@claude` 只认 OWNER/MEMBER/COLLABORATOR | `docs/ai-assist.md` |
| 发版 | CHANGELOG 中英一致 → sync-release-notes → sync-workflow-choices → 打包人工 smoke | `docs/release-process.md` |
| 宿主通道 / 侧车 / MCP | 六条例外各只允许一种用途，禁止扩成通用桥；新增工具先改文档再改代码 | `docs/host-boundaries.md` |
| Pi 配置管理（环境） | 整个 Pi 面板只服务一个环境（本机/SSH 主机/WSL 发行版），唯一切换点 = Pi 分页上的环境下拉；ssh 经 helper 的脱敏快照、版本化文档替换、专属 auth 替换与固定用户资源域，wsl 走 UNC 读 + 发行版内原子写；改 helper 配置/资源域必须同步 bump `RemoteHelperEntry`/冻结源码版本与 sha256 摘要 | `docs/config-environments.md` |

## 应用命名与历史数据目录迁移

- 三平台显示名统一 `PiDeck`，Dev 通道为 `PiDeck Dev`；npm 包名为 `pideck`，Linux 可执行文件为 `pideck` / `pideck-dev`。Linux 必须显式配置 `linux` / `deb` / `appImage` 的产物名，不能让 `.deb` 回退到 npm 历史名称；Dev 单独覆盖三者，避免空格或继承 stable 的 Debian 替代关系。
- 正式安装版根为 Windows `%APPDATA%\PiDeck`、macOS `~/Library/Application Support/PiDeck`、Linux `~/.config/PiDeck`（遵循 Electron/XDG 路径）；调试态为 `PiDeck-dev[-<branch>]`，Dev 独立环境为 `PiDeck-channel-dev`。便携版仍为 exe 同级 `data/` / `data-channel-dev/`，显式目录不更名。
- `userDataNameMigration.ts` 负责正式根与开发根的整目录更名、设置/自动化/目录记录/草稿/飞书配置里的绝对路径和会话 token 改写、pi 会话目录迁移与 `header.cwd` 修复；历史消息正文不改。`devUserDataMigration.ts` 必须在读取 Dev 决策指针之前调用，防止升级后独立环境被误判为未选择。
- 完成状态存于各新根的 `user-data-name-migration.json`（`userDataMigrationState.ts`）：目录、列出的持久化配置路径和适用会话修复全部成功后才原子发布；绑定迁移版本、旧/新根、会话根与平台。命中有效记录后跳过扫描；没有记录的存量用户继续补修，读写失败或会话目录冲突不发布新完成记录、下次重试。根改名失败用旧根，根已改名后的补修失败继续用新根；会话目录两代并存时保留两边、不合并。此记录只证明本条迁移链，不代表飞书子目录/Bot 格式/凭据及其它迁移已验收；完整登记及当前验收状态见 [UD-001](data-migrations.md#ud-001本次补齐的完成状态)。
- 飞书子目录由 `pi-desktop/` 整体迁到 `feishu/`，保留密文和绑定；路径在实际读写时解析，不在模块导入时缓存，避免早于 `app.setPath`。环境导入兼容两种子目录。改名失败继续旧目录并重试；两代目录并存时使用新目录，但不覆盖、删除或自动合并旧数据。
- `appBrand.initializeAppBrand` 在 ready 前保留历史运行时名供 Electron 初始化 Linux/macOS 密钥环，ready 时恢复品牌；不能提前改加密身份，否则既有 safeStorage 密文/Cookie 无法使用原密钥。Windows AUMID、macOS bundle ID 和旧 localStorage key 保持兼容身份；旧名只用于兼容，不作为新的安装包或数据目录名。
- 构建身份与「更新通道」正交（2026-10）：通道（`__PIDECK_DEV_BUILD__`）决定跟踪哪条发布线；构建来源（`__PIDECK_RELEASE_BUILD__` + 打包态，`src/main/buildIdentity.ts` → `update:get-channel` 的 `buildOrigin`）决定界面是否标「本地构建」。本机 `pack:dev` / `pack` / `dist:*` 直跑一律 local-package（版本号抄 package.json，与发布版同号，必须标出来）；只有三个发布 workflow 显式注入 `PIDECK_RELEASE_BUILD=1` 才是 release。缺省 local 是安全方向（漏标只让发布包多一个徽章，反向会让本机包冒充发布版）；`tests/releaseWorkflowBuildOrigin.test.mjs` 守接线，`tests/buildOrigin.test.mjs` 守三态判定。不把来源做成运行期环境变量（发布包里环境不存在且可伪造），也不改 `app.getVersion()`（会污染 updater 比较、`latest*.yml`、产物名与 userData 目录）。
- 更新缓存新写入使用 `pideck-updater`，旧缓存可重建，保留不删除。验证入口：`tests/appBrand*.test.mjs`、`tests/*UserData*.test.mjs`、`tests/userData*.test.mjs`、`tests/feishuConfigDirectory.test.mjs`、`tests/feishuSecretStorage.test.mjs`、`tests/channelDataImport.test.mjs`；真实安装与系统密钥环仍需按平台 smoke。

## README 与官网共用图片（docs/images 单一数据源）

- 微信群二维码这类 README 与 docs-site 都要展示、且会**周期性换图**的资源，唯一数据源固定为 `docs/images/<名>`；**不要在 `docs-site/public/images/` 再存一份**（历史上 `wechat_pay.png` 就是两份拷贝，换图要手工同步两处）。官网单独引用的功能截图（`config/files/overview/...`）同样以 `docs/images` 为源，一并列入白名单。
- 映射由 `docs-site/.vitepress/sharedReadmeImages.ts` 插件完成：`configResolved` 阶段把白名单图片复制进 `docs-site/public/images/`，dev / build 因此共用同一条资源链路。**同步必须留在 `configResolved`**——Vite 在 createServer 一开始就快照 publicDir 文件清单，晚于该阶段落盘的文件不会被当成公共资源（dev 回落成 index.html、build 报 `Rollup failed to resolve import`）。
- 生成的副本**不进版本库**（`.gitignore` 显式忽略）；源图缺失时同步函数抛错而非跳过，否则线上直接是一张破图。新增共用图片：加进 `SHARED_README_IMAGES` 白名单 + `.gitignore` + `tests/docsSharedImages.test.mjs` 的四处引用断言。
- README 用仓库相对路径（`docs/images/<名>`）、官网用站点根路径（`/images/<名>`），两者不可互换；`docs-site` 目录下的 TS 已纳入 `npm run typecheck`。

## 公告维护与发布（announcements-md → announcements.json）

- 公告的**唯一编辑入口**是 `announcements-md/*.md`（front matter + markdown 正文；目录内 `README.md` 是维护说明，脚本显式跳过）。**禁止手写仓库根 `announcements.json`**，客户端实际拉取的文件必须由脚本生成。
- 发布流程：改 md → `npm run build:announcements`（`node scripts/build-announcements.js`）生成 json → md 与 json 一起 commit 到 `main` 分支。`npm run check:announcements`（`--check`）断言 json 与 md 逐字节一致，用于 CI 防手工改动漂移。
- md 格式：front matter 必填 `id` / `title` / `level`(info|warn|critical) / `publishedAt` / `effectiveUntil`（ISO 8601），可选 `minVersion`（仅向更低版本客户端展示）；`id` 必须稳定唯一（渲染层已读去重 key）且不含空白；下线公告 = 删除对应 md 文件重新生成，或等 `effectiveUntil` 自然过期。
- 渲染安全边界：公告是外部数据。**列表卡片只展示 `announcementExcerpt()` 清洗后的短摘要（不渲染 md）**；「查看详情」弹窗复用 `MarkdownStream`（light 模式）渲染完整正文——与会话消息同一套 streamdown sanitize 管线。禁止在列表卡片直接渲染 md 或引入第二条公告渲染链。

## 商店提示词库维护（resources/xueprompts.db 远程拉取 + xue-index Go sidecar）

- **db 不再打进安装包**（#2 远程化）：客户端首次使用时从 Release 资产拉取双源（AtomGit 主 + GitHub latest 兜底，`XuePromptDbStore`），sha256 版本文件与 db 必须同源成套（跨源指纹不匹配整体作废），缓存落 `<userData>/xue/xueprompts-<sha16>.db`，1h TTL 后台重查。**每次发版自动上传这两份资产**（`release.yml` 的 windows job；`finalize-release` 在指 latest 前断言齐全）——资产不跨版本继承，漏传＝全员商店 404。db 内容有更新：跑 `node scripts/publish-xueprompts.mjs` 重生成指纹，两文件一起提交；`check:xueprompts` 挡指纹与内容不一致。
- dev 模式优先读仓库副本 `resources/xueprompts.db`（`repoResourceDir()`），打包后无副本强制远程。
- **检索走 Go sidecar**（`native/xue-index`，modernc.org/sqlite 纯 Go）：常驻进程预解压建索引，中文搜索可用；宿主客户端 `XueIndexService`，协议 NDJSON stdio（`SESSIONS/XUE_INDEX_PROTOCOL_VERSION` 不匹配即弃用）。二进制缺失/失败自动降级 sql.js 路径（应用层逐行 gunzip，慢但可用），商店永不因 sidecar 缺席而坏。
- 构建链：`npm run build:xue-index`（fail-open，无 Go 只告警）；`scripts/dev.js` 自动构建；三平台 workflow 经 `XUE_INDEX_OS/ARCH` env + setup-go 1.26 交叉编译（modernc.org/sqlite 要求 go 1.26，漏钉版本会静默跳过=包里没 sidecar）。
- **查询边界（降级路径仍适用）**：`content` / `description` 都是 gzip BLOB，SQL `LIKE` 对 BLOB 只做字节比较，中文关键词恒不命中；降级路径的文本匹配必须在应用层 `gunzipSync` 后做（`XuePromptManager.list` search 分支），`title` 是明文 TEXT 可走 SQL。
- 内置模板写入入口 `scripts/add-builtin-prompts.mjs`（源 `docs/pi-prompt-templates/*.md`），`npm run check:xueprompts` 挡「产物带旧库」，均在 build 链。

## 跨会话正文搜索（session-index Go sidecar）

- **能力**：侧栏搜索词（≥2 字符，debounce 300ms）除标题过滤外，在全部历史会话**正文**里搜词，跨项目命中展示在 `SessionContentSearchResults`（DshSearchResults 同模式），点击打开会话并经 `pendingMessageJumpAtom` 定位到首个命中消息（`ChatSessionPane` 聚焦后消费；消息未就绪时保留 pending，加载完成重试）。
- **架构**：Go sidecar（`native/session-index`，纯标准库零依赖）预提取 user/assistant text 正文到语料文件（`<userData>/session-index/corpus.bin`，29MB 级 vs 源 1.67GB）+ 定长二进制快照 `state.json`（mtime/size 增量：全量首建 ≈12s，快照启动 37ms）。搜索=多核分片 ReadAt 扫描（纯 CJK 快路径 + ASCII 大小写折叠）。
- **查询语义（多词 AND，③）**：查询按空白（含全角空格）切词、最多 16 词（超出按整句处理），**每个词都必须在同一条消息里命中**才返回（多词是收窄而非放宽）；片段与排序偏好整句连续命中（`contentPhraseBonus`）与词距更近的命中（跨度衰减），会话按「最高分 → 最近活跃」排，每会话最多 5 条命中、最多 30 个会话，`hitCount` 回传未截断的命中总数。
- **降级链（fail-open）**：无 sidecar/binary 缺失/boot 中/超时/roots 为空（WSL 不支持）→ IPC 一律返回 null → 渲染层只剩既有标题过滤，搜索入口永不报错。宿主客户端 `src/main/sessions/SessionIndexService.ts`（roots 签名变化重启、迟到响应丢弃、进程身份核对，与 XueIndexService 同哲学；`isReady()` 同步探测 + `warmup()` 让未就绪时只降级一次、后台照常建索引）。
- **roots 口径（①）**：`SessionScanner.resolveContentSearchRoots(projectPaths)` = 默认 `~/.pi/agent/sessions` + 全局 settings 的 sessionDir + **各项目 `.pi/settings.json` 的 sessionDir**（项目级漏掉就会出现「明明有这条消息却搜不到」——不少项目的会话落在仓库内）；WSL 项目/模式整体跳过（宿主 Go 读 UNC 不可靠）；项目设置按 `mtime:size` 版本缓存，两个项目指向同一目录会去重；每次搜索前先 `refresh(roots)` 增量重扫（stat 毫秒级）保证新会话可搜；启动 5s 后台预热首建。
- **会话内查找（Ctrl/Cmd+Shift+F；IPC 入参 = SessionRecord.id，主进程按 catalog 后端分派）**：pi 会话只扫**当前会话单个文件**（Go 命令 `search-session`），DSH 会话把整段 host 历史投影成消息后做同语义词元匹配（`DshAgentManager.searchSessionMessages` + `src/main/dsh/dshSessionFind.ts`，命中 id 即投影消息 id `dsh:<seq>`），命中按**时间线顺序**返回（上一条/下一条导航，与跨会话搜索的相关度排序刚好相反），默认上限 100 条；`Get` 侧先按 `fileRef` 过滤 entries 再分片读语料，实测 42.7MiB 会话 2ms。入口有两个：`SHORTCUT_DEFS` 的 `findInSession`（**不要**复用 Ctrl+F——那是侧栏「搜索会话」）与会话头部工具条（`SessionHeader` actions）里的放大镜按钮。按钮向 `atoms/session-find-atoms.ts` 的 `sessionFindOpenRequestsAtom` 按会话 id 累加请求，`ChatSessionPane` 的快捷键写同一份计数、浮层只订阅本会话那一格（`openSignal` 只认变化）；浮层本身收起态**不渲染任何常驻按钮**——不要再把放大镜浮回消息区右上角（既压正文，自定义标题栏下还会落到窗口关闭键位置）。入口与浮层共用 `utils/sessionFindSupport.ts` 判据（pi 有会话文件 / DSH 有 dshSessionId）；主进程 before-input-event 广播 id，只有**聚焦**的会话栏响应（分屏作用于用户正在看的那栏）。浮层 `SessionFindOverlay` 走 portal + `fixed`、以**消息区（时间线滚动视口 `sessionTimeline.timelineRef`）矩形**为锚点，不是整栏 `chatPaneRef`：单栏模式下会话栏根节点是 `display: contents`，栏内插绝对定位元素会多出一个网格项挤坏布局；而整栏矩形在自定义标题栏下 top≈0、right≈视口宽，会把浮层叠到窗口关闭键上（见 `sessionFindAnchor.ts` 的 `SESSION_FIND_TITLEBAR_MIN_TOP=52` 夹紧）；浮层状态按会话隔离（`key={sessionId}` 强制重挂，单栏 pane 实例跨会话复用），`openSignal` 只认「变化」不认挂载时已有的值——否则切会话/浮层重挂会把上次按键重放成自动弹出搜索。降级：主进程返回 `null`（pi：sidecar 缺失/未就绪/WSL/未索引路径；DSH：host 未就绪/启动失败）→ 渲染层显示「暂时读不到」而不是「没有匹配」；ACP 后端与还没有内容的草稿会话（pi 未落盘 / DSH 未建 host 会话）都不挂入口。测试：`tests/sessionFindInSession.test.mjs`（防抖/切会话迟到回包丢弃/unavailable 语义/接线契约）+ `tests/dshSessionFind.test.mjs`（DSH 匹配语义：多词 AND/ASCII 折叠/snippet 窗口/截断）+ `tests/sessionIndexService.test.mjs` 的 `search-session` 帧用例。 **跳转落位补强（2027-02）**：命中在已完成轮的执行过程折叠区里时（中间回答/工具被 Radix 收起整块卸载，扩窗只多挂轮次永远挂不出来），controller 先写 `timelineRevealRequestsAtom` 让包含目标的 TurnRow 展开折叠（`runContainsMessage` 判定归属），节点挂载后再落位；实在挂不上（超出单轮挂载预算）就退到包含目标的那一轮（`resolveJumpFallbackEntry`），只有目标已不在已加载数据时才 toast `sessionFind.jumpFailed`。DSH 运行时窗口 attach 只取尾部 200 条消息事件：`dshRuntimeWindowFields` 把「有更早历史」编码成 `windowStart=1` + `windowStartFilePos=窗口最旧事件 seq`（`totalLength` 同步 +1 保证卡片数恒 0），渲染层已有的 `windowStart`/`windowStartFilePos` 补页游标对 DSH 同样生效；测试 `tests/sessionJumpReveal.test.mjs` + `tests/dshHistoryPagePlan.test.mjs`。 **点击命中的跳转口径（2027-02 用户反馈「搜到了但点了没反应」）**：Go 索引返回的 `match.messageId` 是**会话文件条目 id**（JSONL 行 `id`），而时间线消息/节点的 `id` 是投影 id（`${agentId}-history-${entryId}`，见 `src/main/pi/AgentMessageProjector.ts`），条目 id 只落在 `meta.entryId`；直接拿命中 id 查 `[data-message-id]` 永远查不到 → 既不滚动也不高亮。跳转前必须先归一：`src/renderer/src/components/session/timeline/jumpTarget.ts` 的 `resolveJumpMessageIndex()` 先按消息 id 精确匹配（刻度/大纲传的就是投影 id，语义不变），再按 `meta.entryId` 匹配；挂起跳转每轮补页后重新归一。落位用 `resolveJumpScrollTarget()`：轮内中间回答在「执行过程」折叠里是 `display:none`（几何全 0，直接算 scrollTop 会跳到时间线顶部），命中节点不可见时退回所属 `.turn-row`。挂起策略 `resolveJumpPendingAction` 的 `targetInLoadedData` 分支加了 `JUMP_MAX_EXPAND_ATTEMPTS=8` 上限，补页 40 页上限（`JUMP_MAX_LOAD_ATTEMPTS`）以外一律 `give-up` 并 toast `sessionFind.jumpFailed`（放弃原因有三种：历史太远加载不到、已被 context_edit 移出展示、命中属于其它分支——Go 索引按文件行扫描、不做分支过滤）——放弃时静默就是本次 bug 的用户感受。命中行显示角色 + 相对时间（不再露条目 id）；同一消息多个文本块会撞 key，列表 key 用 `${messageId}-${index}`。
- **构建链**：`npm run build:session-index`（fail-open）；`scripts/dev.js` 自动构建；三平台 workflow `SESSION_INDEX_OS/ARCH` env；纯标准库无 go.sum（setup-go 缓存清单只列 xue-index）。
- 测试：`tests/sessionIndexService.test.mjs`（宿主协议生命周期 9 项）+ `tests/sessionContentSearchChain.test.mjs`（IPC 三处同步/降级 stub/挂载点源码契约 7 项）+ Go 侧 `native/session-index/*_test.go`。

## 工作区文件搜索（file-index Go sidecar）

- **能力**：文件抽屉（Ctrl+F）除按名称搜索外，另在**工作区文件正文**里搜词，结果按「名字命中 / 文件内容」两段展示（内容行含相对路径:行号 + 命中片段），点击打开该文件。文件名命中仍是毫秒级本地扫描，内容命中有独立的加载态。
- **架构**：Go sidecar（`native/file-index`，纯 Go，唯一依赖 `github.com/mozillazg/go-pinyin`（字典随包，走 `go.sum` + workflow 模块缓存），源码 `native/file-index/{main,index,fuzzy,textmatch,pinyin}.go`）持有**单项目**的常驻内存索引（全量重扫 + 目录名/路径模糊匹配 + 拼音检索 + 文本文件内容扫描），宿主客户端 `src/main/files/FileIndexService.ts`（与 session-index 同哲学：roots 变化重启进程、请求超时、迟到响应丢弃、fail-open）。**索引跨项目切换会重建**（requests 带 roots，签名变化即杀进程重拉）——后续可扩成多项目缓存。
- **拼音检索（文件名/目录名，硬性语义）**：含汉字的条目在索引期预算两把键（`native/file-index/pinyin.go`）：首字母按「逐字读音集合」存（重 → `zct`，因此 `cq` 与 `zq` 都能命中「重庆」），全拼取库默认读音。查询是纯 ASCII 字母且长度 2–24 时才启用，四级优先：整名首字母（700）> 首字母前缀（680）> 全拼子串（640）> 跳字首字母（560），全部落在名字通道内、路径命中（400/250）之上，不改动既有名字/路径分级。已知边界：全拼不覆盖异读（`chongqing` 搜不到「重庆」，`cq` 可以）、内容检索不参与拼音、`FileSystemService` 扫盘兜底路径**没有**拼音（sidecar 不可用时行为与今天一致）。
- **渲染层会话标题拼音（与 sidecar 同字典）**：侧栏「搜索会话」是渲染层本地过滤（拿不到 file-index 索引），所以拼音键在渲染层算：`src/renderer/src/utils/pinyinSearch.ts`（纯函数 + 按标题缓存）消费**生成物** `src/renderer/src/utils/pinyinTable.ts`（26k 条，243 KiB）。表由 `native/tools/pinyin-table`（同一本 go-pinyin 字典）通过 `npm run gen:pinyin-table` 生成，**禁止手改**；升级 go-pinyin 后必须重跑并提交生成物，`tests/pinyinSearch.test.mjs` 会钉住条目数量级与关键映射（中/用/查）。分级分数与 sidecar 逐值一致（整名 700 / 前缀 680 / 全拼 640 / 跳字 560），命中只决定「留下」不重排——侧栏搜索的顺序必须与侧栏树一致。装配点在 `SidebarContent`：项目项与会话项分别 `pinyin: pinyinKeys(projectTitle|sessionTitle)`，漏喂这一行不会报错、只是拼音静默搜不到，靠 `tests/morphingSearchFilter.test.mjs` 的源码契约兜住。
- **内容扫描边界（硬性）**：文本扩展名白名单 + 已知文本文件名（Makefile/Dockerfile/.env/README…）；跳过忽略目录（与 `FileSystemService` 的 `ignoredNames` 同源，改一处必须改两处）、二进制探测（头部含 NUL 即跳过）；单文件默认 1MiB、单次查询总扫描 64MiB 字节预算，超限截断并回传 `truncated`；片段前后各截 80 字符且单行只保留前 3 条命中。
- **降级链（fail-open）**：IPC 侧 `files:search-content` 在「没有 sidecar / 未就绪 / 异常」时返回 null，渲染层不渲染内容分区（名字结果照常返回）；`files:search`（名字）在 sidecar 不可用时回退既有 `FileSystemService.searchNames` 目录扫描，行为与今天一致。
- **WSL**：WSL 项目不进索引（宿主 Go 进程读 UNC 不可靠），`files:search-content` 对 WSL 项目直接不启用（返回 null），名字搜索保持原样。
- **构建链**：`npm run build:file-index`（fail-open，Go 缺失/构建失败只告警 exit 0）；`scripts/dev.js` 自动构建；`package.json` 的 `build` 链与 `extraResources`（`resources/file-index/bin` → `file-index`）；`.gitignore` 忽略产物只留 `.gitkeep`；`native/file-index/go.sum` 必须入库（拼音依赖），三平台 workflow 的 `FILE_INDEX_OS/ARCH` env + `cache-dependency-path` 含该 go.sum + `go -C native/file-index test ./...`。
- 测试：`tests/fileIndexService.test.mjs`（宿主协议生命周期）+ `tests/fileSearchContentChain.test.mjs`（IPC 三处同步/降级/渲染层接线/拼音依赖入库源码契约）+ Go 侧 `native/file-index/*_test.go`（名字排序/模糊匹配/拼音分级与异读/内容扫描/预算截断/片段）。

## 二进制文件预览（Office / 音视频 / ZIP）

- **路由**：`src/renderer/src/utils/binaryPreview.ts` 的 `getBinaryPreviewKind()` 按扩展名给出 `docx | spreadsheet | archive | audio | video`，未命中仍走「二进制文件不支持编辑」；`FileDiffViewer` 是唯一调度点。新增格式只改这张表 + 对应 lazy 预览器，不要在多个组件里各判一次扩展名。
- **渲染分工**：图片/PDF/音视频由 `FileDiffViewer` 自己读 base64 → Blob URL（`<img>/<iframe>/<audio>/<video>`）；docx/xlsx/zip 交给 `components/app/preview/BinaryFilePreview.tsx`，它自己按类型读盘再把字节传给子预览器。父层不替子预览器预读，避免同一份二进制读两遍。
- **依赖与首屏**：`docx-preview`、`@e965/xlsx`、`fflate` 三个解析库全部经 `React.lazy` 分包，只在内置预览真正打开时加载。xlsx 用 `@e965/xlsx@0.20.3`（SheetJS 0.20 的 npm 镜像，`dist` 与官方 CDN 包逐字节一致；npm 官方 `xlsx` 停在 0.18.5 且含 CVE-2023-30533），不要改回 `xlsx`。
- **大小上限**：`BINARY_PREVIEW_MAX_BYTES` 定义在 `binaryPreview.ts`（docx/xlsx 32MiB、zip 64MiB），超限由主进程 `FILE_TOO_LARGE` 前缀 + `fileLoadErrorMessage` 转文案；改上限必须同时确认 `files.readBase64` 的默认上限（`filesIpc.ts` 的 `MAX_BINARY_PREVIEW_BYTES`）。
- **安全边界**：docx 内容不可信——渲染后必须剥掉 `a[href]/target`、只保留 `data:/blob:` 图片并拦截点击（`DocxPreview.tsx` 的 `sanitizeRenderedDocx`）；zip 只用 `unzipSync` 的 `filter` 读中央目录（返回 false 不解压）；xlsx 只渲染文本网格，不求值公式。新增预览器同样按「文档不可信」处理。
- **CSP**：音视频 `<audio>/<video>` 用 Blob URL，所以 `src/renderer/index.html` 的 `media-src` 必须含 `blob:`；只加 `img-src` 不够（浏览器按资源类型分别校验）。
- **明确不支持**：旧版 `.doc`（OLE）、`.pptx`、`.rar/.7z` 等——扩展名不在路由表里就显示原提示，不要为了「全覆盖」引入重型库。
- 测试：`tests/binaryPreview.test.mjs`（扩展名分类/MIME/base64 解码/lazy 分包/CSP/docx 外链剥离/右键菜单与 i18n 键存在性）。

## 会话数据面 sidecar（session-store，Wave 1 骨架 + Wave 2/2b 条目表默认开）

- **定位**：同一份 pi 会话 JSONL 现在被四套 TS 各自解析（`SessionScanner`/`SessionCatalog`/`SessionHistoryReader`/`usageStats`），这是 `docs/archive/plans/session-data-plane-plan.md` 要收口的对象。Wave 1 交付骨架（Go 侧快照 + 行边界增量扫描、宿主客户端、构建/CI/装配登记），Wave 2 补上 `get-index`（行级条目表）并接到 `SessionHistoryReader`，Wave 2b 把条目表落盘后**收益门禁通过 → `settings.sessionStoreEnabled` 默认开**（置 false 即回退纯 TS 逐行解析；见计划 §8.11：重启后首次打开 19–31MiB 会话 14–20ms，TS 冷建表 99–188ms）。
- **条目表落盘（Wave 2b，改格式必须升 `tableFileVersion`）**：`<userData>/session-store/tables/<sha1(小写 slash 路径)>.table`；首行 header JSON `{version,path,size,mtimeMs,endsWithNewline,lastEntryId,oversizedLines,entryCount}`，其后每行一个 `displayEntry` JSON。复用条件与内存缓存同口径（`size`+`mtimeMs` 都相等）；只变长且上次停在换行边界 → 读旧条目 + `scanTableFrom(start)` 只解析尾部；否则单文件重扫。目录上限 256 文件 / 512MiB（按 mtime 淘汰，永不删当前写入的那个），单表 32MB 超限不落盘；写盘 `.tmp` + rename，失败只 log（加速器，失败不影响可用性）。**两种复用命中前都必须过 `verifyTableBoundary`（`tablepersist.go`，`tableFileVersion = 4`；v4 补充子代理候选事件索引、v3 补预览投影，各有兼容失效重建）**：按 `offset/byteLength` 回读首/末条目字节比 `id`（超长行只读 64KiB 前缀），不符即丢弃命中、全量重扫覆盖落盘——版本键看不出「文件被整份重写后恰好更长」，那会让尾部增量从旧 `size` 处错位、`parentId` 链在断点截断，表现就是「只剩最后几轮、没有『加载更多』」且重启不自愈（issue #392）。残留取舍：同长改写且首/末条未变的中段改写仍可能误命中（与 TS 侧 `appendIndexFromTail` 首/末探针一致）。
- **快照口径（改这里必须同步改两侧测试）**：`<userData>/session-store/state.bin`（JSON，`formatVersion = 1`，单文件多条记录，先写 `state.bin.tmp` 再 rename 原子替换，与 `snapshotFormatVersion` 常量同源）。每文件记录 `{path,size,mtimeMs,entryCount,hasCompaction,endsWithNewline}`：`size` **只会推进到最后一个完整行**（末尾残行不入账），`entryCount` 是带 `id` 的完整行数（**行口径**，未做身份去重），`hasCompaction` 是文件里出现过 `compaction` 行（**文件口径**）。Wave 2 接真实时条目表时需升 `formatVersion` 并补去重。
- **增量前提（性能核心）**：只有「`size` 变大 **且** 上次记录以换行结尾（`endsWithNewline`）」才从 `prev.size` 开始尾扫；其余（变小/mtime 变但 size 同/上次残行结尾/无记录）一律全量重建。**换行结尾的判断不能省**（打开前尾部就是半行时接着扫会把半行当整行固化）。
- **扫描口径**：只收 `*.jsonl`（大小写不敏感），跳过 `.pideck-archive` 与 `subagent-artifacts` 目录（成品归档/子代理产物不是可读会话，与 TS 侧一致），深度≤ 32，同路径去重；单行 ≥ 64MiB 时只用一个 64KiB 前缀探 `id`/`compaction`（与 `src/main/sessions/jsonlLineStream.ts` 的 `MAX_JSONL_LINE_BYTES` 同口径），不会 OOM。
- **与三个兄弟 sidecar 的差异（勿盲改）**：roots **不进 spawn 参数**（`spawnFn(binaryPath, args)`，`args = [statePath]` 或 `[statePath, tablesDir]`），而是 `list-files {roots}` / `refresh {roots}` 的逐请求字段——快照按绝对路径分键，换 roots 不重启进程也不丢未变更文件的复用记录（解决了计划 §8.8 Q1）。
- **fail-open**：二进制缺失/启动失败/boot 超时/协议版本不符/请求超时全部返回 `{ ok: false, reason }`，调用方回退 TS 解析；sidecar 永不抛异常。装配在 `src/main/index.ts`（`new SessionStoreService({...})` + `quitCleanup.register("session-store")`）；`settings.sessionStoreEnabled`（**默认 true**、无 UI，置 false 即回退）= 读取路径总闸；装配处据此决定是否预热 sidecar（不预热则「只在已就绪时问」的读者路径不会生效）。二进制已进 `extraResources`（`resources/session-store/bin` → `session-store`）。
- **构建链**：`npm run build:session-store`（fail-open，Go 缺失/构建失败只告警 exit 0），产物 `resources/session-store/bin/session-store(.exe)`（`.gitignore` 忽略，只留 `.gitkeep`）；`scripts/dev.js` 自动构建；三平台 workflow 的 `SESSION_STORE_OS/ARCH` env + `go -C native/session-store test ./...`。
- **实测（本机 889 文件 / ~595MiB）**：首建全量扫 `indexMs = 7224`（端到端 7.26s，快照 221KB）；快照命中二开 `indexMs = 40`/`bootMs = 2`（端到端 65ms）。对照 TS 侧首屏 699ms（只读每文件前 1MiB）——**冷启慢一个量级、复用后快 ~17×**，所以 Wave 2 只能把它接到「重复读」路径（打开会话/读窗口），不能接到首屏清单扫描。
- 测试：`tests/sessionStoreService.test.mjs`（宿主协议/超时/降级/roots 逐请求/`get-index`/`tablesDir` argv）+ `tests/sessionStoreChain.test.mjs`（装配/构建/CI/开关/`tablesDir`/extraResources 源码契约）+ `tests/sessionStoreIndexParity.test.mjs`（同一文件、native reader vs sidecar reader 的公开 API 输出逐字段相等；残行/坏形状/抛错回退）+ Go 侧 `native/session-store/{store_test.go,table_test.go,tablepersist_test.go,parity_test.go}`（复用/尾扫/残行/变小重建/压缩粘滞/忽略目录/快照损坏/巨型行/条目表镜像/落盘复用与淘汰/整份重写与旧版本号丢弃）。

## Go sidecar 宿主客户端（共享传输层）

- **唯一实现**：`src/main/sidecar/GoSidecarClient.ts`。`SessionIndexService` / `FileIndexService` / `SessionStoreService` / `XueIndexService` 全部继承它；**禁止再复制 NDJSON 行泵、boot 计时器、pending Map 或进程身份核对**。
- **基类负责**：spawn、boot 超时、ready 协议版本校验、请求 id 配对、请求超时、stdout 单行上限、stderr 尾部、迟到响应丢弃、stdin 管道错误、dispose 结算、`isReady` 同步三态、复用键变化重启。任何失败一律 `{ ok: false, reason }`，不抛异常。
- **子类只提供差异**：`name`、`resolveBinaryPath`、`spawnFn`（测试注入）、`timeouts` 默认值、`maxLineChars`、`messages`（各服务文案）、`onReady`（日志/诊断字段）、`logStderr` / `writeFailureLogLevel`（保留原行为）。进程复用键与 spawn 参数由子类的 `ensureChild` 传入 `ensureReady(key, args)`：session-index/file-index 用 roots 签名，xue-index 用 dbPath，session-store 用常量键 + 逐请求 roots。
- **新增 sidecar 的接线**：继承基类 + 在 `ensureChild` 里做业务前置校验（空 roots/path → `not-ready`）+ 只发本服务的命令帧；`ready` 附加字段通过 `onReady` 或 `getReadyFrame()` 读取，不参与生命周期判断。测试至少覆盖：ready 握手、复用键变化、boot/请求超时、协议版本不匹配、进程退出、dispose；共享层边界由 `tests/goSidecarClient.test.mjs` 兜底（非法行、stdout 溢出、stdin 错误、运行期协议漂移、写入抛错）。
- **结果类型**：各服务的 `*FailureReason` / `*CallResult<T>` 是 `GoSidecarFailureReason` / `GoSidecarCallResult<T>` 的别名；新增失败原因先改基类并在四个服务的测试与调用方确认。

## 远程 SFTP 执行器（SFTP-0 原型）

- **不是常驻 Go sidecar**：`native/remote-sftp` 每个传输任务启动一个进程，stdin 只收一个有界 JSON 请求，stdout 只发 NDJSON progress/result；任务结束即退出。因此它**不能硬套** `GoSidecarClient` 的 ready/pending Map/复用键生命周期。若未来改成常驻多路复用，才需要重新对齐共享传输层规则。
- **唯一路由**：宿主只接受已由 `SshVerifiedConnection` 验证的 `PinnedSshInvocation`；`SshCommandBuilder` 的 `ssh-sftp` 负责 `-T -s -- <host> sftp` 并保留全部 host pin、ProxyJump、identity/askpass 与严格 host-key 选项。禁止 renderer 传 SSH argv、凭据或绝对远端路径。
- **当前数据面**：`RemoteSftpAdapter.ts` 负责请求/结果校验、进度转发、超时/取消/进程树清理（POSIX 进程组、Windows `taskkill /T /F`）；Go 执行器负责 root realpath、父链 symlink 拒绝、流式上传下载、临时文件、错误码和 NDJSON。当前没有 IPC、项目服务或 renderer 接线，生产文件操作仍走既有 helper/versioned 路径。
- **未冻结项**：标准 SFTP rename 不具备可移植 no-clobber/原子提交语义，当前上传结果明确 `atomicRename: false`，rename 回包丢失映射为 `SFTP_REMOTE_COMMIT_UNKNOWN` 且不自动重放；在 SFTP-1 证明版本化提交前不得开放写口。`ReadDir` 仍会先在远端收齐整目录，SFTP-2 才替换为有界目录页；路径检查不是 fd 锚定，不能宣称等价于 helper 的路径替换防护。
- **构建链**：`npm run build:remote-sftp`（fail-open）→ `resources/remote-sftp/bin/remote-sftp(.exe)`；`package.json` 的 `build`/`extraResources`、`scripts/dev.js` 与三平台 workflow 均接入；`native/remote-sftp/go.mod` 固定 Go 1.26、`go.sum` 必须入库。
- **测试**：Go 侧 `native/remote-sftp/*_test.go` + `tests/remoteSftpAdapter.test.mjs` + `tests/sshCommandBuilder.test.mjs` + `tests/sshVerifiedConnection.test.mjs`；Linux 远端硬门禁包含后三者。真实 SSH/Electron、断网、扩展差异和吞吐仍未验收，详见 `docs/remote-sftp-evaluation.md` §1.1。

## 出网传输（modelHttp 统一层）

- **两个入口，按响应形态选**：
  - `modelHttpRequest(url, { method, headers, body, timeoutMs, maxBytes, proxyTarget, signal })` → `{ status, statusText, raw, truncated, header() } | { error: "timeout" | "network", detail }`。只负责「要一份 JSON/文本」，正文按 `maxBytes` 截断（`bounded.ts`，truncate 语义），**拿到任意 HTTP 状态码都算成功分支**，3xx 不跟随（`redirect: "error"`，带凭据的请求不许被带去第三方域）。原始异常文本只在 `detail` 里给日志与网络故障分类用，**不得回传渲染层**（message 可能裹挟 URL 上的 key）。
  - `modelHttpFetch(url, init)` → 原生 `Response`。给需要 `FormData` multipart、二进制响应体、或自己读正文与控制错误的调用点（生图 / 生视频 / 语音转写）。错误原样抛出，分类留在调用点。已实测 Electron `net.fetch` 支持 FormData + Blob（boundary 正常）、响应体可 `getReader()` 流式读、`AbortSignal.timeout` 抛 `TimeoutError`。
- **为什么不能直接写全局 `fetch`**：那是 Node 的 undici——不读系统代理、不读桌面 session 代理、不用 Chromium 根证书库，代理环境下境外 API 挂到超时且只抛含糊 `AbortError`。反向的例外：`WhisperServerPool`（本地 whisper-server）与 `WebStaticAssets`（本机 vite dev server）这类**本地** HTTP 必须继续直连，别「顺手统一」进代理栈；`WhisperRuntimeManager` 例外中的例外——它只管本地文件落位，唯一外网请求（GitHub Release 摘要）在境外，所以那个函数走统一层。
- **Cookie 头走 `net.request`，不是 `net.fetch`**：fetch 规范里 Cookie 是 forbidden header，手动设置会被静默丢弃（火山 `POST /api/wallet/summary` 实测 curl 200 / net.fetch 401）。`modelHttpRequest` 内部按 `hasCookieHeader()` 自动分流，调用点不用关心。
- **显式代理三态 `proxyTarget`**：`follow`（默认，跟随全局 session）/ `on`（`mode:"fixed_servers"` + `proxyRules`/`proxyBypassRules`）/ `off`（`mode:"direct"`）。on/off 用独立内存 session `pideck-config-proxy` 临时设代理，**不动全局代理开关**——那是用户手动控制的，改全局会影响在跑的会话流量。
- **非模型的主进程出网也用同一层**：pi CLI 更新日志（jsDelivr / unpkg / GitHub raw 三个**境外** CDN，`PiChangelogService` 构造参数 `deps.fetchImpl`，缺省 `modelHttpFetch`）、扩展目录页（`piPackageCatalog.getPiPackageCatalog` 的 `fetchImpl` 是**必填参数**，靠编译期强制调用方注入，不保留全局兜底）。两处旧实现都是全局 `fetch`：代理环境下 changelog 会静默降级成「在浏览器查看」，目录页直接挂到超时并报「商店加载失败」。
- **守卫**：`tests/modelHttp.test.mjs` 锁分流/超时/取消/截断/代理三态，并静态断言生图、生视频、语音转写、火山 ASR、pi 更新日志的缺省实现是 `modelHttpFetch`（防退回全局 `fetch`），断言目录页 `fetchImpl` 必填且无 `?? fetch` 兜底，同时断言 whisper 本地链路不经统一层。

## 内置技能的版本隔离

- `~/.pi/agent/pideck-skills` 可能由 Electron、Lite 和 V2 共用。Electron 的 `SkillManager.getBundledSkillLoadPaths()` 与技能列表必须共同按 `BUNDLED_SKILLS` 中 `location: "pideck-global"` 的清单过滤，不能把目录下所有技能视为 Electron 内置技能；只排除退役名单也会串载其他版本。
- 其他版本的技能目录原样保留；用户主动放进 `~/.pi/agent/skills` 或 `~/.agents/skills` 的技能仍按通用目录规则发现。共存、禁用、列表来源及文件保留回归见 `tests/bundledSkillIsolation.test.mjs`。

## 技能商店安装链路（net.fetch 搜索 + spawn 进度 + 代理 env 注入）