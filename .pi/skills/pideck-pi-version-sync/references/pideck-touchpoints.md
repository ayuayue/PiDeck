# PiDeck 触点清单（要改什么）

按域执行；只有对应上游文件变化时才动该域。

## 1. 静态模型目录（最高频，pi 依赖的 pi-ai 版本一变就做）

1. 安装（`.npmrc` engine-strict；环境 npm 常为 12 → 必须用钉住的 npm；`--ignore-scripts` 跳过无关 postinstall）：
   ```bash
   npx -y npm@11.6.2 install --ignore-scripts --save-dev --save-exact @earendil-works/pi-ai@<版本>
   ```
2. **lock 只留必要 hunk**：npm 会顺带重写无关条目（`"peer": true` 标记、`@tailwindcss/oxide-wasm32-wasi` 下 bundled 的 `@emnapi/*`），后者是 CI `npm ci` 校验依赖的，不能被删。只保留 `@earendil-works/pi-ai`、`@earendil-works/pi-schema`、`@earendil-works/pi-telemetry` 以及 `pi-ai` 本轮实际变更的传递子依赖（如特定版本变动的 `@google/genai` / `@aws-sdk/*`）对应 hunk，并复核三件套：
   ```bash
   npx -y npm@11.6.2 ls @earendil-works/pi-ai @earendil-works/pi-schema @earendil-works/pi-telemetry
   ```
3. 重新生成 + 校验（生成器会在 `node_modules` 版本 ≠ package.json 精确 pin 时直接失败）：
   ```bash
   node scripts/generate-pi-ai-catalog.mjs
   npm run check:pi-ai-catalog
   npm run check:pi-ai-catalog-drift
   ```
4. 统计变化量（身份 `provider::id::type`，不是 `file::api::id`；临时文件写入 `.tmp/`，UTF-8 无 BOM）：
   ```bash
   node -e "const fs=require('fs'),cp=require('child_process');fs.mkdirSync('.tmp',{recursive:true});const oldJson=cp.execFileSync('git',['show','<基线commit>:resources/pi-ai-catalog.json'],{encoding:'utf8',maxBuffer:50*1024*1024});fs.writeFileSync('.tmp/catalog-old.json',oldJson,'utf8');const A=JSON.parse(oldJson).entries,B=JSON.parse(fs.readFileSync('resources/pi-ai-catalog.json','utf8')).entries;const k=e=>e.provider+'::'+e.id+'::'+(e.type||'chat');const a=new Map(A.map(e=>[k(e),e])),b=new Map(B.map(e=>[k(e),e]));console.log('added',[...b.keys()].filter(x=>!a.has(x)).length,'removed',[...a.keys()].filter(x=>!b.has(x)).length,'changed',[...b.keys()].filter(x=>a.has(x)&&JSON.stringify(a.get(x))!==JSON.stringify(b.get(x))).length);fs.rmSync('.tmp/catalog-old.json',{force:true});"
   ```
   再核对 `resources/pi-ai-catalog.manifest.json` 的 `source.packageVersion` / `entryCount` / `fileCount`。
5. 测试更新：
   - `tests/piAiCatalogPackaging.test.mjs`：pin 断言。
   - `tests/piAiCatalogUpdater.test.mjs`：远端夹具走版本防降级守卫，**必须高于内置目录版本**；用高位常量（如 `9.8.x`）。
   - `tests/piAiBuiltinCatalog.test.mjs`：条数注释 + 需锁定的能力修复断言。
6. **DSH 联动提醒**：DSH 的 `dsh-llm-pi-ai` 已 dedupe 共用根 `pi-ai`，升根 `pi-ai` 后需在账本「待真实回归」登记 DSH host smoke。
7. 验证家族：`tests/piAiCatalog*.test.mjs`、`tests/piAiBuiltinCatalog.test.mjs`、`tests/modelCapability*.test.mjs`。

## 2. 供应商端点、api 类型与 AuthEvent（catalog / pi-ai auth 变化时）

