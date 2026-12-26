# Pi CLI 兼容性记录

> **Status: Current（2026-12-25 核对；以代码与测试为准）**


> 这是一份**兼容账本**，不是 PiDeck 的功能设计文档。每次升级 Pi CLI 时，先把上游行为、PiDeck 处理方式和兼容代码的移除条件记在这里。配套流程：`.pi/skills/pideck-pi-version-sync/SKILL.md`（版本同步）、`.pi/skills/pideck-upstream-parity-review/SKILL.md`（语义对拍）。
>
> 模型能力、思考档位和多模态配置的详细链路与重构方案见 [`docs/archive/plans/pi-model-capability-plan.md`](./archive/plans/pi-model-capability-plan.md)。

## 当前基线

- 最近核对版本：`pi 1.12.0`（2026-12-25 发布，2026-12-25 核对；依据：npm 包 CHANGELOG + `npm pack` 完整包与 `1.11.0` 的 `dist` 逐文件 diff + 本机 pi 1.12.0 零成本探针与 `--list-models --offline`）
- 核对方式：静态 diff + 源码核对（`npm pack @earendil-works/pi-coding-agent@1.11.0` 与 `@1.12.0`，另加 `@earendil-works/pi-ai@1.11.0`/`1.12.0`，排除 `bundle/` 的 chunk 哈希噪声）。**契约面除 `utils/identity.js` 外全部与 1.11.0 逐字节相同**：RPC 面（`rpc-types.js`/`rpc-types.d.ts`/`rpc-mode.js`/`rpc-mode.d.ts`）、`dist/index.js`/`index.d.ts`、`core/extensions/types.d.ts`、`core/package-manager.js`、`core/settings-manager.js`/`settings-defaults.js`/`settings-schema.js`、`core/session-manager.js`（`CURRENT_SESSION_VERSION` 仍 **3**）、`core/mcp-servers.js`、`extensions/mcp/cli.js`/`config.js`、`core/skills.js`、`core/prompt-templates.js`、`core/slash-commands.js`、`core/messages.js`、`core/system-prompt.js`、`core/model-config.js`/`provider-composer.js`/`pi-ai-schemas.js`、`core/resource-loader.js`/`extensions/loader.js`、`core/model-resolver.js`/`sdk.js`/`model-runtime.js`/`billing.js`、`core/agent-session.js`、`core/cache-stats.js`、`core/tools/file-mutation-queue.js`、`utils/paths.js`；`bundle/` 仍是 `cli.js`/`cli-runtime.js`/`index.js`/`rpc-entry.js` 四个入口（只差 chunk 哈希）。上游非 chunk 差异只有 6 处（`utils/identity.js` 注释、`core/client-identity.js` 注释、`cli/auth-login.js` 文案、`core/tools/bash.js` 超时计时、`modes/interactive/*` TUI、`core/preferred-providers.js` 删除并改从 pi-ai 导入），其中 PiDeck 侧真正需要适配的是 **pi-ai 1.12.0 的 `AuthEvent` 新增 `verificationUriComplete`（及 `openBrowserOnConfirm`/`copyCodeOnConfirm` 开关）** 与 **pi-ai 目录 1964→1981 条**。逐条记在 1.12.0 矩阵。**真机跑过：`scripts/probe-pi-1.4-regression.mjs` 对 pi 1.12.0 → 5 通过 / 0 失败 / 2 跳过；`pi --list-models --offline` 仍是同一套 6 列表头与行格式**；真实模型会话（真 provider、真 AK）仍未跑
- PiDeck 通信方式：`pi --mode rpc`，stdio JSON-RPC
- 本记录范围：Pi 后端（`src/main/pi/`）以及 PiDeck 对 Pi 配置/事件的适配
- 不包含：DSH 后端工具（原持久 pwsh 工具已于 0.2.1 下线）、Electron 自带终端、PiDeck 自己的应用更新器
- 当前原则：工具选择由用户决定，PiDeck 的图形编辑器写 pi 原生 `settings.json`，解析与执行仍归 pi；不自动安装 PowerShell 7，不向 Pi 传硬编码 `--tools` 白名单。

## 白名单机制移除核对（2026-10-01 终态，源码逐项验证）

执行计划 A5 的「退出三类 argv 白名单」已落地。源码级核对结果：

| 核对项 | 事实 |
|---|---|
| `--no-extensions` + 逐条 `-e` 白名单注入分支 | **已删除**（PiProcess 启动参数组装中不存在该路径） |
| `--no-skills` + `--skill` 白名单注入 | **已删除** |
| `--no-prompt-templates` + `--prompt-template` 白名单注入 | **已删除** |
| `skillWhitelistResolver` / `promptWhitelistResolver` / `piProcessSkillResolvers` / `piProcessPromptResolvers` / `whitelistSkipNotice` / `builtInExtensionToggles` | **模块已删除** |
| 白名单总开关（`extensions:set-whitelist-disabled` IPC、preload、扩展页按钮、`disableExtensionWhitelist` 设置字段、中英文案、预算跳过诊断） | **全部删除** |
| `resolveEnabledExtensionPaths` | 改名 `resolveLoadableExtensionPaths` 且**始终返回数组**，仅作「会加载哪些扩展」只读查询（压缩归属启发式使用），不再有 null 白名单语义 |
| 诊断开关 `piRpcNoExtensions` / `piRpcNoSkills` | **保留**（开发设置里的总关开关，语义就是「一个都不加载」） |
| `ExtensionManager.setEnabled` 的旧禁用列表写入 | 仅作原生服务未装配时的兜底通道（渐进迁移）；生产装配后走 `PiResourceConfigService` 原生规则 |
| 残留 `--no-*` 参数使用位置 | 仅三处合法场景：PiProcess 诊断开关、模型列表/探测快查（`modelListCache`/`PiModelProber`）、git 快照探针（`gitIpc`）——均与白名单机制无关 |
| 迁移门禁 | `AgentManager.createUnlocked` 在 spawn 前 `await resourceMigrationGate(projectId)`（幂等，全局启动即跑、项目按需） |

真实冒烟证据（`scripts/smoke-pi-native-resources.mjs`，对 pi 0.99.2 与 1.0.0 各 19/19）：
无白名单启动下，原生 `+/-` 规则真实控制技能/扩展加载、`-builtin:mcp` 生效、项目层覆盖生效、
未信任项目不读项目配置、旧禁用记录迁移后 pi 真的不加载该资源。

## 1.12.0 审计矩阵（2026-12-25 发布；npm 包完整 dist 与 1.11.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.11.0` 与 `@1.12.0`（另加 `@earendil-works/pi-ai@1.11.0`/`1.12.0`），解包后先按契约面逐文件 `cmp`，再用 `diff -rq` 看非 chunk 差异（`bundle/chunks/chunk-*` 的名字带内容哈希，噪声已排除），有差异的再读源码与 `CHANGELOG` 确认语义；然后对 pi-ai 目录做条目级 diff（身份 `provider::id::type`），最后跑本机 pi 1.12.0 的零成本探针。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.11.0 **逐字节相同**；`bundle/rpc-entry.js` 只差 chunk 内容哈希，入口文件仍是 `cli.js`/`cli-runtime.js`/`index.js`/`rpc-entry.js` 四个，无新增入口 | **已核对无变化** | 逐文件 `cmp` + `ls dist/bundle` | — |
| 会话文件格式 | `core/session-manager.js` 与 1.11.0 **逐字节相同**，`CURRENT_SESSION_VERSION` 仍 **3**；JSONL 投影 / `context_edit` / compaction 语义未动 | **已核对无变化** | `cmp` | — |
| settings 面 | `settings-manager.js` / `settings-defaults.js` / `settings-schema.js` 与 1.11.0 **逐字节相同**：1.12.0 无任何 settings 增删或默认值变化 | 无需改动 | 三个文件 `cmp` | — |
| 扩展 API（`core/extensions/types.d.ts`） | 与 1.11.0 **逐字节相同**（零新增、零删除、零改名） | **已核对无变化** | `cmp`；`resources/extensions/*.ts` 无需重生成 manifest | — |
| SDK 入口（`dist/index.js` / `index.d.ts`） | 与 1.11.0 **逐字节相同** → `pi-auth-host` / `pi-enhance-host` 两个侧车入口安全；`core/model-runtime.js` / `core/sdk.js` / `core/model-resolver.js` / `core/billing.js` / `core/agent-session.js` 也全部逐字节相同 | **已核对无变化** | `cmp` + `diff -rq` 文件清单 | — |
| **pi-ai `AuthEvent.device_code` 新增 `verificationUriComplete`（可选）与 `openBrowserOnConfirm` / `copyCodeOnConfirm` 开关**（`dist/auth/types.d.ts`；`auth/oauth/radius.js` 开始把 device 响应里的 `verification_uri_complete` 透传成 `verificationUriComplete`；kimi-coding / xai 仍把拼好的地址放在 `verificationUri`） | **本轮已适配**：① `PiAuthFlowEvent` 的 `device_code` 分支补上三个可选字段（宿主原样透传，不丢 pi 新开关）；② `providerLoginFlow.deviceCodeOpenUrl()` 优先用 `verificationUriComplete`，缺省/空串回退 `verificationUri`，`pickProviderAuthEntry` 与 `authorizationEntryUrl` 因此都拿到可直接打开的地址（radius 的验证码自动预填）；③ 测试补「带 Complete 用它 / 不带回退 / 空串回退 / 字段原样保留」 | **本轮已适配** | `src/shared/types/piAuth.ts`、`src/renderer/src/utils/providerLoginFlow.ts`、`tests/providerLoginFlowEvents.test.mjs` | 若 pi 将来把 kimi/xai 也改成只用 `verificationUriComplete`，再评估是否去掉回退分支（回退无副作用，可长期保留） |
| **pi-ai 1.11.0 → 1.12.0**：1964 → **1981** 条（chat 1752→**1767** / classifier 122 不变 / image 90→**92**），新增 40 / 移除 23 / 字段变更 79（`cost` 61、`maxTokens` 17、`contextWindow` 15、`name` 2、`input` 1、`inputLimits` 1、`discount` 2）；**`baseUrl` 与 `api` 零变化、新增/下线 host 各 0、协议仍是 18 个（11 聊天 + 7 非聊天）**；新增 Claude Opus/Sonnet 5.6 渠道铺开（radius `pi-messages`、github-copilot、cloudflare-ai-gateway、amazon-bedrock、openrouter batch）、kimi-coding `k3.2-flash`（1M/1M，off 不提供）、qwen-token-plan(-cn) `qwen4-35b-a3b`、opencode(-go) `subq-savant-1.4/1.5`、fireworks `glm-5p4`、huggingface `Motif-3`/`GLM-5.4`、vercel-ai-gateway `solar-mini-4.5`/`solar-pro-4`/`vercel/auto`；下架 amazon-bedrock 12 条（Claude Haiku 4.5 / Opus 4.5 / Sonnet 4.5、Nova 2 Lite、Llama 4 Maverick/Scout、Pixtral Large、Palmyra x4/x5）、openrouter `ling-3.0-flash`/`nemotron-3-nano-30b-a3b` 与旧 classifier `tev1-4b-experimental`；**radius 新增 `discount` 字段**（`mistral-5-flash`/`mistral-5-nano` 的限时 50% 折扣：`percent`/`endsAt`/`listCost`，`cost` 仍是折后现价）；pi-ai 依赖 `pi-schema`/`pi-telemetry` 1.12.0，第三方依赖集合未变 | 重锁 pi-ai 1.12.0（连带 pi-schema/pi-telemetry 1.12.0，lock 只留这三个包的 hunk，npm 顺手加的 2 处 `"peer": true` 已手工剔除）、重生成 catalog、更新 packaging pin、新增 1.12.0 目录事实断言并更新历史测试的「当前计数」；`discount` 只保留在 artifact 原文，运行期条目白名单不收（PiDeck 不消费折扣，也不把 `cost` 换成 `listCost`）；`providerHeaders.ts` 与 `modelUserAgentOverride.test.mjs` 的版本注释仍是 1.11.0（BUILTIN_APIS 与 `KNOWN_PROVIDER_ENDPOINTS` / 用量探针白名单未变，不需改） | **本轮已适配** | `package.json`/`package-lock.json`、`resources/pi-ai-catalog*.json`（1981 条，fileCount 44）、`tests/piAiCatalogPackaging.test.mjs`（pin 1.12.0）、`tests/piAiBuiltinCatalog.test.mjs`（1.12.0 新模型/上下架/折扣字段/协议集合断言 + 历史测试计数同步）；`npm run check:pi-ai-catalog` → up to date（1981 条） | 无 |
| **`core/preferred-providers.js` 删除**（`preferred-providers.d.ts` 一并删），`isPreferredProvider` / `compareProviders` 改从 `@earendil-works/pi-ai/providers/preferred` 导入（pi-ai 1.12.0 新增导出 `PREFERRED_PROVIDER_IDS = ["radius", "openrouter"]`）；只被 `modes/interactive/*`（TUI 供应商选择器排序）使用 | PiDeck 零消费：`grep -rn "preferred-providers\|isPreferredProvider\|compareProviders\|PREFERRED_PROVIDER_IDS" src resources tests` 零命中；PiDeck 的登录供应商列表按 `name.localeCompare` 排序（`resources/pi-auth-host.mjs` 的 `handleList`），不跟随 pi 的「合作伙伴优先」排序 | 无需改动（观察项：是否要在登录/模型页把 radius、openrouter 提前，属产品选择，先不做） | `diff -rq` 文件清单；`grep` 零命中；`resources/pi-auth-host.mjs` | 若产品决定跟随上游排序，再从 `pi-ai/providers/preferred` 取 `PREFERRED_PROVIDER_IDS` |
| **`core/tools/bash.js` 超时计时修复**（`startedAt` 从 `spawn()` 返回后移到 setup 之后，`setTimeout` 用 `timeoutMs - (performance.now() - startedAt)`，不再把 `spawn()` 自身的耗时算进超时） | pi 进程内的 bash 工具计时，PiDeck 不实现 bash 工具、不消费其超时文案；RPC 事件形状不变 | 无需改动 | `core/tools/bash.js` diff | — |
| `cli/auth-login.js` / `modes/interactive/*`：Radius MCP 安装描述改为「Configure the <provider> MCP for the best experience within Pi and to add web search?」、安装后等 reload 完再报 `using the <provider> login`；Google AI Ultra 过期/登录错误文案由「Run /login to sign in again」改为「Please sign in again」（pi-ai `api/google-interactions-errors.js` 同步） | 全在 pi 的 CLI/TUI 进程内，PiDeck 不复刻这两句文案（`grep` 零命中）；PiDeck 自己登录弹框的文案来自 `rendererCopy`，不经手 pi 的报错字符串 | 无需改动 | `cli/auth-login.js`、`modes/interactive/interactive-mode.js`、pi-ai `api/google-interactions-errors.js` diff | — |
| `core/client-identity.js` / pi-ai `utils/identity.js`：只有注释变化（补充「Pi Roam 用同一个 Google OAuth client，两处一起改」）；`auth/oauth/google-ai-ultra.js` 改用 `authorizationCodeFromRedirect()` 解析回调 URL（校验 state / error / code 的语义相同）；`auth/oauth/radius.js` 与 `google-ai-ultra.js` 的 `verification_uri_complete` 处理见上一行 | 注释无行为变化；`pi-auth-host` 只透传 `AuthEvent`，不解析回调 URL（解析在 pi-ai 内部）；`pi-ai/dist/index.d.ts` 与 1.11.0 **逐字节相同** | 无需改动 | `cmp ai_old/dist/index.d.ts ai_new/dist/index.d.ts`；`utils/identity.js`、`auth/oauth/google-ai-ultra.js` diff | — |
| pi 自身 `semver` 7.8.5 → 7.8.6（修 version range 解析的 moderate ReDoS，GHSA-rfgr-cjwv-66j6）；`@earendil-works/pi-agent-core` / `pi-codemode` / `pi-mcp` / `pi-schema` / `pi-tui` 随 1.12.0 同步 | pi CLI 自带依赖，PiDeck 不安装 `pi-coding-agent` 及其依赖树；PiDeck 根 `package-lock.json` 里的 `semver@6.3.1` 是其它包的传递依赖，不在本次范围（不跑 `npm audit fix`） | 无需改动 | `diff v_old/package.json v_new/package.json`；`npm ls semver` | — |

**本机实测（2026-12-25，pi 1.12.0，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi D:/nodejs/npm-global/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。
- `pi --version` → `1.12.0`；`pi --list-models --offline` 仍是 `provider / model / context / max-out / thinking / images` 6 列表头与行格式，35 条模型行。
- `npm run check:pi-ai-catalog` → up to date，**1981 条**（chat 1767 / classifier 122 / image 92），manifest `source.packageVersion=1.12.0`、`fileCount=44`。
- `npm ls @earendil-works/pi-ai @earendil-works/pi-telemetry @earendil-works/pi-schema` → 三者均 1.12.0，DSH 的 `dsh-llm-pi-ai` 仍与根 `pi-ai` 同一条 dedupe 记录。
- 门禁：`npm run typecheck` 通过；`npm run check:format` 通过（5750 个文件 0 错）；`npm run check:extensions-manifest` / `check:prompts-manifest` / `check:skills-manifest` / `check:test-shape` / `check:file-size` / `check:package-json` 通过；针对性测试全绿（catalog 89、模型能力/补全/UA 162、auth 与登录流程 90 通过 / 1 跳过、用量探针 236、设置/配置/模型列表 376、会话投影与编辑 357 通过 / 2 跳过、RPC/扩展 108、i18n 15）。

**仍未验证/不适用（1.12.0）**：

- 真实模型会话（真 provider、真 AK）上的流式/工具/压缩全链路仍未跑——与 1.11.0 一致，属长期缺口；
- DSH host 带 pi-ai 1.12.0 的会话启动与流式（根 `pi-ai` 被 DSH 共用，下次 runtime 打包就会带 1.12.0）；
- Radius / Kimi Code / xAI 的真实设备码登录：只验证了事件字段与打开地址的纯函数层（`tests/providerLoginFlowEvents.test.mjs`），未连真实 OAuth 端点。

**待真实回归（1.12.0）**：

- **Radius 设备码带 `verificationUriComplete` 的登录**：在登录弹框走一次 Radius 订阅登录，确认 A) 事件里 `verificationUri` 是不带码的验证页、`verificationUriComplete` 已带 `user_code`，B) 点「打开授权页」/自动打开都去 Complete 地址（验证码自动预填），C) 卡片下方展示的地址也是 Complete，D) 取消/超时后弹框回到列表且不报崩溃；
- **Kimi Code / xAI 设备码**：二者仍把拼好的地址放在 `verificationUri`，确认登录流程行为与 1.11.0 一致（回退分支）；
- **radius 折扣模型**：在模型页选 `radius/mistral-5-flash` 或 `mistral-5-nano`，确认供应商卡片/模型行仍显示折后 `cost`（PiDeck 不读 `discount`），保存设置往返后 `discount` 仍在 models.json 原样保留（PiDeck 不写内置目录，仅覆盖层场景）；
- **`pi-auth-host` 与 pi-ai 1.12.0 的真实绑定**：在装有 pi 1.12.0 的机器上打开登录弹框，确认供应商列表/已登录状态/登出都正常（`AuthEvent` 形状只增可选字段，应无回归）。

