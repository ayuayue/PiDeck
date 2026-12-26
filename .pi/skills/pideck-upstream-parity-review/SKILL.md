---
name: pideck-upstream-parity-review
description: PiDeck 里「上游语义对齐 + 代码自查」的固定套路——凡是 PiDeck 自己重写了 pi / DSH 的规则（模板展开、命令分发、frontmatter、消息投影、压缩/分支等），用它做对照审计、分级、修复、复盘与记账。当任务涉及「审核代码 / 自查这次改动 / 为什么和 pi 行为不一样 / 对齐上游 / 迁移 pi 的某个规则 / chip 与命令语义 / 上游发版后核对 / 把研究方法记下来」时加载。
---

# PiDeck：上游语义对齐与自查

## 什么时候用

- 用户说「审核下代码」「自查」「有没有类似的小毛病」。
- 发现 PiDeck 的输出与 pi / DSH 本机行为不一致（同一条输入，两边落盘不同）。
- 要把 pi 的某套规则搬到 PiDeck（模板优先级、参数、frontmatter…）。
- 复盘一轮改动，需要把结论留给下一个人（记账）。

**前提认知**：PiDeck 与具体后端之间只有两条通道（stdio RPC / 宿主桥），凡是「PiDeck 自己实现一遍上游规则」的地方，都有静默走偏的风险。这类点永远优先从**上游源码**取证，而不是从我们的实现反推。

## 六步法

### 1) 先钉判据，再谈实现

一句话写清「什么算对」。例：
- chip 能否还原 → **只看落盘文本里有没有自带名字的块或原始 token**，不看「谁展开」。
- 模板展开是否等价 → 同一条 `/模板 参数` 在「PiDeck 展开」与「pi 展开」下产出的消息正文逐字相同。

### 2) 找出「重写上游」的点（而不是上游 API 的消费点）

判据：**这段规则的上游版本在哪？我们有没有第二份实现？**

```bash
# 我们的实现
grep -rn "expandPromptTemplates\|stripFrontmatter\|parseArgumentHint" src/renderer/src
# 上游的同一规则（pi dist）
grep -rn "expandPromptTemplate\|substituteArgs\|stripFrontmatter" \
  D:/nodejs/npm-global/node_modules/@earendil-works/pi-coding-agent/dist
```

走 RPC 的（compact / fork / clone）天然对齐；**自己拼字符串、自己解析文本**的才需要审计。

### 3) 以上游为期望值，跑一次真实对拍

不要读代码猜行为——**直接 import 上游实现跑**，把输出写进测试期望：

```js
import { stripFrontmatter as piStrip } from "file:///D:/nodejs/npm-global/node_modules/@earendil-works/pi-coding-agent/dist/utils/frontmatter.js";
```

（ESM 里用 `file:///D:/…`，写 `/d/…` 会被解析成 `C:\d\…`。）

对拍矩阵至少覆盖该类规则的**边界**：BOM、裸 `\r`、尾空格、空输入、缺字段、引号、越界索引。

### 4) 回归测试用真实产物，不用编的样本

- 模板类：拿真实模板文件（如 pi-subagents 的 `parallel-review`，结尾是 `$@`）。
- 会话类：拿真实会话 JSONL。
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
npm run typecheck                # 硬门禁
node --test tests/<相关>.test.mjs   # 针对性
npx playwright test e2e/<相关>.spec.ts   # 涉及真实渲染/IPC 时
npm run check:format
```

记账落点：
- 硬约束 → `docs/maintenance-domains.md`（每次会话都注入，只放一两行底线）。
- 矩阵 / 对账清单 / 缺口台账 → `docs/<domain>-plan.md`（如 chip 的 §10–§12）。
- 用户明确说「记一下这个方法」→ 本 skill。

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

```
pi  : dist/core/prompt-templates.js   # expandPromptTemplate / _expandSkillCommand / substituteArgs
      dist/core/resource-loader.js    # resourcePrecedenceRank / dedupePrompts
      dist/utils/frontmatter.js       # stripBom / extractFrontmatter / stripFrontmatter
      dist/modes/rpc/rpc-mode.js      # get_commands（只报 extension / prompt / skill）
      dist/core/slash-commands.js     # BUILTIN_SLASH_COMMANDS（RPC 不执行）
DSH : src/main/dsh/hostEntry.ts       # 生成的 pideck-slash-bridge（agent/pre-step）
      packages/skill/tool-skill/src/index.ts   # SKILL_GESTURE / skill-invocation 注入
      packages/goal/command-goal/src/index.ts  # /goal 文法
```