- `src/renderer/src/config/providerHeaders.ts` 的 `KNOWN_PROVIDER_ENDPOINTS`（auth-only 供应商的模型发现地址）。
- `src/main/config/providerModelPagination.ts` 的 `NO_MODEL_LIST_APIS`（新增 api 是否有 `/models` 端点，独立于下拉列表与 `src/main/config/baseUrlPath.ts`）。
- `src/main/config/providerUsageProbe.ts` 的候选 `baseUrlContains`：新地址进默认，旧前缀保留兼容存量 `models.json`。
- `src/main/config/providerUsageCustom.ts`、`src/main/config/usageProbeTemplates.ts`：探测模板/解析规格变化时同步。
- **OAuth / 设备码认证事件**（pi 1.12.0+，`@earendil-works/pi-ai/dist/auth/types.d.ts` 的 `AuthEvent`）：若新增字段（如 `verificationUriComplete`、`openBrowserOnConfirm`、`copyCodeOnConfirm`），同步 `src/shared/types/piAuth.ts`、`src/main/pi/auth/` 及登录流程（如 `src/renderer/src/utils/providerLoginFlow.ts`）。
- **非聊天模型**（pi 1.11.0+，`models.json` `image` / `classifier` 类型）：核对 `src/shared/modelType.ts` 与相关模型配置/迁移入口（`src/main/config/configModelTypes.ts`、`src/main/pi/modelConfigEntry.ts`、`src/renderer/src/config/modelsTransfer.ts`）。
- 测试：`tests/providerUsageProbe.test.mjs`、`tests/providerUsageResolver.test.mjs`、`tests/userUsageProbes.test.mjs`、`tests/providerLoginFlowEvents.test.mjs`、`tests/modelsJsonModelTypes.test.mjs`。

## 3. settings.json 面（settings-defaults / schema 变化时）

- 默认**不加**设置页专用控件：设置文件整份快照往返，未知顶层键原样保留，会随「其他设置项」区的可编辑条目展示（`src/renderer/src/config/SettingsTab.tsx` 的 `filteredEntries` 兜底）。
- 只有「高频 + 易误解 + 会因布尔/错误输入丢数据」的设置才加常驻控件；三态设置（`true | "header" | false` 这类）**永远不能**用布尔开关，参考 `tests/settingsQuietStartup.test.mjs`。
- 加控件时同步四组 i18n 词条并走 `pideck-ui-feature`；`src/main/config/piSettingsDefaults.ts`（由 `src/main/index.ts` 导入装配）的 `ensurePiSettingsDefaults` 只补推荐默认，不接管新设置。

## 4. 会话文件格式（session-manager.js 变化时）

- PiDeck 侧实现：`src/main/pi/sessionContextProjection.ts`、`src/main/pi/SessionHistoryReader.ts`、`src/main/pi/SessionFileEditor.ts`、`src/main/pi/sessionEntryIds.ts`、`src/main/pi/historyMessages.ts`。
- 对拍参考 `pideck-upstream-parity-review`；测试：`tests/sessionContextProjection.test.mjs`（若缺本机 pi 包会静默跳过，严禁提交本机绝对路径）、`tests/sessionFileEditor*.test.mjs`、`tests/sessionHistory*.test.mjs`、`tests/sessionCatalog*.test.mjs`。
- 写盘三道闸不许放宽：pi 已停止、同模块文件锁、写前内容一致性校验；追加条目 `parentId` 必须取当前 leaf。
- `CURRENT_SESSION_VERSION` 变化 → 独立迁移任务，先向用户确认并走 `pideck-feature-spec`，参考 `docs/archive/plans/pi-1.0.4-adaptation-plan.md`。

## 5. RPC 面（rpc-types.js / rpc-mode.js 变化时）

- 消费点：`src/main/pi/AgentManager.ts`（命令与事件）、`src/main/pi/PiProcess.ts`、`src/shared/types/agent.ts`。
- 契约测试：`tests/agentSettledContract.test.mjs`、`tests/agentSettledAbortLifecycle.test.mjs`、`tests/compactRpc.test.mjs`、`tests/draftResourceCommands.test.mjs`、`tests/agentManagerMcpThirdPartyNotice.test.mjs`。
- 事件形状变化时同步 `docs/pi-compatibility.md` 的对应行，并在 `AgentManager` 里保留旧版/迟到事件兜底。