## 1.11.0 审计矩阵（2026-12-21 发布；npm 包完整 dist 与 1.10.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.10.0` 与 `@1.11.0`（另加 `@earendil-works/pi-ai@1.11.0`/`1.11.0`），解包后先按契约面逐文件 `cmp`，再用 `diff -rq` 看非 chunk 差异（`bundle/chunks/chunk-*` 的名字带内容哈希，噪声已排除），有差异的再读源码与 `CHANGELOG` 确认语义；然后对 pi-ai 目录做条目级 diff，最后跑本机 pi 1.11.0 的零成本探针与 models.json 探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.10.0 **逐字节相同**；`bundle/rpc-entry.js` 只差 chunk 内容哈希，入口文件仍是 `cli.js`/`cli-runtime.js`/`index.js`/`rpc-entry.js` 四个，无新增入口 | **已核对无变化** | 逐文件 `cmp` + `ls dist/bundle` | — |
| 会话文件格式 | `core/session-manager.js` 只改 `getSessionName()`：新增 `sessionNameCache`（按 `fileEntries` 数组身份 + 长度只走新增条目；写失败 pop 时清缓存），`CURRENT_SESSION_VERSION` 仍 **3**；JSONL 投影 / `context_edit` / compaction 语义未动 | 无需改动 | `cmp` + diff（仅 `getSessionName` 区域） | — |
| settings 面：`settings-defaults.js`/`settings-schema.js`/`settings-manager.js` 新增 `markdown.showLinkUrls`（boolean，默认 false，pi TUI 里在 Markdown 链接旁打印目标 URL） | 默认**不加控件**：未知键随设置文件整份快照往返，在「其他设置项」区可编辑；低频 + 仅 TUI 展示 | 无需改动 | 三个文件 diff；`SettingsTab.tsx` 的 `filteredEntries` 兜底未变 | — |
| 扩展 API（`core/extensions/types.d.ts`）：`ToolDefinition` 新增 `directCallError(toolName, loadout)`（模型直接调用了本轮不可见/仅脚本可达工具时的自定义错误文本）；`Provider` 新增 `getDefaultModelId()`；`ToolLoadout` 文档补一句；**零删除、零改名** | PiDeck 的 17 个内置扩展零引用（`grep -rn "directCallError\|getDefaultModelId" src resources tests` 零命中）；运行时由 pi 的 codemode / MCP / llama 扩展自用 | 无需改动 | `resources/extensions/*.ts` 逐个核对；`core/extensions/types.d.ts` diff | 若将来内置扩展实现 `directCallError` 或动态 provider 推荐默认模型再用 |
| SDK 入口（`dist/index.js` / `index.d.ts`）：与 1.10.0 **逐字节相同** → `pi-auth-host` / `pi-enhance-host` 两个侧车入口安全；`core/model-runtime.js` / `sdk.js` 新增 `ModelRuntime.dispose()`、`filteredCatalog()`，会话替换时 dispose 旧 runtime，并新增 Radius 计费池切换的 `notify` 警告（`core/billing.js` 新增） | 侧车只用 `ModelRuntime` 的列供应商/登录/登出/一次性补全，不调用 `dispose()`；RPC 进程每次独立 spawn；`extensionUiGate.ts` 已处理 `extension_ui_request` 的 notify 型请求 | 无需改动（观察项：dispose/OAuth 刷新时机列入待真实回归） | `cmp` + 导出集合 diff；`resources/pi-auth-host.mjs`、`pi-enhance-host.mjs`、`src/main/pi/extensionUiGate.ts` | — |
| **models.json 支持图像/决策模型**：`models` 条目可写 `"type": "image" | "classifier"`（缺省 `chat`；条目身份变为 `(type, id)`，同 id 的 chat 与 classifier 可共存）；image/classifier 必须自带 `api`（仅「替换内置 provider 同类型同 id 模型」时沿用原 api），classifier 的 `contextWindow` 必填；provider 新增 `imageModelOverrides` / `classifierModelOverrides`（`modelOverrides` 只作用于 chat）；`cost` 可选 `imageOutput`；provider 级 `api` 只服务 chat | **本轮已适配**：① 类型定义（`PiModelItem`/`ModelItem` 增 `type`/`output`/`cost.imageOutput`，provider 配置增两个 override 映射）；② `validateModels` 按 pi 口径拒绝非法 `type`、非 chat 缺 model 级 `api`（保留内置替换例外）、classifier 缺正数 `contextWindow`；③ `normalizeModelCostForPi` 保留 `imageOutput`（旧实现只重建四费率会静默删掉它）；④ 聊天专用消费面只认 chat：`modelFromPiConfigEntry` 跳过非 chat（与 pi `--list-models` 同口径）、`piProxyList` 只数 chat 模型、`SettingsTab` 的 `enabledModels`/`defaultModel` 候选、`modelSpecAutoFill` 的补全/重置、`modelIdIndex` 与 `pruneModelOverrides` 的孤儿清理；⑤ `modelsTransfer` 按 `(type, id)` 身份键（`modelKey`）diff/合并，避免同 id 串字段；⑥ `providerMigration`：DSH 迁移只搬 chat 模型，`mergePiProvider` 保留 pi 侧已有非 chat 条目；⑦ UI：`ModelsTable` 对非 chat 行显示「图像/决策」徽标并隐藏思考档位/推理/隐藏/重置为自适应/逐模型 UA/聊天兼容控件（高级字段走 RawTab），`ModelsTab`/`AddProviderDialog` 跳过非 chat 的失焦补全与重置，provider 编辑弹窗透传两个 override 映射并把它们列入高级字段提示 | **本轮已适配** | `src/shared/modelType.ts`、`src/main/config/configModelTypes.ts`、`src/main/config/ConfigManager.ts`、`src/main/pi/modelConfigEntry.ts`、`src/shared/piProxyList.ts`、`src/renderer/src/config/{configTypes,ModelsTable,ModelTypeBadge,ModelCompatDialog,ModelsTab,SettingsTab,AddProviderDialog,modelsTransfer,ModelsImportPanel,providerDialogInitial,settingsModelCandidates,modelsUtils,providerHeaders}.ts*`、`src/renderer/src/config/configModal/{modelIdIndex,useConfigModelRowsEditing}.ts`、`src/renderer/src/utils/modelSpecAutoFill.ts`、`src/main/config/{providerMigration,providerMigrationService}.ts`、`src/shared/i18n/mainProcessCopy.ts`、`src/renderer/src/i18n/rendererCopy.{zh-CN,en-US}.ts`（zh-TW 生成）；测试 `tests/modelsJsonModelTypes.test.mjs`、`tests/configValidateModels.test.mjs`（type/api/contextWindow/imageOutput/override 保留）、`tests/modelListCache.test.mjs`、`tests/piProxyUnlistedProviders.test.mjs`、`tests/modelsTransfer.test.mjs`、`tests/addProviderDraft.test.mjs`、`tests/providerMigration.test.mjs`、`tests/modelSpecAutoFill.test.mjs`、`tests/providerPageModelSettings.test.mjs`、`tests/modelsTabTable.test.mjs`；真实 pi 1.11.0 models.json 探针（见本节末） | 若将来为 `imageModelOverrides` / `classifierModelOverrides` 或 `type` 加可视化控件，再按高频需求做；校验规则保留到 pi 改 schema |
| `core/provider-composer.js` 其它变化：provider 可声明 `chatApis`/`classifierApis`/`imageApis` 按类型路由；override headers 改由对应类型映射展开且排在 extension 定义之后；`getDefaultModelId` 由 extension → base 逐层取值 | pi 进程内模型组装/请求路由，PiDeck 不经手；PiDeck 只写 models.json 并原样透传 override 映射 | 无需改动 | `provider-composer.js` diff；`grep -rn "getDefaultModelId\|chatApis" src resources tests` 零命中 | — |
| `core/model-resolver.js` / `core/sdk.js`：初始模型选择支持 provider 推荐默认（Radius 账号推荐）、会话恢复模型重试；Radius 计费池切换时经 `extension_ui_request` notify 警告 | PiDeck RPC 进程默认带 `--offline`（`piRpcOffline` 默认开；pi `main.js` 把 `--offline` 写成 `PI_OFFLINE=1`，`findInitialModel` 不发起网络目录刷新）；会话模型由 PiDeck `set_model` 指定；`extensionUiGate` 已处理 notify 型请求 | 无需改动（观察项：用户关闭 `piRpcOffline` 时 Radius 推荐默认/计费告警会走真实网络，列入待真实回归） | `model-resolver.js`/`sdk.js` diff；`src/main/pi/piRpcArgs.ts` 的 `--offline`；`extensionUiGate.ts` | — |
| `core/agent-session.js`：新增 `missingToolError` 钩子调用 active tools 的 `directCallError`（错误文本指向 codemode 的 `await tools.X(args)`）；`_toolLoadout` 抽取 | PiDeck 不实现 `directCallError`，工具列表/RPC 事件形状不变 | 无需改动 | `agent-session.js` diff；`types.d.ts` | — |
| `core/resource-loader.js` / `core/extensions/loader.js` / `utils/paths.js`：扩展与资源配置路径不再把 Unicode 空格（U+00A0/U+3000 等）替换为 ASCII 空格（`normalizeUnicodeSpaces` 移除）；`normalizePath` 去掉 `@` 前缀剥离 | PiDeck 的 `piResourceRules.normalizeResourceValue` 只 trim + 分隔符/大小写归一，不替换 Unicode 空格，与 pi 新口径一致；PiDeck 不解析 pi 扩展加载路径 | 无需改动（观察项：含全角空格的扩展/技能路径在资源面板启停后是否保持原样，列入待真实回归） | 三个文件 diff；`piResourceRules.ts` | — |
| `core/package-manager.js`：`spawnCaptureCommand` 改用 `getNonInteractiveGitEnv`（`GIT_TERMINAL_PROMPT=0` + 无 `GIT_SSH_COMMAND` 时 ssh `BatchMode=yes`） | pi 安装/更新包的子进程行为；PiDeck 扩展管理只读加载集合，不执行 pi 的 git 捕获 | 无需改动 | `package-manager.js` diff | — |
| 其余 pi 进程内变化：file tools 不再剥 `@` 前缀并容忍常见 Unicode 空格拼写；bash/powershell 缓存 shell 查找（Windows 每条省 100–250ms）；read 图片结果带文件名；codemode 描述补「脚本无 Node/browser API」并新增 `directCallError`；llama provider 声明 `chatApis`/`classifierApis`；interactive TUI 渲染/编辑器性能与 Markdown 文件链接；pi 自身 UA 只对 `pi.dev` 域名追加 client token（第三方 provider UA 不变） | 均为 pi 进程内/TUI/安装器/提示词内容行为；PiDeck 不实现文件工具、不生成 codemode 段、自有用量探针 UA 为固定 SDK 值；RPC 事件与 JSONL 格式不变 | 无需改动 | diff 文件清单；`grep -rn "directCallError\|getNonInteractiveGitEnv" src resources tests` 零命中 | — |
| **pi-ai 1.10.0 → 1.11.0**：1885 → **1964** 条（chat 1693→1752 / classifier 104→122 / image 88→90），新增 142 / 移除 63 / 字段变更 179（cost 98、compat 48、maxTokens 44、contextWindow 21、name 9、inputLimits 5、input 2、thinkingLevelMap 3）；**`baseUrl` 与 `api` 零变化、新增/下线 host 各 0、协议仍是 18 个（11 聊天 + 7 非聊天）**；新增 Claude Opus/Sonnet 5.6（anthropic，1M/128K，effort low..max）、Gemini Helium（google/google-ai-ultra/opencode/openrouter/radius/vercel-ai-gateway 等；google-ai-ultra 走 google-interactions 且零价格）、Clef 2（cloudflare-workers-ai，classifier，最多 32 图）、DeepSeek-V4.1-Flash-1214 等；下架 openai/azure/cloudflare-ai-gateway 的 gpt-5 与 o3 系列、openrouter 的 glm-4.5 等；thinkingLevelMap 修复（google/gemini-flash-latest 去掉 minimal，openrouter 的 ~google/gemini-flash-latest 补回 minimal，radius/mistral-large-4 的 off 由 `"none"` 改 `null`）；pi-ai 新增 `classifier-api-registry` / `providers/classifiers` 导出与 `ModelRuntime.dispose`/`filteredCatalog`；pi-ai 依赖 `pi-schema`/`pi-telemetry` 1.11.0，第三方依赖集合未变 | 重锁 pi-ai 1.11.0（连带 pi-schema/pi-telemetry 1.11.0，lock 只留这三个包的 hunk，npm 顺手加的 2 处 `"peer": true` 已手工剔除）、重生成 catalog、更新 packaging pin、新增 1.11.0 目录事实断言并更新 1.9.x/1.10.0 历史测试的当前计数、`providerHeaders.ts` 与 `modelUserAgentOverride.test.mjs` 的版本注释改为 1.11.0（BUILTIN_APIS 仍是同一套 11 个聊天协议；`KNOWN_PROVIDER_ENDPOINTS` 与用量探针 host 白名单无需改） | **本轮已适配** | `package.json`/`package-lock.json`、`resources/pi-ai-catalog*.json`（1964 条，fileCount 44）、`tests/piAiCatalogPackaging.test.mjs`（pin 1.11.0）、`tests/piAiBuiltinCatalog.test.mjs`（1.11.0 新模型/上下架/档位修复/分类与生图扩面/协议集合断言）；`npm run check:pi-ai-catalog` → up to date（1964 条） | 无 |
| pi-ai 的第三方依赖集合与 pi 的依赖集合：`package.json` 只 bump `pi-schema`/`pi-telemetry` 到 1.11.0，无新增/移除第三方包；`npm ls` 显示 DSH 的 `@deepseek-ai/dsh-llm-pi-ai` 与本根 pi-ai 仍是**同一条 dedupe 记录**（1.11.0），lock 无新增嵌套副本 | 无需改动（观察项：DSH runtime 下次打包会带 1.11.0，列入待真实回归） | 无需改动 | `npm ls @earendil-works/pi-ai @earendil-works/pi-telemetry @earendil-works/pi-schema` | — |
| pi-ai `utils/identity.js`：`formatUserAgent` 增加 client token，`getIdentityHeaders` 只对 `pi.dev` 域名（含 Radius）追加 client；第三方 provider 的 UA 仍是 `pi/<ver> (platform; runtime; arch)` | PiDeck 的用量探针/测试连接自带 User-Agent 逻辑（OpenAI/Anthropic SDK 固定值），不调用 pi-ai `formatUserAgent`；模型请求 UA 由 pi 进程决定 | 无需改动 | `identity.js` diff；`providerHeaders.ts` / `providerUsageProbe.ts` 核对 | — |
| pi-ai auth/oauth 与 radius-config：Radius 登录支持粘贴回调 URL 与端口回退、记录 gateway 并校验凭据签发者；OAuth 落地页跟随系统深浅色 | `pi-auth-host` 透传 pi 的 OAuth 事件/提问（answer 流程与 providers 列表形状未变）；未新增 SDK 导出（`index.d.ts` 相同） | 无需改动（Radius 登录流程列入待真实回归） | `tests/piAuthHost*.test.mjs`；pi-ai `auth/oauth/*`、`providers/radius-config.js` diff | — |

**本机实测（2026-12-22，pi 1.11.0，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi D:/nodejs/npm-global/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。
- `pi --list-models --offline`：表头仍是 `provider / model / context / max-out / thinking / images`，行格式与 1.10.0 一致。
- **真实 pi 1.11.0 models.json 探针**：
  - 临时 `PI_CODING_AGENT_DIR` 写入 `home` provider（chat `gemma4` + `type: "classifier"` 同 id `gemma4`（`api: typesafe-system-one`, `contextWindow: 32768`）+ `type: "image"` `img-1`（`api: pi-image`, `output: ["image"]`））→ `pi --list-models --offline` **只列 chat `gemma4`**（128K / 16.4K / no / no），无 `models.json` 告警；
  - 同文件把 `image` 条目去掉 `api`（provider 有 `api: openai-completions`）→ `Warning: models.json error: Provider "home": Provider home, model img-1: no "api" specified. Set it on the image model.`，与 PiDeck 新校验同口径；
  - `typesafe` / `cloudflare-workers-ai` / `openrouter` 的内置模型替换条目（省略 `api`）带 `contextWindow` 时无 `models.json` 错误（沿用内置 api），classifier 缺 `contextWindow` 时 `Invalid models.json schema: ... must have required properties contextWindow` → 与 PiDeck 新增的 classifier `contextWindow` 校验同口径。
- `npm run check:pi-ai-catalog` → up to date，**1964 条**（chat 1752 / classifier 122 / image 90），manifest `source.packageVersion=1.11.0`、`fileCount=44`。
- 门禁：`npm run typecheck` 通过；`npm run check:file-size`、`npm run check:test-shape`、`npm run check:package-json` 通过；针对性测试（目录/能力/模型配置/迁移/UI 源契约/auth/enhance/i18n）504 通过 / 0 失败 / 1 跳过；session 投影/编辑家族单独跑（含 auth/enhance）284 通过 / 0 失败 / 2 跳过。`npm run check:format` 仍有 11 处**改动前既有**红灯（`SessionReferenceModal.tsx`、`CommonTab.tsx`、`NotificationTab.tsx`、`dock.tsx`、`FormulaCopyLayer.tsx`、`MessageShareModal.tsx`、`AuthTab.tsx`、`DshProviderCards.tsx`、`notice.ts`、`WebWorkspaceDrawer.tsx`、`tests/sessionHistoryReadScheduling.test.mjs`，本次未触碰）；`tests/rendererProductCopyI18n.test.mjs` 有 1 项改动前既有失败（未触碰的 `Timeline.tsx` 缺 `t("timeline.loadMoreFailed")`）。

**手工冒烟（2026-12-22，dev 实例 + 本机真实配置目录，pi 1.11.0；测试供应商事后已按字节级还原）**

- 夹具：向真实 `models.json` 追加 `smoke-relay`（假 key、`.invalid` 域名；1 个 chat `gpt-4o` + 同 id 的 classifier `gpt-4o` + image `smoke-image`，带 `output` / `cost.imageOutput` / 三个 override 映射）；写入前后都用真实 `pi --list-models --offline` 对整份文件校验（0 告警，只列 chat）。
- 模型页：非聊天行显示「决策 / 图像」徽标，思考级别列为「—」，能力列只有「图片输入」，操作列只有上移 / 下移 / 计费 / 删除；chat 行控件齐全；供应商卡的高级字段提示列出 `imageModelOverrides` / `classifierModelOverrides`；供应商编辑页与列表表现一致。
- 往返：编辑供应商 → 保存后 `type` / `output` / `cost.imageOutput` / 三个 override 映射原样保留，非聊天行未被补上任何聊天字段；会话模型选择器里 `smoke-relay` 只列出 chat 的 `gpt-4o`；保存提示「共 36 个模型」＝只统计 chat（含非聊天应为 38）；在列表里把决策行 `contextWindow` 改为 65536 后保存并持久化；其余 6 个真实供应商与测试前备份零差异。
- 校验：决策模型 `contextWindow` 为 0 → 模型页保存被拒，提示 `modelClassifierContextWindowRequired`。图像模型缺 `api` 的拦截**未在界面上坐实**（那一次保存用的不是目标文件状态）；该规则已由 `tests/configValidateModels.test.mjs` 与「真实目录索引 + 真实 `validateModels`」的函数级复现确认会拒绝，pi 对同一文件也报同样原因。
- 测试期间只有 `models.json` 被改动（`settings.json` / `auth.json` / `trust.json` / `mcp.json` 的 mtime 均早于测试）；结束后用备份还原，sha256 与测试前一致。

**仍未验证/不适用（1.11.0）**：

- 真实模型会话（真 provider、真 AK）上的流式/工具/压缩全链路仍未跑——与 1.10.0 一致，属长期缺口；
- DSH host 带 pi-ai 1.11.0 的会话启动与流式（根 `pi-ai` 被 DSH 共用，下次 runtime 打包就会带 1.11.0）；
- Pi 运行时对 models.json 非聊天条目的实际调用（codemode `classify` / 生图模型）：PiDeck 侧没有 classify/生图入口（生图是自有链路），只验证了配置解析与列表口径。

**待真实回归（1.11.0）**：

- **models.json 非聊天条目的其余路径**：① 在 RawTab 手写 `type: "image"` / `"classifier"` 条目（含 `imageModelOverrides` / `classifierModelOverrides`）后**导出再导入**，确认按 (type, id) 合并、不串字段（纯函数层已有 `tests/modelsTransfer.test.mjs` 覆盖）；② 图像模型缺 `api` 时在模型页点保存应被拒——手工冒烟时这一步因操作顺序未坐实（见上），校验逻辑已由单测与函数级复现覆盖；
- **Radius 推荐默认与计费告警**：关闭 `piRpcOffline`（或设置允许联网）时，真实 Radius 会话应能按账号推荐默认模型，并在计费池从 `plan` 切到 `payg` 时收到 `extension_ui_request` notify 警告且 PiDeck 不误报崩溃；`pi-auth-host` 粘贴回调 URL 的登录流程与端口回退可用；
- **ModelRuntime.dispose / OAuth 刷新**：在 `/new`、`/fork`、RPC `new_session` 替换会话期间退出或重登，确认不会丢失已开始的 OAuth 刷新 token，也不会因 dispose 卡住退出；
- **Unicode 空格路径**：名称含全角空格（U+3000）的扩展/技能在 pi 1.11.0 能加载；PiDeck 资源面板的启停规则写入后路径保持原样、不把全角空格改成半角；
- **llama.cpp 非聊天 API**：在 `models.json` 给 llama.cpp 声明 `type: "classifier"` + `api: "llama-cpp-classify"` 时，pi 1.11.0 的按类型路由（`classifierApis`）能选到 llama.cpp 自己的实现，不会落到通用客户端。

## 1.10.0 审计矩阵（2026-12-11 发布；npm 包完整 dist 与 1.9.1 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.9.1` 与 `@1.10.0`（另加 `@earendil-works/pi-ai@1.11.0`/`1.10.0`），解包后先按契约面逐文件 `cmp`，再用 `diff -rq` 看非 chunk 差异（`bundle/chunks/chunk-*` 的名字带内容哈希，噪声已排除），有差异的再读源码与 `CHANGELOG` 确认语义；然后对 pi-ai 目录做条目级 diff，最后跑本机 pi 1.10.0 的零成本探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.9.1 **逐字节相同**；`bundle/rpc-entry.js` 只差 chunk 内容哈希，入口文件仍是 `cli.js`/`cli-runtime.js`/`index.js`/`rpc-entry.js` 四个，无新增入口 | **已核对无变化** | 逐文件 `cmp` + `ls dist/bundle` | — |
| 会话文件格式 | `core/session-manager.js` 与 1.9.1 **逐字节相同**，`CURRENT_SESSION_VERSION` 仍 **3**；JSONL 投影/`context_edit`/compaction 语义未动 | **已核对无变化** | `cmp` | — |
| settings 面 | `settings-manager.js` / `settings-defaults.js` / `settings-schema.js` 与 1.9.1 **逐字节相同**：**1.10.0 无任何 settings 增删或默认值变化**（1.9.1 加的 `radiusIntroShown` 键仍在 schema 里，只是启动时不再播 Pi→Radius 介绍） | 无需改动（未知键仍随设置文件整份快照与「其他设置项」区往返） | 三个文件 `cmp`；`SettingsTab.tsx` 的 `filteredEntries` 兜底未变 | — |
| 扩展 API（`core/extensions/types.d.ts`）：新增 `PendingNamespace` 接口、`pi.registerPendingNamespace(namespace, ready)`、`pi.getPendingNamespaces()`、`runtime.pendingNamespaces`（Map）；`ToolDefinition.reachesTools` 文档补一句「等待 pending namespace 的工具（如 codemode）返回 `[]`」。**零删除、零改名** | PiDeck 的 17 个内置扩展零引用（`grep -rn "registerPendingNamespace\|getPendingNamespaces\|reachesTools" src resources tests` 零命中）；也没有扩展在 `tool_call` handler 里延迟注册工具（`pi.on("tool_call")` 的 5 处只做拦截/改写） | 无需改动 | `resources/extensions/*.ts` 逐个核对；`core/extensions/types.d.ts` diff | 若将来内置扩展要声明「工具还在来的命名空间」再用；`reachesTools` 现有用法只需保持不返回数组 |
| **破坏性：`codemode` 的 `reachesTools` 现返回 `[]`**（`extensions/codemode/tool.js` 删掉 `DISCOVERY_GLOBALS` 推断，改用 `pi-codemode` 的 `findToolNamed`/`pendingNamespaceOf`） | PiDeck 侧零消费：无扩展实现 `reachesTools`，也不读它推断的结果；MCP 扩展的工具发现走 pi 自己的 pending namespace 通道 | 无需改动 | `grep -rn "reachesTools" src resources tests` 零命中 | — |
| SDK 入口（`dist/index.js` / `index.d.ts`）：`index.js` **逐字节相同**；`index.d.ts` 导出集合只增 `AnthropicMessagesSettings`（新增 1、删除 0）→ `pi-auth-host` / `pi-enhance-host` 两个侧车入口安全 | 无需改动 | **已核对无变化** | `cmp` + 导出集合 diff | — |
| `core/resource-loader.js`：`AGENTS.md` 去重键从 `path` 改为 `getResourcePathKey(path)`（realpath + 平台大小写归一），修 agent dir 与祖先目录经符号链接、或 Windows 下不同大小写指同一文件时重复注入 | PiDeck 不复刻 pi 的上下文文件注入（只在自己的 `projectsIpc` 里自读项目根 `AGENTS.md` 供 AI 提示词用），系统提示词条数由 pi 决定 | 无需改动（观察项：同一份 AGENTS.md 在 Windows 大小写差异下是否还会出现两次，见待真实回归） | `core/resource-loader.js` diff；`grep -rn "AGENTS.md" src` 无注入实现 | — |
| `core/tools/file-mutation-queue.js`：队列键加 `getPathComparisonKey`，Windows 下尚不存在的文件按大小写归一，避免同一文件的两次写入走两个队列 | pi 进程内的写盘串行化，PiDeck 不经手（会话写盘走自己的 `SessionFileEditor` 三道闸） | 无需改动 | `core/tools/file-mutation-queue.js` diff | — |
| `core/cache-stats.js`：cache miss 的 `modelChanged` 判定改用 `message.responseModel ?? message.model`，修「cache warming 后 provider 回传的 model ID 与配置不一致（如 `claude-opus-5.5` → `claude-opus-5-5`）被误报为切换模型」 | PiDeck 不消费 `cache-stats`（缓存提示只在 pi 的 TUI/`/share` 统计里） | 无需改动 | `core/cache-stats.js` diff | — |
| `core/agent-session.js`/`.d.ts`：新增 `_currentBaseSystemPromptOptions`，让 `before_agent_start`（`event.systemPrompt` / `systemPromptOptions` / `ctx.getSystemPrompt()` / `ctx.getSystemPromptOptions()`）在切模型后指向**下一次请求**的模型，而不是上次重建提示词时的模型 | PiDeck 不构造 pi 的系统提示词、不生成 `sections`；会话上下文投影只认 message / custom_message / branch_summary / compaction 白名单，`sections` 型 system 条目天然不进上下文与时间线 | 无需改动（写入时机列入待真实回归，与 1.9.1 同一观察项） | `core/agent-session.js` diff；`sessionContextProjection.ts` 条目白名单 | — |
| `extensions/codemode/*`：pending namespace 进入 `codemode` 系统提示词段（列成 connecting），脚本可在工具注册前按任意大小写调用（等待最多 1 分钟，失败时报「namespace 失败 / 仍在连接 / 没有这个工具」）；`api()` 等查找点名 pending namespace 时同样等待，跨 namespace 搜索立刻返回并列未搜到的 | PiDeck 不生成 `codemode` 段，也不解析脚本的嵌套工具行；`codemode.inlineBudget` 控件文案与 1.9.0 语义一致，无需改 | 无需改动 | `extensions/codemode/*` diff；`rendererCopy.*` 的 `config.tools.codemode*` 文案复核 | — |
| `extensions/mcp/index.js`：带 `codemode`/`deferred` 工具的 server 在连上工具之前就是 pending namespace，`codemode` 段把它列成 connecting（不再先挂在 `mcp_servers` 段），只有点名它的脚本/查找会等；失败的 server 仍留在 `mcp_servers` 段 | `pi mcp list --json` 的输出形状没变（`extensions/mcp/cli.js`、`core/mcp-servers.js` 逐字节相同），PiDeck 的 MCP 页解析与下拉无需改；exposure 文案里「direct 首轮会等这类服务器」仍准确 | 无需改动 | `extensions/mcp/cli.js` `cmp`；`piMcpCli.ts`；`rendererCopy.*` 的 `config.mcp.exposureHint` 复核 | — |
| `extensions/llama/*`：llama.cpp 模型的思考档位改读 chat template 的 `chat_template_caps.reasoning_effort_levels`（`/props` 里解析），只给模板报的档位，选档时发 `reasoning_effort` + `enable_thinking: true` | 档位集合最终由 pi 进程与 RPC `get_available_thinking_levels` 决定，PiDeck 只把 settings/models.json 透传；不解析 llama `/props` | 无需改动 | `extensions/llama/client.js`/`provider.js` diff | — |
| `modes/interactive/interactive-mode.js` 等：regular 模式复用屏幕上方未变的行（5 万行一帧 57ms → 8ms、少占约 40MB），非 ASCII 换行/截断/overlay 跳过 `Intl.Segmenter`；启动不再播 Pi→Radius 介绍 | 全在 pi 的 TUI 进程内；PiDeck 自己的时间线渲染走 React，不共享这条路径 | 无需改动 | `modes/interactive/*` diff | — |
| **pi-ai 1.9.1 → 1.10.0**：1896 → **1885** 条（chat 1703→**1693** / classifier 104 不变 / image 89→**88**），新增 10 / 移除 21 / 字段变更 75（`thinkingLevelMap` 30、`cost` 28、`compat` 14、`maxTokens` 9、`contextWindow` 2）；**`baseUrl` 与 `api` 零变化、新增/下线 host 各 0**（`KNOWN_PROVIDER_ENDPOINTS` 与用量探针 host 白名单无需改，`KNOWN_PROVIDER_ENDPOINTS`/`providerUsageProbe` 未改）；新增模型 `gpt-6.3-astra`（openai / openai-codex / azure / opencode / openrouter / vercel-ai-gateway 各一条）、`cloudflare/clef-2` 分类、`DeepSeek-V4.1-Flash-1017-spot`；下架集中在 openrouter / vercel-ai-gateway 的老 OpenAI 模型（`gpt-5-pro`、`o3` 系列及 batch 变体、`gpt-5-image`）；Qwen Token Plan 的 thinking toggle 模型整条删掉 `thinkingLevelMap.off`（修「off 被当成 low」），只 toggle 的 qwen3.6/qwen3.7 新增 string 型 `compat.thinkingTokenBudgetField: "thinking_budget"` | 重锁 pi-ai 1.10.0（连带 `pi-schema` / `pi-telemetry` 1.10.0，lock 只留这三个包的 hunk，npm 顺手加的 2 处 `"peer": true` 已手工剔除）、重生成 catalog、更新 packaging pin、新增 1.10.0 目录事实断言、把 `providerHeaders.ts` 与 `modelUserAgentOverride.test.mjs` 的版本注释从 1.9.1 改为 1.10.0（BUILTIN_APIS 仍是同一套 11 个聊天协议，`compat.js` 逐字节相同） | **本轮已适配** | `package.json`/`package-lock.json`、`resources/pi-ai-catalog*.json`、`tests/piAiCatalogPackaging.test.mjs`（pin 1.10.0）、`tests/piAiBuiltinCatalog.test.mjs`（新模型/档位收敛/非布尔 compat 丢弃口径）；`npm run check:pi-ai-catalog` → up to date（1885 条） | 无 |
| pi-ai 的第三方依赖集合与 pi 的依赖集合：`package.json` 只 bump `pi-schema`/`pi-telemetry` 到 1.10.0，无新增/移除包；`@earendil-works/pi-codemode`/`pi-tui` 等 pi 侧依赖由 pi 自带，PiDeck 不安装 | PiDeck 的 `npm ls` 显示 DSH 的 `@deepseek-ai/dsh-llm-pi-ai` 与本根 pi-ai 仍是**同一条 dedupe 记录**（1.9.1 时已如此），lock 无新增嵌套副本 | 无需改动 | `npm ls @earendil-works/pi-ai @earendil-works/pi-telemetry @earendil-works/pi-schema` | — |

**本机实测（2026-12-11，pi 1.10.0，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi D:/nodejs/npm-global/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。
- `pi --list-models --offline`：表头仍是 `provider / model / context / max-out / thinking / images`，行格式与 1.9.1 一致。
- `npm run check:pi-ai-catalog` → up to date，**1885 条**（chat 1693 / classifier 104 / image 88），manifest `source.packageVersion=1.10.0`、`fileCount=44`。
- 门禁：`npm run typecheck` 通过；`node --test tests/piAiCatalog*.test.mjs tests/piAiBuiltinCatalog.test.mjs tests/modelCapability*.test.mjs tests/modelSpecAutoFill.test.mjs tests/modelUserAgentOverride.test.mjs` → 133 + 48 全绿。**`npm run check:format` 有 7 处既有红灯（`src/main/acp/AcpSessionDiscovery.ts`、`src/main/acp/codeBuddySessionDiscovery.ts`、`src/renderer/src/agentListDisplay.ts` 及对应 4 个测试文件），本次未触碰，属改动前基线状态**。

**仍未验证/不适用（1.10.0）**：

- 真实模型会话（真 provider、真 AK）上的流式/工具/压缩全链路仍未跑——与 1.9.1 一致，属长期缺口；
- DSH host 带 pi-ai 1.10.0 的会话启动与流式（根 `pi-ai` 被 DSH 共用，见「pi-ai 依赖边界」）。

**待真实回归（1.10.0）**：

