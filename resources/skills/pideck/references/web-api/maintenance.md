# maintenance · 维护与验收

## 11 改这套文档之前

先判断检查覆盖的对象。模型选方案，框架只核验可观察结果。文档、脚本和环境都可能错：核对版本、命令和退出码，用最小正反样本定位失败来自实现、判据还是环境。修复后重跑原失败样本及相关回归。不能删断言、隐藏错误或降低标准来获得通过。独立证据不足时明确标未验证。


用技能的人：PiDeck 只用这一处 `~/.pi/agent/pideck-skills/pideck/`——每次启动从安装包写过去（`SKILL.md` 与整个 `references/`），装上就能用，不是给手改的地方（改了下次启动被覆盖）。

改文档的人：只有一处算数——`<仓库>/resources/skills/pideck/`。`SKILL.md` 是路由入口，正文按节拆在 `references/` 下。随技能安装的离线比对器在 references/verify-result.mjs。仓库维护用判据脚本在 `<仓库>/scripts/skills/pideck/`，不随技能分发。

不想等发版、要在本机先试：

```bash
mkdir -p "<userData>/skills-overlay"
cp -r <仓库>/resources/skills/* "<userData>/skills-overlay"/
```

**整包才生效。** overlay 必须自带 `skills-manifest.json`，清单里列的全部文件都在（含 `references/`），且逐个哈希对得上。只放本技能那几个文件也能过本技能的校验，但其余技能在 overlay 里找不到，安装会被跳过。

`installTemplate`（`src/main/skills/SkillManager.ts`，落盘实现在 `bundledSkillInstaller.ts`）每次启动无条件覆盖 `SKILL.md` 与 `references/`，内容取自 overlay——**条件不是「有目录」，而是「overlay 自带清单且逐文件哈希对得上」**，任一不符就回落到打包的那份。唯一例外：`SKILL.md` frontmatter 的 `disable-model-invocation: true` 会被记住并写回（见该方法的 `wasUserOnly` 分支）。

本机通过不代表远端 CI 通过。生成清单和独立检查是两件事：

```bash
npm run generate:skills-manifest   # 改了任何技能文件之后跑一次（写操作）
npm run check:skills-manifest      # rc 必须是 0
```

PR 的检查结果要主动取：`gh pr view <n> --json statusCheckRollup`，或者 `gh run list --branch <分支>`；按当前提交逐项查看失败、排队和跳过状态；不能只凭合并状态断定原因。

**判据在源码克隆根目录跑，rc 都得是 0：**

```bash
npm run test:skills   # 一次跑完：入口链接、离线结果正反样本、动作/端点表、全文 /api 路径、每份 md 的格式、反引号标识符、自检
```

单个文件调试时直接传路径（不传就用脚本里的默认文件）：

```bash
node scripts/skills/pideck/check-doc.mjs                     # 默认查 references/web-api/actions.md 的 7.1 / 7.2
node scripts/skills/pideck/check-paths.mjs <md 文件>          # 每个 /api 路径逐段对源码
node scripts/skills/pideck/check-format.mjs <md 文件>         # 表格列数、加粗成对、代码块配对、$ 变量、节号引用
node scripts/skills/pideck/check-fields.mjs <md 文件>         # 反引号标识符逐词对源码
node scripts/skills/pideck/check-self-contained.mjs --selftest  # 判据自己；给文件参数时扫的是「离开文件的文字」
```

节号引用跨文件也要能落地：`check-format` 默认只认同文件标题，`run-skills-checks` 会把全部 web-api 文件的节号索引经 `--sections=` 传进来。单独跑某一份文件时，跨文件引用会被判红；要么带 `--sections=`，要么把引用改成同一份文件里能查到的标题。

改了源码里的路由之后，还要重写台账。`--update-routes` 是**写操作，不是判据**——它的 rc=0 只表示写成功：

```bash
node scripts/skills/pideck/check-doc.mjs --update-routes   # 重写 check-doc-routes.json，并打印跳过几条残缺串
```

