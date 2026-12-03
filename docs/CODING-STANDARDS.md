# PiDeck 代码与测试规范

实现前核对所属包和状态所有者。验证时按受影响的包、调用方和目标选择命令。[架构说明](../ARCHITECTURE.md) · [本地验证分级](../CONTRIBUTING.md#local-verification)

## Go 实现

- 用 `gofmt` 格式化改过的文件。导入按标准库、第三方模块、`example.com/pideck/...` 分组。标识符遵循 Go 命名惯例，标识符和注释使用英文。注释说明原因、所有权和不变量。
- 按职责拆分文件，类型与小型辅助函数留在所属包。仅在其他包有使用者时导出。包注释说明契约和状态所有权，避免全局可变状态。[包和文件组织](../ARCHITECTURE.md#package-and-file-organization)
- 优先复用同类实现和现有注册表。单个调用点采用直接实现，有第二个实际使用者时再提取接口或公共机制。`ui_*.go` 负责构建界面，领域逻辑、协议解析和文件操作放在各自的所有者中。
- 用 `errors.Is` 和 `errors.As` 分类错误，用 `%w` 包装并传递原因。界面通过 `a.toast(...)` 或对话框呈现失败，提示文案使用 `apptext.T`。命令行原始错误保留原文。
- 子进程和网络调用将 `context.Context` 放在首个参数，允许取消并设置明确超时。跨 goroutine 传递切片时交接独立副本。锁保护共享内存，在 I/O 前释放。
- 在实际使用处校验外部路径、请求凭据和输入大小。项目文件操作确认解析后的路径仍在项目目录内。诊断使用 `diagf` 或诊断环，排除凭据、会话正文和完整用户路径。

## 持久化与兼容

- 通过所属存储层写入持久化数据，在同目录写临时文件后重命名。工作台使用 `writeFileAtomic`，凭据文件指定 `0o600`。拖动、缩放等高频操作在结束后持久化。[原子写入实现](../internal/workbench/store_atomic.go)
- 大会话按文件大小和修改时间缓存，文件追加时只读新增尾部。会话目录与 ACP 投影的所有权由架构说明约束。[状态与并发](../ARCHITECTURE.md#state-and-concurrency)
- 保护 pi RPC 的 JSONL、ACP 的 JSON-RPC、`models.json`、`auth.json`、`settings.json`、`internal/remotewire` 的 JSON、`config.json`、插件清单 v2、主题文件、`tasks.json`、`favorites.json`、`acp/presets.json` 和 `trash/`。在读取适配层兼容不同版本的外部 CLI 字段，写出时遵循相应协议。`usageProbeDecodeJSON`启用`UseNumber`，将其结果回填编辑字段时同时处理`json.Number`与`float64`；用真实配置的读取、编辑及保存检查原数值和未知字段保留，见[模型高级设置回归](../internal/workbench/provider_model_advanced_layout_test.go)。
- 经确认的格式变更使用明确版本并提供迁移与坏文件降级测试。应用配置使用 `configVersion`。[配置迁移](../internal/workbench/config_migrate.go)

### 设置与持久化文件

- 新增设置同步 `config.go` 字段、`appSettingFields` 的类型与默认值及范围、`settingsIndex` 的搜索入口、设置页和用户指南。通过 `config_migrate.go` 处理需要迁移的旧值，验证旧配置缺少字段时能读到正确默认值。[用户指南的设置说明](USER-GUIDE.md#设置)
- 新增持久化文件时明确设置包中的收录范围、诊断包的脱敏方式，以及损坏时的降级行为，并更新数据说明。默认把损坏的数据视为空，应用继续启动。[设置包实现](../internal/workbench/backup.go) · [整理数据](USER-GUIDE.md#整理数据)

## UI

- 在 `ContentFunc`、`StyleFunc`、`When`、`Count` 等响应式回调中读取应随状态更新的信号。构造函数中的 `Get()` 只捕获一次值；仅影响局部布局的窗口尺寸、弹层宽高计算放进控件自己的 `StyleFunc`，避免父 `Dynamic` 订阅窗口尺寸后重建输入子树。尺寸相关输入回归使用真实 `Root`，连续缩放后检查输入节点ID、草稿、焦点与继续输入，见[窗口缩放回归](../internal/workbench/composer_resize_test.go)。处理函数需要避开依赖时使用 `Untracked()`。[状态与并发](../ARCHITECTURE.md#state-and-concurrency)
- 异步任务按状态所有者绑定取消生命周期。工作台中属于应用的已接受操作使用构造时保存的 `a.lifetime`，发布结果仍通过 `a.cx.Post` 并核对会话、路径或存储身份；页面请求由页面作用域取消。`cx.Context()` 返回当前活动作用域，事件回调中临时取得的上下文可能随菜单或响应式子树销毁。相关回归在子作用域中启动任务后销毁该子树，验证应用操作继续且退出／身份变化仍能丢弃结果，见 [应用任务回归](../internal/workbench/app_task_lifetime_test.go)。
- 用会话、轮次、工具调用或步骤的稳定 ID 作为有状态控件的键。展开和选中状态随领域对象。可交互控件提供 `TestID` 或稳定 `Label`，修改已有标识时保持测试契约。仅 SVG 随状态变化时，使用 `ui.IconOf` 或 `SVGFunc` 更新图形，保留按钮节点；连续键盘切换后检查同一节点仍聚焦，见[概览会话操作回归](../internal/workbench/overview_session_layout_test.go)。
- 文本、尺寸、颜色和格式化使用 `apptext`、`viewkit` 与主题。行宽、字号和行高沿用现有设置项。[字体与排版](TYPOGRAPHY.md) · [主题](THEMES.md)
- 行内、密集行以及 9.5–17 px 的图标使用 `nsgo/icons/lucide`，名称前的品牌标记使用 `viewkit/brands`：有绘图库支持的上游彩色资源时保留原始填色与渐变，黑白 Agent 标记随主题前景色适配，禁止为区分 Agent 自行指定替代品牌色。Windows 原生截图中 `nsgo-icons-kubai` 在 14–20 px 下识别困难，仅在 48 px 及以上的独立主视觉场景重新评估。
- 长列表使用已有的窗口渲染、扩窗和加载更多模式。纵向滚动区域在滚动内容内侧为覆盖式滚动条留出右边距。新增或修复的独立内容容器使用 `viewkit.PanelInset`（16 点），已有足够留白时沿用。经过 `Tooltip` 等包装的长文本，其外层也设置 `FlexShrink: 1` 和 `MinWidth: core.Pt(0)`。回归在窄栏和实际溢出内容下断言行末控件的右边界位于视口右边界减留白以内。
- 表单的独立错误滚动区同时设置随字号增长的一行最小高度及最大高度，避免只限高后被其他内容压扁。真实保存失败回归检查至少一行完整可读、全文末端可达，且编辑正文和重试动作仍可用，见[模型保存失败回归](../internal/workbench/provider_model_failure_layout_test.go)。
- 浏览器 webview、CUA 桌面注入和视频壁纸等平台能力先在 NSGo 侧确认，再实现应用调用方。[仓库的 NSGo 技能](../.pi/skills/nsgo/SKILL.md)

### 国际化

- 用户可见文本使用 `apptext.T("中文源文本")`，按完整语句翻译。新增或修改键时同步 `internal/apptext/locales/` 下的 `en-US`、`zh-TW`、`ja-JP`、`ko-KR`、`ru-RU`、`fr-FR`。pi 和 ACP 的原始报错原样展示。
- 修改应用文案或译文时运行 `go test ./internal/apptext -count=1`。`TestTranslationCallsCovered`、`TestVisibleStringsTranslated`、`TestToastTitlesTranslated` 和 `TestToastDetailsTranslated` 守护文案覆盖与一致性。[文案守护测试](../internal/apptext/visible_test.go)

## 扩展点

在已有扩展点中注册新能力。已发布的命令 ID、设置键、插件 ID、事件名、远程路由和 `TestID` 保持稳定。改名时一并提供兼容或迁移。

| 改动 | 所属入口 | 同步内容 |
| --- | --- | --- |
| 命令 | `internal/workbench/commands.go` 的 `builtinCommands()` | 图标、分组、可用条件 `When` 和适用键位 |
| 键位 | `internal/workbench/keybindings.go` 的 `defaultKeybindings()` | 已存在的命令 ID 和冲突检查 |
| 设置 | 应用配置与设置页 | [设置与持久化文件](#设置与持久化文件) |
| 主题与配色 | `internal/workbench/addon_themes.go`、`addon_palettes.go`、`addon_appearance.go` | 角色色、token、浅色与深色的对比度 |
| 插件贡献 | `plugin.json` 的 `contributes` | `commands`、`themes`、`keybindings`、`settings`、`hooks`、`agents` 的声明，行为限定在填提示词、执行内置命令、开链接和切主题等已支持的声明式动作 |
| 事件 | `internal/workbench/events.go` | 常量与订阅者、文档、hook 引用和防递归 |
| ACP 预设 | `internal/workbench/acp_presets.go` | 安装元数据、官网链接与启动参数 |
| 会话导入源 | `internal/sessionimport/source.go` 注册，单独实现转换器 | 测试 fixture、`PIDECK_V2_IMPORT_*` 覆盖和用户文档中的来源说明 |
| 远程 API | `internal/remotewire` 的 DTO 与 `internal/workbench/remote_http.go` 路由 | 客户端调用、令牌校验与[远程 API 文档](REMOTE.md) |
| 文案 | `apptext.T` 与六份译文 | [国际化](#国际化) |
| 共享显示逻辑 | `internal/viewkit` | 两个宿主的调用方与包边界 |

- 现有扩展点容纳不了需求且有第二个使用者时才新增机制。机制须支持声明、校验与按项降级，单个坏条目不影响启动。
- 新后端沿用 ACP 的投影路径 `wire → domain → UI`。在适配层处理后端差异，让 UI 消费统一状态，出站保持各自协议。

## 测试

| 改动 | 回归证据 |
| --- | --- |
| Bug 修复 | 先写能复现问题的测试，再验证修复后通过 |
| 新增或变更行为 | 从正常入口验证行为。新增命令、设置、导入源或远程路由覆盖成功和拒绝或降级路径 |
| 外部格式变更 | 覆盖旧文件迁移与坏文件降级 |
| 新增包或改依赖边界 | 同步架构表和 `internal/architecture/structure_test.go`，跑架构守护测试 |
| 文案、生成物和机械调整 | 选择与改动风险对应的检查。文案变更跑 `internal/apptext` 的守护测试 |

- 纯逻辑测试放在同包的 `*_test.go`，同类输入按表驱动。测试名写明保护的行为，失败信息给出实际值和期望值。
- 包内集成使用 `t.TempDir()` 和 `PIDECK_V2_HOME` 隔离数据。用例独立于其他测试的执行顺序、真实网络、系统通知权限和用户配置。驱动真实 pi 的端到端测试使用 `requirePi(t)` 检查 CLI 前置条件。
- 无头 UI 以 `nsgotest.Start(t, Root, nsgotest.Size(...))` 启动。选择器优先使用 `id:<TestID>`，其次使用 `text:` 或 `role:`。使用 `nth=` 前确认匹配列表与顺序。
- 用 `app.Settle()`、`WaitFor`、`WaitUntil` 等待条件，用 `Advance` 推进手动时钟。异步文件 I/O 和进程独立于手动时钟，settle 应用直到结果可见。设置 5–30 秒的等待上限并提供有意义的失败信息。
- 已知会重排的控件交互可有限重试并说明原因。弹框输入框前有异步加载的列表时，把列表放进独立的 `core.Dynamic`，测试等第一项出现后再输入，避免跨帧 `Type` 丢字符。
- 失败后保留有效断言，复现并定位根因。禁止通过猜测性 `time.Sleep`、放宽超时或跳过测试掩盖失败。测试替身应表达用例涉及的失败行为，优先覆盖边界和失败路径。