- **pending namespace 的会话形状**：开 `codemode` 的会话里让一个 MCP server 冷启动（首连耗时 ≥ 几秒），确认 A) 提示词只在 `codemode` 段把该 server 列为 connecting，B) 脚本调用其工具期间 `tool_execution_start`/`tool_execution_end` 仍成对闭合、PiDeck 的工具卡片不会停在 running，C) 时间线与上下文投影条数不因此多出条目；
- **系统提示词 `model` 段（1.9.1 遗留，1.10.0 修）**：切模型后 `before_agent_start` 的 `systemPromptOptions.model` 与 `getSystemPromptOptions()` 应指向新模型；观察 PiDeck 时间线是否因该修复多/少 system 增量条目；
- **Windows 大小写/符号链接下的 AGENTS.md**：`PI_CODING_AGENT_DIR` 与项目祖先目录指向同一份 `AGENTS.md`（大小写不同或经 junction）时，pi 只注入一次——PiDeck 侧只需确认自己的项目根 `AGENTS.md` 自读不复读（两条路径独立，不该互相影响）；
- **llama.cpp 档位**：接一个 chat template 报 `reasoning_effort_levels` 的 llama.cpp 模型，确认 `/thinking` 只列模板档位，且 `off` 档在启用模板档位的模型上不可选（PiDeck 的档位选择器应跟随 RPC `get_available_thinking_levels`，不自行补齐）。

## 1.9.1 审计矩阵（1.9.0 2026-12-09 / 1.9.1 2026-12-10 发布；npm 包完整 dist 与 1.8.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.8.0` 与 `@1.9.1`（另加 `@earendil-works/pi-ai@1.8.0`/`1.9.1`），解包后对契约面逐个 `cmp`（先按契约面清单逐文件比，再用 `diff -rq` 看非 chunk 差异，排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码与 `CHANGELOG` 确认语义；然后对 pi-ai 目录做条目级 diff，最后跑本机 pi 1.9.1 的零成本探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.8.0 **逐字节相同**；`bundle/rpc-entry.js` 只差 chunk 内容哈希；无新增命令、无事件形状变化 | **已核对无变化** | 逐文件 `cmp` | — |
| settings 面：`settings-schema.js` 新增 `radiusIntroShown`（boolean，pi 自己的 Radius 启动动画标记，`settings-manager.js` 加 `getRadiusIntroShown()`/`setRadiusIntroShown()`）；`settings-defaults.js` 把 `codemode.inlineBudget` 默认值 **3000 → 0**；`schemas/settings.schema.json` 同步 | `radiusIntroShown` **不加控件**（设置文件整份快照往返，未知顶层键原样保留，随「其他设置项」展示）；`codemode.inlineBudget` 常驻控件按新语义更新：占位符 `3000 → 0`、三语文案改成「1.9.0 起默认 0＝只列命名空间，预算作用在 codemode 系统提示词段、放不下的工具只报名字或命名空间、脚本用 `api()` 查找」 | **本轮已适配**（仅文案/占位符；校验与写回逻辑不变，`normalizeCodemodeInlineBudget` 本来就接受 0） | `src/renderer/src/config/SettingsTab.tsx`、`src/renderer/src/i18n/rendererCopy.{zh-CN,en-US}.ts`（zh-TW 由 `genZhTwCopy.mjs` 生成） | — |
| 扩展 API（`core/extensions/types.d.ts`）：`ToolInfo` 新增 `outputSchema`（`pi.getAllTools()` 也报出）；新增导出 `SystemPromptModel`；`ProviderModelConfig` / `ProviderChatModelConfig` / `ProviderImageModelConfig` / `ProviderClassifierModelConfig` 改由 `core/provider-composer.d.ts` 定义并再导出（**名字集合不变、零删除**，修的是 1.9.0 CHANGELOG 里「导出的类型缺 `samplingParamsByThinkingLevel` 与 classifier 的 `compat`」，运行时本来已生效） | PiDeck 四个内置扩展不读这些字段：`getAllTools()` 只用 `name`/`sourceInfo`（`resources/extensions/pi-deck-todo.ts`），`ProviderModelConfig` 系列 PiDeck 侧零引用 | 无需改动 | `core/extensions/types.d.ts` diff；`grep -rn "outputSchema\|ProviderChatModelConfig" src resources` 零命中 | — |
| SDK 入口（`dist/index.js` / `index.d.ts`）：`index.js` **逐字节相同**；`index.d.ts` 导出集合只增 `SystemPromptModel`（新增 1、删除 0）→ `pi-auth-host` / `pi-enhance-host` 两个侧车入口安全 | 无需改动 | **已核对无变化** | `cmp` + 导出集合 diff（新增集：`SystemPromptModel`） | — |
| **系统提示词新增 `model` 段**（1.9.1：prompt 里点名当前模型，随 `set_model`/`cycle_model` 更新；`agent-session.js` 的 `systemPrompt` 与增量 `sections` 都带 `{id,name,provider}`） | PiDeck 不构造 pi 的系统提示词，也不生成 `sections`；会话上下文投影只认 message / custom_message / branch_summary / compaction 白名单，`sections` 型 system 条目天然不进上下文与时间线 | 无需改动（写入时机列入待真实回归） | `core/agent-session.js`、`core/system-prompt.js` diff；`sessionContextProjection.ts` 条目白名单 | — |
| `pi --list-models`：1.9.0 改为「provider → `rank` → id」排序，模糊过滤把 `label` 也算进匹配文本；**输出列与行格式未变**（`cli/list-models.js` 只改 sort 与 fuzzy 目标串） | PiDeck 的 `modelListCache` 按表头/列解析，不依赖 provider 内的旧顺序；本机 1.9.1 `--list-models --offline` 实测列头与 6 列形状一致 | 无需改动 | `cli/list-models.js` diff；本机实测（见本节末） | — |
| models.json 新增可选 `label`（列表备注 + 可被搜索）与 `rank`（同 provider 内排序位次，扩展 provider 也能设） | PiDeck 的 models.json 保存路径按 `{...model}` 透传未知字段（`ConfigManager.normalizeModelsForPi`），自定义字段原样 round-trip；不为此加常驻控件（低频 + 结构化编辑走 `RawTab`） | 无需改动 | `core/provider-composer.d.ts` diff；`normalizeModelsForPi` 的透传写法 | 若 `label`/`rank` 成为高频需求再加表单字段（需三语词条 + 契约测试） |
| MCP：`extensions/mcp/tools.js` 不再把 `codemode` exposure 映射成 `deferred`（`exposure: options.exposure` 直传；`codemode` 与 `deferred` 在工具定义层正式分家）；`core/mcp-servers.js` 的 `MCP_EXPOSURES`、`extensions/mcp/config.js` 的 `OVERRIDE_KEYS` **逐字节相同**（合法值名单未变） | mcp.json 的校验名单与 MCP 页下拉无需改；只更新 exposure 提示文案（「1.9.0 起在 codemode 提示词段只列命名空间，脚本用 `api()`/`searchTools`/`describeNamespace` 查找」） | **本轮已适配**（仅文案） | `src/main/config/mcpServerValidation.ts`（未改）、`src/renderer/src/i18n/rendererCopy.{zh-CN,en-US}.ts`、`tests/mcpConfig.test.mjs` | — |
| `core/package-manager.js`：`pi update` 不再把「只过滤用户包的 project 层 delta」当成独立安装去更新/检查（新增 `findAutoloadDeltaBase`），修的是更新目标错误 | 只影响 `pi update` 的更新集合，不影响加载规则；PiDeck 的资源投影只读「会加载哪些资源」 | 无需改动 | `core/package-manager.js` diff | — |
| **pi-ai 新增聊天协议 `google-interactions` 与 provider `google-ai-ultra`**（1.9.0 Google AI Ultra 订阅：`POST <baseUrl>/interactions:createPerUserQuota`，baseUrl `…/v1beta`，4 条 Gemini 模型成本 0；认证只有 OAuth `/login google-ai-ultra`，客户端凭据硬编码在 pi 的 `client-identity.js`） | ① `PROVIDER_API_OPTIONS` / `API_TYPE_LABELS` / API 描述三语加 `google-interactions`（BUILTIN_APIS 的聊天协议全集，1.8.0 时该协议尚不存在）；② `baseUrlPath.sessionBaseUrlVersionPolicy` 把它归入 `google` 策略（适配器直接拼 `/interactions:*`，baseUrl 必须带 `/v1beta`，与 google-generative-ai 同形）；③ `NO_MODEL_LIST_APIS` 加它（只有 `/interactions:*`，没有列举模型端点，避免「获取模型」拿 OpenAI 形状打错路径）；④ 认证页加 OAuth 预设卡（与 radius 同形态：`env: "oauth"` + pi 文档章节），因为 provider 名要能被用户看到 | **本轮已适配** | `src/renderer/src/config/providerHeaders.ts`、`src/main/config/baseUrlPath.ts`、`src/main/config/ConfigManager.ts`、`src/renderer/src/config/AuthTab.tsx`、`tests/modelUserAgentOverride.test.mjs`、`tests/baseUrlPath.test.mjs`、`tests/authPresetProviders.test.mjs` | 协议或 provider 下线时同步删除四处；若上游改为可 API key 直连，再评估 `KNOWN_PROVIDER_ENDPOINTS` |
| **pi-ai 1.8.0 → 1.9.1**：1845 → **1896** 条（chat 1666→1703 / classifier 104 不变 / image 75→**89**），新增 91 / 移除 40 / 字段变更 107（`cost` 88、`maxTokens` 22、`thinkingLevelMap` 16、`contextWindow` 9、`name` 1、`input` 1、`inputLimits` 1）；**`baseUrl` 零变化、新增/下线 host 各 0**（用量探针 host 白名单与 `KNOWN_PROVIDER_ENDPOINTS` 无需改）；新 provider `google-ai-ultra`（4 条 chat，`google-interactions`）；`radius` 退役虚拟模型 `balanced`/`cheap`/`precise` 并新增 4 条生图 + `gemini-4-carbon`；`opencode` 下架 `claude-sonnet-4-5`/`flint-40b-free`、新增 `deepseek-v4.1-flash-ultra-fast` 等 6 条；`github-copilot` 收窄 5 条（`claude-fable-5`/`gemini-3.8-flash`/`kimi-k3`/`grok-4.6`/`gemini-4-argon`）；`fireworks` 新增 19 条 spot 路由 | 重锁 pi-ai 1.9.1（连带 `pi-schema` / `pi-telemetry` 1.9.1，lock 只留这三个包的 hunk，npm 顺手加的 `“peer”: true` 与无关条目已手工剔除）、重生成 catalog、更新 packaging pin 与目录事实断言 | **本轮已适配** | `package.json`/`package-lock.json`、`resources/pi-ai-catalog*.json`、`tests/piAiCatalogPackaging.test.mjs`（pin 1.9.1）、`tests/piAiBuiltinCatalog.test.mjs`（新 provider/新协议/上下架/分类不变）；`npm run check:pi-ai-catalog` → up to date（1896 条） | 无 |
| 其余 1.9.0/1.9.1 变更：codemode 新增 `api()` 查找、描述瘦身 1/3 并把可调工具移进 `codemode` 系统提示词段、`inlineBudget` 默认 0、脚本名大小写/标点容错；`/model` 与 `/scoped-models` 显示并搜索 `label`、按 `rank` 排序、llama.cpp 模型标注 `preset`/`hf cache`/`draft`；Google AI Ultra 登录；MCP `direct` 工具参数名被 provider 拒（`$vectorSearch`）不再让整个请求失败、改从 codemode 达；`/export`/`/share` 的 token/cost 统计补上工具结果、cache warming、压缩与分支摘要；stdio MCP 包装进程与 Windows 下的伴随进程回收；无效 `keybindings.json` 启动/ `/reload` 时告警并回退；`pi update` 保留 Bun shebang、不再更新只用过滤的 project 包；Radius 默认模型 `deepseek-v4.1-flash` | 均为 pi 进程内 / TUI / 安装器 / 提示词内容行为；RPC 事件形状与会话 JSONL 格式不变（`CURRENT_SESSION_VERSION` 仍 3，`session-manager.js` 逐字节相同）；PiDeck 不生成 `codemode` 段与系统提示词 | 无需改动 | `diff -rq` 文件清单；`core/session-manager.js` `cmp` | — |

**本机实测（2026-12-10，pi 1.9.1，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi D:/nodejs/npm-global/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。
- `pi --list-models --offline`：表头仍是 `provider / model / context / max-out / thinking / images`，行格式与本机 1.8.0 一致（排序在 provider 内改按 `rank`，PiDeck 解析不依赖顺序）。
- `npm run check:pi-ai-catalog` → up to date，**1896 条**（chat 1703 / classifier 104 / image 89），manifest `source.packageVersion=1.9.1`、`fileCount=44`。

**仍未验证/不适用（1.9.1）**：

- 真实模型会话（真 provider、真 AK）上的流式/工具/压缩全链路仍未跑——与 1.8.0 一致，属长期缺口；
- DSH host 带 pi-ai 1.9.1 的会话启动与流式（根 `pi-ai` 被 DSH 共用，见「pi-ai 依赖边界」）。

**待真实回归（1.9.1）**：

- **系统提示词 `model` 段**：真实 1.9.1 会话里 `sections` 增量条目（含 `model`）写入会话 JSONL 的时机与条数——确认 PiDeck 时间线不因此多出空 system 卡片、上下文投影条数不变；切模型后应只有一次增量而不是每轮一次；
- **Google AI Ultra OAuth**：走 PiDeck 的登录流程（`/login google-ai-ultra` 式授权）后 `auth.json` 的 oauth 凭据能被 PiDeck 认证页正确显示为 `oauth`，模型列表出现 4 条 Gemini，7 天后过期时 pi 的重登提示不会被 PiDeck 当作崩溃；
- **`codemode` 提示词段**：开 `codemode` 的会话里，MCP server 的命名空间只出现在 `codemode` 段、`mcp_servers` 段只剩未连接的 server（PiDeck 不生成这两段，只需确认时间线/上下文条数无新增）；
- **MCP `codemode`/`deferred` 分家**：同一 server 分别配 `codemode` 与 `deferred` 时，PiDeck MCP 页显示的工具数与模型实际可见工具是否仍与文案一致；
- **`label`/`rank`**：用户在 models.json 手写 `label`/`rank` 后，PiDeck 保存表单/供应商卡片时不清丢这两个键（透传路径已按 `{...model}` 实现，需真实文件验证）。

## 1.8.0 审计矩阵（2026-12-03 发布；npm 包完整 dist 与 1.7.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.7.0` 与 `@1.8.0`（另加 `@earendil-works/pi-mcp@1.7.0`/`1.8.0`），解包后对契约面逐个 `cmp`（排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码与 `CHANGELOG` 确认语义；然后对 pi-ai 目录做条目级 diff，最后跑本机 pi 1.8.0 的零成本探针与 MCP 字段探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.7.0 **逐字节相同**；`bundle/rpc-entry.js` 只差 chunk 内容哈希；无新增命令、无事件形状变化 | **已核对无变化** | 逐文件 `cmp` | — |
| settings 面（`settings.schema.json` / `settings-manager.js` / `settings-defaults.js` / `settings-schema.js`） | 全部与 1.7.0 **逐字节相同** → 设置页无需新增键或控件 | 无需改动 | 逐文件 `cmp` | — |
| 扩展 API（`core/extensions/types.d.ts`）：新增 `pi.appendUsage(record: UsageRecord)` + `UsageRecord` / `AppendUsageHandler` 类型（`kind` 命名来源如 `"subagent"`，`note` 补充说明）；只增不删 | PiDeck 的 4 个内置扩展不调 `appendUsage`（`grep -rn "appendUsage" src resources` 零命中），运行时也不用这些类型；写入的 `usage` 条目是**已有**的 `UsageEntry` 形状（1.7.0 起 cache warming 就在写），`sessionContextProjection.ts` 按 message/custom_message/branch_summary/compaction 白名单取上下文，`usage` 条目天然不进上下文；`sessionProcessEvents.ts` 已把它当 usage 行展示 | 无需改动（观察项：将来 PiDeck 想统计 subagent 成本时直接消费，不用自己累加） | `core/extensions/types.d.ts` diff；`grep -rn "appendUsage" src resources` 零命中；`docs/session-format.md` diff 只加了指向 `pi.appendUsage()` 的说明，条目形状与 `CURRENT_SESSION_VERSION=3` 不变 | — |
| SDK 入口（`dist/index.js` / `index.d.ts`）：新增导出 `SHELL_COMMAND_ENV_VAR`、`ShellConfig`、`UsageRecord`，**零删除** → `pi-auth-host` / `pi-enhance-host` 两个侧车入口安全 | 无需改动 | **已核对无变化** | `cmp` + 导出集合 diff（增加集：`SHELL_COMMAND_ENV_VAR` / `ShellConfig` / `UsageRecord`） | — |
| **Breaking：`getShellConfig()` 在 Windows 上对 Git Bash 等 `bash.exe` 返回 `commandTransport: "env"`**（WSL 启动器除外）：命令要放进 `SHELL_COMMAND_ENV_VAR` 指定的环境变量而不是接在 `args` 后，接 `args` 会直接报错（#12340） | PiDeck 全仓库零引用 `getShellConfig` / `SHELL_COMMAND_ENV_VAR`（内置扩展也不实现 TUI 渲染、不 spawn 这个 shell；PiDeck 自己的 bash 工具走自己的 `bashCommandRunner`） | 无需改动 | `grep -rn "getShellConfig\|SHELL_COMMAND_ENV_VAR" src resources tests` 零命中 | — |
| **Breaking：`SessionManager.open(path)` 不带 `sessionDir` 时 `/new`、`/fork`、`/clone` 落到会话 cwd 的默认目录**（不再取被打开文件所在目录）；新增 `getCustomSessionDir()`，`usesDefaultSessionDir()` 语义改为「是否显式给了自定义目录」；打开会话不再创建目录（写第一个会话文件时才建），`_rewriteFile` / `_flush` 都补 `mkdirSync` | PiDeck 不 import pi 的 SessionManager（自己读写 JSONL），只用 `--session <abs path>` 打开既有文件、从不传 `--session-dir`；PiDeck 的会话本来就存在 pi 的默认 `~/.pi/agent/sessions/<encoded-cwd>` 下，因此新落点与旧行为一致，且「不再在建会话时创建空目录」对会话扫描是净改善 | 无需改动（落点列入待真实回归） | `core/session-manager.js` diff；`CURRENT_SESSION_VERSION` 仍 3；`grep -rn "--session-dir" src/main/pi` 零命中 | — |
| **Breaking：OpenRouter 聊天式生图协议 `openrouter-images` → `openrouter-chat-images`**；`openrouter-images` 改指 OpenRouter 的 `POST /images`（1.8.0 新增 56 条专属生图模型）。1.7.0 存的 image 模型由 pi 加载时迁移 | PiDeck 生图是自有链路（不读 catalog 的 image 条目），聊天协议下拉（`PROVIDER_API_OPTIONS`）本来就不含两者；`models.json` 的 `api` 只 trim 透传、不校验枚举，用户旧值不会被 PiDeck 拒绝 | 无需改动（补锁两条回归） | `tests/modelUserAgentOverride.test.mjs` 把 `openrouter-chat-images` 与 `openrouter-images` 都锁为非聊天协议；`tests/piAiBuiltinCatalog.test.mjs` 锁 `openrouter/auto` 的 image 条目 api 已改名、`openrouter-images` 只服务 image 条目；`grep -rn "openrouter-images" src/` 零命中 | — |
| **MCP：新增 `protocol` 字段**（`"auto"`（默认）或 `"2026-07-28"`，stdio/HTTP 通用），mcp.json 新增顶层 `$schema`；校验在 `@earendil-works/pi-mcp` 的 `validateBaseFields`（非法值 → 该 server 判无效并跳过）；pi-mcp 新增 `dist/config-schema.js`（用 `@earendil-works/pi-schema` 组装的发布用 JSON Schema）；`core/mcp-servers.js` 只改注释并导出 `MCP_EXPOSURES` / `MCP_EXPOSURE_ALIASES`，`extensions/mcp/config.js` 只导出 `OVERRIDE_KEYS`（**名单未变**，仍是 enabled/exposure/toolExposure） | `McpServerDefinition` 补 `protocol?: McpProtocolVersion`，`validateMcpServerValue` 按 pi 同口径报错（文案 `protocol must be "auto" or "2026-07-28"`），避免 PiDeck 页面显示「生效」而 pi 静默跳过；`$schema` 与未知 server 字段本来就 `{...value}` round-trip（有测试锁）；**不加专用控件**：低频 + 结构化编辑走 `RawTab` 源文件编辑（与 1.7.0 对 `supportsReasoningReplay` 的取舍一致） | **本轮已适配** | `src/shared/types/mcp.ts`、`src/main/config/mcpConfig.ts`、`tests/mcpConfig.test.mjs`（protocol 合法/非法 + `$schema`/未知字段 round-trip）；真实 pi 1.8.0 复现：合法值通过、`2025-11-25` → `errors: ["... server \"badproto\": protocol must be \"auto\" or \"2026-07-28\""]` | 若 `protocol` 变成高频排错点，再加常驻控件（需三语词条 + 契约测试） |
| MCP `2026-07-28` 无状态协议（pi 仍先 `initialize`，被拒才用 `server/discover`；stdio 被拒后重启一次；工具变化走 `subscriptions/listen`；`mcp.json` 里写 `protocol` 可对双版本 server 强制它） | PiDeck 作为 MCP **server**（`PiDeckMcpService` / `PiDeckMcpHttpServer`）答 `initialize`、走既有分支 → 仍按旧版协商；`pi mcp list --json` 的输出形状未变（仍无 `protocol` 字段），`parseMcpListOutput` 只挑已知字段 | 无需改动（连接状态列入待真实回归） | `extensions/mcp/cli.js` 逐字节相同 + 真实 `pi mcp list --json` 输出比对（见本节末） | — |
| **Breaking（Windows）：cross-spawn 7.0.6 → 7.1.2**（修 GHSA-ghv9-86vm-4v8m）把整条 `command` 当一条命令引号包裹 → `"command": "npx -y foo"` 这种内嵌参数写法从此失败（Linux 一向如此），参数必须放 `args` | PiDeck 的商店目录（`mcpServiceCatalog.ts`）与智能添加（`parseSmartAddInput`）本来就拆成 `command` + `args`；但 JSON 粘贴 / 手写仍可能带内嵌参数，pi 只会在连接时静默失败。`validateMcpServerValue` 新增前置错误：`command must be a single executable without arguments; put them in args`（判据只看「无路径分隔符 + 带空白」，含空格的绝对路径如 `C:\Program Files\nodejs\npx.cmd` 仍视为合法） | **本轮已适配** | `src/main/config/mcpConfig.ts`、`tests/mcpConfig.test.mjs`；真实 pi 1.8.0 复现：`"command": "node -e 0"` → `failed … '"node -e 0"' 不是内部或外部命令` | 上游若改回「命令 + 参数整体透传」再删这条规则 |
| minimatch 11.0.3 → 11.0.9（修 GHSA-cf2h-pxjq-68xw 等）：模型选择、包过滤与 Windows 上的 `find` glob 展开超 10 万个模式时改为报错而非挂死 | pi 进程内行为，PiDeck 不解析这些 glob 结果 | 无需改动 | `diff -rq` 文件清单 | — |
| **pi-ai 1.7.0 → 1.8.0**：1858 → **1845** 条（chat 1701→1666 / classifier 83→**104** / image 74→75），新增 72 / 移除 85 / 字段变更 173（`cost` 138、`maxTokens` 23、`contextWindow` 12、`api` 12、`thinkingLevelMap` 9、`compat` 8、`input` 5、`inputLimits` 3、`name` 2、`providers` 1）；**`baseUrl` 零变化、新增/下线 host 各 0**（用量探针 host 白名单与 `KNOWN_PROVIDER_ENDPOINTS` 无需改）；12 条 `api` 变更全是 OpenRouter 生图改名；默认模型换血：`opencode` 的 `kimi-k2.7-code`（已下架）→ `kimi-k3.1-pro`；下架 anthropic `claude-sonnet-4-5(-20250929)` 与 google-vertex `gemini-2.5-{pro,flash,flash-lite}`；classifier 扩到 104（Baseten 5 个决策模型、OpenCode Zen/Go 的 `jev-1.14`/`gemini-decision-1`/`gpt-6-luna-decision`、Radius 决策模型，`jev-1.13` 起可收图） | 重锁 pi-ai 1.8.0（连带 `pi-schema` / `pi-telemetry` 1.8.0，lock 只留这三个包的 hunk）、重生成 catalog、更新 packaging 断言 | **本轮已适配** | `package.json`/`package-lock.json`、`resources/pi-ai-catalog*.json`、`tests/piAiCatalogPackaging.test.mjs`（pin 1.8.0）、`tests/piAiBuiltinCatalog.test.mjs`（1.8.0 上下架/生图改名/分类扩面/compat 透传）；`npm run check:pi-ai-catalog` → up to date（1845 条） | 无 |
| `prompt()` 同 tick 竞态（#12186）：空闲会话收到两条 prompt 时，第二条改为按 `streamingBehavior` 排队（或按同规则拒收），不再报 `Agent is already processing a prompt`；`/tree` 分支摘要把选中的 user/custom message 纳入 `preparation.entriesToSummarize`，`commonAncestorId` 改为它的父；终端消失（无 SIGHUP）时走与 SIGHUP 相同的清理、最多 5 秒、退出码 **129**，非终端的 `EPIPE`/`EIO` 改为「上报崩溃」 | PiDeck 只在 `PiRpcClient` 层用 `streamingBehavior`；`promptDispatch.ts` 据 `Agent is already processing` 判定 pi 真实忙碌并补 `streamingBehavior` 重发——**该分支只在 pi 真流式中触发（此时 pi 仍要求 streamingBehavior）**，本次改的是「空闲时同 tick 竞态」，只让那条路径少一次报错；`session_before_tree` PiDeck 四个内置扩展全不注册；停止顺序（stdin EOF → 宽限期 → taskkill）与新的 129 清理不冲突 | 无需改动（三条列入待真实回归） | `core/agent-session.js` diff；`grep -rn "session_before_tree" src resources tests` 零命中；`promptDispatch.ts` / `abortStreamGateController.ts` | — |
| 其余 pi 修复（CHANGELOG 列）：`/login llama.cpp` 等在目录刷新后给引导、WSL 检测统一回退到 `/proc/version`、HTML 导出 `$$`/`$&` 替换展开、对话框预填与 undo/kill/yank、codemode 脚本声明 `tools`/`console` 不再 SyntaxError、llama.cpp 未加载模型的 context_window、Codex WebSocket 重发全量历史、`pi auth print-api-key --model` 解析、技能 `SKILL.md` 内存占用、xterm `modifyOtherKeys` 与 Kitty CSI-u（含 Shift+Backspace/Delete） | 均为 pi 进程内/TUI/安装器/codemode worker 行为，RPC 事件形状与会话 JSONL 格式不变；`skills.md` 里 `allowed-tools`「parsed but ignored by Pi」PiDeck 零引用 | 无需改动 | `diff -rq` 文件清单；`grep -rn "allowed-tools\|allowedTools" src resources scripts tests` 零命中 | — |

