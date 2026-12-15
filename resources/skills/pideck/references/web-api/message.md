# message · 发消息与判定送达

> 索引：§0–§2 `connect.md` · 本文件 §5 · `collaboration.md` · `restart.md` · `actions.md` · `boundaries.md` · `maintenance.md` · `endpoints.md`

## 5 先确认对象与授权

发送需要用户明确授权。先确认实例、发送方、目标和消息范围。

**发之前再认一次自己**：`echo $PIDECK_SESSION_ID`。目标 id 等于它 = 你在给自己发，然后自己等自己回。

### 5.1 `/prompt`：同步返回 accepted

```bash
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"requestId":"'"$(date +%s)"'","message":"只回两个字：收到"}' \
  "$BASE/api/sessions/<目标>/prompt"
```

期望 `{"result":{"accepted":true,...,"runtimeGeneration":3}}`。字段名是 `message` 不是 `text`；`requestId` 必填。

**中文别走命令行参数**：`curl -d "中文"` 先过终端代码页（Windows 常是 GBK），对端收到一串 U+FFFD。两处都要改：请求头带 `charset=utf-8`，正文走文件。

```bash
node -e 'const fs=require("fs");fs.writeFileSync("msg.json",JSON.stringify({requestId:String(Date.now()),message:fs.readFileSync("msg.txt","utf8")}),"utf8")'
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json; charset=utf-8" \
  --data-binary @msg.json "$BASE/api/sessions/<目标>/prompt"
```

编码复核只看目标新增的那条消息，比较原文和替换符；旧记录里的乱码与这次发送无关。不要为了验证再发一次。

### 5.2 `/api/chat`：要流式才用

```bash
curl -N -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"id":"<目标 sessionId>","messages":[{"role":"user","parts":[{"type":"text","text":"ping"}]}]}' \
  "$BASE/api/chat"
```

帧序：`start` →（有思考时 `reasoning-delta`）→ `text-start` → `text-delta` → `text-end` → `finish` → `[DONE]`；带工具还有 `tool-input-start`／`tool-output-available`。
`-N` 必须加。不认识的帧按类型过滤，别等某个特定帧。

### 5.3 受理、送达和完成是三个结果

| 证据 | 能报告什么 | 不足之处 |
| --- | --- | --- |
| 响应明确接受请求 | 已受理 | 还不能确认写入哪个会话 |
| 目标会话新增了与请求相符的用户消息或独立回执 | 已送达 | 不能证明任务完成 |
| 实际文件、状态或测试满足原目标 | 已核验对应结果 | 不推广到未检查项 |

400 等明确拒绝按错误原因处理。即使 HTTP 200，流里也可能有 `error`；检查对应请求的错误和目标记录。只有心跳、没有错误、出现结束帧、连接中断或超时，都不能独立证明送达或失败。可用入口页的离线比对工具检查前后消息窗口。结果不明先查目标新增记录，不自动重发。核对发送前后的消息标识、时间、角色和正文，排除同文旧消息。出现矛盾先查是否同一次请求；撤回无依据的判断，不抹掉已经核实的其他事实。

### 5.4 对方在 goal 模式时

仅当用户另行授权恢复对方目标且确认目标未变，才发送 `/goal on`，**单独成一条，正文一个字都不带**。`/goal 新目标` 是覆盖，等于替用户改对方的目标。

```bash
[ "$(wc -c < msg.txt)" -eq 8 ] || { echo "msg.txt 必须正好 8 字节：/goal on，无换行无正文"; exit 1; }
```

用 `printf` 写，别用 `echo`（补换行或解释反斜杠）。

### 5.5 等对方干完

两个流别混：`/api/sessions/<id>/stream` 推消息帧；`/api/events` 推全局 `event: state`，不推消息文本，也没有心跳。

```bash
curl -sN --max-time 600 -H "$AUTH" "$BASE/api/sessions/<目标>/stream"
```

| 反例 | 为什么错 |
| --- | --- |
| 把第一帧 `event: state` 当成「对方说话了」 | 订阅不存在的 id 也会先来这一帧；消息帧一定带 `"type"` |
| 连接断了就算跑完 | 对方可能在跑长工具调用；结束证据只有 `finish` 与 `[DONE]` |
| 用 `--max-time` 掐断当结束 | 掐断只是你这边不看 |

判断它在不在动：`/api/state` 看 `isStreaming` 与 `isTurnActive`（见 `read.md`）。

是否需要独立复核由任务决定。已有上下文可能造成偏差时，让复核者基于同一版本重新验证。复核结论也要有证据；“收到”不是完成。新建、停止和追加消息都不因复核而自动获批。

## 8 动别的会话之前

| 动作 | 先决条件 | 反例 |
| --- | --- | --- |
| 读别的会话 | 先说一声（读取会刷新目标窗口界面） | 静默读，用户看到窗口自己在动 |
| 发消息 | 用户明确讲过「去让某会话做某事」 | 替用户对它说话 |
| 停／重启 | 拿到用户对**那一个会话**的明确同意 | 批量停 |

**别做「守卫替你停」**：stop 缺 `target` 返回 400 `webError.runtimeTargetRequired`；用 `runtimes[].status` 判「停了吗」时空闲进程是 `idle`，会误判已停。停自己必须带齐 `sessionId`+`agentId`+`runtimeGeneration`，且执行者必须是**另一个活着的进程**。
