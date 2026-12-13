# Catalog 冷启动分段测量

状态：新增的 opt-in 测量，不是 CI 计时门禁。没有已验证的修复前基线，不据此声称总体提速。

## 重跑

先由应用构建负责人完成 `npx electron-vite build`，构建完成后再测；不要同时 build 和测量，不需要全量 build。关闭额外负载以减少机器争用。

```bash
PIDECK_CATALOG_MEASURE=1 npx playwright test e2e/catalog-cold-start-measurement.spec.ts --repeat-each=5 --workers=1 --output=.tmp/catalog-cold-start-measurement
```

- 默认每进程 1000 条本地 pi catalog + 1000 条 ACP catalog；本地路径对应新建的 **零字节** `.jsonl`，放在临时目录、pi scanner 默认根之外。仅测 metadata 存活探测，不生成/读取真实会话正文。
- `PIDECK_CATALOG_MEASURE_FILES=1..1500`、`PIDECK_CATALOG_MEASURE_ACP=0..10000` 可改负载。FILES 限制在当前 2000 项 liveness cache 容量以下，避免把容量抖动叫做暖缓存。
- `PIDECK_CATALOG_MEASURE_LABEL` 可标记数据。标准 `fixtures.ts` 负责独立 userData/HOME 和静默屏幕外窗口；每次 repeat 全新 profile、全新 Electron PID，结束删除临时数据。输出位于 Playwright 每用例目录的 JSON 和截图。
- 默认关闭，普通 E2E 跑到它只会 skip。不修改 fixture、生产代码和既有用例。

## 指标定义

真实 Electron + 真实 preload + 已注册的生产 `sessions:catalog-list` handler。测试读取 Electron 私有 `_invokeHandlers` 获取原 handler，装薄计时 wrapper，**不 stub 列表结果**；私有接口消失时直接失败。包裹 metadata `access`/`existsSync` 只计合成文件路径，不记录正文。

1. **boot overlay**：安装 MutationObserver 后观察移除，映射至主进程 `process.uptime()`。如果安装时 overlay 已消失，只能报告观察上界，JSON `exactRemovalObserved=false` 明示，不能说是准确消失时间。`bootObservedUptimeMs` 是 Playwright 确认后的上界。
2. **进程首次 IPC**：boot 后对尚未查询的负载项目调用 `listCatalog(projectId, {scan:false})`，保留生产纯读路径。断言返回完整 catalog，并实际触发每个空文件一次 metadata probe；预先发生请求时失败，不能把暖调用标成冷调用。
3. **三次暖 IPC**：同进程连续调用，断言全部 catalog 且零 metadata probe。暖样本超过 TTL 时会失败，不靠标签猜缓存状态。
4. **handler / round trip**：主进程 handler wall time；renderer 用 `performance.now()` 记录 preload 往返；差额涵盖排队、transport、序列化等，**不能精确称为序列化耗时**。
5. **分段**：`beforeProbeMs`（handler 进入至首探测）、`probeWindowMs`（首探测至最后探测完成 wall window）、`afterProbeMs`（最后完成至 handler 返回）。这些只在有探测的调用有值。`probeSumMs` 是所有 probe 历时之和，异步重叠，不能跟 wall time 相加。实际 `accessCalls` / `existsSyncCalls` / `probeMaxConcurrency` 可验证本次构建执行哪种路径；不硬编码毫秒阈值。
6. **首 UI 列表**：展开项目后首个可见合成会话行的 renderer observer 时间及主进程 uptime 上界。主测量用例在受控冷/暖 IPC 后再展开，明确属于 **IPC 已暖、人工激活后的列表**，不是无干预自动启动首列表。另一个 UI-first 用例不提前请求负载项目，用生产 UI 首次请求测列表延迟；它仍含测试驱动点击及项目展开成本。

老日志 `Cold start milestone: first session list` 在 `sessions:list` handler，**不是本测量的 catalog-list**，不拿它当 catalog 首列表结果。

## 本机样本（2026-12-11）

Windows x64，Electron 43.8.7 / Node 24.22.1，真实构建产物。上面的命令执行结果 **10 passed / 44.34s**：两种协议各 5 个独立 PID，主 bundle SHA-256 全部一致：`24a84d4c332bc80ae7b9766820e9a39f8a5a2d917613dff164e0bb05db7392f4`。原始 JSON/截图保留在 `.tmp/catalog-cold-start-measurement/`（本机产物，不提交）。

单位 ms；格式为中位数 `[最小, 最大]`。

| 指标 | 受控 IPC 协议（5 进程） | UI-first 协议（5 进程） |
|---|---:|---:|
| uptime → boot overlay 消失 | 2576.35 [2552.63, 2700.16] | 2597.09 [2554.97, 2696.92] |
| uptime → 首合成列表行 | 2985.13 [2960.75, 3141.71]，已暖 | 2952.45 [2881.59, 3026.82]，无预读 |
| 展开交互开始 → 首行 | 106.50 [91.50, 126.70] | 189.30 [174.50, 217.50] |
| 首次冷 handler | 23.78 [19.14, 25.01] | 83.52 [78.65, 89.96] |
| 首探测之前 | 6.15 [5.78, 6.19] | 6.09 [5.65, 6.21] |
| metadata probe wall window | 16.56 [12.30, 17.83] | 76.50 [71.54, 82.93] |
| 最后探测之后 | 1.06 [0.99, 1.50] | 1.05 [0.93, 1.16] |
| 首次冷 renderer IPC round trip | 42.30 [37.10, 43.40] | 不注入额外调用 |
| 暖 handler（15 次） | 5.32 [4.38, 6.84] | 不单独采样 |
| 暖 renderer IPC round trip（15 次） | 23.70 [20.80, 28.30] | 不单独采样 |

每个冷调用都返回 **2000** 条，实际 **1000 access / 0 existsSync**，最大并发 **8**（与本次源码一致，不是 16）。15 次受控暖调用全部 **0 metadata probe**。10 次 boot observer 都在 overlay 尚存在时安装，实际观察到移除。UI-first handler 处于真实 UI 激活/后台调度环境，比受控纯读请求有更长 probe wall window；这是**不同协议的争用观测**，不能直接当成产品性能差值、修复前后比较，或归因为某个单一子系统。截图已查看，项目下出现合成列表行及“查看更多 (1995)”，不是空白窗口。

类型验证：`npm run typecheck` 通过（项目配置不包含 e2e）。另对本 spec 显式 `tsc` 检查时，新测量文件无诊断；导入的既有 `fixtures.ts` / `startupOverlays.ts` 仍有 6 条已存在的类型诊断（env delete 与 Page/window 名称遮蔽），按任务边界未改。

## 限制

- 冷的是 Electron 进程和应用内缓存，**不是 OS 冷缓存**；文件刚刚合成，操作系统文件缓存可能很暖。
- 合成负载不代表真实会话分布、不测正文恢复、CLI 连接、外部数据库、网络、远端或 WSL。
- 测量 wrapper / DOM observer / Playwright / DevTools 都有开销，后台扫描和其它系统活动可能争用主线程。每进程原始样本必须保留，不能只报最好的一次。
- UI 时间通过 renderer epoch 转主进程起点，包含跨进程时钟精度误差；Playwright 确认时间是上界。
- 此任务没有已验证修复前同负载同协议基线；只报告当前实现的分段观测，不能给出总体提速比例。