**本机实测（2026-12-03，pi 1.8.0，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi D:/nodejs/npm-global/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。
- **MCP 新字段（真实 pi 1.8.0）**：带 `$schema` + `"protocol": "2026-07-28"` / `"auto"` 的 mcp.json 在 `pi mcp list --json` 下正常列出，输出字段与 1.7.0 一致（无 `protocol`）；`"protocol": "2025-11-25"` → `servers: []`、`errors: ["<path>: server \"badproto\": protocol must be \"auto\" or \"2026-07-28\""]`，与 PiDeck 的新校验同口径。
- **Windows 内嵌参数 command（真实 pi 1.8.0）**：`"command": "node -e 0"` → `failed … MCP connection closed … '"node -e 0"' 不是内部或外部命令`；拆成 `command` + `args` 后进入正常连接流程。证据链：cross-spawn 7.1.2 把整条命令引号包裹。
- **会话压缩投影 vs 官方实现（真实 pi 1.8.0）**：临时把 `tests/sessionContextProjection.test.mjs` 的 `loadPiOracle` 指向本机 `pi-coding-agent/dist/core/session-manager.js`（file URL，未提交机器路径）后，差异校验用例 **6/6 一致**；默认路径下该用例仍按设计跳过。

**仍未验证/不适用（1.8.0）**：

- 真实模型会话（真 provider、真 AK）上的流式/工具/压缩全链路仍未跑——与 1.7.0 一致，属长期缺口；
- DSH host 带 pi-ai 1.8.0 的会话启动与流式（见「pi-ai 依赖边界」：DSH 与 PiDeck 共根 `pi-ai`，下次 runtime 打包就会带 1.8.0）；

**待真实回归（1.8.0）**：

- **`SessionManager.open` 落点**：PiDeck 用 `--session <abs path>` 打开会话（含导入/迁移来的、在另一目录的会话）后，`/new`、`/fork`、`/clone` 产生的文件必须仍落在 PiDeck 会扫描的目录里，会话列表能看到它们、不会散落到别处；
- **同 tick 连发 prompt**：用户双击发送或链式发送时，pi 1.8.0 把它排队而非抛 `Agent is already processing` → `promptDispatch` 的「补 streamingBehavior 重发」分支在这种竞态下不再触发，确认不出现重复投递或消息丢失；
- **终端消失路径**：窗口/宿主被强杀导致 pi 的 stdout/stdin 管道先断时，pi 1.8.0 会上报 `EPIPE`/`EIO` 崩溃或走 129 清理 → 确认 PiDeck 日志面板不出现误报的「会话崩溃」，且停止流程仍能收敛；
- **扩展 `appendUsage`**：若用户装了自己调 `pi.appendUsage()` 的扩展，`usage` 条目（`kind:"subagent"`）应只作为 usage 行出现在会话视图、不进模型上下文、不打断父链；
- **MCP `2026-07-28` 服务**：拒绝 `initialize` 的 server 在 PiDeck MCP 页上 `connected` / `needs-auth` 状态与工具列表是否仍准确（pi 现在会重启一次 stdio server、并用 `subscriptions/listen` 跟进工具变化）；
- **PiDeck 自己的 MCP server**：pi 1.8.0 客户端连 `PiDeckMcpService` / `PiDeckMcpHttpServer` 时仍走 `initialize` 分支，工具注册与取消注册正常。

## 1.7.0 审计矩阵（2026-11-27 发布；npm 包完整 dist 与 1.6.1 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.6.1` 与 `@1.7.0`（另加 `@earendil-works/pi-ai@1.6.1` / `@1.7.0`），解包后对契约面逐个 `cmp`（排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码与 `CHANGELOG` 确认语义；然后对 pi-ai 目录做条目级 diff，最后跑本机 pi 1.7.0 的零成本探针与两个 models.json 坏数据探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.6.1 **逐字节相同**；`bundle/rpc-entry.js` 只差 chunk 内容哈希（入口逻辑同一个）；无新增命令、无事件形状变化 | **已核对无变化** | 逐文件 `cmp` | — |
| 扩展 API 与 SDK 入口 | `core/extensions/types.d.ts`、`dist/index.js`、`index.d.ts` 与 1.6.1 **逐字节相同**（资源加载/包管理/会话管理器/MCP CLI 同样相同） | **已核对无变化** | 逐文件 `cmp` | — |
| **Breaking：安装遥测整体移除**：`core/telemetry.js` 删除，`SettingsManager.get/setEnableInstallTelemetry()` 删除，`settings-defaults` / `settings-schema` 去掉 `enableInstallTelemetry`，`PI_TELEMETRY` 环境变量与 `--help` 行移除；`getClientIdentity(settingsManager)` → `getClientIdentity()`，`PI_ATTRIBUTION` 恒随请求发送 | PiDeck 全仓库零引用该设置键与 `PI_TELEMETRY`（自己的 `TelemetryService` 是 PiDeck 自己的心跳，与此无关）；pi 的 settings schema 是 `additionalProperties: true`，用户 settings.json 里残留的 `enableInstallTelemetry` 会被静默忽略、不报错，PiDeck 的读-改-写往返也不会删它 | 无需改动（观察项：残留死键仍作为「其他设置项」出现在设置页） | `grep -rn "enableInstallTelemetry\|PI_TELEMETRY" src resources docs` 零命中；`dist/core/settings-schema.js` 的 `additionalProperties: true` | 若要把死键清出设置页，按「已废弃键」过滤后再收口 |
| **models.json 无效不再「静默不可用」**：`createAgentSessionServices()` 把解析错误放进 `diagnostics`，各模式统一经 `writeDiagnosticsToStderr` 打到 **stderr**（`Warning: models.json error: <原因>`）；`cli/list-models.js` 里旧的单点 `Warning: errors loading models.json:` 打印删除 | PiDeck 不按文案匹配任何 models.json 错误（内置诊断 Agent 只读 `config.parsable`）；stderr 走 `PiProcess` 的 8KB 诊断缓冲与日志面板，不进 JSONL 解析；`pi --list-models` 的表格输出形状未变，`modelListCache` 照旧解析 stdout | 无需改动（观察项：未来把这条提升为用户可见提示时用新前缀 `models.json error:`） | 1.7.0 源码 diff；本机实测两个入口（见本节末） | — |
| 新 CLI 面：程序恢复（OSC 7577）+ `--agent-dir <dir>`（等价 `PI_CODING_AGENT_DIR`，只为终端能重放启动参数）；`args.js` 新增 `resumeFlags` 收集 | `--mode rpc` 只做 `takeProgramResumeToken()`、不创建 `ProgramResumeReporter`（reporter 只在 interactive 实例化），因此不会往 stdout 写 OSC 序列；PiDeck 不用 `--agent-dir`，仍以 env 传配置目录；`getAgentDir()` 不再在模块加载期缓存，对 PiDeck 的 env 注入路径是净修复 | 无需改动 | `dist/main.js` diff（reporter 仅在 interactive 分支）；`grep -n "7577\|programResume" dist/modes/rpc/*.js` 零命中 | — |
| codemode 生图：`models.generateImages()` 新增第三参 `{ aspectRatio, size }`；`KnownImageApi` 增 `pi-image`（Radius 网关生图）；Radius 网关配置的 `classifiers` 拆成 `decision` / `images` | PiDeck 生图是自有链路（`ImageGenService` 直连 OpenAI 兼容 `/images`，凭据来自 `imagegen.json`），不读 catalog 的 image 条目、不调 codemode；1.7.0 的静态目录里 `pi-image` 条目为 0（Radius 生图只在 discovery 配置里），`openrouter` 生图条目只是补了 `cost.imageOutput` / `input` 等字段 | 无需改动 | `grep -rn "openrouter-images" src/` 只命中聊天/生图隔离逻辑；`tests/modelUserAgentOverride.test.mjs` 补锁 `pi-image` 也不是聊天协议 | — |
| GitHub Copilot / Bedrock 缓存与推理回放：切思考档位保留 prompt cache、Copilot Claude 支持 cache warming；catalog 侧 copilot 21 条新增 `promptCache{short,long}`、Bedrock compat 新增布尔键 `supportsReasoningReplay`；Bedrock 的 Kimi K3/K3.1/GLM 5.3 补上思考档位 | PiDeck catalog 全字段透传（`promptCache` 不消费），主进程条目只投影 PiDeck 实际消费的字段；compat 面板仍只管理 7 个布尔键，`supportsReasoningReplay` 是 Bedrock 专用低频键 → 不加控件（用户可在源文件编辑里写） | 无需改动（观察项：用户真需要时再加 compat 控件） | `src/renderer/src/config/modelCompatFields.ts`、`src/main/pi/piAiBuiltinCatalog.ts` 的 `catalogEntryFromArtifact` | 若要给 `supportsReasoningReplay` 做控件，需三语词条 + 契约测试 |
| `core/compaction/compaction.js`：`excludeFromContext` 的 `!!` 输出不再计入上下文估算（不再触发提前压缩/挤掉近期历史） | PiDeck 的上下文占用直接透传 pi 的 usage/估算结果，不在自己这边重算 → 净改善 | 无需改动 | `diff` + `src/main/pi/AgentManager.ts` 的 usage 透传 | — |
| 环境变量语义拆分：`PI_OFFLINE` 现在同时禁用 pi.dev 的最新版本检查**与**模型目录刷新；`PI_SKIP_VERSION_CHECK` 只关交互启动的版本检查、**不再阻止目录刷新** | PiDeck 只在扩展 `list` / `remove` 子命令上注入 `PI_OFFLINE=1`（`ExtensionManager.runPi` 的 `offline !== false` 分支），store install / update 显式不注入 → 新语义下这些命令只是更快、不去 pi.dev，行为不变；会话进程不注入这两个变量，冷启动目录刷新走显式的 `pi update --models`，不受该拆分影响 | 无需改动 | `src/main/extensions/ExtensionManager.ts`（`runPi` 的 `PI_OFFLINE` 注入点）、`src/main/pi/modelListCache.ts`；`docs/environment-variables.md` diff | — |
| **pi-ai 1.6.1 → 1.7.0**：1851 → **1858** 条（chat 1696→1701 / classifier 81→83 / image 74），新增 45 / 移除 38 / 字段变更 136（`cost` 91、`compat` 22、`maxTokens` 13、`providers` 12、`thinkingLevelMap` 10、`promptCache` 10、`contextWindow` 5、`name` 1）；**`baseUrl` / `api` 零变化、新增/下线 host 各 0**；默认模型换血：cloudflare-workers-ai / ai-gateway → `@cf/zai-org/glm-5.3`、ant-ling → `Ling-3.1-flash`（`Ring-2.6-1T` 退役，`thinkingFormat: "ant-ling"` 降为 `deepseek` 的 deprecated 别名）、Qwen Token Plan → `qwen4-max`（`qwen4-max-preview` 退役）；新增 `promptCache` / `cost.imageOutput` / `supportsReasoningReplay` 字段 | 重锁 pi-ai 1.7.0（连带 `pi-schema` / `pi-telemetry` 1.7.0，lock 只留这三个包的 hunk）、重生成 catalog、更新 packaging 断言；端点 host 集合未变 → 用量探针 host 白名单与 `KNOWN_PROVIDER_ENDPOINTS` 无需改 | **本轮已适配** | `package.json`/`package-lock.json`、`resources/pi-ai-catalog*.json`、`tests/piAiCatalogPackaging.test.mjs`（pin 1.7.0）、`tests/piAiBuiltinCatalog.test.mjs`（1.7.0 上下架/默认切换/档位/透传）；`npm run check:pi-ai-catalog` → up to date（1858 条）、`check:pi-ai-catalog-drift` → 无漂移 | 无 |
| 其余 pi 修复（CHANGELOG 列）：`/llama` 下载选中项、键位提示跟随重映射、Windows Ctrl+Break 正常退出、`!!` 上下文估算、Konsole Kitty 图片、Bedrock Kimi/GLM 思考档与 reasoning 回放、Copilot `openai-completions` 推理状态、OpenRouter 生图失败不再报成功 | 均为 pi 进程内/TUI/安装器/协议内部行为，RPC 事件形状与会话 JSONL 格式不变 | 无需改动 | `diff -rq` 文件清单 | — |

**本机实测（2026-11-28，pi 1.7.0，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi D:/nodejs/npm-global/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。
- **models.json 坏数据 → 诊断上报（真实 pi 1.7.0）**：隔离 `PI_CODING_AGENT_DIR` 里写 `"contextWindow": "32000"`，`pi --list-models` 与 `pi --mode rpc` 都在 **stderr** 打出 `Warning: models.json error: Invalid models.json schema: - providers.myrelay.models.0.contextWindow: must be number`，退出码 0、**stdout 为空/无污染**（RPC 协议流未被诊断文本插入）；`--list-models` 的 stdout 变成 `No models available. …` 引导文案。→ 证明 PiDeck 侧只需继续只解析 stdout、把 stderr 收进诊断缓冲。

**仍未验证/不适用（1.7.0）**：

- 真实 Copilot 账号上的 prompt cache 命中（切思考档位/换工具后 `usage.cacheRead` 是否仍非 0）：需要真 AK，静态不可判；
- DSH host 带 pi-ai 1.7.0 的会话启动与流式（见「pi-ai 依赖边界」：DSH 与 PiDeck 现在共用根 `pi-ai`，下次 runtime 打包就会带 1.7.0）；
- 程序恢复（OSC 7577）只在支持的终端（Rex 等）里可观察，PiDeck 的 RPC 子进程不产生该序列，属不适用；
- 终端里 `pi --agent-dir` 的重放命令：PiDeck 不消费该 flag，属不适用。

## 1.6.1 审计矩阵（2026-11-25 发布；npm 包完整 dist 与 1.6.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.6.0` 与 `@1.6.1`，解包后对契约面逐个 `cmp`（排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码与 `CHANGELOG` 确认语义；另加一轮本机 pi 1.6.1 的零成本 CLI/RPC 探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.d.ts` 与 1.6.0 **逐字节相同**：无新增命令、无事件形状变化 | **已核对无变化** | 逐文件 `cmp` | — |
| `rpc-mode.js` 关闭语义：① `SIGTERM` 与 `SIGHUP` 都触发优雅关闭（`win32` 不再排除 SIGHUP）；② `dispose()` 之后再补一次 `killTrackedDetachedChildren()`，Windows 上正在跑的 `bash` 子进程不会因为进程退出赢下竞态而残留 | PiDeck 的停止顺序（stdin EOF → 宽限期等待 → `taskkill`/SIGKILL）与新的信号语义兼容；关控制台/标签不再跳过 `session_shutdown`，对 PiDeck 的删除会话/重启 pi 路径是净改善 | **已核对无变化**（本机实测：EOF 结束 RPC 时有长命令在跑 → pi 自己退出、8s 内子进程清零、`session_shutdown` 仍执行） | `cmp` + `src/main/pi/PiProcess.ts` 停止路径 | — |
| `modes/rpc/jsonl.js`：RPC 行读取不再每块重扫未完成的长行（含图片的消息不再二次耗时）；llama.cpp 事件接受孤立 CR 与跨块 CRLF | PiDeck 通过 stdio 发大消息（长 prompt / 图片）正是这条路径，属性能净改善；事件形状不变 | 无需改动 | `cmp` + CHANGELOG #12224 | — |
| 扩展 API（`core/extensions/types.d.ts`）：`ctx.ui.select/confirm/input` 新增可选 `blockedKind`（OSC 7501 程序状态，`permission`/`question`/`auth`）；`after_provider_response` 的文档改为「每个 HTTP 响应，含错误与重试」 | PiDeck 内置扩展走 GUI 桥，不实现 TUI 渲染、不传 `blockedKind`；语义变化见下一行 | 无需改动 | 类型 diff + `grep blockedKind resources/` 零命中 | — |
| **`after_provider_response` 由「只报成功」变「每次尝试都报」（行为面，Breaking）**：1.6.1 起**每个 provider HTTP 响应**都触发，含 4xx/5xx 错误响应与每次重试尝试（OpenAI / Azure / Anthropic / Google；此前只有 OpenAI Codex 等少数 provider 如此）。源码：`pi-ai` 的 `onErrorResponse → options.onResponse`（`retryProviderRequest` 内）是 1.6.1 新增，此前只有成功响应那一条 `onResponse`。**注意另一半前提也容易被误判**：`before_provider_request`（`onPayload`）是**每次 stream 调用各一次**，而 pi 的重试发生在 stream 之上，所以重试时每次尝试都会重建 payload（本机实测：503×2→200 得 3 条请求帧 + 3 条响应帧严格交替）——1.6.0 下这种情形是「多请求帧 + 1 响应帧」，FIFO 会把这条响应配到**第一次尝试**的 traceId（错配）；1:2 仍可能出现（Anthropic 线程回退：一次 payload 发两次） | `pi-deck-model-trace` 原实现是 FIFO「一条请求配一条响应，响应即出队」：重试时配到首次尝试、终态失败（网络级失败无 HTTP 响应）留下的孤儿请求还会把**下一条**响应的 traceId 错配。已改为「同会话当前请求单槽 + 每个响应各发一行」：新的 `before_provider_request` 直接替换未完成旧项（孤儿不再累积），`durationMs` 按上一次响应（本次尝试）计 | **本轮已适配（本机实测双探针）** | `resources/extensions/pi-deck-model-trace.ts`（文件头约束 5）、`src/shared/types/modelTrace.ts`、`tests/modelTraceExtension.test.mjs`（「重试多响应」「孤儿请求不错配」两例） | 无 |
| **settings：`showCacheMissNotices` → `notices.{cacheMisses,cacheWarming,compactionCosts,reasoningDrops}`（Breaking）**：`settings-manager.js` 读取时自动迁移（已存在的 `notices.*` 优先）并删除旧键，`getShowCacheMissNotices()` / `setShowCacheMissNotices()` 移除，改为 `getNotices()` / `setNotice()`；`settings.schema.json` 里旧键标 `deprecated` | PiDeck 零引用 `showCacheMissNotices`（设置页没有该控件，未知键随读-改-写往返保留）→ 迁移由 pi 自己完成，PiDeck 不写也不展示显式控件 | 无需改动（本机实测：pi 落盘后旧键消失、四项就位；PiDeck `writePiConfigFile` 写入不复活旧键） | `grep showCacheMissNotices src/ resources/` 零命中；`ConfigManager` 读-改-写保未知键 | 若要给「提示条」做 GUI 开关，改用 `notices.*` 四键（三态语义由 pi 承担） |
| `settings-schema.js` / `settings-defaults.js` 同步 `notices` 默认值（四项均 `false`） | PiDeck 不消费 pi 的 settings schema（无 schema 驱动表单） | 无需改动 | `grep settings.schema src/` 只命中 DSH 相关注释 | — |
| `models.schema.json`（文档性）：`thinkingLevelMap` 描述改为「字符串=发给 provider 的值，`null`=隐藏该档；`off`–`high` 缺省走 provider 默认，**`xhigh`/`max` 是 opt-in，只在映射为字符串时才提供**」；`compat.supportsStrictMode` 适用面扩到 `google-generative-ai` / `google-vertex`（Gemini 3+ 无版本号前缀 id 也算） | PiDeck 的档位可用性来自 catalog `thinkingLevelMap` + RPC `get_available_thinking_levels`，`ThinkingLevelMap` 类型已把 `xhigh`/`max` 当普通档位（`null` 即不提供）；compat 面 spread 合并、`supportsStrictMode` 三态处理 → 语义变化穿透到运行时，表单无需改 | 无需改动 | `src/shared/types/modelSpecs.ts`、`addProviderDraft.ts`、`ProviderConnectionForm.tsx` | — |
| **bash 工具结构化输出新增 `full_output_error`（`details.fullOutputError` / `BashResult` / `BashExecutionMessage`）**：截断后的完整输出**无法**落临时文件（`/tmp` 满、配额、不可写）时给出原因；顺修「结尾是 >50KB 长行 + 空行时显示 `(no output)`」与写文件失败导致的崩溃；`core/extensions/runner.js` 的 result 校验同步放行该字段 | PiDeck 原来只读 `details.truncation` / `details.fullOutputPath` 渲染「完整输出已保存到 <路径>」，新字段被安全忽略；此前的空白提示与崩溃都是 pi 进程内行为 | **本轮已适配**（补消费：没落盘时给「完整输出未能保存：<原因>」，不再只显示截断） | `src/shared/formatToolDetail.ts`（`PiToolTruncation.fullOutputError`，与 `fullOutputPath` 互斥、_path 优先）、`ToolCallComponents.tsx`、`tests/formatToolDetail.test.mjs`、`tests/toolFullTextDelivery.test.mjs`、`tests/binaryPreview.test.mjs`、i18n `tool.piOutputNotSaved` | 无 |
| 会话文件（`core/session-manager.js`）：读取路径修复——长行不再逐块重扫（只扫新增文本）、`contextEntries` 用索引循环代替大数组展开；`CURRENT_SESSION_VERSION` 仍 **3** | PiDeck 自己扫描/投影会话（`SessionScanner`/`SessionHistoryReader`），不调 pi 的 list；写路径与条目形状不变。附带修复「压缩后 >12 万条历史加载 `Maximum call stack size exceeded`」对 PiDeck 的超长会话是净改善 | **已核对无变化** | `cmp` + 常量核对 + `SessionHistoryReader` 不受影响 | — |
| `core/auth-storage.js`：`auth.json` 里存的是解析失败的 `!command` 时，`/login` 不再误报「已配置」，`getProviderAuthStatus()` 返回 `{ configured: false, source: "stored" }`，同一 `!command` 再次输入会重跑 | PiDeck 的 `pi-auth-host` 只在 `status.configured` 为真时写 `credential` 字段（取不到就省略，宿主按「未知=保留」），新返回值下登录列表会如实显示未配置 | 无需改动（本机实测已确认） | `resources/pi-auth-host.mjs` 的 `describeProvider` | — |
| 模型目录与默认值：mistral 默认 `devstral-medium-latest` → `mistral-medium-latest`（Devstral 退役）；新增 GitHub Copilot `gpt-6-luna-decisions` 与 Radius 的 decision models，可从 codemode `models.classify()` 调用、结果带 `responseId`（OpenRouter System One 用真实计费替换估算）；Copilot 只列账号可用的 decision models | PiDeck 不硬编码默认模型、不使用 codemode `classify()`（decision/classifier 条目只作为 catalog 能力数据存在，随 pi-ai 重新生成） | 无需改动 | `grep classify src/` 零命中（同名函数均为 PiDeck 自有分类器） | — |
| 其余 pi 修复（CHANGELOG 列）：Windows 上按 `git var GIT_SHELL_PATH` 找 Git Bash（不再误用 WSL `System32\\bash.exe`）；`pi update` 从 WSL 跑 Windows 安装时直接拒绝；Gemini 4 Hydrogen/Neon 的 `xhigh` 映射；`openai-codex` 的 GPT-6 不再固定从 `medium` 起；Codex WebSocket 过期丢 reasoning；Cloudflare 525 / gateway 暂时不可用 / Anthropic `api_error` / OpenRouter 空响应 / `finish_reason: error` / 限流等重试覆盖；`request_too_large` 子串误判触发压缩；Bedrock `HTTPS_PROXY` + AWS SSO；OpenAI Decisions 计费漏算缓存 token；Wayland `wl-copy` 误判 MIME；Tabby 右键重复粘贴；Mermaid 宽度提示；`/tree` 历史重复、`!` 输出折叠、`/login` 首次设置 logo 与主题 | 均为 pi 进程内/TUI/安装器行为，RPC 事件形状与会话 JSONL 格式不变；重试覆盖变宽只影响 PiDeck 看到的重试次数（诊断行会多，见上一行） | 无需改动 | `diff -rq` 文件清单 | — |
| **pi-ai 1.6.0 → 1.6.1**：1853 → **1851** 条（chat 1698→1696 / classifier 81 / image 74），新增 54 / 移除 55 / 字段变更 188；`baseUrl` 或 `api` 变更 11 条（HuggingFace ↔ Together 路由条目互换、Cloudflare AI Gateway 补 `openai-responses` 三条、opencode `inference/go/openai/v1` → `inference/openai/v1`、typesafe-system-one 两条改走 OpenRouter），**新增/下线 host 各 0**；pi-ai 新增依赖 `@aws-sdk/credential-provider-node@3.972.82`、`@google/genai` 2.32.0 → **3.6.1**（连带 `protobufjs` 7.6.6） | 重锁 pi-ai 1.6.1（连带 `pi-schema` / `pi-telemetry` 1.6.1）、重生成 catalog、更新 packaging 断言；端点 host 集合未变 → 用量探针 host 白名单与 `KNOWN_PROVIDER_ENDPOINTS` 无需改 | **本轮已适配** | `package.json`/lock（只留 pi 相关 hunk）、`resources/pi-ai-catalog*.json`；`npm run check:pi-ai-catalog` → up to date（1851 条）、`check:pi-ai-catalog-drift` → 无漂移 | 无 |