## 6. 扩展 API（types.d.ts 变化时）

- `resources/extensions/*.ts`（含共享模块 `pi-deck-todo-state.ts`；入口见 `extensions-manifest.json`）逐个核对用法。
- 先搜真实消费面再按命中改 `resources/extensions/*.ts` 与对应测试（`tests/builtInExtensions*.test.mjs`、`tests/extensionEntry*.test.mjs`、`tests/extensionManager.test.mjs`）。
- 改了扩展内容：`npm run generate:extensions-manifest` 与 `npm run check:extensions-manifest`。

## 7. 资源过滤 / 技能 / 提示词

- 资源投影：`src/main/config/piResourceRules.ts`、`src/main/config/PiResourceConfigService.ts`；测试 `tests/piResourceRules.test.mjs`、`tests/piResourceConfigService.test.mjs`、`tests/piBuiltinExtensionsPanel.test.mjs`。
- 技能 frontmatter：`src/main/skills/SkillManager.ts`（`parseFrontmatter`）；测试 `tests/skillManager.test.mjs`、`tests/readSkillContent.test.mjs`、`tests/skillHubInstallCommand.test.mjs`、`tests/skillsRenameIpc.test.mjs`。
- 提示词：`src/main/prompts/*`；改动 `resources/prompts` / `resources/skills` 内容时跑 `npm run generate:prompts-manifest` / `generate:skills-manifest`（或对应 `--check`）。

## 8. MCP CLI（cli.js 输出形状变化时）

- `src/main/pi/piMcpCli.ts` 解析 `pi mcp list --json`；exit 0/1 都是合法报告，形状不完整才转失败。
- 测试 `tests/piMcpCli.test.mjs`；MCP 配置相关看 `tests/mcpConfig.test.mjs`。

## 9. 模型列表与探测（`--list-models` 参数或输出变化时）

- `src/main/pi/modelListCache.ts`、`src/main/pi/PiModelProber.ts`（始终成对 `--provider --model`）、RPC `get_available_models` / `get_available_thinking_levels`。
- 测试 `tests/modelList*.test.mjs`、`tests/modelCapabilityResolver.test.mjs`、`tests/modelSpecAutoFill.test.mjs`。

## 10. 版本门槛（提升最低支持版本时）

- `src/main/extensions/extensionVersionGate.ts`：`MIN_PI_VERSION_FOR_EXTENSION_WHITELIST`（`0.60.0`）、`MIN_PI_VERSION_FOR_BUILTIN_EXTENSION_SPECIFIER`（`0.99.0`）；注：`MIN_PI_VERSION_FOR_SKILL_WHITELIST` / `PROMPT_WHITELIST` 在 argv 白名单机制移除后已无生产调用点。
- 内联与专属门槛：`src/main/pi/piSelfUpdateRunner.ts`（`MIN_PI_VERSION_FOR_SELF_UPDATE = "0.70.3"`）、`piVersionAtLeast(version, "0.79.0")`（`--no-approve`，在 `src/main/pi/piRpcArgs.ts`、`src/main/pi/remoteRuntimePort.ts`、`src/main/extensions/ExtensionManager.ts`）、`"0.99.0"`（MCP 第三方接管提醒，`src/main/pi/AgentManager.ts`）。
- 提升最低版本前对照账本「兼容代码移除规则」5 条件。

## 11. i18n（任何用户可见文案改动时）

改任何 `zh-CN` 词典（`rendererCopy` / `mainProcessCopy` / `WebI18n` / `FeishuI18n`）后：

```bash
node scripts/genZhTwCopy.mjs
node --test tests/zhTwCopy.test.mjs tests/rendererProductCopyI18n.test.mjs
```

四份 `*.zh-TW.ts` 是生成物，禁止手改；词典只允许 Tab 缩进纯字符串字面量。
