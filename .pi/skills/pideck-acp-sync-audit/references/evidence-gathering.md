# ACP 审计取证命令（跨平台安全版）

> 只读、优先零模型调用。所有临时产物放系统临时目录（`os.tmpdir()`），不落仓库。
> **Windows PowerShell 5.1 警告**：严禁用 `>` 重定向保存探针 JSON（默认输出 UTF-16LE BOM，会导致 `node`/`JSON.parse` 直接报错）；一律让 Node 用 `fs.writeFileSync(..., "utf8")` 写文件。同时遵循 `AGENTS.md`：禁 `| tail` / `| grep` / `| head` 管道吞退出码或挂死。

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

## 2. 只读握手探针（首选，跨平台 UTF-8 落盘）

```bash
# 用 Node 直接捕获 stdout 并以 UTF-8 写入系统临时目录（macOS/Linux/PowerShell 5.1 通用）
node -e "const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');const out=path.join(os.tmpdir(),'probe-agy.json');const r=cp.spawnSync(process.execPath,['scripts/acpHandshakeProbe.mjs','agy','acp'],{encoding:'utf8'});fs.writeFileSync(out,r.stdout,'utf8');console.log(out,'rc='+r.status);"
```

（其余工具将 `['agy','acp']` 替换为 `['npx','-y','@agentclientprotocol/codex-acp']` 或 `['opencode','acp']`，并换文件名。）

读输出的重点：

- `initialize.protocolVersion` 是否仍为 `1`；
- `initialize.agentCapabilities`：`loadSession`、`sessionCapabilities.list`、`promptCapabilities.image/agentThought`、`sessionCapabilities.additionalDirectories`；
- `sessionNew.modes`：`availableModes[].id` 与 `currentModeId`（权限声明表的来源）；
- `sessionNew.configOptions[]`：`id`、`category`、`type`、`currentValue`、`options` 取值（注意 `mode` 是否仍是权限档，boolean 项是否声明 `type`）；
- `updates.kinds`、`updates.availableCommands[].key` 与 `updates.configOptionUpdates`：握手期实际推的 `session/update` 种类、命令数组键名（规范 `availableCommands` 优先，双键共存标 `availableCommands+commands`）及顶层 `config_option_update` 通知；
- `stderrTail`：登录/安装类失败线索。

跨版本对比 `sessionNew`（零 bash 依赖，直接用 Node 输出差异）：

```bash
node -e "const fs=require('fs'),os=require('os'),path=require('path');const a=JSON.parse(fs.readFileSync(path.join(os.tmpdir(),'probe-old.json'),'utf8')).sessionNew;const b=JSON.parse(fs.readFileSync(path.join(os.tmpdir(),'probe-new.json'),'utf8')).sessionNew;console.log(JSON.stringify(a)===JSON.stringify(b)?'SAME':'DIFF');if(JSON.stringify(a)!==JSON.stringify(b)){console.log('OLD:',JSON.stringify(a,null,2));console.log('NEW:',JSON.stringify(b,null,2));}"
```

> 探针只做 `initialize` → `session/new`，随后退出；**不发 `session/prompt`**，不产生模型调用。需要登录才能 `session/new` 的工具（Cline / MiniMax / Copilot 等）会在 `ok:false` 里给出 `stderrTail`，此时只能记「待实测」。

## 3. 上游源码 / 类型对比

### npm 包（CLI / adapter）

在系统临时目录用 `npm pack <package>@<old>` 与 `npm pack <package>@<new>` 下载后解包到 `old/`、`new/`（跨平台可用 `tar -xzf <tgz> -C old --strip-components=1`），再用 Node 递归比对非 `.map` 文件差异（避免 `| grep | head` 管道挂死）：

```bash
node -e "const fs=require('fs'),path=require('path'),os=require('os');const root=path.join(os.tmpdir(),'acp-audit');function walk(d,b='',m=new Map()){if(!fs.existsSync(d))return m;for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name),r=b?b+'/'+e.name:e.name;if(e.isDirectory())walk(p,r,m);else if(!r.endsWith('.map'))m.set(r,fs.readFileSync(p));}return m;}const a=walk(path.join(root,'old')),b=walk(path.join(root,'new'));for(const [k,v] of b){if(!a.has(k))console.log('ADD ',k);else if(!a.get(k).equals(v))console.log('MOD ',k);}for(const k of a.keys())if(!b.has(k))console.log('DEL ',k);"
```