**本机实测（2026-11-26，pi 1.6.1，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi <安装目录>/pi.cmd` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。与 1.6.0 轮同结果。
- **真实重试链路已实测（本地假 provider，不需要真实模型）**：
  - 探针 A（OpenAI 兼容假 provider 前两次回 503、第三次 SSE，`retry.baseDelayMs=60`）：provider 侧真的收到 3 次请求；扩展推来 **3 条请求帧 + 3 条响应帧**，状态码依次 `503,503,200`，时序严格交替（请求→响应→下一请求），**第 i 条响应配到第 i 次尝试的 traceId**，`durationMs` 分别是 21ms / 2ms / 3ms（单次尝试，非累计）。→ 证明 1.6.1 的「错误响应也报」让重试链路回到成对，且新配对口径在每个尝试上均正确。
  - 探针 B（假 provider 直接销毁连接 → 网络级失败；下一次 prompt 正常返回）：prompt 1 留下 **2 条请求帧、0 条响应帧**（孤儿），prompt 2 的响应 traceId 属于 prompt 2 自己的请求，**没有挂到孤儿请求上**。→ 证明新的「新请求替换旧项」确实治好了 FIFO 时代的错配。
- **认证例外通道（真实 pi SDK + 真实 `pi-auth-host.mjs`）**：`auth.json` 里 `openrouter` 存 `!exit 1`、`anthropic` 存 `!echo sk-probe-test`，`list` 返回里 openrouter **没有 `credential` 字段**（未配置）、anthropic 是 `{type:"api_key"}` → PiDeck 登录列表如实跟随 `getProviderAuthStatus()` 新语义，不需版本判断。
- **settings 迁移（真实 pi `SettingsManager`）**：旧 `showCacheMissNotices: true` + `defaultThinkingLevel: "low"` + 用户自写未知键 → 加载后内存是四项全 `true`；`setNotice("cacheMisses", false)` 落盘后文件里**旧键消失**、四项为 `false/true/true/true`、未知键保留。再用 PiDeck 的 `writePiConfigFile`（只改目标键）写一个 `theme` → 旧键**没有复活**、`notices.*` 与未知键均保留。
- **Windows 结束 RPC 时 bash 子进程（真实 pi 1.6.1，Git Bash）**：RPC `bash` 起一条 60s 长命令（进程表里看到 2× `bash.exe` + 1× `node.exe`），关 stdin 后 pi **在宽限内自己退出**（exit 0，非超时被杀），8s 内带标记进程 **清零**，同时 `session_shutdown` 扩展的标记文件已写出。

**仍未验证/不适用（1.6.1）**：

- 真实 provider（带鉴权/网关/流式中断）上的同一路径：上面的重试与孤儿探针用的是本地假 provider，覆盖了 HTTP 状态码分支与 SSE 解析，没跑真实 AK 与网关侧故障；
- “关控制台窗口/终端标签页触发 SIGHUP”那条：PiDeck spawn 的 pi 没有控制台窗口，走的是 stdin EOF + 宽限 + `taskkill`，那条路径不适用；
- OpenAI 兼容之外的真实 provider（Anthropic / Google / Bedrock）上 `onErrorResponse` 的覆盖度（源码确认已接入，未逐个跑）；
- 登录弹框里“重新输入同一条 `!command` 会重跑而不是复用缓存失败”：本轮只验了状态展示。

## 1.6.0 审计矩阵（2026-11-20 发布；npm 包完整 dist 与 1.5.1 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.5.1` 与 `@1.6.0`，解包后对契约面逐个 `cmp`（排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码与 `CHANGELOG` 确认语义；另加一轮本机 pi 1.6.0 的零成本 CLI/RPC 探针（见本节末）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令与事件类型面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.d.ts` 与 1.5.1 **逐字节相同**：无新增命令、无事件形状变化 | **已核对无变化** | 逐文件 `cmp` | — |
| `rpc-mode.js` 语义（三处）：① `new_session`/`switch_session`/`fork`/`clone` 不再各自重绑，改由 runtime host 的 rebind 回调统一重绑，且**先订阅再 `bindExtensions`** → RPC 客户端现在会收到 `session_start` 处理器发出的事件（如 `entry_appended`），处理器本身由「跑两次」变「跑一次」（#10470）；② 替换后 `takeUnreportedDiagnostics()` 写 **stderr**（stdout 只走协议）；③ `enabledModels`/`--models` 之类告警不再每次替换重复刷 stderr | `AgentManager.handlePiEvent` 是 `if (type === …)` 白名单链，未知类型（`entry_appended`）安全忽略，不会误建时间线卡片；`PiProcess` 把 stderr 单列给日志面板，不进 JSONL 解析；`session_start` 单次执行是净修复（PiDeck 的 goal/plan/todo/session-title 扩展都在 `session_start` 重建状态，旧版重复执行只是浪费） | **已核对无变化**（次数变化与 stderr 诊断列入待真实回归） | 本机探针（见下）；`src/main/pi/AgentManager.ts` 事件分发、`src/main/pi/PiProcess.ts` stderr 通道 | 若要消费 `entry_appended`（让扩展 `appendEntry` 的条目直接进时间线）再改投影 |
| 扩展 API（`core/extensions/types.d.ts`） | 只新增 `reportError(error: ExtensionError)`：`pi.events` 处理器抛错改走统一错误通道（RPC 模式下以 `extension_error` 事件送达，替换后迟到的错误被丢弃）。PiDeck 已有 `extensionError.ts` 收拢与启动期诊断队列，不消费新入口 | 无需改动 | 类型 diff + `core/extensions/types.d.ts` 新增行比对（仓库内同名 `reportError` 是文件树 hook 的无关实现） | — |
| **扩展组件 `render()` 返回 `readonly string[]`（#9549，Breaking）** | PiDeck 的内置扩展（`resources/extensions/*.ts`）都不实现 TUI 渲染（`grep pi-tui\|Container\|render()` 零命中），GUI 走自己的时间线投影 | 无需改动 | `resources/extensions/` 检索 | — |
| `dist/index.js` / `index.d.ts`（SDK 入口） | 两者与 1.5.1 **逐字节相同** → `pi-auth-host` / `pi-enhance-host` 入口安全。`core/agent-session-runtime.d.ts` 新增 `takeUnreportedDiagnostics()`（宿主可取一次性诊断），PiDeck 的两个侧车只用 ModelRuntime，不建 AgentSession/替换会话 | 无需改动（候选：将来接 SDK 会话时消费） | `cmp` + `grep bindExtensions / takeUnreportedDiagnostics src/main/pi` 零命中 | — |
| 会话文件格式（`core/session-manager.js`） | 唯一改动是 `listSessions` 读取健壮性（不再把 `signal` 交给 readline、循环内 `signal.throwIfAborted()`、`finally` 销毁流，修 #11956 的 `AbortError`/句柄泄漏）；写路径与条目形状不变，`CURRENT_SESSION_VERSION` 仍 **3** | **已核对无变化** | `cmp` + 常量核对 + `SessionScanner`/`SessionHistoryReader` 不受影响 | — |
| settings 面（`settings.schema.json` / `settings-manager.js` / `settings-defaults.js`） | 三者与 1.5.1 **逐字节相同** → 设置页无需新增键或控件 | 无需改动 | 逐文件 `cmp` | — |
| `models.schema.json` + `docs/models-configuration.md`：新增 compat `supportsStrictMode` 文档；`supportsDeveloperRole` 默认从「按 URL 自动探测」收窄为「仅 api.openai.com 为 true」；`supportsMessageThreads` 改为「baseUrl 在 api.anthropic.com 即为 true」（不再限 provider=anthropic）；`supportsMidConvoEffort` 扩到 `openai-codex-responses` | PiDeck 的 compat 编辑面 spread 合并，未知子键原样保留；`supportsStrictMode` 早已按三态处理、`supportsDeveloperRole` 只在用户表态时写盘（默认留空交给 pi）→ 语义变化穿透到运行时，无需表单改动；文案「API 不支持 developer role 时关闭」与新默认不冲突 | 无需改动 | `src/renderer/src/config/addProviderDraft.ts`、`ProviderConnectionForm.tsx` 的 spread/三态语义 | — |
| `package-manager.js` 安装/刷新包时可 `commandOutput: "capture"`：git/ssh 强制非交互（`GIT_TERMINAL_PROMPT=0`、`BatchMode=yes`）、失败只留尾部 8000 字符并给凭据提示；`resource-loader` 新增 `packageCommandOutput`/`onPackageProgress` | PiDeck 不消费 package-manager（扩展安装走 `pi install` CLI 与自有商店链路，`pi install` 仍是 live 输出） | 无需改动 | 全仓无 `packageCommandOutput`/`onPackageProgress` 消费点 | — |
| `pi mcp list --json` / `extensions/mcp/{cli,config}.js` / `core/mcp-servers.js` | 三者与 1.5.1 **逐字节相同** → MCP 页解析与校验无需改（`extensions/mcp/index.js` 的 tool_search 恢复修复属 pi 进程内） | 无需改动 | 逐文件 `cmp` | — |
| **Qwen Token Plan 换网关**：`qwen-token-plan` / `-cn` / `-individual` / `-individual-cn` 的 baseUrl 由 `token-plan.{ap-southeast-1,cn-beijing}.maas.aliyuncs.com` 改为 `token-plan.maas.qwencloudapi.com`（国际）/ `token-plan.maas.qianwenaiapi.com`（中国）；provider id 不变、旧 host 仍可用；新增 4 个 per-plan env key（旧共享 key 仍有效） | catalog 已随 pi-ai 1.6.0 更新（58 条 baseUrl 变更全在此处）；PiDeck 不硬编码这些 host（`KNOWN_PROVIDER_ENDPOINTS` 无条目、用量探针无候选、env key 无预设），端点全部由 catalog / `models.json` 驱动 | **已核对无变化** | catalog diff（新增 host 2 / 下线 host 2）；`grep aliyuncs src/` 零命中 | 旧 aliyuncs host 彻底下线后可删上游兼容分支（不在 PiDeck 侧） |
| 默认模型与目录：`openai`/`azure`/`openai-codex` 默认 `gpt-6.1-sol` → **`gpt-6.2-sol`**；新增 GPT-6.2 Astra/Sol（**拒绝 `none`/`minimal`，`off` 档不可用**）；Azure 1.05M context、Codex Sol 500K / Astra 272K；`qwen4-max-preview`、`deepseek-v4.1-flash*` | PiDeck 不硬编码默认模型；思考档位来自 catalog `thinkingLevelMap` + `get_available_thinking_levels`，`off` 不可用时由 pi 裁决 | 无需改动 | `grep gpt-6.2\|qwen4-max-preview src/` 零命中 | — |
| find 工具路径语义：模式相对搜索目录（同 grep `glob`）、`./` 前缀不再空结果、不再穿到搜索目录之上 | pi 进程内的工具行为，PiDeck 不解析路径模式 | 无需改动 | `diff -rq` 文件清单 | — |
| 其余 pi 修复（README/CHANGELOG 列）：Esc 打断批量工具调用时给未开始的调用补 `Operation aborted` 结果（会话 JSONL 多一条 toolResult）、`read` 不再把「模型不支持图片」写进持久 note、AbortError 崩溃/超大 edit diff 栈溢出/长单行 bash 尾部/`Connection closed.` 重试/OpenAI 丢 reasoning 的提示、模型回退提示在 RPC 模式走 stderr、`/resume` 选取与搜索高亮、Windows 托管安装 `pi update` 的 node 顺序 | 时间线可能多出「Operation aborted」工具结果卡片（如实展示）；其余为 pi 进程内/TUI/安装器行为，RPC 事件形状与会话格式不变 | 无需改动（列入待真实回归） | `diff -rq` 文件清单 | — |
| **pi-ai 1.5.2 → 1.6.0**：1773 → **1853** 条（chat 1643→1698 / classifier 64→81 / image 66→74），新增 129 / 移除 49；`baseUrl` 变更 58 条（全部是 Qwen Token Plan 换域名，见上），新增 host `token-plan.maas.qwencloudapi.com` / `token-plan.maas.qianwenaiapi.com`，下线 `token-plan.{ap-southeast-1,cn-beijing}.maas.aliyuncs.com` | 重锁 pi-ai 1.6.0（连带 `pi-schema` / `pi-telemetry` 1.6.0，pi-ai 新增的 `openai@7.59.0`、`@google/genai@2.32.0`）、重生成 catalog、更新 packaging 断言；用量探针与 `KNOWN_PROVIDER_ENDPOINTS` 无需改 | **本轮已适配** | `package.json`/lock、`resources/pi-ai-catalog*.json`、`tests/piAiCatalogPackaging.test.mjs`；`npm run check:pi-ai-catalog` → up to date（1853 条） | 无 |

**本机实测（2026-11-20，pi 1.6.0，零模型调用）**

- `node scripts/probe-pi-1.4-regression.mjs --pi <pi>` → **5 通过 / 0 失败 / 2 跳过**（`--live` 项为真实模型调用，本轮未跑）：扩展工具恢复、截断响应成对排除、恢复会话工具集合一致、`/share` 目标三种取值、opencode 端点仍为 `opencode.ai/inference`。注意：必须传 `pi.cmd`（或 `node dist/bundle/cli.js`），传无扩展名的 `npm-global/pi` 会 `ENOENT`。
- 新增一次性 RPC 探针（临时目录，未入库）：挂一个在 `session_start` 里 `pi.appendEntry` 的扩展，发两次 `new_session`。结果：`session_start` 处理器每次替换**只跑一次**（每个 runtime 内计数都是 1），`entry_appended` **3/3 到达 RPC 客户端**（启动 + 两次替换），替换响应照常 `success: true`，stderr 只有既有的 `No models available` 提示。→ 证明 1.6.0 的「先订阅后绑定」与「单次 `session_start`」两条语义对 PiDeck 的事件链是安全的。

**待真实回归（1.6.0）**：

- 真实会话上 `/new`、`/resume`、fork 之后（PiDeck 的新建/切换/重启路径）：`session_start` 处理器只跑一次，goal/plan/todo/session-title 的状态重建不重复也不丢；
- Esc 打断批量工具调用后会话文件里的 `Operation aborted` toolResult：PiDeck 时间线如实渲染该工具卡片，不产生孤儿工具行、不影响压缩/分支；
- RPC 模式新增的 stderr 诊断（模型回退 `Could not restore model … Using …`、启用模型模式无匹配、项目扩展加载失败）只进日志面板，不被判成会话错误；
- GPT-6.2 系列 `off` 档不可用：思考档位选择器在 `openai`/`azure`/`openai-codex` 下不提供 `off`。

## 1.5.1 审计矩阵（2026-11-09 发布；npm 包完整 dist 与 1.5.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.5.0` 与 `@1.5.1`，解包后对契约面逐个 `cmp`（排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码确认语义。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js`/`rpc-types.d.ts`/`rpc-mode.d.ts` 与 1.5.0 **逐字节相同**；`rpc-mode.js` 只改关闭/信号语义：空闲时扩展 `ctx.shutdown()` 立即生效、SIGTERM/SIGHUP 也触发优雅关闭、关闭中 stdin EOF/单次信号不打断（二次才强退）、shutdown 等待 pending work（如 MCP token 刷新）。协议与事件形状不变；PiDeck 停止顺序（stdin EOF → 宽限期 → taskkill/SIGKILL）与新语义兼容且更稳 | **已核对无变化**（关闭语义列入待真实回归） | 逐文件 `cmp` + `docs/rpc.md` diff | — |
| 扩展 API（`core/extensions/types.d.ts`） | `registerMarkdownTransformer(transformer, options?)` 增可选第二参（`messageTypes` 选 Markdown surface）；`GrepOperations.readFile` 改可选+deprecated（grep 上下文行改由 ripgrep 直接提供）；`ctx.ui.custom()` overlay 的 `blocked` 语义文档化。全部向后兼容；PiDeck 4 个内置扩展均未用这些面 | **无需改动** | 类型 diff + `grep registerMarkdownTransformer\|GrepOperations` 零命中 | — |
| `dist/index.js` / `index.d.ts`（SDK 入口） | `index.js` 逐字节相同；`index.d.ts` 只多导出 Markdown* 与 `CacheWarmingDecisionEventResult` 类型 → `pi-auth-host` / `pi-enhance-host` 入口安全 | **已核对无变化** | `cmp` + 导出列表 diff | — |
| settings：`settings-defaults.js` 仅 `cacheWarming` 默认 `"streaming"` → `"idle"`（空闲期也保温 prompt cache 至 30 分钟）；`settings-manager.js` 相同 | PiDeck 零引用 `cacheWarming`，未知键随设置快照往返保留，不加专用控件 | 无需改动 | `grep cacheWarming src/` 零命中 | — |
| `core/mcp-servers.js` 重构：`mcpServers` 形状校验与 `mcpNamespace`/`isMcpServerOverride` 等挪进 `@earendil-works/pi-mcp`（`mcp-servers.js` 不再导出 `mcpNamespace`/`isLoopbackRedirectUri`）；`oauth.clientRegistration` 取值不变 | PiDeck 的 `mcpNamespaceKey` 是自实现，不 import pi dist 内部模块；1.5.0 适配的 `auto` 语义仍有效 | 无需改动 | `grep mcpNamespace src/` 只命中自实现；`tests/mcpConfig.test.mjs` 不变全绿 | — |
| `pi mcp list --json`：每个 server 新增可选 `authProvider` 字段（`auth.provider` 的 server）；provider-auth server（如 Radius）现在真的带 provider token 连接（少误报 `needs-auth`）；非 JSON 输出的 sign-in 提示改为 `pi auth <login\|logout> <provider>` | PiDeck 解析器只挑已知字段，新字段被安全忽略；`state`/`tools` 等语义不变。未来要在 MCP 页展示「用 `pi auth login <provider>` 登录」提示时再消费 `authProvider` | 无需改动（MCP 页状态准确性列入待真实回归） | `parseMcpListOutput` 字段挑选逻辑 | 要展示 authProvider 登录提示时再消费 |
| 新 CLI：`pi auth login/logout <provider>`（不走会话，`--api-key`/`--no-browser`）；登录 Radius 时自动配置 Radius MCP server（只在 CLI 与 TUI `/login` 路径）；`pi update` 列出每个包的版本变化（`PackageManager.update()` 增 `result` progress 事件） | PiDeck 登录走 SDK 侧车（`pi-auth-host`，不经 CLI/TUI 路径，Radius MCP 自动配置不生效——与 1.5.1 前一致，非回归）；`pi update --self` 输出当不透明文本展示 | 无需改动（观察项） | `piSelfUpdateRunner.ts` 的 raw output 通道；`grep "auth login" src/main` 零命中 | 若要给 Radius 登录补 MCP 自动配置，再评估调用 `planRadiusMcpServer` |
| OpenAI 兼容模型禁用全部工具时不再发 `"tools": []`（vLLM 0.20+ 400 修复）；新增 compat：`requiresToolsWithToolHistory` / `promptCacheKeyMode` / `requiresNonNullAssistantContent` / `supportsMessageThreads`（Anthropic message threads 对 `anthropic` provider 默认开） | PiDeck 的 compat 编辑面 spread 合并（`...props.compat` / `...(original.compat ?? {})`），手写未知子键原样保留，不被表单抹掉 | 无需改动 | `ProviderConnectionForm.tsx` / `addProviderDraft.ts` 的 spread 语义（同 1.4.0 轮核对） | — |
| **模板参数引号语义（#11861）**：`parseCommandArgs` 改为引号只在参数开头开启（词中擇号如 `doesn't` 保持字面）、闭合引号内 `\"`/`\'` 产出字面引号、未闭合引号回读为文本后重解析（`core/prompt-templates.js` 变更） | PiDeck 在 `templateArgs.ts` **逐条移植了该函数**（本地展开为保住模板名 → chip），旧副本停在 1.5.0 语义：同一模板在「PiDeck 展开」与「pi 展开」会产出不同正文（如 `/review doesn't matter` 旧版被并成一个参数、词尾引号被丢弃）。已同步移植 1.5.1 版本（含轮末未闭合回读检查，需去掉 `continue` 早退） | **本轮已适配** | `src/renderer/src/utils/templateArgs.ts`、`tests/templateArgs.test.mjs`（新增 1.5.1 边界期望，来自对 pi 1.5.1 dist 实跑对拍 20/20 一致）；`composerBehavior`/`composerChips`/`composerChipIcon` 回归全绿 | 无 |
| **pi-ai 1.5.0 → 1.5.1**：1712 → **1768** 条（chat 1592→1639 / classifier 56→63 / image 64→66），新增 77 / 移除 21，新 provider `qwen-token-plan-individual-cn`（Qwen Token Plan 个人版中国端点）；`baseUrl` 与 `api` **零变化** | 重锁 pi-ai 1.5.1（连带 pi-schema / pi-telemetry 1.5.1）、重生成 catalog、更新 packaging 测试断言；用量探针 host 白名单与 `KNOWN_PROVIDER_ENDPOINTS` 无需改 | **本轮已适配** | `package.json`/lock、`resources/pi-ai-catalog*.json`、`tests/piAiCatalogPackaging.test.mjs`；`npm run check:pi-ai-catalog` → up to date | 无 |
| **pi-ai 1.5.1 → 1.5.2（2026-11-12 补记）**：1768 → **1773** 条（chat 1639→1643 / classifier 63→64 / image 66 不变），新增 5 / 移除 0：`meta/muse-ember-1.0`、`opencode/minimax-m3.1-flash-free`、`openrouter/nex-agi/nex-n2.6`、`openrouter/nace-ai/drex-max-finance`、`radius/claude-fable-5-2`；`baseUrl` 与 `api` **零变化** | 重锁 pi-ai 1.5.2、重生成 catalog | **已适配** | `package.json`/lock、`resources/pi-ai-catalog*.json`；`npm run check:pi-ai-catalog-drift` → 无漂移 | 无 |
| 默认模型改名（anthropic → Claude Opus 5.5、azure → GPT-6.1 Sol、google/google-vertex → Gemini 4 Argon、GLM 5.3、MiniMax-M3、Qwen3.8 Max、Kimi K3.1 Pro / K2.7 Code 等）+ 新模型 Claude Fable 5.2 / Microsoft-Decision-1 classifier（GitHub Copilot） | PiDeck 不硬编码这些默认值，模型列表来自 catalog artifact + endpoint `/models` + `pi --list-models` | 无需改动 | `grep claude-opus-5-5\|microsoft-decision-1` 为 0 | — |
| `pi update --models` 失败语义修复：pi.dev 来源的内置 provider（如 `openai`）刷新目录不再刷新 OAuth token；登录型 provider（Radius/OpenRouter）token 过期只打警告且其余目录照常刷新，只有网络故障等才失败 | PiDeck 的冷启动目录刷新正好调用该命令（`modelListCache.ts` 的 `MODEL_CATALOG_REFRESH_ARGS`），旧行为下任一 provider 登录过期会让整次刷新失败（PiDeck 已有容错返回 false）；新行为减少误失败，退出码判定仍有效 | 无需改动（净改善，列入待真实回归观察） | `src/main/pi/modelListCache.ts` 的刷新容错路径 | — |
| 其余 pi 运行时修复：grep `glob` 相对 `path` 匹配、bash 超时报 exit code、steering 图片缩放、MCP OAuth 刷新/SSE/stdio 清理、OpenAI Responses `session-id` 头、扩展 symlink 解析（`canonicalizePath`）、SDK/RPC reload 等待运行中的响应/压缩、Windows Ctrl+V 粘贴、Windows 安装器（`install.ps1`）的 PowerShell 5.1 `NativeCommandError` 与 `managed-install.json` 容错 | 均为 pi 进程内/安装器行为，RPC 事件形状与会话 JSONL 格式不变；PiDeck 对 `managed-install.json` 只读且 1.4.0 轮已做 BOM 容错；symlink 解析修复对 PiDeck 的扩展加载只有正向影响（模板参数引号解析另见上方对齐行） | 无需改动 | `diff -rq` 文件清单；`PiLocator.isManagedInstallRoot` 的 `stripBom`（1.4.0 已适配） | — |

**待真实回归（1.5.1）**：

- RPC 关闭语义：空闲时扩展 `ctx.shutdown()` 立即生效、SIGTERM 触发优雅关闭且关闭期间 stdin EOF/单次信号不打断——PiDeck 停止会话/重启 pi 进程路径实测干净退出；
- `pi mcp list` 对 `auth.provider` server（如 Radius）带 provider token 连接：MCP 页状态不再误报 `needs-auth`；
- `cacheWarming: "idle"` 默认下空闲期保温行为（PiDeck 不经手，观察用量统计是否受影响）。

### 1.5.1 本机实测与跟进（2026-11-09，pi 1.5.0 / 1.5.1 各三次）

上面的矩阵是静态契约核对；这一节是**跑起来测到的数**以及据此做的改动。探针：`pi --mode rpc --no-session --no-extensions --no-tools`，隔离 `PI_CODING_AGENT_DIR` + `PI_OFFLINE=1`，发一次 `get_state` 后分别关 stdin / 发 SIGTERM，计到进程退出。

| 场景 | 1.5.0 | 1.5.1 |
|---|---|---|
| 空闲会话 stdin EOF → 退出 | 10–13ms | 9–11ms |
| 空闲会话 SIGTERM → 退出 | 8–10ms | 8–10ms |
| 挂一个 sleep 2s 的 `session_shutdown` 处理器 → EOF → 退出 | **2054ms** | **2092ms** |

由此得到的结论（都已落成代码改动）：

- **「shutdown 等待 pending work」不是 1.5.1 才有的**：`AgentSessionRuntime.dispose()` 在 1.5.0 就 `await emitSessionShutdownEvent(...)`，1.5.1 只是追加 `await settleCredentialWrites()`（在途 OAuth token 必须先落盘，`invalid_grant` 修复的前提）。PiDeck 的 `WINDOWS_PI_GRACEFUL_EXIT_MS` 因此从 1500ms 提到 **2500ms**：旧值会让自带 `session_shutdown` 清理的 `pi-deck-subagents` 在半途被 `taskkill`，新值盖住实测 ~2.1s 并给删除会话前的 3s 预算（`stopAndWaitForExit`）留 500ms。Unix 的组 SIGKILL 仍为 3s（同一份实测装得下，且它只清理退出后残留的组成员，不参与 `stop()` 等待）。
- **关闭语义的真实会话回归仍未做**：本节测的是 pi 进程自身；PiDeck 端到端（停止按钮 / 重启 pi / 删除会话）仍留在上面的待回归清单里。
- **`cache_warm` 用量条目**：`type:"usage"` 在 1.5.0 就有，PiDeck 的 `sessionProcessEvents` 已把它当过程事件（带 `usageKind`），`cacheHitStats` 只统计 assistant 消息 → 空闲保温只影响费用总量，不影响缓存命中率口径，无需改代码。
- **`pi mcp list` 的 `authProvider`**：PiDeck 渲染层（`McpResourceViews`/`McpTab`）本来就照实渲染 `needs-auth`（黄点 + 详情行），唯一被抑制的是「MCP OAuth 登录按钮」——那是 `auth.provider ≠ MCP OAuth` 的永久语义，不是版本兼容垫子。所以 1.5.1 之后少报 `needs-auth` 完全由 pi 侧数据生效，PiDeck 不需要版本门控（`piMcpCli.ts` 里 0.99.2 时代的降级注记已同步改写）。
- **上游 `CHANGELOG.md` 只增不减（增长型门槛的教训）**：实测 1.5.0 = 682,079 字符、1.5.1 = 712,870、1.6.0 = 731,405（每 minor 约 +30k）。`PiChangelogService.MaxFetchChars` 原值 800k（注释写「约 160KB」，早已失效）只剩 11% 余量，再过两三个版本会让「更新详情」对所有人静默降级成「在浏览器查看」。已改为 2M 并加回归用例（用旧上限必红的尺寸）。**不要按「当时文件大小 + 一点余量」定这类阈值。**
- **做运行时探针不要用 `npm pack` 解包目录**：包里没有 `node_modules`，加载 `.ts` 扩展会报 `Cannot find module 'jiti'` 并直接退出；要 `npm install --prefix <临时目录> @earendil-works/pi-coding-agent@<版本>`。

## 1.5.0 审计矩阵（2026-11-02 发布；npm 包完整 dist 与 1.4.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.4.0` 与 `@1.5.0`，解包后对契约面逐个 `cmp`（排除 `bundle/` 的 chunk 哈希噪声），有差异的再读源码确认语义。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.4.0 **逐字节相同** | **已核对无变化** | 逐文件 `cmp` | — |
| 扩展 API（`core/extensions/types.d.ts`） | 只增 TUI 渲染相关可选字段：`KeybindingHints`（`keyText()`/`keyHint()`，被 `ToolRenderContext`/`MessageRenderOptions`/`EntryRenderOptions` 继承）、`ctx.ui.custom()` 的 `blocked`、`MessageRenderOptions.messageId/timestamp` | **无需改动**（PiDeck 用 GUI 桥，不实现 TUI 渲染扩展） | `cmp` + 类型增量阅读 | — |
| `dist/index.js` / `index.d.ts`（SDK 入口） | `index.js` 逐字节相同；`index.d.ts` 只多导出 `KeybindingHints` 与 `PackageInstallFailure` 类型 | **已核对无变化** | `cmp` + 导出列表 diff | — |
| **`mcp.json` 的 `oauth.clientRegistration` 新增 `"auto"`，且 1.5.0 起为默认**（上游 `validateMcpServer` 允许 `"auto"`/`"dcr"`/`"cimd"`；`cimd` 的两条约束不变） | PiDeck 的校验只允许 `dcr`/`cimd`，会把 `auto` 判非法并拦保存 | **本轮已适配** | `src/shared/types/mcp.ts`、`src/main/config/mcpConfig.ts`、`tests/mcpConfig.test.mjs`（`auto` 通过 + 新文案断言） | pi 1.4 及更早完全下线后删掉兼容说明 |
| `pi mcp add --oauth-client-registration <mode>`、`pi mcp login\|logout [-l]` | PiDeck 不构造 `mcp add`；登录用 cwd 定位项目文件，不传 `-l` 仍能读到项目 server（`-l` 只是"强制只认项目定义"） | 无需改动 | `src/main/pi/piMcpCli.ts` 的 `login`/`list` scope 实现 | 若 PiDeck 要强化"只认项目 server"，再补 `-l` |
| 工具参数校验改由 `@earendil-works/pi-schema`：TypeBox 的 `Refine`/`BigInt`/`Undefined`/codec/`Format.Set` 不再作用，纯 JSON Schema（含 MCP）获得 coercion，失败文案改为 `- path: missing` 风格 | PiDeck 内置扩展没有这些受限特性；参数由 pi 校验，PiDeck 不解析失败文案 | 无需改动（文案变化列入真实回归观察） | `grep -rnE 'Type\.(Refine\|BigInt\|Undefined)\(\|Format\.Set\(\|Type\.Codec\('` 零命中 | — |
| pi-ai 不再 re-export TypeBox；扩展仍可从 `@earendil-works/pi-ai` 取 `Type`/`Static`/`TSchema`（pi 映射到 compat entry），`StringEnum` 仍是 TypeBox `TUnsafe<T>` | 4 个内置扩展从 pi-ai 导入 `StringEnum`；`npm run typecheck` 在 pi-ai 1.5.0 下通过 | **已核对无变化** | `npm run typecheck` exit 0；`resources/extensions/pi-deck-{ask-question,todo,linked-sessions}.ts` | — |
| `core/session-manager.js`：`pathsEqual` 路径比较、`_appendEntry` 写失败回滚内存、fork 用单 fd 写入；`CURRENT_SESSION_VERSION` 仍 3 | PiDeck 自己扫描会话（`src/main/sessions/SessionScanner.ts`，含 WSL `/mnt` 归一口径），不经 pi 的 list/fork 写入 | 无需改动 | `cmp` + 常量核对 + `SessionScanner` 路径归一实现 | — |
| `core/package-manager.js`：`pi` 对象只有元数据（`changelogPath`、画廊）时仍走目录自动发现；新增 `installFailures`；npm 更新校验带回 installed/target 版本并提示 registry 陈旧 | PiDeck 不消费 package-manager（扩展安装走 pi CLI 与自有商店链路） | 无需改动 | 全仓无 `changelogPath` / `installFailures` 消费点 | — |
| `schemas/settings.schema.json` 新增 `extensionChangelogVersions`、`selfUpdateCommand`；`settings-manager.js` 加对应 getter/setter；`settings-defaults.js` 不变 | PiDeck 设置页写 `settings.json` 是读-改-写、未知键保留，不为新键加专用控件 | 无需改动 | `ConfigManager` 读写路径；1.4.0 起的三处 BOM 容错仍有效 | — |
| `Usage.cost.totalFromProvider`（区分 provider 报账与 catalog 估算，只有各部分都由 provider 报账时才标记） | PiDeck 的用量统计读会话 JSONL 的 `usage.cost.total`，新字段是增量 | 无需改动 | `src/renderer/src/components/app/settings/UsageStatsTab.tsx` 等只读 `cost.total` | 若将来要区分"估算/官方账单"再消费新字段 |
| 信任修复：`trust.json` 里保存的 "Do not trust" 优先，项目没有 trust-requiring 资源时也不再自动信任 | 信任状态由 pi 判定，PiDeck 只展示/写同一份 `trust.json` | 无需改动（回归观察） | 见「待真实回归（1.5.0）」 | — |
| 内置模型目录更新到 models.dev v2（realtime/image-only 不再作为 chat 模型，新增 GPT-6.1 Terra 等）；默认 OpenAI 模型 `gpt-5.5` → `gpt-6.1-sol` | pi-ai 已锁 1.5.0 并重生成 catalog（1712 entries）；PiDeck 没有硬编码默认模型 | **本轮已核对** | `f7ecacadc`（合并自上游 dev）、`npm run check:pi-ai-catalog` → up to date | — |
| `pi.exec()` 的 `maxBuffer`/`truncated`、扩展更新 changelog（`collapseChangelog`）、`PI_SELF_UPDATE_COMMAND`、compaction/branch summary 的 OAuth token 修复、系统提示词收紧、`/model`、`/resume` 搜索排序 | PiDeck 扩展不用 `pi.exec`；其余是 pi 内部行为或 TUI 显示 | 无需改动 | `grep -rn 'pi\.exec' resources/extensions/` 零命中 | — |

**待真实回归（1.5.0）**：

- 工具参数校验失败时模型看到的文案换成 pi-schema 风格（`- limit: expected number, got string`），确认安全门与工具错误展示不依赖旧 TypeBox 文案；
- `trust.json` 的 "Do not trust" 优先后，PiDeck 项目/扩展页的信任状态展示与实际一致；
- 扩展包更新后的 changelog 首启提示（PiDeck 不渲染 TUI，确认不会影响会话启动或在 GUI 中出现未知提示）。

## 1.4.0 审计矩阵（2026-10-26，npm 包完整 dist 与 1.3.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.3.0` 与 `@1.4.0`，两边解包后对关键契约面逐个 `cmp`，非逐行人工阅读。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js` / `rpc-types.d.ts` / `rpc-mode.js` / `rpc-mode.d.ts` 与 1.3.0 **逐字节相同** → 会话/模型/思考档/压缩/命令列表等边界无变化 | **已核对无变化** | 逐文件 `cmp` | — |
| 扩展 API（`dist/core/extensions/types.d.ts`） | 与 1.3.0 **逐字节相同**；钩子名集合（`before_*` / `after_*` / `agent_*` / `turn_*`）diff 为空 | **已核对无变化** | `cmp` + 钩子名集合 diff | — |
| `dist/index.js` / `index.d.ts`（`ModelRuntime` SDK 入口） | 与 1.3.0 **逐字节相同** → `pi-auth-host.mjs` / `pi-enhance-host.mjs` 的入口安全 | **已核对无变化** | `cmp` | — |
| `package-manager.js` / `settings-manager.js` / `settings-defaults.js`（资源过滤与默认值） | 三个文件与 1.3.0 **逐字节相同** → 1.2.0 补的 `~` 归一仍是正确口径，原生资源投影无需再改 | **已核对无变化** | 逐文件 `cmp` | — |
| 会话文件格式 | `session-manager.js` 与 1.3.0 **逐字节相同**，`CURRENT_SESSION_VERSION` 仍为 **3** | **已核对无变化** | `cmp` + 常量核对 | — |
| `pi mcp list --json` CLI 输出 | `extensions/mcp/cli.js` 与 1.3.0 **逐字节相同** | **已核对无变化** | `cmp` | — |
| **`mcp.json` 读取兼容 UTF-8 BOM**（#11191；`extensions/mcp/config.js` 改用 `stripBom`） | PiDeck 的 `parseMcpConfigFile` 仍是裸 `JSON.parse`：同一份带 BOM 的文件 pi 能加载、PiDeck 报「配置损坏」并拦住可视化保存与配置包导入。已改为先 `stripBom`，与 pi 同口径 | **本轮已适配** | `src/main/config/mcpConfig.ts`、`tests/mcpConfig.test.mjs`（BOM 用例） | 无 |
| **`managed-install.json` 读取兼容 BOM**（同一根因；pi 1.4.0 的 `pi update` 不再因 BOM 报「Managed install marker is missing or invalid」） | `PiLocator.isManagedInstallRoot` 与 `piAuthHostLaunch.isManagedInstallRoot` 都是裸 `JSON.parse`：带 BOM 时官方安装被误判成 `custom`，`pi-auth` / `pi-enhance` 侧车解析不到 SDK 入口（提示词增强置灰、智能体不可用）。两处均改为先 `stripBom` | **本轮已适配** | `src/main/pi/PiLocator.ts`、`src/main/pi/auth/piAuthHostLaunch.ts`、`tests/piLocatorInstallations.test.mjs`、`tests/piAuthHostLaunch.test.mjs` | 无 |
| **PiDeck 通用配置读取兼容 BOM**（非 1.4.0 引入，是账本既有 P1 待办的顺带收口） | `ConfigManager.readJsonFile` 读 `models.json` / `auth.json` / `settings.json` / `mcp.json` 是裸 `JSON.parse`；失败后 `parsed` 退回空对象——页面显示「配置是空的」，用户一点保存就把真配置写没。改为复用 `piConfigFileStore.stripBom` | **本轮已适配** | `src/main/config/ConfigManager.ts`、`tests/configReadBom.test.mjs`（新增；含「BOM 之外的损坏仍如实报诊断」反例） | 无 |
| **`compaction.reserveTokens` 语义收窄**：摘要改用模型 output limit，该设置只决定「何时开始压缩」 | PiDeck 的滑条换算（`reserveTokens / contextWindow` 占比）本来就对应新语义，算法无需改；只有设置页提示文案仍写「为模型回复预留的 token 空间」，会误导用户以为它还在限制摘要长度。已改中英文案 | **本轮已适配** | `src/shared/compactionSlider.ts`（逻辑不变）、`rendererCopy.zh-CN.ts` / `en-US.ts` / 生成物 `zh-TW.ts`、`tests/compactionSliderSettings.test.mjs` | 无 |
| `models.json` schema 新增 `default`（`contextWindow:128000` / `maxTokens:16384` / `input:["text"]` / `reasoning:false`），并新增 `ModelsJsonSchemas` 导出与 `docs/models-configuration.md` | 在整个 `dist`（含 `bundle/`）grep `Value.Default` **零命中**；`provider-composer.js` 本来就是 `?? 128000` / `?? 16384`。这些 `default` 只喂新生成的文档，运行时语义不变 → PiDeck 的模型编辑表单无需补默认值逻辑 | 无需改动 | `cmp` + 全仓 `Value.Default` 检索 + `provider-composer.js` 源码核对 | — |
| provider 级 `compat` 现在也作用于 classifier（新增 `imageInput` / `sendImageOptInHeader`） | PiDeck 的 compat 编辑面用 `...props.compat` / `...(original.compat ?? {})` 展开合并，手写的未知子键（含这两个）原样保留，不会被表单抹掉 | 无需改动 | `src/renderer/src/config/ProviderConnectionForm.tsx`、`addProviderDraft.ts` 的 spread 语义 | — |
| `before_provider_headers` 不再收到 OpenRouter / NVIDIA NIM / OpenCode 归因头（改由 pi-ai client identity 统一注入） | PiDeck 从未注册 `before_provider_headers` handler（`pi-deck-model-trace.ts` 只用 `before_provider_request`，且明确不采集请求头） | 无需改动 | `grep before_provider_headers` 只命中类型注释 | — |
| 截断响应恢复：`_omitRecoveryAttempt` 改为从投影上下文里成对找 assistant + toolResult，用 `context_edit` 一并排除（#11227/#11233） | 会话文件仍只追加 `context_edit`（`replacement: null`），PiDeck 的 `sessionContextProjection` 已按 pi 语义应用 `context_edit`（排除即不显示、原条目保留）→ 无需适配；这是对「恢复后会话永久 400」的净修复 | 无需改动（观察项） | `src/main/pi/sessionContextProjection.ts` 的 `parseReplacement` / 投影应用 | — |
| 恢复会话/`/tree` 后扩展工具活跃性（#11062/#11075）：按分支历史 `toolsAdded`/`toolsRemoved` 重放，未提及的扩展工具视为新注册并激活 | pi 内部装载逻辑；PiDeck 的 `promptLoadout` 只**读**系统消息重放当前装载用于 token 估算，不参与激活决策 | 无需改动（真实回归观察项） | `src/main/pi/promptLoadout.ts`（只读重放） | — |
| 扩展可用 `@earendil-works/pi-ai/models` 子路径（#11156；`virtual-modules.js` + `loader.js` 新增该别名） | 纯增量：PiDeck 的 4 个内置扩展只 import `@earendil-works/pi-ai`（值）与 `@earendil-works/pi-ai/compat`（`completeSimple`），`compat.d.ts` 与 1.3.0 逐字节相同 | 无需改动 | `grep` 扩展 import 面 | — |
| `pi-ai` 1.3.0 → 1.4.0 目录变化 | 见下方「pi-ai 升级记录」：1714 → **1713** 条（chat 1599 / classifier 51 / image 63）；`baseUrl` 与 `api` **零变化** → 用量探针 host 白名单与 `KNOWN_PROVIDER_ENDPOINTS` 均无需改 | **本轮已适配** | `package.json` / lock、`resources/pi-ai-catalog*.json`、`tests/piAiBuiltinCatalog.test.mjs`（新增 1.4.0 断言）、`tests/piAiCatalogPackaging.test.mjs` | 无 |
| 其余 pi 运行时修复：`grep` 工具强制 `rg --no-config`（#11203）、Windows shell 探测（Store 别名 / PowerShell 不在 PATH / 非 `C:\Windows` 系统目录，#9504/#9501）、Copilot 大请求体 413 先压缩重试（#11016）、whitespace-only 工具输出不再让请求 400（#8720）、自动重试覆盖更多网关错误（#10920/#11057/#10996）、OpenAI Responses 缓存保留（#10940）、`/compact <instructions>` 在 split turn 生效（#11058）、HTML 导出 CJK 加粗、`@` 补全正则元字符、Rex terminal、`generateSummary` 忽略 `reserveTokens` 参数 | 均为 pi 进程内的请求构造 / 工具执行 / TUI 行为，RPC 事件形状与会话 JSONL 格式不变 | 无需改动 | `diff -rq` 文件清单 | — |
| 默认模型改名（copilot `gpt-5.4` → `gpt-6.1-sol`、xiaomi `mimo-v2.5-pro` → `mimo-v2.6-pro`、nvidia `nemotron-3.5-super-vl-120b-a12b`） | PiDeck 不硬编码这些默认值（`grep` 全仓为 0），模型列表来自 catalog artifact + endpoint `/models` + `pi --list-models` | 无需改动 | `grep gpt-5.4` / `grep mimo-v2.5-pro` 为 0 | — |
| `pi-tui` 1.3.0 → 1.4.0 | `dist/index.d.ts` 逐字节相同；其余变动在 `autocomplete` / `markdown` / `terminal` / `tui-alt-screen`。PiDeck 只用 pi-tui 的**图标资源**（`build/icon-pi-tui.png`），不 import 该包 | 无需改动 | `cmp` + `grep pi-tui src/` | — |

**真实回归（2026-10-26 已跑，`scripts/probe-pi-1.4-regression.mjs`）**

机器判据脚本，可复跑；退出码 0 = 全通过。对 pi 1.4.0（本机 CLI）实跑结果 **6/6 通过**：

| 项 | 判据 | 结果 |
|---|---|---|
| 扩展工具恢复（#11062/#11075） | 会话中途注册的扩展工具，`new_session` + `switch_session` 恢复后仍在 `activeTools` | ✅ |
| 截断响应恢复（#11227） | 会话文件与投影上下文均无「孤儿 toolResult」（assistant toolCall 被排除时其 toolResult 必须同批排除） | ✅ |
| `/compact <instructions>`（#11058） | 带 `customInstructions` 压缩后 `compaction_end` 无错误、会话文件写入 compaction 条目且带摘要文本 | ✅ |
| 压缩不撞 output cap（#9512/#9075） | 压缩结束无 `token cap` 报错 | ✅ |
| 恢复会话保留工具（#10785，1.3.0 遗留） | `switch_session` 前后 `activeTools` 集合一致 | ✅ |
| `/share` 目标设置（1.3.0 遗留） | `sessionShareDestination` 取 `auto`/`gist`/`radius` 时会话均正常启动（`share` 是 TUI 内置命令，RPC `get_commands` 不返回，故不断言命令存在） | ✅ |
| OpenCode 端点（1.3.0 遗留） | 内置 catalog 里 `opencode`/`opencode-go` 的 baseUrl host 为 `opencode.ai` 且路径含 `inference` | ✅ |

复跑方式：

```bash
# 零成本项（不调模型）
node scripts/probe-pi-1.4-regression.mjs --pi <pi 可执行文件>

# 含真实模型调用（会消耗额度）；--auth-from 借真实凭据，--provider/--model-id 指定可用模型
node scripts/probe-pi-1.4-regression.mjs --pi <pi> --live   --auth-from ~/.pi/agent --provider openrouter --model-id deepseek/deepseek-chat
```

脚本自带三个易踩的坑，已在注释里写明原因：`switch_session` 的参数名是 `sessionPath`；
`agent_end` 之后 pi 还会跑压缩检查，必须等 `agent_settled` 才能发下一条 prompt；
`prepareCompaction` 用 `keepRecentTokens` 从尾部找切点，会话不够大时会直接报
"Nothing to compact"，故 live 用例在隔离 settings 里把该值调小。

**仍需人工确认**（脚本无法覆盖）：带 BOM 的 `mcp.json` 在真实 Windows 上让 PowerShell 5.1
重写一次后，PiDeck 的 MCP 页不再报损坏、可正常保存与导入（本轮只有单测覆盖）；
以及 PiDeck 桌面端自身的 `/reload`、重启会话路径（探针直连 pi，不经 PiDeck 进程管理）。

## 1.3.0 审计矩阵（2026-10-16，npm 包完整 dist 与本机 1.2.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.3.0`，与用户机器上已装的 1.2.0 比对；关键文件用 `cmp`/`diff` 判定，非逐行人工阅读。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js`、`rpc-mode.js` 与 1.2.0 **逐字节相同** → 会话/模型/思考档/压缩/命令列表等边界无变化 | **已核对无变化** | 逐文件 `cmp` | — |
| `dist/index.js` / `index.d.ts`（`ModelRuntime` SDK 入口） | 只新增一个导出 `formatReadLineRange`（来自 `core/tools/render-utils`），无签名/行为变更 → `pi-auth-host.mjs`、`pi-enhance-host.mjs` 的入口安全 | **已核对无变化** | `cmp` + `diff` | — |
| `package-manager.js`（资源过滤/原生规则语义） | 与 1.2.0 **逐字节相同** → 1.2.0 补的 `~` 归一仍是正确口径，资源投影无需再改 | **已核对无变化** | 逐文件 `cmp` | — |
| 新增 `sessionShareDestination` 设置（`settings-defaults.js` 只加该键，`settings-manager.js` +13 行 get/set，`settings-schema.js` 随发布更新） | 不新增专用控件：设置文件整份快照往返（`ConfigModal` 持有 settings.json 全量），未知顶层键原样保留，新键随「其他设置项」区的可编辑条目展示；`ensurePiSettingsDefaults` 只补主题/思考/信任/压缩/重试，不接管 `/share` 目标 | 无需改动 | `src/main/config/settingsFormPayload.ts`、`src/renderer/src/ConfigModal.tsx`（`filteredEntries` 兜底区）、`src/main/index.ts`（`ensurePiSettingsDefaults`） | — |
| `/share` 描述改为「Radius artifact 或 GitHub gist」 | PiDeck 没有自己的 `/share` 实现，斜杠命令面板只透传 pi 的 `get_commands`，无硬编码文案 | 无需改动 | `grep /share` 核对（命中项均与共享会话无关） | — |
| `--model` 的 provider 歧义修复（`model-resolver.js` 重构出 `resolveModelReference` / `findExactModelReferenceMatch`；无凭据的单一匹配也能解析） | PiDeck 探测/列表始终同时传 `--provider` + `--model`，不依赖歧义猜测 | 无需改动 | `src/main/pi/PiModelProber.ts` | — |
| 恢复会话保留 active tools，`--tools +name/-name` 叠加在恢复的装载结果上 | PiDeck 不向 pi 传 `--tools`（工具选择由用户在 pi 侧配置），恢复会话的工具面仍由 pi 自己决定 | 无需改动 | `grep --tools src/main` 为 0 | — |
| `models.json` 新增 compat 标记 `supportsMidConvoEffort`（`model-config.d.ts` 联合类型扩展） | 自定义供应商配置整对象往返（`normalizeModelsForPi` 展开 provider/model 对象、只补默认值），未知字段不丢 | 无需改动 | `src/main/config/ConfigManager.ts`（`normalizeModelsForPi`） | — |
| 工具调用参数 JSON 解析失败改为在校验层直接判失败（pi-ai 类型新增 `argumentsError`） | pi 内部行为，不产生新的 RPC 事件形状；PiDeck 工具卡片按通用参数展示，不解析该字段，空 `arguments` 不崩溃 | 无需改动（观察项） | — | 用户反馈需展示原始参数错误时再补卡片展示 |
| `parseCommandArgs` 保留引号内的空参数（`prompt-templates.js`） | PiDeck 提示词库把模板文件交给 pi 解析，自己不解析参数 | 无需改动 | — | — |
| kimi-coding：`api` 由 `anthropic-messages` 改为 `openai-completions`，baseUrl 由 `api.kimi.com/coding` 改为 `api.kimi.com/coding/v1` | PiDeck 的用量探针用 host 前缀 `api.kimi.com` 匹配，两种形态都命中；catalog 的 `api`/`baseUrl` 只作为 DSH 用量档案与 endpoint 兜底回退，不写死到会话链路 | 无需改动 | `src/main/config/providerUsageProbe.ts`、`ConfigManager`（`profile.api ?? catalogSnapshot?.api`）、`tests/providerUsageProbe.test.mjs` | — |
| opencode / opencode-go：provider baseUrl 由 `opencode.ai/zen` 改为 `opencode.ai/inference`（catalog 里 82 + 27 条） | 实测两 host 都可访问（别名，`/v1/models` 与 `/go/v1/models` 四种组合均 200），且 DSH 自带的 pi-ai 仍用 `zen`；PiDeck 侧把 `inference` 加入用量探针的 host 白名单并保留 `zen` 兼容既有配置，`KNOWN_PROVIDER_ENDPOINTS` 的模型发现端点改用官方注册表的 `inference`（存量 `models.json` 不动） | **本轮已适配** | `src/main/config/providerUsageProbe.ts`、`tests/providerUsageProbe.test.mjs`、`src/renderer/src/config/providerHeaders.ts`（`KNOWN_PROVIDER_ENDPOINTS`） | `zen` 域名彻底下线后删掉 zen 分支 |
| PiDeck 静态模型目录来源更新 | 构建期 `pi-ai` 精确锁定从 1.2.0 更新到 1.3.0；42 个 provider、1714 条模型（chat 1614 / image 60 / classifier 40），相较 1.2.0 目录新增 84、移除 19、字段变更 185。仅更新静态资源，不改 OpenRouter 联网刷新或 DSH 独立依赖 | 已更新（本轮） | `package.json` / lock、`resources/pi-ai-catalog*.json`、目录生成/读取/打包与能力补全测试 | 无 |
| TUI 侧变化（`modes/interactive/*`、`core/tools/renderers/read.js` 行号标签、`export-html`、`credential-print`、`bundle/*`、`extensions/codemode/execute.js` 等） | 只影响 TUI/CLI 呈现；PiDeck 走 `pi --mode rpc`，`bundle/rpc-entry.js` 路径未变。`ctx.ui.custom({ overlay: true })` 的 `done()` 修复（#10648）也只在 TUI：RPC 下 `ctx.ui` 是空实现，PiDeck 只在扩展里读模型快照 | 无需改动 | `diff -rq` 文件清单 + `pi-deck-model-trace.ts` 头注核对 | — |
| 扩展 API 与 pi-tui | `dist/core/extensions/types.d.ts` 与 1.2.0 逐字节相同；`@earendil-works/pi-tui@1.3.0` 的 `dist` 与 1.2.0 逐字节相同 | **已核对无变化** | `cmp` + `tests/extensionEntry*.test.mjs` | — |
| codemode worker 全局上限 2、取消占用到退出（#10748）与 Bun 中断修复 | pi 运行时；PiDeck 不管理 codemode worker | 无需改动 | — | — |
| 其余 pi 运行时修复：Anthropic/Bedrock 错误 tool result 图片移到工具结果之后（#10794）、自动重试触发条件（#10920/#10965）、OpenAI 兼容流 thinking 顺序（#10926）、Gemini 4 Argon thinking budget（#10890）、模型切换丢弃异模型 thinking 块（#10995）与 GPT-6 缓存保留（#10853） | 均为请求构造/重试行为，会话 JSONL 与 RPC 事件形状不变；thinking 块仍存盘并在时间线显示，只是不再发给不同模型的请求 | 无需改动 | `addProviderDraft.ts`、`ConfigManager`（未知 compat 字段展开保留）核对 | — |
| 内部 pi 依赖改为精确版本锁定 | pi 自身打包行为，不影响 RPC 协议面 | 无需改动 | — | — |

**待真实回归**（本机 pi CLI 已是 1.3.0，但本轮只做静态核对，未跑真实会话）：

- `/share` 目标设置：`auto` 在已登录 Radius 时走 Radius、否则建 GitHub gist；`gist` / `radius` 强制生效；
- OpenCode Zen/Go 新端点：模型发现与用量探测在新 baseUrl 下都能命中（存量 `models.json` 仍指 `zen` 时探测同样命中）；
- 恢复一个会话：会话期间激活的工具在恢复后仍在（#10785），且 PiDeck 的 `/reload`、重启会话路径无回归。

## 1.2.0 审计矩阵（2026-10-13，npm 包完整 dist 与本机 1.1.0 逐文件 diff）

核对方式：`npm pack @earendil-works/pi-coding-agent@1.2.0`，与用户机器上已装的 1.1.0 比对；关键文件用 `cmp`/`diff` 判定，非逐行人工阅读。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| RPC 命令面与事件面 | `rpc-types.js`、`rpc-mode.js` 与 1.1.0 逐字节相同 → 会话/模型/思考档/压缩/命令列表等边界无变化 | **已核对无变化** | 逐文件 `cmp` | — |
| `dist/index.js`（`ModelRuntime`） | 逐字节相同 → `pi-auth-host.mjs` / `pi-enhance-host.mjs` 的 SDK 入口安全 | **已核对无变化** | 逐文件 `cmp` | — |
| `settings-manager.js` 92 行 diff | 全部是把字面量抽成 `SETTINGS_DEFAULTS` 常量的重构，默认值逐个一致（16384 / 20000 / 3 / 2000 / `one-at-a-time` / `auto` …）；`defaultTools` 合并、`RESOURCE_TYPES`、`isEnabledByOverrides`、`applyPackageFilter` 未出现在 diff | **已核对无变化** | `diff` + `dist/core/settings-defaults.js` 值比对 | — |
| `package-manager.js` 新增 `normalizePath()` 包装（#10765：资源过滤条目支持 `~`） | 投影求值同步补 `~`（含 Windows `~\`）与 `file://` 归一，与 pi 的 `normalizePath` 同口径（通配分支不剥 `./`、精确分支先剥） | **本轮已适配** | `src/main/config/piResourceRules.ts` 的 `expandRulePath`、`tests/piResourceRules.test.mjs` | 无 |
| `pi mcp list --json` 的 `resources` 由数量改为 `true`，且不再输出 `resourceTemplates` | 类型改 `number \| boolean`，解析两种形态都收（1.1 数字 / 1.2 布尔），避免新 pi 下静默丢字段 | **本轮已适配** | `src/shared/types/mcp.ts`、`src/main/pi/piMcpCli.ts`、`tests/piMcpCli.test.mjs` | 无 |
| **扩展 API 破坏性变更**：`before_agent_start` 变成按 `messageType` 的联合；`pi.sendMessage(..., { triggerTurn: true })` 触发的 custom run 也会触发；起始阶段 `ctx.isIdle()` 为 false、`pi.sendMessage()` 改为排队进本轮、`pi.sendUserMessage()` 必须传 `deliverAs` | PiDeck 的 4 个处理函数都忽略事件参数 → 联合类型不会解构出错；`isIdle()`/`sendUserMessage()` 均未使用。但 goal/plan 模式自己用 `triggerTurn: true` 发消息，这些 run 现在会多注入一次 `[GOAL MODE ACTIVE]` / `[PLAN MODE ACTIVE]` / `[EXECUTING PI_DECK PLAN]`；同时 1.2 修好了「custom run 首次工具调用后丢掉 `before_agent_start` 的 systemPrompt 段」，对安全档位提示是改善 | **待真实回归**（静态判定兼容） | `pi-deck-goal-mode.ts:224`、`pi-deck-plan-mode.ts:333`、`pi-deck-security-gate.ts:327`、`pi-deck-todo.ts:369`；回归项：goal/plan 各一轮、安全档位提示、todo 压缩后补注 | 无 |
| 发布配置 schema（`schemas/{settings,models,keybindings,theme}.schema.json`），主题 schema 收紧且启动即校验 | `settings-schema.js`/`keybindings-schema.js` 在 dist 内**没有任何 import 方**（只用于生成给编辑器用的 schema）；运行时校验只在 TUI 主题（`dist/main.js` 的 `setThemeJsonValidator`）。PiDeck 走 RPC，主题是自有的 `userData/custom-themes/`，不写 pi 主题也不写 `$schema` | 无需改动 | 源码核对 | — |
| 移除 experimental server/client/plugin 栈与 `./client`、`./experimental/plugin` 导出，删除 `pi-client` / `pi-protocol` / `pi-server` / `@earendil-works/chord` | PiDeck 不依赖（package.json 与 lock 无引用）；`.` 与 `./rpc-entry` 导出保留 | 已核对无变化 | package.json / lock 核对 | — |
| OSC 7501 程序状态上报（1.1.0） | 只存在于 `dist/modes/interactive/`，`bundle/rpc-entry.js` 引用数为 0 → 不会污染 PiDeck 的 stdio JSON-RPC | 已核对无变化 | `grep -c 7501` | — |
| `agent_settled` 新增 `aborted`（1.1.0） | `AgentManager` 用 `aborted === true` 抑制成功完成通知；保留本地停止记录与 settled 超时状态作为旧版/迟到事件兜底。取消仍收敛为 idle，不覆盖已有 error 状态 | 已适配（本轮） | `AgentManager.ts`、`tests/agentSettledAbortLifecycle.test.mjs`、`tests/agentSettledContract.test.mjs` | 最低支持 pi 提升到 1.1 后仍保留本地迟到事件保护 |
| PiDeck 静态模型目录来源更新 | 构建期 `pi-ai` 精确锁定从 1.0.4 更新到 1.2.0；42 个 provider、1649 条模型（chat 1554 / image 61 / classifier 34），相较原目录新增 60、移除 31、字段变更 232。仅更新静态资源，不改 OpenRouter 联网刷新或 DSH 独立依赖 | 已更新（本轮） | `package.json` / lock、`resources/pi-ai-catalog*.json`、目录生成/读取/打包与能力补全测试 | 无 |
| OpenRouter 按 key 列模型（1.2.0） | 只影响 `pi --list-models` 的条目数；PiDeck 的能力字段仍来自 catalog artifact + endpoint `/models` | 无需改动（行为变化） | — | — |
| codemode 输出格式（`==> text N/M <==`、`<console_output>`）、`reachesTools`、工具声明 `@` 约束 | 时间线只渲染文本，无解析依赖 | 无需改动 | — | — |
| `serializeConversation()` 不再带 thinking 块 | pi 内部行为；PiDeck 上下文圆环按会话条目 + 实测提示词装载计算 | 无需改动 | — | — |
| `auth.json` 写入在 Windows 上遇 EPERM 短暂重试（1.2.0） | 对 `pi-auth` 是改善 | 无需改动 | — | — |
| 剩余已知差异：pi 的 `normalizePath` 在 Windows 上还会做 `normalizeWindowsShellPath`（`/c/...`、`/mnt/c/...` → `C:\...`） | 投影未实现该归一 | 已知差异（未适配） | `piResourceRules.ts` | 出现 MSYS 形态条目导致投影与 pi 不一致的用户反馈时再补 |

## 1.0.1 / 1.0.2 审计矩阵（npm 包 dist 源码逐条核对）

核对方式：npm pack 拉取 1.0.2 完整包，与本机 1.0.0 逐文件 diff；`package-manager.js`/`settings-manager.js` **逐字节一致**（资源过滤与 defaultTools 合并零变化，A 系列/T1 直接适用）。

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| **MCP 项目覆盖条目**：项目 `.pi/mcp.json` 无 `command/url/type` 的条目合法，只覆盖全局同名 server 的 `enabled/exposure/toolExposure`（#10277） | 校验 + 合并均已适配：项目层无传输条目按覆盖形态处理（只允许三键、需全局基座），部分覆盖保留全局传输/凭据；全局层仍要求完整传输。PiDeck 自己的「在本项目停用」继续写 `{url,enabled:false}` 整体替换（两种形态都合法） | 已适配 | `mcpConfig.validateMcpServerValue`/`mergeMcpServersWithErrors`、`tests/mcpConfig.test.mjs` | 无 |
| `oauth.clientRegistration: "dcr"/"cimd"`（Client ID Metadata Document 代替动态注册，#10302） | 类型 + 校验（cimd 禁 clientId/clientName、回调须 localhost/127.0.0.1 的 /callback）+ 表单字段 + 中英文案 | 已适配 | `types/mcp.ts`、`mcpConfig.validateOAuth`、`McpTab.tsx`、`tests/mcpConfig.test.mjs` | 无 |
| `samplingParamsByThinkingLevel`（models.json 按思考档位配采样参数，#9776） | 已验证 `normalizeModelsForPi` 用 `...data` 展开，未知顶层字段（含本字段）原样保留；可视化编辑不感知也不丢 | 无需改动 | `ConfigManager.normalizeModelsForPi` 的 spread 语义 | 无 |
| 资源过滤 / defaultTools 合并（`package-manager.js`/`settings-manager.js`） | 与 1.0.0 逐字节一致 | **已核对无变化** | diff 验证 | — |
| Nix flake、`pi.registerToolRenderer()`、Clef 分类器、TUI/供应商/内存泄漏修复、`--models` 尾逗号修复 | 运行时行为，PiDeck 不经手；`--provider` 缺 `--model` 报错不影响 PiDeck（探测始终成对传） | 无需改动 | — | — |
| 移除 `npm-shrinkwrap.json`（npm 安装不再锁传递依赖） | PiDeck 不打包 pi；用户侧安装行为变化与 PiDeck 无关，`pi update` 推荐托管安装的提示由 pi 自己展示 | 无需改动 | — | — |

## 1.0.0 审计矩阵（本机 dist 源码逐条核对）

结论：**资源管理与 defaultTools 合并语义完全未变，0.99.2 适配全部直接适用**；变化集中在 MCP OAuth（凭据按 name+URL、`authServerMetadataUrl`、`iss` 校验、scope 保留）与 TUI。本轮已修两处 + 一处文案。

| 上游变化（CHANGELOG + 源码核实） | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
|---|---|---|---|---|
| `settings.json` 资源过滤：`RESOURCE_TYPES`/`isEnabledByOverrides`/`applyPackageFilter`/`applyPackageDeltaFilter`/builtin 处理逐行一致（`package-manager.js`） | A1–A5 原生规则层/迁移/白名单移除全部直接适用 | **已核对无变化** | 源码比对 | — |
| `defaultTools` 合并：`mergeDefaultTools`/`resolveDefaultTools` 与 0.99.2 逐行一致（`settings-manager.js`） | T1 编码回验继续有效 | **已核对无变化** | 源码比对 | — |
| MCP schema：名称正则/exposure 四值 + 别名/项目层禁 `auth`/`enabled` 语义不变；**新增 `oauth.authServerMetadataUrl`**（https 或环回 http，替代 OAuth 自动发现） | 类型 + 校验 + 表单字段（高级区） | 已适配（本轮） | `types/mcp.ts`、`mcpConfig.validateOAuth`、`McpTab`、`tests/mcpConfig.test.mjs` | 无 |
| **OAuth 凭据改为按服务器名 + URL 分别存储**（`McpOAuthCredentialStore.forServer(name, url)`）；按 URL 存的旧凭据自动迁移给第一个使用它的服务器；`credentials.remove(name, url)` | 登出确认文案更新（旧文案称同 URL 全部失效，已不准确） | 已适配（本轮） | `McpTab` 登出确认、`rendererCopy.*.ts` | 无 |
| MCP OAuth 安全加固：RFC 9207 `iss` 校验、空 `scope` 容忍、`insufficient_scope` 追加登录保留已授 scope、登录 URL 超链接修复 | pi 运行时行为，PiDeck 不经手令牌交换 | 无需改动 | — | — |
| `pi mcp list/login/logout` 仍不接受 `-l`（帮助文本与命令分发核实：`-l` 只属于 add/remove）；登录输出格式不变 | M2 的作用域假设与 URL 逐行解析继续有效 | **已核对无变化** | `extensions/mcp/cli.js` 源码比对 | — |
| RPC `get_commands` 的 `sourceInfo`（含 `builtin:mcp` 合成路径）不变 | M3 第三方接管提醒继续有效 | **已核对无变化** | `modes/rpc/rpc-mode.js` 源码比对 | — |
| **`quietStartup` 新增 `"header"` 三态**（保留版本横幅、隐藏模型范围行与资源列表） | 设置页布尔开关会把 `"header"` 覆盖成 true/false——已改三态下拉并保留原值 | **已修复数据丢失缺陷**（本轮） | `SettingsTab.tsx`、`tests/settingsQuietStartup.test.mjs` | 无 |
| codemode 描述瘦身 ~40%（`models.generateImages()`、错误恢复提示、`"name" in tools` 探测） | pi 运行时行为；PiDeck 的 codemode 预算提示文案仍准确 | 无需改动 | — | — |
| `/login` 顶层提供 Radius 登录并可写入 `auth:{provider:"radius"}` 的 MCP 配置 | PiDeck 已按 `auth.provider` 展示「供应商登录」并隐藏 MCP OAuth 按钮 | 无需改动 | `McpResourceViews.usesProviderAuth` | — |
| TUI 默认全屏（`tuiMode`）、`--provider` 缺 `--model` 报错、主题/内存/补全等修复 | PiDeck 走 RPC 不受 TUI 影响；PiModelProber 始终同时传 `--provider --model` | 无需改动 | `PiModelProber.tsx` 核实 | — |

## 0.99.2 增量核对

来源：[v0.99.2 发布说明](https://github.com/earendil-works/pi/releases/tag/v0.99.2)、[v0.99.1 → v0.99.2 差异](https://github.com/earendil-works/pi/compare/v0.99.1...v0.99.2)。以下已并入执行计划第 1.4 节及原有阶段，不是另一份独立计划。

前轮本地源码核对中已有 description/clientName/provider auth 等内容，但版本归属写成了 0.99.1；按正式 tag 校正为 0.99.2。本轮用明确版本的本机包重跑了四组 defaultTools 合并、exposure alias、namespace、HTTPS/loopback、clientName 和 provider-token 回调的纯内存探针，未访问真实凭据或 MCP 网络服务。

| 变化 | PiDeck 适配结论 | 状态/验收 |
|---|---|---|
| 默认 codemode 的 MCP 不进工具描述，首轮只等待含 direct 工具的服务器；其他服务器后台连接 | 去掉两种 codemode exposure 的误导性解释；不在桌面 prompt 前增加全连接检测，不从 codemode 描述判断服务器不存在 | 待 A5/M2/M3；慢连接不能阻塞普通首轮 |
| `description`、`mcp_servers` 提示词段、`describeNamespace()` | 补配置编辑/导入/保存；提示词和工具搜索归 pi，PiDeck 不生成另一份 server 摘要 | 待 M1/M3；字段保留与请求日志兼容 |
| MCP namespace 将 `-` 规范为 `_`；工具重名都加 hash；server 命名冲突拒绝 | 校验配置命名冲突；toolExposure 仍按 server 原始工具名，RPC 工具名原样消费。现有 `mcp__` badge 判断无需换算法 | 待 M1/V1；新旧历史名称、hash 后缀用例 |
| `oauth.clientName` | 类型/表单/导入支持非空客户端名称；仅注册时生效，改名需登出再注册，不能自动替用户登出 | 待 M1/M3 |
| HTTP `auth.provider` 使用供应商当前 token，逐请求刷新，配置限全局和 HTTPS（loopback HTTP 例外） | 复用现有供应商登录入口；不调用 MCP OAuth login/logout，不读取/复制 provider token，不允许项目 provider-auth 覆盖 | 待 M1/M2/M3 |
| **0.99.2 独立 MCP CLI 未传 providerToken 回调**，会话路径有该回调 | CLI 对 provider-auth 的认证结论不能代表会话；如实保留报告并标注检测限制，不提示用户反复 MCP OAuth 登录；不引入 SDK 验证通道 | 源码与纯内存探针已确认；处理待 M2/M3。上游修复后重核并撤销限制 |
| `/reload` 只激活 defaultTools 新增项，移除项仍可活跃，CLI tools flags 优先 | 不是新增 RPC，也不是完整重置工具集；桌面继续以新建/重启完整应用配置，不发送虚构 reload_config | 待 T1/V1；运行态和配置态文案分开 |
| Anthropic workload identity federation | native env 清洗当前保留其变量；补假值透传测试，token 文件读取/交换/刷新归 pi；WSL 不自动拷宿主凭据路径 | 待 A1/A5/V1；不新增联邦认证 UI |
| `/mcp` TUI 超链接、TUI 单行折叠；codemode worker/image、provider/model/retry 修复 | 独立 CLI login 仍是明文 URL，RPC 命令定义未改；不移植 TUI renderer 或重写 pi 内部逻辑，相关既有接入路径回归 | 上游随外部 pi 升级生效；PiDeck 验收待 V1 |

`package-manager/settings-manager` 未在本次 tag 差异中改动，原生资源管理方向保持。静态模型 catalog 的源数据也未改；PiDeck 的构建期 `pi-ai@0.99.1` 和 DSH 独立依赖不随外部 CLI 补丁版本自动升级。

## 0.99.x 整体适配矩阵

以下按当前工作区事实记录，**初版代码存在不等于适配已验收**。完整收尾与原生资源迁移方案见 [pi 原生资源管理与 MCP / Codemode 执行计划](./archive/plans/pi-0.99-mcp-codemode-plan.md)；其中阶段和测试尚待执行，本次文档更新没有重跑业务测试。

| 上游变化 | PiDeck 当前处理与待办 | 状态 | 代码/验证入口 | 兼容代码移除条件 |
|---|---|---|---|---|
| `--no-extensions` 连带关闭 mcp/codemode/tool-search/llama.cpp；0.99+ 支持 `builtin:` | 白名单机制已整体移除：普通启动不再传 `--no-extensions`（内置四扩展随 pi 正常加载）；`piRpcNoExtensions` 诊断开关仍在（诊断路径本来就要求一个扩展都不加载）；PiDeck 自带扩展仍以 `-e` 附加 | 已完成（提交 `37b38180` + A5 清理） | `PiProcess.ts`、`piProcessExtensionResolvers.ts`、迁移门禁 `AgentManager.createUnlocked` | 不适用（白名单已删除） |
| 原生 `extensions/skills/prompts/packages` 支持过滤和项目覆盖；`pi config` 提供四个内置扩展开关 | 已完成：原生规则层/服务/启动期迁移；技能、提示词、扩展的全局与项目开关都写原生过滤规则，列表与发现按原生条目投影；四个内置扩展开关有全局/项目 UI。白名单机制与私有禁用字段写入已全部移除，旧记录仅由启动迁移读取并清理 | 已完成（提交 `42f6ffda`…`f6880d9b` + A5 清理） | `piResourceRules.ts`、`PiResourceConfigService.ts`、`piResourceMigration*.ts`、`PiBuiltinExtensionsPanel.tsx`、各 Manager / `resourceDiscovery.ts` | 原生管理基线为 pi >= 0.99.2；私有旧字段仅作迁移读取，不再双写 |
| MCP 全局 + 已信任项目配置，同名项目定义整体替换全局 | 当前数据层仍浅合并，项目只读；需要完整 project CRUD、来源展示、有效停用覆盖与恢复继承 | 待 M1 | `mcpConfig.ts`、`ConfigManager.ts`、`McpTab.tsx`、`tests/mcpConfig.test.mjs` | 无；整体替换是长期原生语义 |
| MCP schema：`enabled/exposure/toolExposure/oauth`、全局 `auth.provider`、顶层 `autoEnableCodemode` | 已有表单初版；需补严格类型校验、未知字段保留、OAuth 字段与原生 provider auth；`codemode-deferred` 仅为 `codemode` 别名 | 部分实现，待 M1/M3 | `types/mcp.ts`、`mcpConfig.ts`、`mcpForm.ts`、MCP UI 测试 | 旧别名读取跟随 pi，不能当成第五种独立 exposure |
| `pi mcp list/login/logout` CLI | 已有命令包装和页面按钮；尚缺准确 scope/cwd、WSL/agentDir 对齐、取消、操作身份、退出原因校验和 URL 分块处理。报告仅代表 CLI 检测进程 | 部分实现，待 M2 | `piMcpCli.ts`、system IPC/preload；应补 CLI 行为测试 | 长期只走 CLI，不以 RPC OAuth 或 SDK 桥替代 |
| 第三方 `/mcp` 扩展可替换内置 MCP | 已有已知包识别和启动提醒初版；缺当前 runtime 来源确认、迟到结果保护、可靠首轮投递和可用导航 | 部分实现，待 M3 | `mcpThirdParty.ts`、`AgentManager.ts`；应补启动提醒行为测试 | 保留准确的检测/卸载引导，不恢复 adapter 安装教程 |
| 默认工具选择及 codemode 子设置 | 多选初版已存在；显式空列表后添加工具会错误恢复默认，项目跨层空数组语义未处理，子字段启用判断及未知字段保存有缺陷 | 部分实现，待 T1 | `defaultTools.ts`、`DefaultToolsInput.tsx`、`SettingsTab.tsx`、`tests/defaultTools.test.mjs` | 无；必须按实际原生合并语义编码 |
| `disabled` 不是原生启停字段；socket / SSE 不支持 | UI 仍将 `disabled` 当作停用，启用实际写 `enabled:true`；导入器仍有 legacy 转换路径。须纠正展示、校验和导入，保留原文且提示不支持项 | 待 M1/M3 | `McpResourceViews.isMcpServerDisabled`、`McpTab.toggleDisabled`、`mcpImport.ts` | 仅在明确旧来源导入时转为原生值；不能永久伪装 legacy 字段生效 |
| OAuth 凭据存于 `mcp-auth.json` | 备份 file key 已加入；脱敏、旧备份兼容与恢复行为仍需验证 | 待 M1 验证 | `ConfigBackupManager.ts`、`types/backup.ts`、`tests/configBackupManager.test.mjs` | 无；凭据继续由 pi 管理，PiDeck 不借备份实现认证 |
| bash 结构化结果 1MiB + `truncated/full_output_path`（codemode 脚本可见） | 提交 `65da84fe` 已适配提示；本轮不扩展该逻辑 | 已有提交 | `65da84fe` | 不适用 |

## 0.85.0 适配矩阵

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 兼容代码移除条件 |
|---|---|---|---|---|
| Anthropic transports 持久化每轮 thinking effort，安全恢复 signed-thinking mismatch | PiDeck 的思考选择器走 `get_available_thinking_levels` + `set_thinking`，effort 持久化是 Pi 内部行为 | 已确认 | `thinkingLevels.ts`、`AgentManager.setThinking` | 不适用；RPC 边界无变化 |
| SDK 新增 `SessionManager.inMemory()` 恢复外部管理会话 | PiDeck 只走 stdio JSON-RPC，不使用 pi SDK | 无需改动 | Pi RPC 边界 | 不适用 |
| 新增继承模型设置 `vllmPriority` / `supportsMaxOutputTokens` | PiDeck 配置模板/模型编辑不写这两个字段，pi 读取自己的 models.json；catalog 提取字段集合不含它们，无需新逻辑 | 已确认 | `generate-pi-ai-catalog.mjs`、`ConfigManager` | 不适用 |
| provider stream 事件序列与自定义 tool-call delta 修复 | PiDeck 流式投影已兼容 delta-only `message_update`，本次修复不改变事件形状 | 已确认 | `AgentManager.handleAssistantMessageEvent()` | 保留 delta-only 处理；不要恢复依赖 partial 的逻辑 |
| 恢复 `@earendil-works/pi-coding-agent/client` 入口 | PiDeck 不使用该入口 | 无需改动 | Pi SDK 边界 | 不适用 |
| Qwen Token Plan Individual catalog 补入 Qwen3.8 Flash | catalog artifact 重新生成（pi-ai 0.85.0）后自动获得 | 已完成 | `resources/pi-ai-catalog.json`、`tests/adaptiveModelTemplate.test.mjs` | 与主进程 catalog 升级同步完成 |
| Baseten GLM-5.2 不再误报图像输入 | catalog artifact 重新生成后 `input` 字段已修正 | 已完成 | `resources/pi-ai-catalog.json`（GLM-5.2 `input: ["text"]`） | 与主进程 catalog 升级同步完成 |
| 继承 NO_PROXY 根域/子域匹配修复 | PiDeck 只透传 `NO_PROXY` env（`PiLocator`/`sessionProxyPolicy`），匹配逻辑在 pi 内部 | 无需改动 | `PiLocator.createProcessEnv()` | 不适用 |
| 内置工具（bash/edit/find/grep/ls/read/write）尊重 `ctx.cwd` | PiDeck 不注入 cwd 策略，工具行为由 pi 自己管理 | 无需改动 | Pi 工具边界 | 不适用 |
| 导入会话同名不再覆盖已有文件 | pi 自身 `session import` 的修复；PiDeck 的 Codex/Claude/OpenCode 导入器是自己实现的独立路径 | 已确认 | `sessions/CodexSessionImporter.ts` 等 | 不适用；PiDeck 导入器是独立实现 |
| RPC `abort` 在手动压缩期间真正取消（此前误报成功） | PiDeck 发送 `compact` 命令后由 pi 执行；abort 语义修复让取消更可靠 | 已确认 | `compactRpc.ts`、AgentManager abort 路径 | 不适用 |
| `/model` 移除 Grok Build 0.1 | 运行中的 pi CLI 自己维护模型列表，PiDeck 不自建 `/model` | 无需改动 | Pi 边界 | 不适用 |
| `reload_config` RPC 提案被关闭（not_planned） | PiDeck `refreshModels()` 策略 1 永远不可用；注释与实现需改为现实的提示/重启方案 | 待做（P1） | `AgentManager.refreshModels()`、issue #6890 | 见下方专节 |

### reload_config 现状（2026-09 确认）

`https://github.com/earendil-works/pi/issues/6890` 已于 2026-07-21 以 `not_planned`（`no-action`）关闭，v0.85.0 与 main 的 `rpc-types.ts` 均无该命令。PiDeck 的 `refreshModels()` 中等待该 RPC 自动生效的策略 1 不会到来，应更新注释，并将后续工作改为：提示用户重启 Agent，或评估重启子进程策略（需处理 exit 事件竞态）。

## 0.84.3 适配矩阵

| 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 兼容代码移除条件 |
|---|---|---|---|---|
| `compact` 自定义指令字段由 `prompt` 改为 `customInstructions` | 同时发送两个字段；旧 Pi 读取 `prompt`，新 Pi 读取 `customInstructions` | 已完成 | `src/main/pi/compactRpc.ts`、`tests/compactRpc.test.mjs` | PiDeck 的最低支持 Pi 版本提升到 `>=0.84`，并完成一个迁移周期后，删除旧 `prompt` 字段与对应测试 |
| Windows 默认 shell 仍为 Bash | 不修改 Pi 的 shell 选择；Pi 自己按 `shellPath`、Git Bash、PATH 顺序解析 | 已确认 | Pi 0.84.3 `getShellConfig()`；PiDeck 不注入 shell 参数 | 不适用；这是 Pi 的职责 |
| 新增可选 `powershell` 工具 | 不默认写入 `defaultTools`，由用户在 Pi 的 `~/.pi/agent/settings.json` 中选择；Pi 自己负责 `pwsh.exe` → `powershell.exe` 回退 | 暂不接管 | 不修改 `PiProcess` 的 `--mode rpc` 启动参数 | 不适用；若未来 PiDeck提供开关，应单独定义配置契约和迁移策略 |
| `message_update` 改为 delta-only，不再带完整 partial message | 现有流式处理已可在无 partial 时使用 `delta` 累积正文/思考 | 已基本兼容 | `AgentManager.handleAssistantMessageEvent()` | 保留 delta-only 处理；不要恢复依赖 partial 的逻辑 |
| `toolcall_start` 携带稳定 id/name | 当前 UI 主要消费顶层 `tool_execution_start/update/end`，并按 `toolCallId`/`toolName` 合并工具卡 | 已基本兼容 | `AgentManager.upsertToolMessage()`、工具状态回归测试 | 只有当 Pi 删除顶层工具事件、或需要在执行前展示工具调用参数时才补专门处理 |
| streaming usage 数据修复 | PiDeck 当前主要在终态消息/`get_state`/session stats 读取 usage；不依赖中间 partial usage | 暂无必须改动 | `AgentManager` runtime stats 路径 | 若要显示实时 token 计数，再单独消费 `message_update.usage` |
| `compaction_end` 失败信息更完整 | 当前记录 `result/errorMessage` 到日志，但失败未形成明确用户提示 | 待做（P1） | `AgentManager` 的 `compaction_end` 分支 | 完成用户可见错误卡/提示并加入回归测试后关闭 |
| 压缩摘要模型不再暴露工具 | Pi 自己处理，PiDeck不复制摘要逻辑 | 无需改动 | Pi RPC 边界 | 不适用 |
| 新增模型/provider/thinking 能力 | 运行中的 Pi CLI 自动获得；配置自适应模板只读 PiDeck 自带、由 `pi-ai@0.84.4` 构建期提取的 catalog artifact，endpoint `/models` 实报字段优先合并；自定义中转匹配到多个不同上下文窗口时留空，保留手填窗口，内置供应商精确匹配仍用自身值；不读 capability cache / 外部 Pi 目录 | 已完成 | `src/main/pi/modelCapabilityResolver.ts`、`src/renderer/src/utils/modelSpecAutoFill.ts`、`ConfigModal.handleResetModelToAdaptive`、`tests/adaptiveModelTemplate.test.mjs` | 升级 catalog 输入后重新生成 artifact，并跑 typecheck、catalog 与自适应模板测试，并确认 DSH 仍使用 adapter 声明兼容的独立版本 |
| 按模型提供 thinking levels | Pi `0.81.0` 新增 `get_available_thinking_levels`；DSH 按 host 的 `reasoning.efforts` 过滤；Pi 活跃 runtime 调用该 RPC，旧 Pi/查询失败回退固定列表 | 已完成（带兼容回退） | `AgentManager.ts`、`thinkingLevels.ts`、`SessionRuntimeCoordinator.ts`、`ComposerPickerHost.tsx`、`tests/piThinkingLevels.test.mjs` | 最低支持 Pi 提升到 `>=0.81` 并完成迁移周期后，删除旧 RPC 的静态列表回退与 `TODO(remove-compat)` 分支；`THINKING_LEVELS` 的本地化标签映射仍保留 |
| `/thinking`、模型/思考级别默认变为 session-scoped、`Ctrl+S` 保存全局默认 | PiDeck 使用自己的模型/思考级别 UI；RPC 模式没有 Pi TUI 快捷键冲突 | 无需照搬 | `AgentManager.setModel/setThinking`、renderer composer | 不适用 |
| `pi update --self` 成为官方自更新入口 | PiDeck 当前仍执行兼容的 `pi update pi` | 待做（P1） | `src/main/extensions/ExtensionManager.ts` | 确认最低支持版本后改为 `--self`，或保留版本门控 |
| 更新机制增加版本缓存/原子更新语义 | PiDeck 自有 `PiProcess.versionCache`、`ExtensionManager.piVersion` 尚未在 Pi 更新后统一失效 | 待做（P1） | `src/main/pi/PiProcess.ts`、`src/main/extensions/ExtensionManager.ts` | 新 Agent 已能稳定使用更新后的版本，并有缓存失效回归测试后再关闭 |
| Pi 配置读取兼容 BOM | PiDeck 部分 JSON 读取仍直接 `JSON.parse(raw)` | 待做（P1） | `src/main/index.ts`、`src/main/settings/SettingsStore.ts`、配置读取模块 | 统一 JSON 读取入口并加入 BOM 测试后关闭 |

## 思考级别过滤现状

### Pi 后端：已接入按模型过滤

Pi 0.84.3 的 RPC 会基于当前模型的 `thinkingLevelMap`/`getSupportedThinkingLevels()` 返回档位。PiDeck 活跃 Pi session 打开思考选择器时调用：

```text
sessions:runtime-thinking-levels
→ get_available_thinking_levels
→ ThinkingPicker.levels
```

旧 Pi 返回 unknown-command、runtime 查询失败或返回结构不合法时，渲染层继续使用固定的 `off/minimal/low/medium/high/xhigh/max` 列表，保证未升级 Pi 的用户可用。RPC 返回的未知未来档位仍会显示原始 id。

### DSH 后端：已经有按模型过滤

流程是：

1. DSH host 的 `llm.models` / `session.models` 返回模型的 `reasoning.efforts`；
2. `src/main/dsh/dshModels.ts` 转换为 `AvailableModel.reasoningEfforts`；
3. `ComposerPickerHost.tsx` 找当前 provider/model，把这些 effort 映射成 `ThinkingPicker.levels`。

其中 `llm-deepseek` 通常返回自己的档位声明；`llm-pi-ai` 则由 `@deepseek-ai/dsh-llm-pi-ai` 调用 pi-ai 的 `getSupportedThinkingLevels(model)`，依据 `reasoning` 与 `thinkingLevelMap` 生成档位，并在请求不支持时拒绝 `UNSUPPORTED_REASONING_EFFORT`。

### RPC 接入后，模型映射仍然需要

需要保留，且它们不是同一层的重复数据：

- Pi 模型的 `reasoning`：仍表示模型是否支持推理，是 Pi 自己计算可用档位的输入；
- Pi 模型的 `thinkingLevelMap`：仍负责把规范档位映射成 provider 的 wire 值。RPC 只返回“可选哪些档位”，不替用户配置或保存这个映射；
- DSH 模型的 `reasoningEfforts`：仍是 DSH host 的模型目录契约；
- `providerMigration.ts` 中 `thinkingLevelMap ↔ reasoningEfforts` 的双向映射：仍需保留，因为它负责持久化的 Pi↔DSH 配置迁移，不是思考选择器的运行时查询。

因此本次改动只替换 Pi 选择器的能力来源，不删除新增模型配置里的两个 reasoning 映射。

## Windows shell / tool 决策

### Bash（当前默认，推荐保持）

Pi 0.84.3 在 Windows 上按以下顺序找 Bash：

1. `~/.pi/agent/settings.json` 的 `shellPath`
2. Git Bash 默认路径
3. PATH 中的 `bash.exe`（Cygwin/MSYS2/WSL 等）

保持 Bash 默认的理由：

- 与 Pi 原生默认行为和既有扩展/skills/提示词兼容；
- 不把工具策略写进 PiDeck，避免覆盖用户 Pi 配置；
- Git for Windows 已经是 Windows 开发环境的常见依赖。

### PowerShell（可选，不要求 PS7）

只有用户把 `powershell` 放入 `defaultTools` 后，模型才会把它作为内置工具使用：

```json
{
  "defaultTools": ["read", "powershell", "edit", "write"]
}
```

Pi 负责执行器选择：优先 `pwsh.exe`，否则 `powershell.exe`。因此 PiDeck 不应下载或捆绑 PowerShell 7。

`defaultTools` 的职责是 Pi 的配置，不是 PiDeck 的运行时开关。若同时启用 Bash 和 PowerShell，模型会拥有两个命令工具，适合用户对比测试，不建议作为 PiDeck 默认策略。

注意：`shellPath` 控制的是 Pi 的 Bash 工具路径，不是 PowerShell 的路径；PowerShell 有自己的自动探测逻辑。

### DSH 例外

PiDeck 曾内置 DSH 持久 pwsh 工具（`pwsh_persistent`，本地 file: 包 `packages/dsh-tool-pwsh-persistent`），0.2.1 起下线，DSH 会话只用官方预设工具；这不代表 Pi 原生 `powershell` 工具要求安装 PS7。本记录不把两者合并。

## PiDeck 后续工作清单

### P0 / 应优先

- [x] `compact` 同时发送 `prompt` + `customInstructions`，兼容未升级 Pi 的用户。
- [ ] 如果 PiDeck 宣称支持“用户手动启用 powershell”，把 `powershell` 加入安全门的受管工具集合，并补充工具短语/回归测试；但不替用户启用 `defaultTools`。

### P1 / 建议

- [ ] 在真实 pi 1.2.0 上回归 goal/plan 模式、安全档位提示与 todo 压缩后补注（`before_agent_start` 触发范围扩大，见 1.2.0 矩阵第 6 行）。
- [x] 消费 bash 工具新增的 `details.fullOutputError`（pi 1.6.1；2026-11-26）：`extractPiToolTruncation` 读原因，渲染层在「没有路径」时给一行「完整输出未能保存：<原因>」（i18n `tool.piOutputNotSaved`），路径存在时仍以路径为准。
- [ ] `compaction_end` 失败形成用户可见提示。
- [x] 更新完成后失效 `PiProcess.versionCache` 和 `ExtensionManager.piVersion`，并提示已有 Agent 需重启（2026-11-26）：两份缓存的失效早在 `PiSelfUpdateRunner.update()` 的 finally 里（成功/失败都清）；本轮补上缺的那一半——更新成功后 toast + 设置页更新结果下常驻一行「已开的会话要重启才用新版本」（`settings.piUpdateRestartAgents`，三份词典）。不做“几个会话要重启”的计数：预热池与其他窗口的会话会让数字偏差。
- [ ] pi 升级后回收 standby 预热池里的旧版进程（`StandbyAgentPool` 池条目是更新前的 pi，新会话可能被分到旧版本）；需要给 `AgentManager` 加一个回收方法，但它是只准降的巨文件（`check:file-size` 基线 4785，当前已到顶），先拆一块出来再加。
- [x] 评估 `pi update --self`：pi 1.5.0 起提供 `selfUpdateCommand` / `PI_SELF_UPDATE_COMMAND`，让 `pi update` 走包装器或其它包管理器。PiDeck 不改写该键（用户在 `settings.json` 自行配置，未知键保留），PiDeck 自己的更新器仍独立。
- [ ] 评估消费 pi 1.5.0 的扩展更新 changelog（`extensionChangelogVersions` + `collapseChangelog`）：PiDeck 商店/扩展页是否展示包内 `changelogPath`，先定 GUI 呈现再动手。
- [x] Pi 后端调用 `get_available_thinking_levels`，按 sessionId + agentId + runtimeGeneration 读取，旧 Pi 回退静态列表。
- [x] 统一 PiDeck JSON 读取入口，兼容 UTF-8 BOM（2026-10 随 pi 1.4.0 同步收口：`ConfigManager.readJsonFile` / `mcp.json` / `managed-install.json` 三处，见 1.4.0 矩阵）。
- [x] PiDeck 主进程 catalog 已从精确锁定的构建期 `@earendil-works/pi-ai`（现 1.12.0）提取为静态资源；DSH adapter 共用的就是根 `pi-ai`（dedupe），不再有嵌套副本，也不通过 overrides 单独钉版本。
- [ ] 评估消费 pi 1.6.0 RPC 模式新增的 stderr 诊断（模型回退 `Could not restore model … Using …`、启用模型模式无匹配、项目扩展加载失败）：目前只进日志面板，是否提升为用户可见提示（与 PiDeck 自己的运行时状态怎么去重）先定方案再改。
- [ ] 评估消费 pi 1.7.0 的 models.json 诊断（`Warning: models.json error: <原因>`，print/JSON/RPC 统一走 stderr；PiDeck 实测 stdout 无污染）：现在只进日志面板，若要变成设置页可见提示，先用这条前缀做匹配并定去重口径。
- [ ] pi 1.12.0 的 DSH host smoke：PiDeck 与 `dsh-llm-pi-ai` 共用根 `pi-ai`（现 1.12.0），下次 runtime 打包后需跑一次 host 起会话 + 流式 + thinking effort，确认 `createModels`/catalog 在 1.12.0 下无回归（1.8.0/1.9.1/1.10.0/1.11.0 四轮同样未跑，合并到这一次）。
- [ ] 评估把 MCP 的 `protocol` 提升为常驻控件（或至少在校验失败时把「支持 2026-07-28 无状态服务」告诉用户）：目前只做校验 + `RawTab` 源文件编辑；要加控件需三语词条 + 契约测试，先确认真有用户踩到再动。
- [ ] 评估在 `mcp.json` 写入时提示加顶层 `$schema`（`https://pi.dev/schemas/mcp.schema.json`）：现在只保证 round-trip，不主动写；写了会让编辑器的字段拼写错误可见，但会改用户文件形状，需先定「新建文件才写 vs 永不写」。
- [ ] 评估消费 RPC `entry_appended`（pi 1.6.0 起 `session_start` 处理器发出的事件也会送达客户端）：现在按未知类型忽略；若要让它进时间线，需要与 `SessionHistoryReader` 的 custom-entry 投影闸口（`registerEntryRenderer` 扫描）对齐。

- [ ] 评估给 models.json 的图像/决策模型（`type: image/classifier`、`imageModelOverrides` / `classifierModelOverrides`）加可视化控件：目前非聊天行只显示类型徽标并隐藏聊天专用控件，高级字段走 RawTab；先确认真实需求再动。

## pi-ai 依赖边界

PiDeck 当前有三条不同的 pi-ai 使用路径，不能混为一谈：

| 路径 | 实际使用 | 当前版本/职责 |
|---|---|---|
| Pi 后端运行时 | 外部 `pi --mode rpc` 进程内部使用用户安装的 Pi 自己携带的 pi-ai | PiDeck 不打包 Pi CLI，也不把自己的 pi-ai 注入 Pi 子进程；Pi 0.85.0 的 provider/thinking 逻辑由外部 Pi 自己负责 |
| PiDeck 主进程 | 只读构建期生成的 `resources/pi-ai-catalog.json` 与 manifest | `@earendil-works/pi-ai@1.12.0` 是精确锁定的 `devDependency` 输入；构建脚本只提取 context/maxTokens/reasoning/input/name/thinkingLevelMap 等规格字段，运行时不加载 SDK |
| DSH host | `dsh-llm-pi-ai` 动态调用 `createModels`、catalog、`getSupportedThinkingLevels` 和 provider API | `dsh-llm-pi-ai@0.2.1-rc.5` 声明 `^1.1.0`，lock **去重到 PiDeck 根的那个 `@earendil-works/pi-ai`**（现 1.12.0）；不再有嵌套的 `0.82.1` 副本 |

因此：

- **仅升级 PiDeck 的构建期 `@earendil-works/pi-ai` 输入到 1.8.0，不会让 Pi 后端 runtime 变成 1.8.0**（外部 Pi 自己携带 pi-ai）；
- DSH adapter 与 PiDeck catalog 共用同一个根 `pi-ai`（dedupe）：**版本一变，DSH host 也变**。这是 1.1.0 以来的既有关系，但与 PiDeck 主进程不同（主进程只读静态 artifact）；DSH runtime 下次打包会带上 1.8.0，需要 host smoke 确认（已入「待真实回归」）；
- 若要单独钉 DSH 的 pi-ai 版本，应该是 `dsh-llm-pi-ai` 先收紧声明或走独立依赖树，**不要用 `overrides` 把 DSH 的 pi-ai 往回拽**（会把 PiDeck catalog 输入一起拖回旧版）；

### 是否打包进 PiDeck

**PiDeck 主进程不再打包完整的 `@earendil-works/pi-ai@1.12.0` SDK；安装包只带静态 catalog artifact**：

- `@earendil-works/pi-ai` 位于精确锁定的 `devDependencies`，`npm run build` 先运行 `scripts/generate-pi-ai-catalog.mjs`；
- 生成器在使用默认来源目录（`node_modules`）时会校验本地安装版本与 `package.json` 精确锁定一致，不一致直接失败并提示 `npm ci`（防陈旧安装静默降级目录）；确需从未锁定来源生成时显式传 `--source-dir`；
- 生成器从官方 `dist/providers/data/*.json` 提取条目时**保留官方全部字段**（含 `type`、`cost`、`inputLimits`、`compat` 等），只丢弃无 `id` 的条目，并用紧凑序列化写入 `resources/pi-ai-catalog.json` 及带来源/完整性信息的 manifest；
- artifact `schemaVersion` 为 **2**：旧版（v1）按白名单只留 9 个字段、没有 `type`，无法在读取时区分 chat / image / classifier，因此 v1 产物（含用户机器上旧版下载的覆盖层）会被校验拒绝并回落随包目录，不提供迁移器；
- 模型补全、打开目录和更新检查均采用校验通过的较新目录，版本相同优先使用本地覆盖版。升级应用后保留旧覆盖文件，避免 1.11.0 覆盖版遮挡内置 1.12.0 的 Kimi K3.2 Flash 等新增条目。`kimi3.2flash` 等简写按 `kimi-k3.2-flash` 查询，容量和思考档位仍取自目录。
- 查询入口（能力补全、内置 provider 快照）只取 chat 条目；官方存在 3 组同 provider+id 的 chat/image 重名（openrouter），此时 chat 优先，生图条目不得抢占（否则容量列为空）；
- electron-builder 通过 `extraResources` 将这两个文件放进 `resources/`；`piAiBuiltinCatalog.ts` 运行时校验 manifest 的 catalog SHA-256 与条目数，失败则回退 endpoint `/models` 或用户手填；
- `scripts/verify-asar-runtime.js` 守护 app 的两份 catalog 资源；`scripts/check-dsh-asar.mjs` 与 `scripts/check-dsh-boot.mjs` 继续守护 DSH runtime 的依赖闭包（含去重后从根来的 `pi-ai`，判定粒度是「至少一个入口可解析」）；
- DSH 的完整 `pi-ai`（根包，现 1.12.0）仍是其独立运行时闭包的一部分，不能为瘦身主进程而删除。

这份 catalog artifact **不是 Pi 后端 runtime 使用的那一份**。PiDeck 通过 `PiLocator` 执行用户已经安装的 `pi` CLI；Pi CLI 自己携带/解析自己的 pi-ai。PiDeck 不打包 `pi-coding-agent`，也不把 catalog 来源版本注入外部 Pi 进程。

升级记录：PiDeck 主进程 catalog artifact 的来源从 `0.84.4` 起，随上游 pi-ai 发布逐版跟进：`0.85.0` → `0.85.1` → `0.86.0` → `0.86.1` → `0.99.1`（2026-09；0.99.1 对应 42 个源 JSON、1592 条模型，含 OpenAI Codex 默认模型 gpt-6.1-sol）→ `1.0.4` → `1.2.0`（1649 条）→ `1.3.0`（2026-10-15，1714 条，chat 1614 / image 60 / classifier 40；随目录带入 MiMo 档位、Claude `off`、gpt-6.1-sol 500K 与 OpenCode 新端点）→ `1.4.0`（2026-10-26，**1713 条**，chat 1599 / image 63 / classifier 51；相对 1.3.0 新增 59、移除 60、字段变更 185，**`baseUrl` 与 `api` 零变化**；带入 MiniMax-M3.1-Flash、xai `xhigh` 档、classifier 图像输入（`input` 含 `image`）、grok-4.3/4.5 `xhigh`，并移除 `openai-codex` 的 gpt-5.5 / gpt-5.3-codex-spark 与 copilot 的 claude-opus-4.7 / gemini-3.5/3.6-flash）→ `1.5.0`（2026-11-02，1712 条；见 1.5.0 矩阵）→ `1.5.1`（2026-11-09，**1768 条**，chat 1639 / classifier 63 / image 66；新增 77 / 移除 21，新 provider `qwen-token-plan-individual-cn`；**`baseUrl` 与 `api` 零变化**）→ `1.5.2`（2026-11-12，1773 条；见 1.5.1 矩阵补记）→ `1.6.0`（2026-11-20，**1853 条**，chat 1698 / classifier 81 / image 74；新增 129 / 移除 49；**`baseUrl` 变更 58 条**＝Qwen Token Plan 四个 provider 换网关（`token-plan.maas.qwencloudapi.com` / `token-plan.maas.qianwenaiapi.com`，旧 aliyuncs host 仍可用）；带入 gpt-6.2-sol（openai/azure/openai-codex 新默认）/gpt-6.2-astra、gemini-4 系列、`qwen4-max-preview`、`deepseek-v4.1-flash*`）→ `1.6.1`（2026-11-25，**1851 条**，chat 1696 / classifier 81 / image 74；新增 54 / 移除 55 / 字段变更 188；`baseUrl`/`api` 变更 11 条全在 HF↔Together、Cloudflare AI Gateway、opencode 路径与 typesafe-system-one，新增/下线 host 各 0；pi-ai 依赖 `@google/genai` 2.32.0 → 3.6.1、新增 `@aws-sdk/credential-provider-node@3.972.82`）→ `1.7.0`（2026-11-27，**1858 条**，chat 1701 / classifier 83 / image 74；新增 45 / 移除 38 / 字段变更 136；**`baseUrl` 与 `api` 零变化、新增/下线 host 各 0**；带入 `promptCache` / `cost.imageOutput` / `supportsReasoningReplay` 字段，默认模型换血到 `@cf/zai-org/glm-5.3`、`Ling-3.1-flash`、`qwen4-max`）→ `1.8.0`（2026-12-03，**1845 条**，chat 1666 / classifier **104** / image 75；新增 72 / 移除 85 / 字段变更 173；**`baseUrl` 与 host 集合零变化**，`api` 变更 12 条全是 OpenRouter 生图协议改名 `openrouter-images` → `openrouter-chat-images`（同名 `openrouter-images` 改指新增的 `POST /images` 专属生图模型 56 条）；`opencode` 默认模型 `kimi-k2.7-code`（已下架）→ `kimi-k3.1-pro`；下架 anthropic `claude-sonnet-4-5` 与 google-vertex `gemini-2.5-*`；classifier 扩面到 Baseten / OpenCode Zen-Go / Radius 决策模型） → `1.9.1`（2026-12-10，**1896 条**，chat 1703 / classifier 104 / image 89；新增 91 / 移除 40 / 字段变更 107；**`baseUrl` 与 host 集合零变化**，`api` 只新增 `google-interactions`（仅服务新 provider `google-ai-ultra` 的 4 条 Gemini）；`radius` 退役 `balanced`/`cheap`/`precise` 并加 4 条生图，`opencode` 下架 `claude-sonnet-4-5`/`flint-40b-free`，`github-copilot` 收窄 5 条，`fireworks` 新增 19 条 spot 路由；pi-ai 依赖 `@earendil-works/pi-schema`/`pi-telemetry` 同步到 1.9.1，其余第三方依赖版本未变） → `1.10.0`（2026-12-11，**1885 条**，chat 1693 / classifier 104 / image 88；新增 10 / 移除 21 / 字段变更 75（`thinkingLevelMap` 30、`cost` 28、`compat` 14、`maxTokens` 9、`contextWindow` 2）；**`baseUrl` 与 `api` 零变化、新增/下线 host 各 0**；带入 `gpt-6.3-astra`（openai/openai-codex/azure/opencode/openrouter/vercel-ai-gateway 各一条，`thinkingLevelMap.off = null`）与 `cloudflare/clef-2` 分类模型、`DeepSeek-V4.1-Flash-1017-spot`；下架集中在 openrouter/vercel-ai-gateway 的老 OpenAI 模型（`gpt-5-pro`、`o3` 系列及其 batch 变体、`gpt-5-image`）；Qwen Token Plan 的 thinking toggle 模型（`deepseek-v4.x`/`kimi-k3.1-pro`/`qwen3.8-*`）整条删掉 `thinkingLevelMap.off`（修「off 被当成 low」），只 toggle 的 qwen3.6/qwen3.7 新增 string 型 `compat.thinkingTokenBudgetField: "thinking_budget"`（PiDeck 的 compat 仍只收布尔键，artifact 原文保留）；pi-ai 依赖 `@earendil-works/pi-schema`/`pi-telemetry` 同步到 1.10.0，其余第三方依赖版本未变）→ `1.11.0`（2026-12-21，**1964 条**，chat 1752 / classifier 122 / image 90；新增 142 / 移除 63 / 字段变更 179；**`baseUrl` 与 `api` 零变化、host 集合零变化**，协议集合不变（18 个）；带入 Claude Opus/Sonnet 5.6、Gemini Helium、Clef 2 分类、DeepSeek-V4.1-Flash-1214；下架 openai/azure/cloudflare-ai-gateway 的 gpt-5 与 o3 系列；修复 3 处 thinkingLevelMap；pi-ai 依赖 `@earendil-works/pi-schema`/`pi-telemetry` 同步到 1.11.0，其余第三方依赖版本未变）→ `1.12.0`（2026-12-25，**1981 条**，chat 1767 / classifier 122 / image 92；新增 40 / 移除 23 / 字段变更 79（`cost` 61、`maxTokens` 17、`contextWindow` 15、`name` 2、`input` 1、`inputLimits` 1、`discount` 2）；**`baseUrl` 与 `api` 零变化、host 集合零变化**，协议集合不变（18 个）；带入 Claude Opus/Sonnet 5.6 渠道铺开（radius/github-copilot/cloudflare-ai-gateway/amazon-bedrock/openrouter batch）、kimi-coding `k3.2-flash`、qwen-token-plan(-cn) `qwen4-35b-a3b`、opencode(-go) `subq-savant-1.4/1.5`；下架 amazon-bedrock 12 条（Claude Haiku 4.5 / Opus 4.5 / Sonnet 4.5 等）与 openrouter `ling-3.0-flash` 等；**radius 新增 `discount` 字段**（`mistral-5-flash`/`mistral-5-nano` 限时 50% 折扣，artifact 原文保留、运行期不消费）；pi-ai 依赖 `@earendil-works/pi-schema`/`pi-telemetry` 同步到 1.12.0，其余第三方依赖版本未变）。catalog 与运行时的 Pi 版本解耦——补的是能力字段（contextWindow/maxTokens/thinkingLevelMap），权威闸门仍是 `pi --list-models` 与 RPC `set_model`。

## 兼容代码移除规则

兼容代码不能仅因“过了一段时间”删除。删除前必须同时满足：

1. PiDeck 明确提高最低支持 Pi 版本；
2. 安装/诊断数据或发布观察确认旧版本占比已低于项目设定阈值；
3. 对应的旧版本回归测试已改为最低版本测试；
4. 发布说明记录迁移影响；
5. 删除后跑 `npm run typecheck` 和对应针对性测试。

所有临时兼容分支应在代码中写明 `TODO(remove-compat)`，并在本文件同步写出移除条件，便于后续检索。
