# 验证门禁与兼容账本

## 1. 必跑门禁（改动后）

```bash
npm run typecheck
npm run check:file-size
npm run check:test-shape
npm run check:pi-ai-catalog        # 动了 pi-ai 目录时
npm run check:pi-ai-catalog-drift  # 核对目录漂移时
npm run check:extensions-manifest  # 动了 resources/extensions 时
npm run check:prompts-manifest     # 动了 resources/prompts 时
npm run check:skills-manifest      # 动了 resources/skills 时
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

退出码是硬门禁：不要用管道吞 `rc`（`npm run typecheck | tail` 返回的是 `tail` 的 0）；并行脏工作树下勿跑全仓 `npm run format`。

## 2. 按域测试家族（按触达挑，日常只跑针对性）

```bash
node --test tests/piAiCatalog*.test.mjs tests/piAiBuiltinCatalog.test.mjs        # catalog
node --test tests/modelCapability*.test.mjs tests/modelSpecAutoFill.test.mjs tests/modelUserAgentOverride.test.mjs tests/userAgentPresets.test.mjs   # 模型能力/UA
node --test tests/providerUsage*.test.mjs tests/userUsageProbes.test.mjs         # 用量探测
node --test tests/sessionContextProjection.test.mjs tests/sessionFileEditor*.test.mjs tests/sessionHistory*.test.mjs tests/sessionCatalog*.test.mjs   # 会话格式/投影
node --test tests/agentSettled*.test.mjs tests/compactRpc.test.mjs tests/draftResourceCommands.test.mjs tests/agentManagerMcpThirdPartyNotice.test.mjs  # RPC
node --test tests/builtInExtensions*.test.mjs tests/extensionEntry*.test.mjs tests/extensionManager.test.mjs  # 内置扩展/入口
node --test tests/piResourceRules.test.mjs tests/piResourceConfigService.test.mjs tests/piBuiltinExtensionsPanel.test.mjs tests/piResourceMigration*.test.mjs  # 资源过滤
node --test tests/settings*.test.mjs tests/config*.test.mjs                      # 设置/配置
node --test tests/piAuthHost*.test.mjs tests/piAuthService.test.mjs tests/piEnhanceHost.test.mjs tests/enhance*.test.mjs  # auth/enhance sidecar
node --test tests/piMcpCli.test.mjs tests/mcpConfig.test.mjs tests/mcpForm.test.mjs  # MCP
node --test tests/modelList*.test.mjs                                            # 模型列表
node --test tests/zhTwCopy.test.mjs tests/rendererProductCopyI18n.test.mjs       # i18n
```

## 3. 全量与串行

- 全量 `npm test` 只在跨域大改动或合并前最终确认时跑；`npm run test:serial` 用于排查并发干扰。
- 目标：0 回归。基线就红的项按 §4 判定归属，不顺手修。

## 4. 红灯归属（改动前基线 worktree 复跑，跨平台相对路径）

**Bash (macOS / Linux / Git Bash)**：

```bash
git worktree add --detach ../PiDeck-baseline <改动前基线commit>
ln -s "$(pwd)/node_modules" ../PiDeck-baseline/node_modules
(cd ../PiDeck-baseline && node --test <失败测试文件1> <失败测试文件2>)
rm ../PiDeck-baseline/node_modules
git worktree remove --force ../PiDeck-baseline
```

**Windows PowerShell 5.1**：

```powershell
git worktree add --detach ..\PiDeck-baseline <改动前基线commit>
New-Item -ItemType Junction -Path ..\PiDeck-baseline\node_modules -Target (Resolve-Path node_modules).Path
Push-Location ..\PiDeck-baseline; node --test <失败测试文件1> <失败测试文件2>; Pop-Location
(Get-Item ..\PiDeck-baseline\node_modules).Delete()
git worktree remove --force ..\PiDeck-baseline
```

基线同样失败的 = 上游/并行改动，不修、不计入回归；只修本次引入的。

## 5. 真机 smoke / 探针（人工触发，不进 CI）

| 脚本 | 用途 |
|---|---|
| `node scripts/probe-pi-1.4-regression.mjs` | 近几轮主力回归探针（零成本核对 RPC/基础契约） |
| `node scripts/probe-pi-native-commands.mjs` | 资源过滤规则在真实 pi 上真的生效（RPC `get_commands`） |
| `node scripts/smoke-pi-native-resources.mjs <pi 二进制> <标签>` | 隔离 HOME/cwd 的原生资源端到端冒烟 |
| `node scripts/probePiStartup.mjs [iterations]` | RPC 冷启动耗时分段（standby 池基线） |
| `node scripts/smoke-pi-windows-launch.mjs` | Windows 下 pi 启动/自更新形态 |

无法覆盖的行为（工具恢复、`/share` 目标、扩展触发时序、DSH 共用 `pi-ai` host smoke）→ 账本「待真实回归」。

## 6. 兼容账本：`docs/pi-compatibility.md`

每次同步必更 4 处：

1. **当前基线**：版本 / 发布日期 / 依据（npm pack 逐文件 diff）/ 核对方式 / 明确写出没跑什么回归。
2. **新版本矩阵**（5 列）：

   | 上游变化 | PiDeck 处理 | 状态 | 代码/验证 | 移除条件 |
   |---|---|---|---|---|

   状态词只用：`已核对无变化`、`无需改动`、`无需改动（观察项）`、`本轮已适配`、`待真实回归`、`已知差异（未适配）`。
3. **pi-ai 升级记录**：在「pi-ai 依赖边界」的版本链追加（版本 + 日期 + 条目数）。
4. **后续工作清单 / 待真实回归**：新观察项按可判定方式写——做什么操作、看什么现象、回归项对应哪行矩阵。

## 7. 兼容代码移除规则（删之前必须同时满足）

1. 明确提高最低支持 Pi 版本；
2. 安装/诊断数据或发布观察确认旧版本占比低于项目阈值；
3. 对应的旧版本回归测试改为最低版本测试；
4. 发布说明记录迁移影响；
5. 删除后跑 `npm run typecheck` 与对应针对性测试。

满足即删代码与账本行，不留「已废弃」注记。

## 8. 提交与合并（仅在用户明确要求提交时执行）

- **未经用户明确要求不自动提交/推送**（`AGENTS.md` 铁律 7）。
- 用户要求提交时：一个版本同步一个 commit（`chore(pi): 同步 pi <版本>（<要点>）`）；正文写核对方式、要改的触点、验证命令与未验证项。
- 与远程同主题工作合并取并集；语义分歧（端点取值、设置页呈现这类）先问用户再合。
- 不提交机器特定路径、不放宽断言、不注释掉失败测试、不改成恒真。
