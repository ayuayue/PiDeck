# ACP 审计取证命令

> 只读、优先零模型调用。所有临时产物放系统临时目录，不落仓库。

## 1. 版本确认

```bash
npm view @agentclientprotocol/codex-acp version
npm view @tencent-ai/codebuddy-code version
npm view @google/gemini-cli version
npm view @moonshot-ai/kimi-code version   # 包名以 src/shared/acpToolPresets.ts 为准
agy --version
codex --version
```

以 `src/shared/acpToolPresets.ts` 的 `install.package` / `command` 为唯一预设来源。

## 2. 只读握手探针（首选）

```bash
node scripts/acpHandshakeProbe.mjs agy acp > /tmp/probe-agy.json
node scripts/acpHandshakeProbe.mjs npx -y @agentclientprotocol/codex-acp > /tmp/probe-codex-acp.json
node scripts/acpHandshakeProbe.mjs opencode acp > /tmp/probe-opencode.json
```

读输出的重点：

- `initialize.protocolVersion` 是否仍为 `1`；
- `initialize.agentCapabilities`：`loadSession`、`sessionCapabilities.list`、`promptCapabilities.image/agentThought`、`sessionCapabilities.additionalDirectories`；
- `sessionNew.modes`：`availableModes[].id` 与 `currentModeId`（权限声明表的来源）；
- `sessionNew.configOptions[]`：`id`、`category`、`type`、`currentValue`、`options` 取值（注意 `mode` 是否仍是权限档，boolean 项是否声明 `type`）；
- `updates.kinds` 与 `updates.availableCommands[].key`：握手期实际推的 `session/update` 种类和命令数组键名（`commands` / `availableCommands`）；
- `stderrTail`：登录/安装类失败线索。

跨版本 diff（`sessionId` 已归一）：

```bash
# 把两次输出存成不同文件后
diff <(node -e 'console.log(JSON.stringify(require(process.argv[1]).sessionNew,null,1))' /tmp/probe-old.json) \
     <(node -e 'console.log(JSON.stringify(require(process.argv[1]).sessionNew,null,1))' /tmp/probe-new.json)
```

> 探针只做 `initialize` → `session/new`，随后退出；**不发 `session/prompt`**，不产生模型调用。需要登录才能 `session/new` 的工具（Cline / MiniMax / Copilot 等）会在 `ok:false` 里给出 `stderrTail`，此时只能记「待实测」。

## 3. 上游源码 / 类型对比

### npm 包（CLI / adapter）

```bash
mkdir -p /tmp/acp-audit && cd /tmp/acp-audit
npm pack <package>@<old> && npm pack <package>@<new>
mkdir old new
tar xzf *-<old>.tgz -C old --strip-components=1
tar xzf *-<new>.tgz -C new --strip-components=1
diff -rq old new | grep -v '\.map' | head -80
sed -n '/^## \[<new>\]/,/^## \[/p' new/CHANGELOG.md 2>/dev/null | head -80
```

重点搜：`session/new`、`session/update`、`available_commands_update`、`usage_update`、`session/list`、`modes`、`configOptions`、`request_permission`、`model_calls`。

### Codex App Server 原生协议

```bash
OUT=$(mktemp -d)
codex app-server generate-ts --out "$OUT"
ls "$OUT" | wc -l

# 1) 消费的方法/通知是否还在
grep -o '"[a-zA-Z/]*"' "$OUT/ClientRequest.ts" | sort -u | grep -E '^(initialize|model/list|thread/|turn/)'
grep -o '"[a-zA-Z/]*"' "$OUT/ServerRequest.ts" | sort -u
grep -o '"[a-zA-Z/]*"' "$OUT/ServerNotification.ts" | sort -u | grep -E '^(item/|turn/|thread/|error|serverRequest|hook/)'

# 2) 关键参数/响应字段是否还在（以 src/main/codex/ 实际读取为准）
#    ThreadListParams: cursor limit sortKey archived modelProviders sourceKinds
#    ThreadItemsListParams: threadId cursor limit sortDirection
#    TurnStartParams: threadId input model effort approvalPolicy sandboxPolicy
#    ThreadStart/ResumeParams: cwd threadId
#    ThreadListResponse / ThreadItemsListResponse / ModelListResponse: data nextCursor
#    ThreadResumeResponse: thread turnsBackwardsCursor itemsBackwardsCursor
```

对照 `src/main/codex/CodexAppServerConnection.ts`、`CodexServerRequests.ts`、`CodexEventProjection.ts`、`codexAppServerConfig.ts` 实际消费的方法与字段；把结论写进账本 §2.7 与 §6。

## 4. fake CLI 回归夹具

`tests/helpers/acpAgentHarness.mjs` 是内存 fake CLI（PassThrough 子进程 + 帧 handler，handler 返回 `undefined` 即不自动回包，可模拟乱序/延迟响应）。把探针观察到的新帧形状固化成用例，优先放：

- `tests/acpCompatibility.test.mjs`（握手 / 能力 / 出站契约）
- `tests/acpEventProjector.test.mjs`（入站 `session/update` 投影与宽容）
- `tests/acpPermissionLevels.test.mjs`（权限声明表 / 语义识别）
- `tests/acpAgentManager.test.mjs`（配置下发 / 审批 / 会话生命周期）
- `tests/acpSessionDiscovery.test.mjs`（发现与分页）
- `tests/toolActivityDerivation.test.mjs`（工具名 + 参数形状推导）

## 5. 回归集

```bash
# 常用 ACP 面
node --test tests/acpCompatibility.test.mjs tests/acpPermissionLevels.test.mjs tests/acpToolConfig.test.mjs \
  tests/acpEventProjector.test.mjs tests/acpAgentManager.test.mjs tests/acpSessionDiscovery.test.mjs \
  tests/acpToolPresets.test.mjs tests/toolActivityDerivation.test.mjs

# 全 ACP 家族（跨面改动时）
node --test tests/acp*.test.mjs

# Codex 原生链路
node --test tests/codex*.test.mjs

# 门禁
npm run typecheck
npm run check:format
```

> 禁止用管道吞退出码（`npm run typecheck | tail` 返回的是 tail 的 0）。需要截取就用 `grep -c` / `tail -n 20 <file>` 或先重定向再查 `$?`。

## 6. 真实 CLI smoke（手动，不进 CI）

```bash
node scripts/acpLiveSmoke.mjs agy acp
node scripts/acpLiveSmoke.mjs opencode acp
# 只跑文本（不测图片）：ACP_SMOKE_IMAGE=0 node scripts/acpLiveSmoke.mjs opencode acp
```

需要本机已登录的目标 CLI + 模型调用；改动涉及投影 / wire 宽容 / 图片门控时，对受影响工具至少跑一次，并把结果记进账本 §6 或 §4。