带 `--selftest` 的是 `check-paths`、`check-format`、`check-fields`、`check-self-contained`、`check-round-robin` 五个，能脱离源码单独验「判据自己还对不对」。`check-doc` 没有自检：传 `--selftest` 会直接 rc=2 并打印「check-doc 没有自检」，因为它的每条判据都要真的路由表，源码不在就报 rc=2——那是环境不全，不是判据失败。

`check-doc.mjs` 还要读同目录的 `check-doc-routes.json`：按当前源码生成的路由台账，生成物，别手改。源码里少了一条台账里有的路由，它逐条打印并判 rc=1，所以删路由必须连台账一起改、在提交信息里说明为什么。台账缺失也判 rc=1，那是部署不全不是环境缺失。源码新增路由只提示不判红，否则每改一次源码都会红，这条判据就没人用了。残缺串（裸 `/api`、通配 `/api/*`、带中文的注释片段）不进台账，`--update-routes` 会跳过并打印跳了几条。

口径上限写在各自文件头：`check-paths` 只按段比对、抓不到顺序错；`check-doc` 抓不到模板串拼出来的路由；`check-fields` 要读全量 src，克隆不完整时用 `--src=<完整 src 目录>` 指过去，别删它求绿；`check-self-contained` 只管「离开文件的文字」，本文件内部的节号引用是合法的。

拆分之后多一条口径：`check-doc` 只认 `actions.md` 里的 `### 7.1` / `### 7.2`，所以动作表与端点表必须留在同一份文件；把 7.1 或 7.2 挪到别的文件，它会判红而不是静默放过。

### 踩过的坑（都是实测，改这套文档时会再撞上）

**管道会吃掉退出码。** `node check-doc.mjs | tail -1` 之后取到的 rc 是 `tail` 的，不是判据的——2026-11-16 因此三次误判「判据红了」。要看真 rc，先重定向再取：

```bash
node scripts/skills/pideck/check-doc.mjs > /tmp/o 2>&1; rc=$?; tail -1 /tmp/o; echo "rc=$rc"
```

**`git push` 失败时也可能看到 rc=0**（同一条命令后面还跟着别的命令）。推完用远端复核，别只看自己的输出：

```bash
git ls-remote <remote> refs/heads/<branch>   # 与本地 git rev-parse HEAD 对齐才算推上
```

缺少基准提交或前置步骤被跳过时，结论是该项未验证。补齐输入再运行，不能拿别的提交的结果替代。

## Evidence

多项交付的文件核验示例：在私有工作目录保留以下两个文件。示例仅说明数据关系，不是运行结果。用权限受控的原始目标作为基准，不从最终报告倒推目标；先独立确认每个编号覆盖的要求和证据来源。变更目标时另存新版本并记录原因。

```json
{"raw":"用户原话","criteria":["file","display"]}
```

```json
{"goalSha256":"原始 goal.json 的哈希","checks":{"file":[[{"file":"image.png","sha256":"图片哈希"}]],"display":[[{"file":"image.png","sha256":"图片哈希"},{"file":"view.png","sha256":"界面截图哈希"}]]}}
```

在技能目录运行 `node references/verify-result.mjs audit /path/goal.json /path/record.json`。编号用英文字母、数字、下划线或连字符。证据文件用相对 record.json 所在目录的路径，使用可信的原始 SHA-256（小写十六进制）。只用本地、可信、大小可控的普通文件，不能用目标或验收记录本身作为结果。组内需要所有证据，组间是独立支持。文件改变时重新核对依赖它的项，不受影响的独立证据仍有效。保留历次记录，不用最新哈希直接覆盖失败证据。

文件没变但发现取错实例时，在 record.json 顶层的 withdrawals 数组追加撤回记录。每条包含 sha256（失效内容的哈希）、at（毫秒时间戳）和 reason（具体原因）。同一内容的所有引用都停止提供支持；如果只有某项推断失效，不撤回整个文件，只在新版本中移除该项的依赖，记录原因并保留原版本。其他可独立复核的支持不受影响。

0 表示文件完整性及覆盖检查通过；2 表示目标不匹配、记录异常或证据有缺口。比对不能判断原话是否拆对、截图是否真的对应目标、数据是否可信或内容是否符合需求。若证据内容已被推翻，即使哈希未变也要立即撤回相应支持，更新记录后复验。
