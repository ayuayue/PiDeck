# 必须在部署前复核的具体发现

只读审查时间：2026-12-15，服务仍在实现中。不能把这些发现直接视为最终代码缺陷，修复后重新核验。

1. `public-mobile-relay/src/http.js` 的 `preflightResponse()` 缺 `Access-Control-Allow-Methods` / `Access-Control-Allow-Headers`。需要限定 GET/POST、Authorization/Content-Type，按配对请求区分；实际浏览器预检或真实workerd HTTP断言验证。
2. `RelayHost` 构造器执行建表；格式正确但无效的 pdm bearer + 随机hostId可触发持久DO状态。至少把建表推迟到已认证host connect；未知host/API不得写存储。仍须明确随机host激活/计算滥用风险，isolate limiter不能背书全球限流。上线初期应限制自助接入。
3. `handleApi()` 在检查 desktop在线 / pending容量之前读取并聚合POST body。多个慢请求可绕过pending上限，单请求16MiB在32并发时也远超128MiB Worker内存。必须在body读取前预留有界请求槽，并做聚合字节预算（包括读取、待响应、响应拼接/临时拷贝）；满载立即拒绝并取消body。超时/断线/请求abort期间读body必须可中断。

保护：当前手机1.0.15不兼容公共路由。不要为了部署而弱化租户和原生pin身份边界；服务合成验收不等于真机产品验收。
