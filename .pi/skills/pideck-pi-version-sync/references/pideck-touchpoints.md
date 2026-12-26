# PiDeck 触点清单（要改什么）

按域执行；只有对应上游文件变化时才动该域。

## 1. 静态模型目录（最高频，pi 依赖的 pi-ai 版本一变就做）

1. 安装（`.npmrc` engine-strict；环境 npm 常为 12 → 必须用钉住的 npm；`--ignore-scripts` 跳过无关 postinstall）：
   ```bash
   npx -y npm@11.6.2 install --ignore-scripts --save-dev --save-exact @earendil-works/pi-ai@<版本>
   ```
2. **lock 只留必要 hunk**：npm 会顺带重写无关条目（`"peer": true` 标记、`@tailwindcss/oxide-wasm32-wasi` 下 bundled 的 `@emnapi/*`）。后者是 CI `npm ci` 校验依赖的（提交 `b121f067e`），不能被删。做法：`git checkout -- package-lock.json` 后手改 4 处——pi-ai 与 pi-telemetry 的 `version`/`resolved`/`integrity`，以及 pi-ai 对 pi-telemetry 的依赖 spec——再复核：
   ```bash
   npx -y npm@11.6.2 ls @earendil-works/pi-ai @earendil-works/pi-telemetry
   ```
3. 重新生成 + 校验（生成器会在 `node_modules` 版本 ≠ package.json 精确 pin 时直接失败，防陈旧安装静默降级目录）：
   ```bash
   node scripts/generate-pi-ai-catalog.mjs
   npm run check:pi-ai-catalog
   ```
4. 统计变化量（身份 `provider::id::type`，不是 `file::api::id`）：
   ```bash
   git show <基线commit>:resources/pi-ai-catalog.json > .catalog-old.tmp.json
   node -e "const A=require('./.catalog-old.tmp.json').entries,B=require('./resources/pi-ai-catalog.json').entries;const k=e=>e.provider+'::'+e.id+'::'+(e.type||'chat');const a=new Map(A.map(e=>[k(e),e])),b=new Map(B.map(e=>[k(e),e]));console.log('added',[...b.keys()].filter(x=>!a.has(x)).length,'removed',[...a.keys()].filter(x=>!b.has(x)).length,'changed',[...b.keys()].filter(x=>a.has(x)&&JSON.stringify(a.get(x))!==JSON.stringify(b.get(x))).length);"
   rm .catalog-old.tmp.json
   ```
   再核对 `resources/pi-ai-catalog.manifest.json` 的 `source.packageVersion` / `entryCount` / `fileCount`。
5. 测试更新：
   - `tests/piAiCatalogPackaging.test.mjs`：pin 断言。
   - `tests/piAiCatalogUpdater.test.mjs`：远端夹具走版本防降级守卫，**必须高于内置目录版本**；用高位常量（如 `9.8.x`）避免每次跟进都改。
   - `tests/piAiBuiltinCatalog.test.mjs`：条数注释 + 需要锁定的能力修复断言（例：MiMo 只 `off`/`high`、Claude `off`、gpt-6.1-sol 500K）。
6. 验证家族：`tests/piAiCatalog*.test.mjs`、`tests/piAiBuiltinCatalog.test.mjs`、`tests/modelCapability*.test.mjs`。

## 2. 供应商端点与用量探测（catalog 的 baseUrl / api 变化时）

- `src/renderer/src/config/providerHeaders.ts` 的 `KNOWN_PROVIDER_ENDPOINTS`（auth-only 供应商的模型发现地址）。
- `src/main/config/providerUsageProbe.ts` 的候选 `baseUrlContains`：新地址进默认，旧前缀保留兼容存量 `models.json`（除非确认旧域名下线）。
- `src/main/config/providerUsageCustom.ts`、`usageProbeTemplates.ts`：探测模板/解析规格变化时同步。
- 查法：`grep -rn "<旧 host>" src/ tests/`；测试 `tests/providerUsageProbe.test.mjs`、`providerUsageResolver.test.mjs`、`userUsageProbes.test.mjs`。
- DSH 的 OpenCode 兼容头（`src/main/dsh/dshOpenCodeHeaders.ts`）按 hostname 匹配，一般不受影响，但改端点时确认一次。

## 3. settings.json 面（settings-defaults / schema 变化时）

- 默认**不加**设置页专用控件：设置文件整份快照往返，未知顶层键原样保留，会随「其他设置项」区的可编辑条目展示（`SettingsTab.tsx` 的 `filteredEntries` 兜底）。
- 只有「高频 + 易误解 + 会因布尔/错误输入丢数据」的设置才加常驻控件；三态设置（`true | "header" | false` 这类）**永远不能**用布尔开关，参考 `tests/settingsQuietStartup.test.mjs`。
- 加控件时同步三语词条 + 源码契约测试；`src/main/index.ts` 的 `ensurePiSettingsDefaults` 只补推荐默认，不接管新设置。

## 4. 会话文件格式（session-manager.js 变化时）

- PiDeck 侧实现：`src/main/pi/sessionContextProjection.ts`（对齐 pi `buildContextEntries` / `buildSessionProjection` / `context_edit` 覆盖语义）、`SessionHistoryReader.ts`、`SessionFileEditor.ts`、`sessionEntryIds.ts`、`historyMessages.ts`。
- 测试：`tests/sessionContextProjection.test.mjs`（**差异校验**：导入本机 pi 的 `session-manager.js` 做 oracle；路径硬编码时换机器会静默跳过，需要真对比时临时指向本机 pi 安装目录，不要提交机器路径）、`sessionFileEditor*.test.mjs`、`sessionHistory*.test.mjs`、`sessionCatalog*.test.mjs`。
- 写盘三道路径不许放宽：pi 已停止、同模块文件锁、写前内容一致性校验；追加条目 `parentId` 必须取当前 leaf。
- `CURRENT_SESSION_VERSION` 变化 → 会话文件版本迁移，是独立适配任务：先向用户确认范围，按 `docs/archive/plans/pi-1.0.4-adaptation-plan.md` 那种「先读后写、带对照表」的方式做，不塞进普通同步。

