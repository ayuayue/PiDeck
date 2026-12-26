---
name: pideck-upstream-parity-review
description: "PiDeck 本地复刻 pi / DSH 上游语义（模板展开、frontmatter、命令保留集、会话投影、资源过滤规则等）时的上游源码对拍与行为一致性审计流程。纯发版跟进改用 pideck-pi-version-sync 或 pideck-acp-sync-audit；普通社区 PR 审查改用 docs/pr-merge-gate.md（scripts/prGate.mjs）。Use when comparing PiDeck's reimplemented pi/DSH semantics against upstream source packages with real oracle tests."
---

# PiDeck：上游语义对拍与一致性审计

> 路径一律相对 **PiDeck 仓库根**。只用于**「PiDeck 自己复刻了一遍 pi / DSH 上游规则」**的对拍审计。
> 路由边界：纯版本跟进 → `pideck-pi-version-sync` / `pideck-acp-sync-audit`；普通社区 PR 审查 → `docs/pr-merge-gate.md`（`node scripts/prGate.mjs --pr <n>`）；新功能设计 → `pideck-feature-spec`。

**前提认知**：PiDeck 运行五类后端（`pi` / `dsh` / `acp` / `imagegen` / `videogen`），与宿主仅通过 `docs/host-boundaries.md` 列出的受限通道通信。凡是「PiDeck 自己实现一遍上游规则」的地方，都有静默走偏的风险——永远优先从**上游真实源码/包**取证，而不是从我们的实现反推。

## 六步法

### 1) 先钉判据，再谈实现

一句话写清「什么算对」。例：
- chip 能否还原 → **只看落盘文本里有没有自带名字的块或原始 token**，不看「谁展开」。
- 模板展开是否等价 → 同一条 `/模板 参数` 在「PiDeck 展开」与「pi 展开」下产出的消息正文逐字相同。

### 2) 找出「重写上游」的点（而不是上游 API 的消费点）

判据：**这段规则的上游版本在哪？我们有没有第二份实现？**

- 在仓库里查我们的实现（例如用编辑器搜索或 `git grep -n "expandPromptTemplates\|stripFrontmatter\|parseArgumentHint" src/renderer/src`）。
- 动态定位上游包（**禁止写死任何个人本机绝对路径**）：

```bash
node -e "const cp=require('child_process'),path=require('path'),fs=require('fs');const g=cp.execSync('npm root -g',{encoding:'utf8'}).trim();const p=path.join(g,'@earendil-works/pi-coding-agent/dist');console.log(fs.existsSync(p)?p:'NOT_FOUND (use npm pack into os.tmpdir())');"
```

走 RPC 的（compact / fork / clone）天然对齐；**自己拼字符串、自己解析文本**的才需要审计。

### 3) 以上游为期望值，跑一次真实对拍

不要读代码猜行为——**用 `pathToFileURL` 动态加载上游实现做 oracle 对拍**（仅在临时脚本或以 `existsSync` 优雅降级时使用）：

```bash
node -e "const cp=require('child_process'),path=require('path'),{pathToFileURL}=require('url');(async()=>{const g=cp.execSync('npm root -g',{encoding:'utf8'}).trim();const mod=await import(pathToFileURL(path.join(g,'@earendil-works/pi-coding-agent/dist/utils/frontmatter.js')).href);console.log(mod.stripFrontmatter('\uFEFF---\r\nname: x\r\n---\r\nhello'));})();"
```

> **红线**：**严禁把任何个人本机绝对路径（`file:///`、盘符、个人家目录）提交进 `tests/*.test.mjs`**，否则跨机/CI 必炸或静默跳过。

对拍矩阵至少覆盖该类规则的**边界**：BOM、裸 `\r`、尾空格、空输入、缺字段、引号、越界索引。

### 4) 回归测试用真实产物，不用编的样本

- 模板类：拿真实模板文件（如 pi-subagents 的 `parallel-review`，结尾是 `$@`）。
- 会话类：拿真实会话 JSONL（脱敏后）。
- 渲染类：走真实管线（`parse → toHast`），不要只喂 mdast。

### 5) 三角度自查（同日一轮，各自独立取证）

