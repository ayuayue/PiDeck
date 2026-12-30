# PiDeck NSH 测试基建

本文说明新版 PiDeck（`nsh-app/`）的测试分层、统一入口、E2E 操作测试驱动和新增用例约定。
目标：后续每加一个核心功能，都能用**可复用的操作测试**验证真实用户路径，而不是只测孤立函数。

## 测试分层

| 层 | 位置 | 运行方式 | 负责什么 |
| --- | --- | --- | --- |
| Rust 核心单测 / 路由操作测试 | `nsh-app/ext/pideck-core/src/*.rs` 的 `#[cfg(test)] mod tests` | `cargo test --manifest-path ext/pideck-core/Cargo.toml` | 数据只读兼容、工作区/会话/项目状态、设置不变量、Git、文件、索引、导入、历史、ACP、模拟更新 |
| NSH 无头 UI / E2E 操作测试 | `nsh-app/*.test.tsx`（`App` / `Palette` / `Features` / `E2E`） | `nsh test [路径]` | 真实渲染树上的点击、输入、快捷键、弹窗、异步状态、文本与可访问性标签断言 |
| 真实窗口手测 / 截图 smoke | `nsh run` + 临时截图脚本 | 手工执行 | 原生窗口、托盘、文件选择器、真实 pi/ACP 进程等无头覆盖不到的部分 |

统一入口按 **check → rust → ui** 串行执行（避免 `nsh test` 与 `cargo test` 同时争抢 `.nsh/rust/.describe.lock`）：

```powershell
cd nsh-app
node scripts/test.mjs                  # 全量：nsh check + cargo test + 全部 *.test.tsx（输出 JUnit）
node scripts/test.mjs --only ui        # 只跑无头 UI/E2E
node scripts/test.mjs --only rust      # 只跑 Rust
node scripts/test.mjs --filter "设置各分类"   # 名称过滤（Rust 取第一个过滤串，UI 支持多次）
node scripts/test.mjs --list           # 查看阶段与发现的测试文件
```

- UI JUnit 默认写到 `nsh-app/.nsh/test/junit.xml`（已被 `.nsh/` 忽略）。
- CI：`.github/workflows/ci-nsh.yml` 在 `nsh` 分支 `nsh-app/**` 变更或 PR 时运行同一入口，并上传 JUnit 制品。
- 环境变量：`NSH_BIN` / `CARGO_BIN` 可覆盖可执行文件名；脚本会自动把 Windows 的 `%LOCALAPPDATA%\nsh\bin` 等常见目录补进 `PATH`。

## E2E 驱动层（`nsh-app/testing/e2e.ts`）

所有端到端测试使用统一夹具 `ui/ShellPreview.tsx` 和统一驱动：

```ts
import { e2eTest } from "./testing/e2e";

e2eTest("用户旅程名称", async (d) => {
  await d.openScope("项目");
  await d.waitText("客户端");
  await d.tap("编辑分组 客户端");
  await d.clear("客户端"); // 已有值时按当前值定位输入框
  await d.type("例如：工作项目、客户端、后端服务", "新名称");
  await d.tap("保存分组");
  await d.waitNoLabel("保存分组");
  await d.waitLabel("编辑分组 新名称");
});
```

驱动提供：

- 等待：`waitText` / `waitNoText` / `waitIncludes` / `waitNoIncludes` / `waitLabel` / `waitNoLabel`（默认 4000ms，失败信息附带步骤名与当前屏幕文本）。
- 操作：`tap(label)`（按 `accessibilityLabel`）、`press(selector)`（裸选择器，如抽屉标签 `Git`、`上下文`）、`type(placeholder, text)`、`clear(selector)`、`submit`、`key("mod+k")`、`rightClick(selector)`。
- 常用路径：`openScope("活动"|"聊天"|"项目")`、`openSettings()` / `closeSettings()`、`openDrawerTab("文件"|"Git"|"上下文")`。
- 断言：`expectText` / `expectNoText` / `expectIncludes`、`clipboard()`；诊断：`step("阶段名", ...)`、`snapshot()`。
- `e2eTest(name, body, options)` 自动打开夹具、等待首屏（`Alpha` / `重构 PiDeck`）、统一 45s 超时；每条用例运行在独立无头引擎上，夹具模块状态互不影响。

