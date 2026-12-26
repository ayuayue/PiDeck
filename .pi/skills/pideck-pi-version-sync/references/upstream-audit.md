# 上游取证与契约面（PiDeck ↔ pi）

## 1. 唯一取证命令（全程只读，跨平台，产物放系统临时目录）

先在系统临时目录用 `npm pack @earendil-works/pi-coding-agent@<基线>` 与 `@<目标>` 下载并解包到 `v_old/`、`v_new/`（查版本：`npm view @earendil-works/pi-coding-agent versions --json`），然后用以下零管道 Node 脚本做契约面逐文件对拍与非 chunk 差异汇总：

```bash
node -e "
const fs=require('fs'),path=require('path'),os=require('os');
const root=path.join(os.tmpdir(),'pi-audit');
const files=[
  'modes/rpc/rpc-types.js','modes/rpc/rpc-types.d.ts','modes/rpc/rpc-mode.js','modes/rpc/rpc-mode.d.ts',
  'core/extensions/types.d.ts','index.js','index.d.ts','core/package-manager.js',
  'core/settings-manager.js','core/settings-defaults.js','core/settings-schema.js',
  'core/session-manager.js','core/mcp-servers.js','extensions/mcp/cli.js','extensions/mcp/config.js',
  'core/model-config.js','core/provider-composer.js','core/skills.js','core/prompt-templates.js','core/resource-loader.js'
];
for(const f of files){
  const a=path.join(root,'v_old/dist',f),b=path.join(root,'v_new/dist',f);
  if(!fs.existsSync(a)||!fs.existsSync(b)) console.log('MISS ',f);
  else console.log((fs.readFileSync(a).equals(fs.readFileSync(b))?'SAME ':'DIFF ')+f);
}
function walk(d,b='',m=new Map()){if(!fs.existsSync(d))return m;for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name),r=b?b+'/'+e.name:e.name;if(e.isDirectory())walk(p,r,m);else if(!r.endsWith('.map')&&!r.includes('bundle/chunks/chunk-'))m.set(r,fs.readFileSync(p));}return m;}
const A=walk(path.join(root,'v_old/dist')),B=walk(path.join(root,'v_new/dist'));
console.log('--- NON-CHUNK DIST DIFF ---');
for(const [k,v] of B){if(!A.has(k))console.log('ADD ',k);else if(!A.get(k).equals(v))console.log('MOD ',k);}
for(const k of A.keys())if(!B.has(k))console.log('DEL ',k);
"
```

同时比对 `v_old/package.json` vs `v_new/package.json`（确认 `@earendil-works/pi-ai`、`@earendil-works/pi-schema`、`@earendil-works/pi-telemetry` 版本）与 `v_new/CHANGELOG.md`。

模型数据与 `AuthEvent`（当 `pi-ai` 版本变化时）：
- 解包 `@earendil-works/pi-ai@<旧>` / `@<新>` 到 `ai_old/`、`ai_new/`；
- 用同款 Node 递归比对 `dist/providers/data/*.json`（跳过 `.manifest.json`）；
- **单独比对 `dist/auth/types.d.ts`**（检查 `AuthEvent` 是否新增字段，如 1.12.0 的 `verificationUriComplete`）。

## 2. 契约面全表（A 档判定依据）

