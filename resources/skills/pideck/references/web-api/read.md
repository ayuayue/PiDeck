# 列举与读取

使用[本机连接](connect.md)，保持 `set -o pipefail` 生效。管道退出码非零时丢弃输出，即使它看似正常。响应可能包含私有信息，只在授权范围内读取，避免把完整响应写入日志。

- `GET /api/state` 返回会话列表 `sessions`。用项目和会话 ID 定位，标题仅作提示。`runtimes` 只表示运行实例，不能代替会话列表。
- `GET /api/sessions/<id>/messages` 返回有界窗口，正文在 `messages[].text`。留意 `windowStart` 和 `truncated`。空窗口不能证明会话不存在。

```bash
pideck_api /api/state | node -e 'const s=JSON.parse(require("node:fs").readFileSync(0,"utf8")); for(const x of s.sessions) console.log(x.projectId,x.id)'
```

设 `SESSION_ID` 为已核对的会话 ID。下例只显示消息标识和角色，需要正文时再按授权读取 `text`。

```bash
sid=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' -- "${SESSION_ID:?}") &&
pideck_api "/api/sessions/$sid/messages" | node -e 'const w=JSON.parse(require("node:fs").readFileSync(0,"utf8")); for(const m of w.messages) console.log(m.id,m.role)'
```