现有用例：

- `App.test.tsx`：Ink Workbench 设计令牌、格式化辅助函数、主工作台综合流程（快捷键、模型选择、文件预览、pi 流式对话、内容搜索、分页历史、三区导航、添加目录/分组、旧 ACP 只读）。
- `Palette.test.tsx`：命令面板过滤。
- `Features.test.tsx`：ACP 审批 → 设置/预设 → 会话导入 → ACP 发现导入 → Git 分支/丢弃/提交 → 项目重命名/固定/移除；会话重命名/归档/恢复/删除；会话复制（生成副本并保留历史）、HTML 与 Markdown 导出（自动复制导出路径）、消息级复制（用户消息/助手纯文本正文）与从助手消息分叉（新会话只保留截至该消息的历史并自动打开）；会话内搜索（Ctrl+F 打开、`1 / 2` 命中计数、下一个/上一个循环、清空后无匹配、关闭按钮与再次 Ctrl+F/头部按钮开关）；Git 新建分支与全部丢弃；Git 远程同步；模拟应用更新完整状态机；会话右键菜单（禁用态、复制路径、固定、重命名、归档/恢复、审批中停止回答、关闭 Agent、删除确认）。
- `E2E.test.tsx`：导航/抽屉/主题、项目分组生命周期、设置各分类与 ACP 预设筛选/后端切换/索引操作、全局搜索内容命中与空结果、Git diff 暂存/取消暂存、命令面板回车执行。
- `Features.test.tsx`：在设置/ACP/导入/权限/Git 全流程、Git 远程同步、Git 分支/丢弃改动、模拟应用更新、会话右键菜单之外，新增「内置终端多标签与文件自动刷新」用例：打开终端抽屉→执行命令并等待轮询输出→停止（退出码/禁用反馈）→重启→从 shell 选择器新建标签→切换/关闭标签→在终端写入 `auto.txt` 触发后台文件指纹刷新文件树与 Git→关闭最后标签后从空态重建。

## 新增 E2E 用例约定

1. **按用户旅程拆用例**，每个 `e2eTest` 只做一条完整路径；不要依赖上一条用例留下的状态。
2. **优先用 accessibilityLabel**（`d.tap("关闭设置")`），没有标签的按钮/行再退回 `press("README.md")` 或 `press("label:添加 >> nth=0")`。
3. **输入框的 `text:` 选择器会匹配当前值或 placeholder**：
   - 空输入框用 placeholder 定位；
   - 已有内容时先用当前值 `clear("旧值")`，placeholder 才会重新出现，随后再 `type(placeholder, 新值)`；
   - 输入后要清空（如筛选框），用输入的值定位：`clear("gemini")`，不要再用 placeholder。
