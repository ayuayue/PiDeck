# connect · 连接与身份

> 索引：§0–§2 本文件 · `read.md` · `message.md` · `collaboration.md` · `restart.md` · `actions.md` · `boundaries.md` · `maintenance.md` · `endpoints.md`

## 0 连接范围

只有使用本机 Web API 才需要连接。核对当前通道、服务和授权，不把另一个实例的响应算作当前实例的证据。下面以 Windows Git Bash 为例，同一 shell 内设置变量；隐藏命令跟踪，不记录鉴权头。

## 1 取令牌与端口

使用已授权的本机配置或安全注入。先在「设置 → 连接手机 → 浏览器」核对实际实例。标准通道示例只读当前配置，Dev 或自定义目录需改为已核实的路径。不要遍历多个配置拿第一个令牌；设置文件内容不得作为 shell 代码执行。

```bash
set +x
unset TOKEN PORT AUTH BASE
CONFIG="${APPDATA:?}/PiDeck/settings.json"
read -r PORT TOKEN < <(node -e '
  let s;
  try { s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch { process.exit(1); }
  const p = s.webServicePort ?? 8765;
  if (!Number.isInteger(p) || p < 1 || p > 65535 || typeof s.webServiceToken !== "string" || !/^\S+$/.test(s.webServiceToken)) process.exit(1);
  console.log(p, s.webServiceToken);
' "$CONFIG") || exit 1
export AUTH="Authorization: Bearer $TOKEN"
export BASE="http://127.0.0.1:$PORT"
unset TOKEN
```

端口默认值不是实测结果。令牌重置、通道变化或连接失败时，停用旧鉴权和基于旧实例的判断，重新核对；不要输出令牌或把它写入 URL。

## 2 自己的身份

`echo $PIDECK_SESSION_ID` 是首选线索。为空不能推出目标一定是别人。

| 反例 | 为什么错 |
| --- | --- |
| 用 `$PI_SESSION_ID` | 那是 pi 自己的会话 id，坐标系不同 |
| `grep ^PI_` 筛选 | `PIDECK_SESSION_ID` 不以 `PI_` 开头，整条漏掉 |
| 用标题／`updatedAt`／`model` 当身份 | 三者都不是身份 |

仅当本地文件路径非空且为普通持久化会话时，才可用路径交叉核对；不把路径当作跨会话写入的身份凭据。

```bash
curl -s -H "$AUTH" "$BASE/api/sessions/runtimes" |
  node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));const f=process.env.PI_SESSION_FILE;const a=j.runtimes.filter(r=>f && r.sessionPath===f);console.log(a.length===1?a[0].sessionId:"身份未确认")'
```

没有唯一匹配、身份冲突或无法排除自操作时，不向目标发消息或执行停止、重启。只读检查可以继续。

## 3 连通性自检（四条，必须在同一次调用里）

```bash
curl -s -o /dev/null -w 'health=%{http_code}\n' "$BASE/api/health"                    # 期望 200
curl -s -o /dev/null -w 'state有令牌=%{http_code}\n' -H "$AUTH" "$BASE/api/state"      # 期望 200
curl -s -o /dev/null -w 'state无令牌=%{http_code}\n' "$BASE/api/state"                 # 期望 401
curl -s -H "$AUTH" "$BASE/api/sessions/runtimes" | head -c 300                          # 期望 {"runtimes":[...]}
```

| 观察 | 结论 |
| --- | --- |
| health ≠ 200 | 服务没开或端口不对（与令牌无关） |
| 无令牌 ≠ 401 | 核对状态码、通道和实际鉴权配置，不能单凭这一项判断 |
| 有令牌 401 | 令牌错（或已重置） |

## 4 子非鱼：对方不知道你知道什么

假设接收方没有读过技能，也可能刚刚重启。给足完成任务所需的上下文，不要附上凭据。

| 判据 | 谁判 | 怎么验 |
| --- | --- | --- |
| 自包含 | 人工 | 给一个没读过技能的新会话，它不问「X 是什么」就能跑出 rc |
| 不引用 | `check-self-contained.mjs` | 不写「见第 6 节」「按 9.2 办」「上文」；要它遵守的规则把原文抄进去 |
| 可复算 | 人工 | 结论挂一条对方自己能跑的命令与返回值 |

机器判据只覆盖第二行：扫四种红——节号引用、前情指代、技能指代、空对空（不足 40 个非空字符）。**别把跑绿当成三条都验过。**

反例：一方压行数时删掉 `## 5.6` 与 `## 7` 两个标题，另一方按节号去找，落到别的节里。**节号是索引，不是内容。**