## 5. RPC 面（rpc-types.js / rpc-mode.js 变化时）

- 消费点：`src/main/pi/AgentManager.ts`（命令与事件）、`PiProcess.ts`、`src/shared/types/agent.ts` 及按域类型文件；命令/事件清单见 `upstream-audit.md` §3。
- 契约测试：`tests/agentSettledContract.test.mjs`、`tests/agentSettledAbortLifecycle.test.mjs`、`tests/compactRpc.test.mjs`、`tests/draftResourceCommands.test.mjs`、`tests/agentManagerMcpThirdPartyNotice.test.mjs`。
- 事件形状变化时同步 `docs/pi-compatibility.md` 的对应行，并在 `AgentManager` 里保留旧版/迟到事件兜底（现有 `agent_settled` 的 `aborted` 就是范例）。

## 6. 扩展 API（types.d.ts 变化时）

- `resources/extensions/*.ts`（17 个文件，含被 `pi-deck-todo.ts` 引用的共享模块 `pi-deck-todo-state.ts`；扩展入口见 `extensions-manifest.json`）逐个核对用法；破坏性变更优先忽略事件参数、避免使用未导出/新增后即改的 API。
- 新增/删除 API 落点：先 `grep -rn "<api 名>" src resources tests` 确认真实消费面——PiDeck 侧**没有** pi 扩展 API 的能力镜像目录（旧 `src/shared/pluginDevCatalog.ts`、GUI 桥、ext-points 种子与对应测试已整体移除，引用它们会查空），再按命中改 `resources/extensions/*.ts` 与对应测试（`tests/builtInExtensions*.test.mjs`、`extensionEntry*.test.mjs`、`extensionManager.test.mjs`）。
- 改了扩展内容：重新生成 manifest（`npm run generate:extensions-manifest` / `npm run check:extensions-manifest`）；热更新按逐文件 sha256，不需要 bump 版本号。

## 7. 资源过滤 / 技能 / 提示词（package-manager.js、skills.js、resource-loader.js、prompt-templates.js 变化时）

- 资源投影：`src/main/config/piResourceRules.ts`（`expandRulePath` 的 `~` / `file://` 归一与 pi 同口径）、`PiResourceConfigService.ts`；测试 `tests/piResourceRules.test.mjs`、`piResourceConfigService.test.mjs`、`piBuiltinExtensionsPanel.test.mjs`。
- 技能 frontmatter：`src/main/skills/SkillManager.ts` 的 `parseFrontmatter`（`disable-model-invocation` 等）与 pi 规则对齐；测试 `tests/skillManager.test.mjs`、`tests/readSkillContent.test.mjs`、`tests/skillHubInstallCommand.test.mjs`、`tests/skillsRenameIpc.test.mjs`。
- 提示词：`src/main/prompts/*` 把模板交给 pi 解析/执行，PiDeck 不自己解析位置参数；模板 frontmatter 规则变化时核对 `resources/prompts`。
- 改动 `resources/prompts` / `resources/skills` 内容时：`npm run generate:prompts-manifest` / `generate:skills-manifest`（或对应 `--check`）。

## 8. MCP CLI（cli.js 输出形状变化时）

- `src/main/pi/piMcpCli.ts` 解析 `pi mcp list --json`；exit 0/1 都是合法报告，形状不完整才转失败。
- 测试 `tests/piMcpCli.test.mjs`；MCP 配置/项目覆盖相关变更另看 `tests/mcpConfig.test.mjs`。

## 9. 模型列表与探测（`--list-models` 参数或输出变化时）

- `src/main/pi/modelListCache.ts`（`MODEL_LIST_EXT_ARGS` 等分档参数）、`PiModelProber.ts`（始终成对 `--provider --model`）、RPC `get_available_models` / `get_available_thinking_levels`。
- 测试 `tests/modelList*.test.mjs`、`tests/modelCapabilityResolver.test.mjs`、`tests/modelSpecAutoFill.test.mjs`。

## 10. 版本门槛（提升最低支持版本时）

- `src/main/extensions/extensionVersionGate.ts`：`MIN_PI_VERSION_FOR_EXTENSION_WHITELIST` / `SKILL_WHITELIST` / `PROMPT_WHITELIST`（0.60.0）、`MIN_PI_VERSION_FOR_BUILTIN_EXTENSION_SPECIFIER`（0.99.0）。
- 其他内联门槛：`piVersionAtLeast(version, "0.79.0")`（`--no-approve`，`PiProcess.ts` / `ExtensionManager.ts`）、`"0.99.0"`（MCP 第三方接管提醒，`AgentManager.ts`）。
- 提升最低版本前对照账本「兼容代码移除规则」5 条件。

## 11. i18n（任何用户可见文案改动时）

改 `src/renderer/src/i18n/rendererCopy.zh-CN.ts` 或 `src/shared/i18n/mainProcessCopy.ts` 后：

```bash
node scripts/genZhTwCopy.mjs
node --test tests/zhTwCopy.test.mjs
```

四份 `*.zh-TW.ts` 是生成物，禁止手改；合并冲突取任意一侧后重跑生成器。
