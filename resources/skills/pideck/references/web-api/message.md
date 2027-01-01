# 发送与核对

发送前确认用户明确授权的实例、会话和原文。通过[会话列表](read.md)核对目标，确认发送方与接收方身份不同。无法排除误发或自发时不发送。读取消息不代表获准回复。

`POST /api/sessions/<id>/prompt` 接收 JSON 字段 `requestId` 和 `message`。每次独立发送使用唯一标识。同一次请求结果不明时保留原标识，**不换号重发**。

使用[本机连接](connect.md)和已核对的 `sid`。在私有目录把原文按 UTF-8 存为 `msg.txt`，示例按文件原文构造 JSON，服务端会用 trim() 去掉正文首尾空白，保留内部换行。必须逐字保留首尾空白时不要使用此端点。以下示例会**实际发送一次**。

```bash
node -e 'const fs=require("node:fs"); const requestId=require("node:crypto").randomUUID(); const message=fs.readFileSync("msg.txt","utf8"); fs.writeFileSync("msg.json",JSON.stringify({requestId,message}),{flag:"wx",mode:0o600})' &&
pideck_api "/api/sessions/${sid:?}/prompt"
```

检查 HTTP 状态、响应正文中的 `result.accepted` 和错误。**受理不能证明送达**。需要核对时，比较发送前后同一会话新增消息的标识、角色和去掉首尾空白后的预期正文。同文多次出现时逐条核对，无法唯一配对就标明未验证。送达不能证明任务完成。按授权清理临时文件。

发送前保留目标的必要窗口边界。核对时先排除旧消息、同文多条、历史改写和采集间隔内的换实例。即使末条消息编号相同，也要核对重叠历史、窗口位置和时间戳，详见[离线核验](../evidence.md)。服务受理后未看到正文，先核原请求的独立记录。已看到新增正文但用户要求实际交付时，另查承接和产物。不要用重发测试送达。
