# 上游取证与契约面（PiDeck ↔ pi）

## 1. 取证命令（全程只读，产物放 /tmp）

```bash
mkdir -p /tmp/pi-audit && cd /tmp/pi-audit
npm view @earendil-works/pi-coding-agent versions --json

npm pack @earendil-works/pi-coding-agent@<基线>
npm pack @earendil-works/pi-coding-agent@<目标>
mkdir v_old v_new
tar xzf *-<基线>.tgz -C v_old --strip-components=1
tar xzf *-<目标>.tgz -C v_new --strip-components=1

# 1) 关键边界文件先单独比（比整目录 diff 更快定位）
for f in modes/rpc/rpc-types.js modes/rpc/rpc-mode.js core/extensions/types.d.ts index.js index.d.ts core/package-manager.js core/settings-manager.js core/settings-defaults.js core/session-manager.js; do
  cmp -s "v_old/dist/$f" "v_new/dist/$f" && echo "SAME $f" || echo "DIFF $f"
done

# 2) 全量差异清单
diff -rq v_old/dist v_new/dist | grep -v '\.map'

# 3) 文档与依赖
diff -rq v_old/docs v_new/docs
diff v_old/package.json v_new/package.json
sed -n '/^## \[<目标>\]/,/^## \[/p' v_new/CHANGELOG.md
```

模型数据（当 pi 的 dependencies 里 pi-ai 版本变化时）：

```bash
npm pack @earendil-works/pi-ai@<新>   # 版本取 v_new/package.json 的 @earendil-works/pi-ai
npm pack @earendil-works/pi-ai@<旧>
tar xzf ... -C ai_new / ai_old --strip-components=1
diff -rq ai_old/dist/providers/data ai_new/dist/providers/data
```

## 2. 契约面全表（A 档判定依据）

| 上游文件 | 语义 | 变了要动哪里 |
|---|---|---|
| `dist/modes/rpc/rpc-types.js`、`rpc-mode.js` | RPC 命令/事件面 | `src/main/pi/AgentManager.ts`、`PiProcess.ts`、`src/shared/types/agent.ts` |
| `dist/core/extensions/types.d.ts` | 扩展 API | `resources/extensions/*.ts`；按 `grep -rn "<API 名>" src resources tests` 的真实命中核对（无能力镜像目录），再重新生成 extensions manifest |
| `dist/index.js`、`index.d.ts` | ModelRuntime SDK 入口（auth / enhance sidecar） | `resources/pi-auth-host.mjs`、`resources/pi-enhance-host.mjs`、`tests/piAuthHost*.test.mjs`、`tests/piEnhanceHost.test.mjs` |
| `dist/core/session-manager.js`（`CURRENT_SESSION_VERSION`、`parseSessionEntries`、`buildContextEntries`、`buildSessionProjection`、`appendContextEdit`） | 会话 JSONL 格式与上下文投影 | `src/main/pi/sessionContextProjection.ts`、`SessionHistoryReader.ts`、`SessionFileEditor.ts`、`sessionEntryIds.ts`；版本号变化按独立迁移任务处理 |
| `dist/core/model-config.js`、`provider-composer.js` | models.json schema（兼容字段、headers 合并、api 协议） | `src/main/config/ConfigManager.ts`（`normalizeModelsForPi`）、`AuthTab`/`AddProviderDialog`、`providerHeaders.ts` |
| `dist/core/package-manager.js`、`settings-manager.js`、`settings-defaults.js`、`settings-schema.js` | 资源过滤规则与 settings.json 语义 | `src/main/config/piResourceRules.ts`、`PiResourceConfigService.ts`、`SettingsTab.tsx`、`src/main/index.ts`（`ensurePiSettingsDefaults`） |
| `dist/core/skills.js`、`resource-loader.js` | 技能 frontmatter / 发现规则 | `src/main/skills/SkillManager.ts`（`parseFrontmatter`）、资源投影 |
| `dist/core/prompt-templates.js` | 提示词模板参数/位置参数语义 | `src/main/prompts/*`、`resources/prompts/` |
| `dist/extensions/mcp/cli.js`（`pi mcp list --json` 等） | MCP CLI 输出形状 | `src/main/pi/piMcpCli.ts` + `tests/piMcpCli.test.mjs` |
| `v_new/package.json` 的 `@earendil-works/pi-ai` | 静态模型目录来源 | 见 `pideck-touchpoints.md` §1 |
| `dist/bundle/rpc-entry.js` | `pi --mode rpc` 实际执行体 | 不单独改；确认没有新增入口文件即可 |

## 3. PiDeck 实际消费面清单（上游改动后照此核对）

**RPC 命令**（`AgentManager.ts` 发出）：`prompt`、`abort`、`clear_queue`、`get_state`、`get_messages`、`get_entries`、`get_session_stats`、`get_commands`、`get_available_models`、`get_available_thinking_levels`、`get_fork_messages`、`set_model`、`set_thinking_level`、`cycle_model`、`cycle_thinking_level`、`set_session_name`、`switch_session`、`fork`、`clone`、`export_html`。

**RPC 事件**（`AgentManager.ts` 消费）：`agent_start`、`agent_end`、`agent_settled`、`turn_start`、`message_start`、`message_update`（含 `text_*`/`thinking_*` 细分）、`message_end`、`tool_execution_start`、`tool_execution_update`、`tool_execution_end`、`compaction_start`、`compaction_end`、`auto_retry_start`、`auto_retry_end`、`session_info_changed`、`extension_ui_request`、`extension_error`、`ask_question`。

**CLI**：
- `pi --version`（版本探测）
- `pi --mode rpc`（主通道）
- `pi --list-models`（`src/main/pi/modelListCache.ts`，带 `--offline/--no-skills/--no-themes` 分档）
- `pi mcp list/login/logout`（`piMcpCli.ts`，`--json` 报告 + exit 0/1 双形态）
- `pi -e <扩展路径>`（内置扩展注入）；`--no-approve` 依赖 ≥0.79.0
- 探针类只用 `--provider --model`、`--no-tools/--no-skills/...`（`PiModelProber.ts`）

**SDK**：`dist/index.js` 的 `ModelRuntime` → `pi-auth-host.mjs`（列供应商/登录/登出）、`pi-enhance-host.mjs`（一次性补全）。

**文件格式**：会话 JSONL（版本号 + `context_edit` + compaction）、`settings.json`、`models.json`、`mcp.json`、`trust.json`、技能/提示词 frontmatter。

## 4. 不需要关注（记 B 档，别开工作面）

`dist/modes/interactive/*`、`dist/main.js`、主题 / keybindings、HTML 导出模板（`core/export-html/*`）、`dist/cli/credential-print.js`（PiDeck 不走）、Nix flake、pi 自带 npm 安装/自更新行为（PiDeck 自更新走 npm/bun，不依赖 pi 的更新器实现）、`schemas/*.schema.json`（仅编辑器用，运行时无 import）、pi 内部 provider 请求构造/重试/流式顺序（除非改变 RPC 事件形状或模型列表输出）。

## 5. pi-ai 数据差异判定

- 对比 `dist/providers/data/*.json`（跳过 `.manifest.json`）。
- 条目身份固定 `provider::id::type`；按字段统计重点看 `baseUrl`、`api`、`contextWindow`、`maxTokens`、`thinkingLevelMap`、`reasoning`、`input`。
- 新增/移除/字段变更数字写进账本；能力修复（如某模型档位收敛、上下文窗口修正）按需在 `tests/piAiBuiltinCatalog.test.mjs` 加回归断言。