4. **同名控件歧义**：命令面板里“打开设置”同时有列表项与提示文本时，直接 `d.key("enter")` 执行当前项；弹窗内同名按钮用作用域选择器，例如 `label:设置 >> label:切换主题`。
5. **搜索片段可能省略开头**（`…eta 发布清单`），断言折行的稳定子串（如 `发布清单：构建、代码签名`），不要赌完整标题。
6. **列表行数据要读响应式 accessor**：NSH 的 `Each` 子节点参数可能是初始快照，行内显示应读取 `wb.projects().find(...)` / signal，测试才能捕获重命名/固定后的刷新问题；标题也会被无障碍标签与右键菜单读取时，把标题纳入行 key（如 `sessionRowKey`）强制重新挂载。
7. **夹具即契约**：后端返回字段/路径变化时同步更新 `ui/ShellPreview.tsx`，并在 E2E 中断言关键路径或文案（例如设置页的 `session-index.nsh.json`），防止夹具与真实 Rust 后端漂移。
8. **NSH ContextMenu 的测试方式**：`app.menu()` 对 `ContextMenu` 返回 `null`，菜单项作为普通文本出现在 `app.texts()` 中；用文本判断菜单开合，用 `app.press("菜单文案")` 选择，`app.keyboard.press("escape")` 关闭；点按禁用项会抛出包含 `` `<label>` is disabled `` 的错误，可据此断言禁用态且菜单保持打开。`Clipboard.writeText` 在无头环境需要 `nsh.json` 的 `capabilities.clipboard: true`，用 `app.clipboard()` 校验内容。
9. **失败先看屏幕文本**：驱动会在错误里附带 `屏幕文本：...`，可直接复制其中的文本修正断言或发现真实 UI 回归。
10. **终端输入与快捷键**：终端输入框用 `accessibilityLabel="终端命令输入"`，测试用 `app.paste("label:终端命令输入", { text: "..." })` + `app.keyboard.press("enter")` 驱动；输入框设置 `submitBehavior="submit"`，回车后保持焦点并清空草稿。终端进程已退出时保留草稿（方便重启后重发），所以测试「已退出」提示时应聚焦输入框后直接回车（空回车即可提示），不要在停止状态粘贴命令，否则重启后会把残留文本拼接到下一条命令。观察服务端输出时必须等待与输入不同的输出文本（如夹具 `version` → `PiDeck Terminal Fixture 1.0`），不能只断言本地回显的命令本身。
11. **文件自动刷新用例**：后台 watch 轮询间隔 3 秒；夹具通过终端 `echo hello > auto.txt` 调用 `fixtureExternalWrite` 递增 `filesKey/gitKey` 并给 Git 未跟踪列表加 `auto.txt`。E2E 等待 `文件 auto.txt` 的超时至少 9000ms，之后切到 Git 标签断言 `auto.txt` 出现；不要在测试里主动调用 watch 刷新，否则会绕过真实轮询链路。

## 图片预览回归

- `ImageLightbox.test.tsx` + `testing/ImageLightboxPreview.tsx`：浅/深色下按钮避开原生标题栏，缩放、切图、复制、打开、关闭各自生效；保存成功、取消和失败反馈不关闭预览。夹具切换主题时同时调用 `setColorScheme`，否则原生图标仍沿用旧主题。
- `ImageSave.test.tsx`：保存原始图片字节，按 MIME 提供文件名/扩展名，只写系统另存为选定的路径；取消不写盘，非法数据、超过单次写入上限 8 MiB 或写入失败不报成功。选择路径和写入用注入的 IO 验证，系统另存为/覆盖确认对话框本身仍需手测。
- Windows 原生布局回归：`node scripts/win-isolated-nsh.mjs test --offline --target windows --headless ImageLightbox.test.tsx ImageSave.test.tsx FileLinksAndEditors.test.tsx MessageImages.test.tsx`。
- 跨平台模拟回归：`node scripts/win-isolated-nsh.mjs test --offline FilePreview.test.tsx`。不要加 `--target windows`：原生 target 会覆盖用例的模拟平台，导致 macOS/Linux 文件管理器标签断言失败。

## 分屏编辑器标签回归

- 标签栏的「关闭全部」清空标签、活动项和数量，并收起分屏；原有「收起」只隐藏面板，保留标签。
- 有未保存修改时先确认，取消或 Esc 保留全部标签与编辑内容；选择「放弃修改并关闭全部」才丢弃草稿，不删除磁盘文件。保存进行中禁用批量关闭。
- `EditorPane.test.tsx` 覆盖状态清空、重复关闭、未保存与保存中保护，以及浅/暗主题的真实组件操作；夹具 `testing/EditorPanePreview.tsx` 使用内存文件和真实分栏、编辑器，不读写用户数据。
- Windows 针对性回归：`node scripts/win-isolated-nsh.mjs test --offline --target windows --headless EditorPane.test.tsx`。