重点搜：`session/new`、`session/update`、`available_commands_update`、`usage_update`、`session/list`、`modes`、`configOptions`、`request_permission`、`model_calls`。

### Codex App Server 原生协议

```bash
# 生成到系统临时目录
node -e "const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');const out=fs.mkdtempSync(path.join(os.tmpdir(),'codex-ts-'));const r=cp.spawnSync('codex',['app-server','generate-ts','--out',out],{stdio:'inherit',shell:process.platform==='win32'});console.log('OUT=',out,'rc='+r.status);"
```

在生成目录中核对方法与字段（对照 `src/main/codex/CodexAppServerConnection.ts`、`src/main/codex/CodexServerRequests.ts`、`src/main/codex/CodexEventProjection.ts`、`src/main/codex/codexAppServerConfig.ts`）：
- `ClientRequest.ts`：`initialize`、`model/list`、`thread/*`、`turn/*`
- `ServerRequest.ts`：审批请求列表
- `ServerNotification.ts`：`item/*`、`turn/*`、`thread/*`、`error`、`serverRequest`、`hook/*`
- 关键参数/响应字段：`ThreadListParams`、`ThreadItemsListParams`、`TurnStartParams`、`ThreadStartParams`/`ThreadResumeParams`、`ThreadListResponse`/`ThreadItemsListResponse`/`ModelListResponse`、`ThreadResumeResponse`

把结论写进账本 §2.7 与 §6。

## 4. fake CLI 回归夹具

`tests/helpers/acpAgentHarness.mjs` 是内存 fake CLI（PassThrough 子进程 + 帧 handler，handler 返回 `undefined` 即不自动回包，可模拟乱序/延迟响应）。把探针观察到的新帧形状固化成用例，优先放：

- `tests/acpCompatibility.test.mjs`（握手 / 能力 / 出站契约）
- `tests/acpEventProjector.test.mjs`（入站 `session/update` 投影与宽容）
- `tests/acpPermissionLevels.test.mjs`（权限声明表 / 语义识别）
- `tests/acpAgentManager.test.mjs`（配置下发 / 审批 / 会话生命周期）
- `tests/acpRuntimeLifecycle.test.mjs`（早到通知缓冲 / 运行时生命周期）
- `tests/acpSessionDiscovery.test.mjs`（发现与分页）
- `tests/toolActivityDerivation.test.mjs`（工具名 + 参数形状推导）

## 5. 回归集与门禁

```bash
# 常用 ACP 面
node --test tests/acpCompatibility.test.mjs tests/acpPermissionLevels.test.mjs tests/acpToolConfig.test.mjs tests/acpEventProjector.test.mjs tests/acpAgentManager.test.mjs tests/acpRuntimeLifecycle.test.mjs tests/acpSessionDiscovery.test.mjs tests/acpToolPresets.test.mjs tests/toolActivityDerivation.test.mjs

# 涉及 Web 端 ACP 投影差分流时
node --test tests/webAcp*.test.mjs

# 全 ACP 家族（跨面改动时）
node --test tests/acp*.test.mjs

# Codex 原生链路
node --test tests/codex*.test.mjs

# 门禁
npm run typecheck
npm run check:file-size
npm run check:test-shape
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

> 禁止用管道吞退出码（`npm run typecheck | tail` 返回的是 tail 的 0）。

## 6. 真实 CLI smoke（手动，不进 CI）

```bash
node scripts/acpLiveSmoke.mjs agy acp
node scripts/acpLiveSmoke.mjs opencode acp
# 只跑文本（不测图片）：
# Bash:
ACP_SMOKE_IMAGE=0 node scripts/acpLiveSmoke.mjs opencode acp
# PowerShell 5.1:
$env:ACP_SMOKE_IMAGE="0"; node scripts/acpLiveSmoke.mjs opencode acp
```

需要本机已登录的目标 CLI + 模型调用；改动涉及投影 / wire 宽容 / 图片门控时，对受影响工具至少跑一次，并把结果记进账本 §6 或 §4。
