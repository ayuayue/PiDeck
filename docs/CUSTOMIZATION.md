# 自定义与扩展

[返回首页](../README.md) · [使用指南](USER-GUIDE.md) · [插件契约](PLUGINS.md)

主题、提示词、键位与声明式插件都可通过文件管理；相对路径均以应用数据目录为起点。位置与备份范围见[整理数据](USER-GUIDE.md#整理数据)。

## 技能、扩展与提示词模板

设置 → 技能与扩展按「技能 / 扩展 / 提示词」分标签。搜索名称或用途，点击一行展开完整说明和位置；长列表分批加载，切换标签时清空搜索。

- **技能**：查看本机技能，展开后打开 `SKILL.md`；「技能市场」默认浏览 skills.sh，也可搜索编程、设计、测试等主题。自定义 JSON/YAML 索引放在「自定义来源」，安装保留技能的辅助文件，不执行下载脚本。
- **扩展**：区分用户、项目、内置和本地文件。pi 管理的已安装包可直接打开主页、更新或确认卸载；项目包操作校验当前项目，卸载由 pi 移除配置记录。扩展市场提供 pi.dev 目录搜索、分页及独立的已安装列表，保留当前项目安装和更新全部入口。内置扩展仍从「更新内置扩展」更新。
- **提示词**：同时查看 pi 的 `/命令` 模板与 PiDeck 提示词库。新建模板填写命令名称、说明和正文，保存到 pi 配置目录的 `prompts/<名称>.md`，同名文件不会覆盖；正文支持 `$ARGUMENTS`、`$1` 等参数。展开可复制、编辑或插入当前会话，未发送前可继续修改。PiDeck 的设置备份只包含自己的提示词库，不包含外部 pi 配置目录。

三个市场均可展开条目查看详情，提供加载、失败重试和空结果反馈。提示词市场先浏览官方模板、prompts.chat 或中文在线库，再预览、搜索、按分类筛选并逐条添加；官方模板还可安装成 pi 的 `/命令`。网络不可用时官方模板仍可用，中文在线库可回退到最后有效缓存。

## 提示词库

首次启动会往数据目录的 `prompts/starter.json` 写一份起步提示词（代码理解、修改、调试、文档、计划、
学习、性能、安全），之后这个目录就是你的：可以加 `*.json` 或 `*.yaml`，每个文件一包。

```json
{
  "name": "团队提示词",
  "prompts": [
    {"title": "梳理改动", "category": "评审", "tags": ["git"], "body": "看看未提交的改动，用要点说明做了什么、有没有风险。"}
  ]
}
```

- 分类、搜索、标签都来自文件；点一条就放进当前会话的输入框，没有会话时复制到剪贴板
- 「保存当前草稿」写进 `prompts/user.json`，标题取正文第一行
- 起步包只在 `prompts/` 不存在时写一次，不会覆盖你的修改
- 「导入提示词包…」填一个 http(s) 链接（普通包 2 MB 上限），支持 `{prompts:[…]}` 或裸数组，`body` 与 `prompt` 两个字段名都认；小包合并进 `user.json`，大库的新增条目按不超过 4 MiB 的 `import-*.json` 分包保存，与全库已有标题重复的会跳过
- 「提示词市场」可逐条预览和添加官方、社区、中文在线提示词；「自定义来源」接受索引链接（`{packs:[{id,name,url}]}` 或数组），加载后可导入整包；「官方模板」还可全部添加 PiDeck 的 13 个编程提示词

## 主题文件

主题 `themes/mist.json`（也接受 `.yaml`）：

```json
{
  "name": "雾蓝",
  "author": "你",
  "appearance": "both",
  "radius": 10,
  "sans": "Inter",
  "mono": "JetBrains Mono",
  "tokens": {"font-sans": "Inter", "radius": "10px"},
  "light": {"background": "#f7f9fc", "inset": "#eef2f8", "accent": "#2563eb"},
  "dark":  {"background": "#0f1419", "inset": "#151d24"}
}
```

角色名与 NSGo 调色板一致：`background surface surfaceHover surfacePressed border text
textMuted accent accentHover accentPressed accentText danger warning success selection
focus scrollbar inset raised field fieldBorder line faint accentFill light onLight track
knob code info down`。

`appearance` 为 `light` / `dark` 时，选中该主题会强制对应外观；省略或 `both` 时跟随系统的浅色/深色。
浅深按钮只在两种都提供的主题上生效，会把该配色翻到另一侧并记住（`config.json` 的 `appearance`），
只声明一种外观的主题按下按钮时退回纸白/炭黑。
主题文件也可以直接写 shadcn/ui 的 `cssVars.theme/light/dark`，其中的 `var(--name)` 会解析，
非颜色变量进 `tokens`。

内置主题的视觉方向与对比度要求见[主题说明](THEMES.md)，文字尺寸与阅读层级见[字体规范](TYPOGRAPHY.md)。

## 视频壁纸

设置 → 外观支持选择本机视频或 Wallpaper Engine 视频项目的 `project.json`。在支持最小化状态通知的桌面环境中，窗口最小化时暂停播放，恢复窗口后继续。启用系统低动效或应用内的「减弱动效」时，视频壁纸保持暂停。

## 插件

设置 → 扩展可启停、查看清单、打开市场或「新建插件…」。清单放在 `plugins/*.json` 或 `plugins/<名称>/plugin.json`，使用 `runtime: "pideck-v2"` 与 `schemaVersion: 2`。

| 贡献 | 作用 |
| --- | --- |
| `commands` / `keybindings` | 命令面板入口与未被占用的快捷键 |
| `themes` | 主题文件或内联主题 |
| `settings` | 开关、文本、数字、单选；宿主生成设置控件 |
| `agents` | 提示词 persona，供现有后端使用 |
| `hooks` | 监听既有事件，执行受限的声明式动作 |

插件不执行自己的代码；`send` 可启动智能体，内置命令有各自的副作用，安装前仍需核对清单。下载包的自定义 UI、函数与工具运行时尚未开放；「NSGo 插件预览」只演示随应用携带的内置包。

市场支持单文件清单安装和原位原子更新；下载、校验失败或本地文件已变化时保留旧文件。移除会放入 `trash/plugins/`，可在「已卸载的插件」恢复；同 ID 的设置与停用状态保留，回收区纳入设置备份。Electron 插件只作项目发现，不能直接装入原生版。

完整字段、动作、事件、安全边界与安装生命周期以[插件文档](PLUGINS.md)为准，示例可离线安装：

- [基础界面示例](../internal/workbench/plugin_examples/v2-ui-basics.json)
- [代码审查工具箱](../internal/workbench/plugin_examples/v2-review-kit.json)
- [文档工作流示例](../internal/workbench/plugin_examples/v2-writing-kit.json)
- [NSGo 会话统计预览](../internal/workbench/plugin_examples/nsgo-session-tools/README.md)

## 键位

设置 → 键位列出可绑定的命令。写法是修饰键加键名，`mod` 在 macOS 是 Command、其他平台是 Ctrl；
`ctrl`、`alt`、`shift`、`meta` 也可以组合。回车保存，留空取消绑定，「默认」恢复。

用户键位存在 `config.json`：

```json
{"keybindings": {"new-session": "ctrl+alt+n", "settings": ""}}
```

插件的 `contributes.keybindings` 只占用空闲键；与默认或用户键位冲突时会被跳过，并在
设置 → 键位 的「冲突」里说明。命令 id 不带冒号时，插件内命令会自动加上 `plugin:<插件 id>:`
前缀，内置命令则直接绑定。

## 语言

桌面、手机与 Web 支持简体中文、English、繁體中文、日本語、한국어、Русский 和 Français，译文随应用打包。设置 → 通用中的语言选择立即生效；默认跟随系统，不支持的系统语言回退到简体中文。桌面选择保存在 `config.json` 的 `language`，手机选择保存在 `remote.json`。

贡献应用文案时按统一的源文本、译文和验证要求执行。[国际化规范](CODING-STANDARDS.md#国际化)

NSGo 控件、原生菜单、公式朗读、终端和更新提示的补充译文位于 `locales/{fr,ja,ko,ru,zhhant}/`，通过 NSGo catalog 的包名键覆盖依赖文案，随两个宿主共用的应用语言包加载。修改对应 YAML 后运行 `go generate ./locales`；生成的 Go 文件不手改。