## 新增 Rust 路由操作测试

`ext/pideck-core/src/store.rs` 的测试模块已提供 `fixture()` / `state_for()` / `write_fixture()` / `dispatch_in(root, state, route, body)`：

- 所有测试用临时目录隔离 `root`（旧版 PiDeck 数据只读）与 `state`（NSH 独立状态目录），不触碰本机真实数据；
- 用 `dispatch_in` 按前端实际 route 顺序调用，断言返回 JSON 与落盘文件；
- 修改旧版数据的场景要保存 `projects.json` / `session-catalog.json` 前后字节并断言不变；
- 示例：`full_workspace_operation_flow_is_consistent_and_legacy_readonly` 串起「添加本地目录 → 文件树/预览 → 分组/重命名/固定 → 会话重命名/归档/恢复/删除 → 设置更新与路径汇报 → 移除目录/分组 → 旧文件字节不变」。

## 当前门禁基线

- `nsh check`：通过（仅 `nsh-icon` 两条无 API record 提示）
- `cargo test`：39 passed / 5 ignored（ignored 为本机真实数据/真实来源 smoke 与 ACP mock smoke；updater 4 个单测覆盖版本推进、状态机生命周期、通道与偏好、未就绪拒绝安装；terminal 3 个单测覆盖 shell 选择/创建/输入/轮询/退出/关闭、停止与重启保留标签 id、输出分块裁剪与大读量 dropped 标记；watch 1 个单测覆盖文件/Git/会话指纹变化；export 3 个单测覆盖 HTML 转义、思考/工具折叠与空会话，Markdown 代码围栏长度自适应、思考/工具 `<details>` 与工具参数输出；store 的复制/导出用例覆盖复制 pi 文件改写 id、原文件只读、标题覆盖、HTML/Markdown 导出路径与内容、从 `e2` 分叉只保留祖先链、分叉不改原文件与标题覆盖、拒绝非 pi 会话/缺失消息）
- UI/E2E：`App.test.tsx` 3 + `Palette.test.tsx` 1 + `Features.test.tsx` 6 + `E2E.test.tsx` 6 = 16 条通过
- 已通过测试发现并修复：`settings::update_prefs` 仅关闭 ACP 时未把 `defaultBackend` 回退到 `pi` 的配置不变量问题；`ShellPreview.tsx` 设置页夹具索引文件名与真实后端不一致的漂移；会话重命名后侧栏行无障碍标签仍停留在旧标题（复合 key 重新挂载）；待审批权限未计入运行态导致“停止回答”被禁用；终端对聊天项目或无本地目录项目需明确提示“无法打开终端”；无标签关闭后重新创建需把项目终端序号归 1 与后端保持一致；会话头部与右键菜单同时存在“归档会话/复制会话”标签时，已打开的会话会让头部按钮先命中——测试验证复制副本后先切回原会话，再继续右键归档流程；分叉按钮最初用 `hasLiveAgent` 判断禁用，但已连接的空闲会话也返回 true 导致点击无响应——改为只在 `chat.streaming() || chat.preparing()` 时禁用，并在测试中用 `从此处分叉 2` 验证新会话只保留目标消息及之前的历史；会话内搜索定位最初在 effect 中执行 `follow.set(false)` 触发 NSH debug 告警（signal 不应在 effect 中写入）——改为自动跟随 effect 在存在当前命中时直接跳过，搜索期间由 `activeMatchId` 驱动滚动并暂停回底按钮；UI 美化时发现 `IconTile` 在组件体里把 `props.tone` 存成局部常量会让色调在视图切换后保持挂载时的中性态——改为在 JSX 中直接读取 `props.tone` 恢复响应性；进度条最初写 `transitionProperty: "width"` 触发 NSH 样式告警——改为官方 `Progress` + `transitionProperty: "all"`。