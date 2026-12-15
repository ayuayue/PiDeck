# restart · 重启

> 索引：§0–§2 `connect.md` · §3–§4 `read.md` · §5 `message.md` · §5.6 `collaboration.md` · §6 本文件 · §7 `actions.md` · §9–§10 `boundaries.md` · §11 `maintenance.md` · 其余 `endpoints.md`

## 6 重启的授权与证据

只有明确授权重启该目标且有独立执行者能恢复它时才操作。先排除自操作、核对正在执行的任务和恢复路径。若只是诊断，不要顺手停进程。读取失败不等于目标没运行。停止结果不明时先读回状态，不能重复停止。

### 6.1 选择执行者

优先复用已确认可执行的另一会话；只有获准创建时才使用以下示例。

```bash
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"projectId":"builtin-chat"}' "$BASE/api/sessions"
```

`projectId` 从 `/api/state` 的 `projects[]` 取。返回 `{"session":{"id":"..."}}`。新建是草稿态（`status: draft`，无 `sessionPath`），直接发消息它就起来。

**别用 `/api/sessions/anonymous` 建执行者**：`noSession: true`、没有自己的 `sessionPath`，认「我是谁」时拿到目标的路径，结论必然「目标就是我」；stop 之后记录被删，activate 返回 `SESSION_NOT_FOUND`（HTTP 仍 200）。

### 6.2 核对同一目标

> 0. 确认执行者与目标身份不同。不确定就停止写操作，不能用路径或标题推定身份。
> 1. **取 target**：`curl -s -H "$AUTH" "$BASE/api/sessions/runtimes"`，找 `sessionId` 等于目标那项，记下 `agentId` 与 `runtimeGeneration`（记作 N）。仅当已确认实例、目标记录及完整列表，且确无活进程时才跳到第 3 步。
> 2. **停**：
>    ```bash
>    curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" \
>      -d '{"target":{"sessionId":"<目标>","agentId":"<上一步的 agentId>","runtimeGeneration":<N>}}' \
>      "$BASE/api/sessions/<目标>/runtime/stop"
>    ```
>    `<N>` 连尖括号一起换成真实数字。URL 里的 `<目标>` 与 body 里的 `sessionId` 必须同一个值。
>    先核对响应正文和目标状态。出现身份、代号冲突或旧实例仍在运行时，停用旧判断，重新定位。
> 3. **启**：
>    ```bash
>    curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" -d '{}' \
>      "$BASE/api/sessions/<目标>/runtime/activate"
>    ```
> 4. **验**：重新读取同一目标的运行状态，比对返回的进程标识和代号。存在旧代号 N 时，正常单次重启预期为 N+1；未变不能报换代，跳代需排查并发。原来没有进程时只报告已启动。可用入口页的离线比对工具比对两份运行时列表。
> 5. **可选**：只有用户还授权发送验证消息时才执行。
>    ```bash
>    curl -s -H "$AUTH" -H "Content-Type: application/json" \
>      -d '{"id":"<目标>","messages":[{"role":"user","parts":[{"type":"text","text":"重启结束，这条用来验证你能接活"}]}]}' \
>      "$BASE/api/chat"
>    ```
>    按消息页核对目标新增记录。HTTP 200 或没有错误帧不证明送达，不自动重发。

**判定依据是能独立核实的会话身份。** 别拿 `sessionPath` 或磁盘写入时间推断自己是谁——匿名会话没有 `sessionPath`，会拿目标的路径认自己，结论正好反过来。

### 6.3 反例表

| 现象 | HTTP | body | 含义 |
| --- | --- | --- | --- |
| 停成了 | 200 | `{"result":{"ok":true,"value":{...}}}` | 唯一成功形态 |
| 目标本来没在跑 | 200 | `{"result":{"ok":false,"error":{"code":"SESSION_RUNTIME_UNAVAILABLE"}}}` | 不是失败，是无需停 |
| URL 与 body 的 sessionId 不一致／没给 target | 400 | `webError.runtimeTargetRequired` | 请求形状错 |

**`runtimeGeneration` 有两种语义。** 其余 20 个运行时动作走 `requireBoundTarget`：代号与绑定都比，传错返回 `SESSION_RUNTIME_CHANGED`，命令不执行。`stop` 走 `resolveStopTarget`：只要有 live 绑定的 `agentId` 就取当前代号，传什么代号都不拦。所以 `stop` 唯一的闸是 `agentId`，且它比路径里的 sessionId 更权威。

### 6.4 会让你判断错的六种行为

| 行为 | 反例 |
| --- | --- |
| `stop` 只认 `agentId` | 以为代号传错会拦 |
| 第一次 `activate` 要几秒（拉起 pi 进程） | 当成卡住 |
| 空会话被 stop 会整个消失 | 拿刚建好的空会话试 stop |
| 匿名会话空闲几分钟后自己消失，之后 activate 返回 `SESSION_NOT_FOUND` | 拿匿名会话做长任务 |
| `/messages` 对不存在的会话返回 200 加空数组 | 用空数组判「会话不存在」——看 `sessions[]` |
| `total` 一次加 3 不是 1（你的 + 回复 + 一条注入） | 拿 `total` 当判据 |

别做这两件事：建完会话反复轮询 `runtimes[]` 等它出现（activate 返回时进程已经在了）；为拿 `total` 反复拉 `/messages`（一次几十 KB 起）。

**重启之后你是新进程**，不记得上一个进程在干什么。会话历史仍在同一份 jsonl，上下文不丢，但「成没成」只能由重启后的一方重读 `runtimes[]` 确认。

### 6.5 清理

默认保留会话。下例仅限用户另行批准删除的临时执行者，确认目标和备份后再做。

```bash
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" -d '{}' \
  "$BASE/api/sessions/<执行者 id>/delete"
```

返回 `{"deleted":true}`。只走 `POST .../delete`，`DELETE /api/sessions/<id>` 不存在。先 stop 再 delete。删不存在的 id 返回 `{"deleted":false}` 且 HTTP 200——那不是失败。