| 上游文件 | 语义 | 变了要动哪里 |
|---|---|---|
| `dist/modes/rpc/rpc-types.js`、`rpc-mode.js` | RPC 命令/事件面 | `src/main/pi/AgentManager.ts`、`src/main/pi/PiProcess.ts`、`src/shared/types/agent.ts` |
| `dist/core/extensions/types.d.ts` | 扩展 API | `resources/extensions/*.ts`；按真实消费面核对后再重新生成 extensions manifest |
| `dist/index.js`、`index.d.ts` | ModelRuntime SDK 入口（auth / enhance sidecar） | `resources/pi-auth-host.mjs`、`resources/pi-enhance-host.mjs`、`tests/piAuthHost*.test.mjs`、`tests/piEnhanceHost.test.mjs` |
| `pi-ai/dist/auth/types.d.ts` | OAuth / 设备码 `AuthEvent` 字段 | `src/shared/types/piAuth.ts`、`src/main/pi/auth/`、`src/renderer/src/utils/providerLoginFlow.ts` |
| `dist/core/session-manager.js`（`CURRENT_SESSION_VERSION`、`parseSessionEntries`、`buildContextEntries`、`buildSessionProjection`、`appendContextEdit`） | 会话 JSONL 格式与上下文投影 | `src/main/pi/sessionContextProjection.ts`、`src/main/pi/SessionHistoryReader.ts`、`src/main/pi/SessionFileEditor.ts`、`src/main/pi/sessionEntryIds.ts`；版本号变化走独立迁移任务 |
| `dist/core/model-config.js`、`provider-composer.js` | `models.json` schema（含非聊天模型 `image`/`classifier`、headers、api 协议） | `src/main/config/ConfigManager.ts`、`src/shared/modelType.ts`、`src/main/config/providerModelPagination.ts`、`src/renderer/src/config/providerHeaders.ts` |
| `dist/core/package-manager.js`、`settings-manager.js`、`settings-defaults.js`、`settings-schema.js` | 资源过滤规则与 `settings.json` 语义 | `src/main/config/piResourceRules.ts`、`src/main/config/PiResourceConfigService.ts`、`src/main/config/piSettingsDefaults.ts`（`ensurePiSettingsDefaults`） |
| `dist/core/skills.js`、`resource-loader.js` | 技能 frontmatter / 发现规则 | `src/main/skills/SkillManager.ts`（`parseFrontmatter`）、资源投影 |
| `dist/core/prompt-templates.js` | 提示词模板参数/位置参数语义 | `src/main/prompts/*`、`resources/prompts/` |
| `dist/extensions/mcp/cli.js`（`pi mcp list --json` 等） | MCP CLI 输出形状 | `src/main/pi/piMcpCli.ts` + `tests/piMcpCli.test.mjs` |
| `v_new/package.json` 的 `@earendil-works/pi-ai` | 静态模型目录来源（且 DSH dedupe 共用） | 见 `pideck-touchpoints.md` §1 |
| `dist/bundle/rpc-entry.js` | `pi --mode rpc` 实际执行体 | 不单独改；确认没有新增入口文件即可 |

## 3. PiDeck 实际消费面清单（上游改动后照此核对）

**RPC 命令**（`src/main/pi/AgentManager.ts` 发出）：`prompt`、`abort`、`clear_queue`、`get_state`、`get_messages`、`get_entries`、`get_session_stats`、`get_commands`、`get_available_models`、`get_available_thinking_levels`、`get_fork_messages`、`set_model`、`set_thinking_level`、`cycle_model`、`cycle_thinking_level`、`set_session_name`、`switch_session`、`fork`、`clone`、`export_html`。

**RPC 事件**（`src/main/pi/AgentManager.ts` 消费）：`agent_start`、`agent_end`、`agent_settled`、`turn_start`、`message_start`、`message_update`（含 `text_*`/`thinking_*` 细分）、`message_end`、`tool_execution_start`、`tool_execution_update`、`tool_execution_end`、`compaction_start`、`compaction_end`、`auto_retry_start`、`auto_retry_end`、`session_info_changed`、`extension_ui_request`、`extension_error`、`ask_question`。

**CLI**：
- `pi --version`（版本探测）
- `pi --mode rpc`（主通道）
- `pi --list-models`（`src/main/pi/modelListCache.ts`，带 `--offline/--no-skills/--no-themes` 分档）
- `pi mcp list/login/logout`（`src/main/pi/piMcpCli.ts`，`--json` 报告 + exit 0/1 双形态）
- `pi -e <扩展路径>`（内置扩展注入）；`--no-approve` 依赖 ≥0.79.0
- 探针类只用 `--provider --model`、`--no-tools/--no-skills/...`（`src/main/pi/PiModelProber.ts`）

**SDK**：`dist/index.js` 的 `ModelRuntime` → `resources/pi-auth-host.mjs`（列供应商/登录/登出）、`resources/pi-enhance-host.mjs`（一次性补全）。

**文件格式**：会话 JSONL（版本号 + `context_edit` + compaction）、`settings.json`、`models.json`、`mcp.json`、`trust.json`、技能/提示词 frontmatter。

## 4. 不需要关注（记 B 档，别开工作面）

`dist/modes/interactive/*`、`dist/main.js`、主题 / keybindings、HTML 导出模板（`core/export-html/*`）、`dist/cli/credential-print.js`（PiDeck 不走）、Nix flake、pi 自带 npm 安装/自更新行为（PiDeck 自更新走 npm/bun，不依赖 pi 的更新器实现）、`schemas/*.schema.json`（仅编辑器用，运行时无 import）、pi 内部 provider 请求构造/重试/流式顺序（除非改变 RPC 事件形状或模型列表输出）。

## 5. pi-ai 数据差异判定

- 对比 `dist/providers/data/*.json`（跳过 `.manifest.json`）。
- 条目身份固定 `provider::id::type`；按字段统计重点看 `baseUrl`、`api`、`contextWindow`、`maxTokens`、`thinkingLevelMap`、`reasoning`、`input`。
- 新增/移除/字段变更数字写进账本；能力修复按需在 `tests/piAiBuiltinCatalog.test.mjs` 加回归断言。