| 角度 | 只问一件事 |
|---|---|
| 正确性与回归 | 改动是否满足需求、是否破坏既有行为、边界是否处理、有没有隐藏的运行时失败 |
| 测试与验证 | 断言是否落在**用户可见的层**（落盘/RPC 报文/几何），验证命令是否够用 |
| 简洁与类型 | 是否有多余抽象、是否有 `as` 绕过、命名是否误导、注释是否解释「为什么」 |

发现问题先分级：**P1 修完再交付**，P2 只记账；**基线红名单**用 `git worktree add` 在改动前的 commit 复跑同一测试文件，基线也红的不算自己的回归。

### 6) 修完复验 + 记账

```bash
npm run typecheck
npm run check:file-size
npm run check:test-shape
npm run check:hooks
node --test tests/<相关>.test.mjs
# 涉及真实渲染/IPC 的 E2E 前，必须先跑 npm run build:fast
npm run build:fast
npx playwright test e2e/<相关>.spec.ts
node node_modules/@biomejs/biome/bin/biome format --write --no-errors-on-unmatched <本任务改动文件>
```

记账落点（遵守 `docs/README.md` 治理规则）：
- 长期硬约束 → `docs/maintenance-domains.md`。
- 兼容矩阵与事实账本 → `docs/pi-compatibility.md` 或 `docs/acp-compatibility.md`。
- 阶段性实施计划完成后标 `Historical` 并移入 `docs/archive/plans/`（现状只写进 Current 文档）。

## 本次实证（可直接当范例读）

| 走偏点 | 现象 | 判据 | 修法 |
|---|---|---|---|
| 模板参数替换 | `$@` / `$1` 原样留给模型，参数被堆在末尾 | 与 pi 展开结果逐字比对 | 移植 `parseCommandArgs` / `substituteArgs` |
| frontmatter 剥离 | BOM / 裸 `\r` / `--- ` 尾空格的文件把 YAML 头漏进消息 | 对 pi dist 跑同一组边界输入 | 照抄 `extractFrontmatter`（**只在有 YAML 头时 trim**） |
| 同名模板优先级 | 全局 + 项目同名时重复出现，靠「数组最后一个胜」巧合选中项目版 | pi 的 `resourcePrecedenceRank` + 先去重先赢 | `assembleTemplates` 显式复刻 |
| DSH 命令表 | 声明了 `getCommands` 能力却没有同名方法 → 白名单恒空 | 网关按能力名调方法 | 加别名（与 ACP 同构） |
| 本地展开抢命令 | `/permission` 被展开成提示词 → host 命令永不执行 | DSH slash 桥只认 `/` 开头 | 保留集让路 |
| 引用正文被改写 | 引用里提到 `/commit` 被替换成整份模板 | 块内是原文，不能二次展开 | 保护区（`protectedText`） |

## 反面清单（别做）

- 别为了「显示好看」去改发给后端的文本语义；显示问题在渲染层解决。
- 别用「按正文反查名字」来还原 chip（模板改一个字就失效）。
- 别把上下文塞进 HTML 属性（streamdown 的 `rehype-sanitize` 会静默剥掉）。
- 别只测自家实现的自洽性——**没有上游对拍的"对齐"结论不算数**。
- 别在并行工作未收尾时 `stash` / `reset` / 强推；只按路径精确暂存自己的文件。

## 复核入口（下一轮直接照这里读）

```text
pi（通过 npm root -g 动态定位，或 npm pack 到系统临时目录查阅 dist/）：
      dist/core/prompt-templates.js   # expandPromptTemplate / _expandSkillCommand / substituteArgs
      dist/core/resource-loader.js    # resourcePrecedenceRank / dedupePrompts
      dist/utils/frontmatter.js       # stripBom / extractFrontmatter / stripFrontmatter
      dist/modes/rpc/rpc-mode.js      # get_commands（只报 extension / prompt / skill）
      dist/core/slash-commands.js     # BUILTIN_SLASH_COMMANDS（RPC 不执行）
DSH（本仓 node_modules 或 npm pack @deepseek-ai/<pkg> 到系统临时目录）：
      src/main/dsh/hostEntry.ts
      src/main/dsh/pideckCommandsBridge.ts
      node_modules/@deepseek-ai/dsh-tool-skill/lib/index.js
      node_modules/@deepseek-ai/dsh-command-goal/lib/index.js
```
