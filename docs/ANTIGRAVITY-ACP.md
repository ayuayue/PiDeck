# Google Antigravity ACP

PiDeck 的内置预设 **Google Antigravity** 使用 Google 官方的 `agy acp`，通过标准 ACP stdio 连接外部 CLI。它与 `gemini --acp` 是两个独立预设，使用 Antigravity 自己的账号、模型目录、工具和设置。

## 安装与登录

1. 按 [Google 官方安装指南](https://antigravity.google/docs/install/?tab=cli) 安装 Antigravity CLI。
2. 在终端确认 `agy --version` 和 `agy acp --help` 可以运行。
3. 运行一次 `agy` 登录，或运行 `agy acp --login`。PiDeck 复用 CLI 缓存的凭据，不代管 Google OAuth。
4. 打开 PiDeck「设置 → 集成 → 管理预设…」，选择 Google Antigravity，检测后新建 ACP 会话。

默认命令为 `agy`，参数为 `acp`。CLI 不在应用继承的 PATH 中时，在预设管理器将命令改成 `agy` 可执行文件的绝对路径。它使用官方安装器，不通过 PiDeck 的 npm 安装按钮安装。

官方还支持 `GEMINI_API_KEY`，以及使用 Application Default Credentials 的 Google Cloud 认证；可通过 CLI 自己的设置或预设环境变量配置。凭据不要放进启动参数或提交到仓库。企业策略和账号权限由 Google 决定。

## 能力与边界

| 能力 | PiDeck 接入方式 |
| --- | --- |
| 模型选择 | 读取 CLI 返回的 ACP 配置选项，不维护模型白名单，也不伪装成其他编辑器 |
| 思考等级 | 读取 `thinking_level` / `thought_level` 选项，展示 CLI 实际提供的等级；模型变化后使用服务端返回的新选项 |
| 流式回答与思考 | 复用通用 ACP 时间线 |
| 工具、文件位置与 diff | 复用通用 ACP 工具卡和变更展示 |
| 图片与上下文附件 | 图片按握手能力发送，文本和附件沿用通用 ACP 提问链路 |
| 权限确认 | 展示 CLI 提供的选项，使用原始 `optionId` 回答；CLI 自己的规则继续生效 |
| 旁路权限 | 默认关闭；开启后追加 `--dangerously-skip-permissions`，在进程启动时生效，不发送不存在的运行时权限档位 |
| 命令、上下文用量 | 展示 CLI 发布的命令和 `usage_update`；CLI 没有发布的数据不推算 |
| 停止与重连 | 复用 ACP 取消、看门狗和进程重连 |
| 已有 PiDeck 会话恢复 | 使用 CLI 声明的 `session/load` 或 `session/resume`；本地归档仅为显示投影 |

旁路开关变化影响之后启动的进程，已有会话需重连；普通权限和旁路权限的预热进程不会混用。若手工在参数中写了 `--dangerously-skip-permissions`，该显式参数会保留，关闭开关不会删除手工参数。该参数表示跳过工具审批，不表示自动关闭用户单独启用的终端沙箱。

Google 在 **Antigravity CLI 1.5.1（2026-11-05）** 更新中开放了所有 ACP 客户端的账号可用模型目录；较早的接入介绍页仍保留第三方模型仅面向部分编辑器的说明。使用最新 CLI，以实际返回的模型列表和账号订阅为准。

PiDeck 当前没有 ACP 登录向导、外部 CLI 历史会话列表或原生 elicitation 问卷表单；先在终端登录，只恢复已在 PiDeck 打开并记录的会话。问答使用 CLI 的聊天回退。运行中追加消息沿用 PiDeck 的排队行为，不宣称支持 Antigravity 的即时 steering。Antigravity App / IDE 自有面板、MCP Apps 和私有协议扩展不属于通用 ACP 接入范围。

## 验证范围

自动化覆盖内置预设、PATH 检测成功与缺失、禁止误用 npm 安装、旁路参数去重与不可变性、预热权限隔离、运行时权限降级以及思考等级识别。通用 ACP 的协议测试覆盖配置、权限、流式消息与恢复。

开发环境未安装 `agy`，本次未验证真实 Google 登录、账号模型调用、工具执行和远端会话恢复。完成这些验证前，不能把协议兼容与模拟进程测试等同于真实账号端到端通过。

参考：[官方 ACP 接入](https://antigravity.google/docs/ide/extensions/acp/)、[CLI ACP](https://antigravity.google/docs/cli/acp/)、[更新日志](https://antigravity.google/docs/changelog/)。
