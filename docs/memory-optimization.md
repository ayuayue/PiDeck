# 内存优化与验收

状态：2026-12-15，整体未验收通过，不建议按“目标达标”整体合并。Windows 旧短测通过不能替代长期稳定性：原生长测于373.4分钟/34068次切换后按用户要求提前停止，峰值7495.3MiB，异常未归因；检查点无逐进程峰值明细，也无最终报告。Ubuntu 22.04 WSLg Linux 静置RSS约707MiB，未达400MiB；部分PSS口径通过不代表RSS通过。裸机无swap Linux/macOS、真实在线多Agent并发仍缺实测。思考流修复已补充两处跨会话同id归属保护，39项相关回归通过，但尚无当前修复构建的Electron整树验收。

## 策略

- 闲置 Agent 默认从保留 5 个/60 分钟改为保留 1 个/5 分钟；不覆盖已保存的设置。
- standby 默认关闭，显式开启仍保留。池本身已有 3 分钟 TTL。
- 每 5 分钟裁剪 30 分钟未写入且未打开、未绑定运行时的会话缓存，复用原有磁盘恢复路径。草稿不受影响。
- 已完成/已取消的请求表仅保留最近 20 条，待答/响应中请求不裁剪。
- error 终态进程经既有复原逻辑进入闲置生命周期；可见分栏、跨窗口可见会话、聚焦、待答请求及 dispatch lease 均受保护。异步停止前复查状态。
- preload 仅在持续隐藏且 Blink 存在至少 8MiB 非 live 资源时调用 webFrame.clearCache；不是网络磁盘缓存、登录态或存储清理。
- 主进程和渲染端启用 V8 optimize-for-size；`--max-semi-space-size=1` 限制年轻代峰值，保留既有老生代堆上限和覆盖参数。此档位需关注实际 Agent 工作负载的 GC 延迟。
- Windows：真实按键/点击/滚轮/触控/拖拽重置空闲，排除 Chromium 合成悬停和纯窗口聚焦。无运行任务、无页面加载/音频时连续空闲约 3 分钟，按需加载 koffi，使用 K32EmptyWorkingSet 处理本应用 Browser/Tab/GPU 进程。每 15 分钟最多一次，退出解除计时和监听。原生组件不可用时告警并降级。

**Windows 工作集回收不是释放全部提交内存**，恢复时会产生缺页载入。Linux/macOS 使用本进程本地分配器的 trim API，不会替子进程操作地址空间；若 Chromium/GPU 各进程已提交页面未返还，仅主进程 allocator trim 不足以回收整个进程树。

## 已观察到的 Windows 数据

环境：Electron 43.8.7、Windows、12 条合成历史 × 每条 40 轮、连续切换 3 轮，含 mock Agent 及非 Electron 子进程。总 WorkingSetSize 求和（共享页可能重复计数），**不是任务管理器私有工作集，不是 JS 堆**。

- 优化前的短基准：12 会话循环结束采样约 1,240–1,313 MiB；静置 15 秒约 997 MiB。此短基准只在每轮末采样，不能视为全程峰值。
- 自动回收长基准：36 个切换点最大 1,020.3 MiB；关闭 13 个 Tab，不调用手工 GC，自动回收后 294.4–304.2 MiB。
- 后续复测：36 个切换点最大 1,006.7 MiB；自动回收后 272.3–272.5 MiB。
- 单独保持可见且已完成的 Agent，会话内容仍在；静置 210 秒后三次为 285.4、285.1、272.6 MiB；复测为 296、295.4、282.8 MiB；随后能打开历史会话。
- 排查发现一次性 Pi CLI（版本、目录、扩展列表）通过 `execFile` 启动但 stdin pipe 未结束；部分命令/版本会等待输入。各非交互入口现在启动后立即发 EOF，并以单测覆盖。基准 mock 也补全 `update --models` 快速退出，避免误变成 RPC。此前无 EOF 的模拟 CLI 使刚结束任务峰值达到 1,069.4 MiB。
- 修正后、限制 V8 年轻代为 1 MiB，在 Windows 12 会话/每会话 40 轮/3 次切换的隔离测量中：冷启动最大 812.8 MiB；刚结束 Agent 最大 879 MiB；36 个切换点总峰值 947.3 MiB；关闭 13 个 Tab 且自动回收后最大 277.3 MiB。此次每个阶段的最大值门禁通过。报告：`.tmp/memory-benchmark/semi1-2026-12-14T19-31-06-641Z.json`。
- 当前配置（semi-space 1）启动后无操作 210 秒，进程树工作集为 135、135.1、134.8 MiB，均低于 400 MiB。此值非启动瞬时值。
- 另一次前台静置约 214 MiB，后台隐藏约 119 MiB。不是保证值。

冷启动及刚完成任务不是 400 MiB 静态区间；本项目将活跃预算定义为 `<1024 MiB`，深度静置预算为 `<400 MiB`。**“1 GiB”按 1024 MiB 计算**。采样是阶段最大值，不是连续逐毫秒峰值。尚无多个真实在线 Agent 同时运行、多日浸泡、裸机 Linux 或 macOS 整机 Electron 实测；已有 Ubuntu WSLg Electron 测试，但多会话切换和深度静置未达标；V8 年轻代调小的交互/延迟影响还需真实工作负载验证。不能外推到不限会话数或无限时长。

## 35 分钟连续切换（最新，2026-12-15）

12 条合成会话，每条 40 轮，mock RPC，按 OS 全进程树最大采样值判断，不手动 GC。初测 552 次切换最高 1572.2 MiB，保留贴底虚拟化后 540 次仍达 1519 MiB。隔离堆快照定位到编辑器回调经旧 props 持有已卸载的回复操作 DOM，改用卸载时清空的 ref。后两次均开启每轮 CDP 诊断：第 40 轮节点数 429297 → 1617，监听器 112817 → 785。

最终 128 轮、1536 次切换最高 987.5 MiB；冷启动 819.9，任务结束 872，关闭 13 个标签自动回收后 244.4 MiB。第 128 轮 1617 个节点、813 个监听器、JS 已用 46.2 MiB，页面错误 0。第 1/40/128 轮峰值采样的渲染进程私有提交分别为 149.8/185.2/201.8 MiB，并非所有内存都回到原点。独立保留可见 Agent 静置 210 秒最高 329.7 MiB，内容与历史切换正常；启动不操作 210 秒最高 198 MiB。3 项通过。报告：`.tmp/memory-benchmark/ref35-2026-12-14T22-19-31-367Z.json`。987.5 MiB 低于 1 GiB 但高于十进制 1 GB。

真实 Pi 1.10.0 单进程离线恢复：`node scripts/benchmark-pi-history.mjs --turns=0,200,2000,8000 --rounds=3`。8000 轮约 21.7 MiB，24000 条消息，校验计数及文本哈希。Windows 三次进程峰值中位 278.4 MiB；Debian WSL 单次 VmHWM 289.8 MiB。未发送模型请求，不是与 Electron 同时运行的整树数据。Debian Node 24.18.0 运行回收/协调/可见性等 153 项及时间线和输入栏 15 项均通过。

Ubuntu 22.04 + Electron 43.8.7 WSLg 全客户端的 RSS 求和（共享页重复计数）冷启动 897.6 MiB、任务结束 1002.3 MiB、切换最高 1030.3 MiB、自动回收后 1003.6 MiB；这个口径下切换与静置都超标。为纠正 Linux RSS 重复计共享库的偏差，基准现改为读取每个后代进程的 `/proc/<pid>/smaps_rollup` 并求 PSS，同时逐进程保留原始 RSS 与 private clean/dirty：冷启动 PSS 591.6 MiB、任务结束 665.8 MiB、36 个切换点最大 PSS 698.5 MiB、静置回收后最大 PSS 652 MiB。Linux PSS 的活跃场景通过 `<1024 MiB`，深度静置仍未通过 `<400 MiB`；切换峰值样本的原始 RSS 合计为 1025.8 MiB、private 为 574.0 MiB；回收峰值样本 PSS 652、RSS 980.6、private 527.3 MiB。报告：`.tmp/memory-benchmark/linux-pss-2026-12-14T23-19-43-969Z.json`。

进一步在同一 Ubuntu 22.04 WSLg 上验证了可选低内存模式：启动时 `PIDECK_SOFTWARE_RENDERING=1` 关闭 GPU 硬件加速；若 `/proc/swaps` 显示可用 swap，连续空闲约 2 分钟后，在本进程先调用 `malloc_trim(0)`，再使用 Linux `madvise(MADV_PAGEOUT)` 对至多 192 MiB 私有匿名可写段提示内核换出；没有 swap 或调用失败时保留系统原有回收策略。12 × 40 轮、36 个会话切换的整树 PSS 峰值 560.4 MiB，自动回收后 388.1 MiB；独立可见 Agent 静置最高 376 MiB，启动静置最高 309.5 MiB。整套 3 项 Linux E2E 通过，关闭 13 个 Tab，无手工 GC；报告：`.tmp/memory-benchmark/linux-pageout-2026-12-14T23-35-25-898Z.json`。这是显式选择的软件渲染模式，可能以 CPU/GPU 性能和恢复缺页/换页延迟换内存，默认未开启；该报告在 WSLg 6.6 内核且配置 8 GiB swap，不能据此宣称裸机无 swap、任意驱动/Linux 发行版都达标。WSLg 的交互唤醒延迟及可用 swap 场景已验证基本会话打开；长期浸泡和真实并发未验证。macOS 整机 Electron 尚未实测。

## 复测

先构建涉及的 Electron/Vite 产物（不要执行全量 npm run build），然后：

```bash
PIDECK_MEMORY_BENCHMARK=1 PIDECK_MEMORY_BENCHMARK_SESSIONS=12 PIDECK_MEMORY_BENCHMARK_SOAK_MINUTES=35 PIDECK_MEMORY_DIAGNOSTICS=1 node node_modules/@playwright/test/cli.js test e2e/memory-process-tree-benchmark.spec.ts --workers=1 --trace=off
```

用例隔离 userData 和合成会话，不读取真实配置；包含切换/回收、可见 Agent 静置恢复、启动后无操作静置三项。采样不是连续峰值监测，也不是多日 soak。报告输出到 .tmp/memory-benchmark（运行产物，不提交）。Windows PowerShell/CIM 采样有开销。针对性测试另见 tests/backgroundTrim、idleAgentRelease、sessionIdleReclaim、sessionRuntimeUiRequestCap、sessionCacheTrimPolicy、sessionRuntimeCoordinator、telemetrySnapshot、v8HeapLimits。

## 安全修复后的复测（2026-12-15）

回收执行已改为每块最多 8 MiB 并在块间让出事件循环，捕获异步原生调用异常；进程枚举/单进程失败不再永久关闭调度。32 项后台回收单测和 7 项双口径报告单测通过。新版 Ubuntu WSLg 软件渲染 + swap 的 12 会话、36 次切换复测：PSS 峰值 554.6 MiB，原始 RSS 峰值 901.9 MiB；自动回收后的 PSS 最大 385.4 MiB，RSS 最大 707.2 MiB，私有驻留最大 258.7 MiB。报告：`.tmp/memory-benchmark/linux-reviewed-2026-12-15T00-13-43-521Z.json`。PSS 两项通过，RSS 静置仍超标；不是所有口径均通过。此轮只重跑整树主用例，未重跑独立启动/可见 Agent 两项，前文对应数字为修改前版本数据。

先前相关 Node 回归 268 项通过，`npm run typecheck` 和 `git diff --check` 通过。随后提取 `idleMemoryTrim.ts` 与 `runtimeStopReclaim.ts`，文件体积门禁恢复（index 4899 <= 4903，Coordinator 2151 <= 2162），拆分相关 222 项回归通过；分块换页又加入恢复交互/退出取消与逐块空闲复查，40 项后台回收单测通过。`advisedBytes` 仅表示内核接受建议的字节量，不代表实测释放；无空闲 swap（Size <= Used）不触发换页。最新取消保护版本未重新做 Linux 整树复测，前述 Linux 数值属于此前版本。

Windows 真实 72 小时长测已于 2026-12-15 08:50:45（UTC+8）进入基准，配置 4320 分钟、12 条合成会话 × 40 轮、mock RPC，不是在线模型并发。首份检查点 08:51:35 已完成 24 次切换，工作集峰值 931.5 MiB，页面错误 0。状态为 running/incomplete，尚未达成多日验收。中途证据持续更新到 `.tmp/memory-benchmark/windows-soak72h-progress.json`，每轮或每 60 秒落盘；只有最终断言通过才标 completed 并提供 finalReportPath。不得把中途未超预算当作完成72小时证据；电脑休眠、重启或测试异常可能中断。长测已启动，不代表防休眠设置已开启。

## 72h 尝试中断（最终状态覆盖此前运行中快照）

上述 windows-soak72h 于 2026-12-15 09:53:35（UTC+8）在 62.8 分钟/2694 次切换后失败，原因是采样器启动 PowerShell/CIM 报 CLR HRESULT 80004005；shell 最终退出码 1。检查点状态 failed/incomplete，已观察峰值工作集 1012.8 MiB、页面错误 0，未进入最终静置回收，既不是72小时通过也不能据此断定内存超标。最后值498.4MiB不是静置阶段，不能作400MiB验收。保留原失败检查点，不重写或扣减旧数据；目前没有运行中的72h任务。任何后续重试必须另用标签，从零计时，不拼接这62.8分钟。

冷缓存随后已接到既有五分钟 `useIdleSessionReclaim` 定时 tick：仅 sweep 过期高亮/过程事实条目，不新增定时器，不清空未过期条目或当前组件持有对象；31项缓存/idle sweep 行为测试、类型检查与测试规范通过。此版本未做整树内存复测，释放引用不等于实测RSS/PSS降幅。

## 定时释放的装配验证与范围

定时释放不是尚未实现项：`index.ts` 启动 `startIdleMemoryTrim` 并注册退出清理；`backgroundTrim.ts` 每 30 秒检查，基础交互静置 30 秒后还需持续满足 idle 两分钟，按 15 分钟冷却执行。`tests/idleMemoryTrim.test.mjs` 实际转译执行装配模块，验证已有/新窗口监听、输入重置、Agent/音频/加载保护、Windows进程筛选与Unix仅主进程、退出解绑；8 项装配行为与 40 项回收逻辑共 48 项通过，类型检查与测试规范通过。fake Electron/libc 的行为验证不等于真实释放量；实际内存效果以此前整树报告及进行中的浸泡测试分别判定。

2026-12-15 09:44:03（UTC+8）已有检查点：运行 53.3 分钟、2292 次切换/191 轮，工作集峰值 1012.8 MiB，最后值 984.8 MiB，页面错误 0，仍 running/incomplete。该快照没有越过 1024 MiB，但剩余余量 11.2 MiB；最终静置回收阶段未到，不能据此通过400MiB静置或72h验收。当前基准保持原进程边界；后续采样源码增加了排除根进程祖先与测试runner的规则，同时保留真正marker孤儿后代，21项相关行为测试通过。这些新规则尚未进入当前运行，禁止追溯扣减现有数字。

## 长测版本与新增冷缓存改动的隔离

正在运行的 Windows 72h 使用 `outMtime=2026-12-15T00:50:41.236Z` 的构建；后续源码没有重建到该实例。2026-12-15 09:15:55（UTC+8）检查点显示运行 25.2 分钟、1092 次切换/91 轮，峰值工作集 999.6 MiB，最后值 983 MiB，页面错误 0；状态 running/incomplete，不是最终通过。最新进度以检查点文件为准，本段只是已观察快照。

长测启动后另增加两处源码级冷缓存上限：`agentCodeTokenCache.ts` 8 MiB 估算容量/200 条/LRU/15 分钟惰性 TTL；`sessionProcessFactsCache.ts` 4 MiB 估算容量/8 会话/LRU/10 分钟惰性 TTL。单条超预算不缓存，不新增常驻定时器，不修改可见组件持有内容；分别有 9 和 14 项行为测试，含相关轨迹契约共 33 项测试通过，类型检查与测试规范通过。这些容量是估算预算而非已测得的 PSS/工作集降幅；两处改动均未被当前 Windows 长测覆盖，也未做 Linux/macOS 整树 A/B，不能用已有峰值为新缓存改动背书。

## 第三轮构建边界与缓存独立实测（2026-12-15）

第二轮在启动采样时将合法的 Windows PID 0 判错，未取得有效样本。第三轮 `windows-soak72h-retry3` 使用修复后的采样器与祖先排除规则，10:52:37 UTC+8 从零开始。`electron.vite.main.mjs` 只构建 main/preload；`out/main/index.js` 时间为 2026-12-15T02:34:27.198Z，而 `out/renderer/index.html` 为 2026-12-14T21:40:27.238Z，早于 `useIdleSessionReclaim.ts` 2026-12-15T01:50:58.250Z 的修改。**第三轮不可用于证明新渲染缓存收益**。下一轮必须完整构建 renderer 后核验产物。

独立 Node 24.23.0 对照：两组各 3 个独立进程，都加载当前两个缓存模块。旧组用两个 Map 模拟旧策略在未溢出时的保留行为；新组实际调用 cacheTokens/rememberProcessFacts。合成 180 个高亮块（每块 80 行 × 16 个 64 字节 ASCII token）和 8 个会话（每会话 120 个事件，每条 detail 为 6000 字节 ASCII），填充时没有额外 UI 引用。空载、填充、扫描后三个测量点各显式 GC 两次，取 heapUsed 相对空载增量。填充后三次旧组为 34.52/34.51/34.52 MiB，新组均为 7.60 MiB，保留条目 180/8 → 38/2。手动传入未来 16 分钟的时间调用两个 sweep，旧组 34.52/34.51/34.51 MiB，新组均为 0.10 MiB、0/0 条。仅是缓存独占引用下的可达堆对照；不是真实等待、自动定时触发、Electron RSS/PSS、Windows 工作集或在线 Agent 数据，不能从整树峰值中扣减。

## Windows 定时器与真实工作集（独立探针）

Windows Node v24.23.0 独立进程分配并填充 64 MiB（每字节 37），保持引用，不手工 GC。生产 `startBackgroundTrim` 使用真实时钟，注入固定 idle、仅自身 PID、由真实 Koffi 加载的 `windowsWorkingSetTrim`，回调前后用 `process.memoryUsage.rss()` 测量。前四个 30 秒样本均 124.99 MiB；150.055 秒触发时 125.00 → 0.57 MiB，5 秒后 3.92 MiB（较触发前低 121.08 MiB）。逐字节读取全部 67,108,864 字节正确，读完工作集回升至 74.88 MiB。此项绕过 Electron 输入/状态装配，不代表真实应用只有 3.92 MiB 或提交量降低，恢复会重新载入驻留页。

历史整树报告以最后一次切换样本为起点、回收阶段 3 个样本最大值为终点：`ref35` Windows WorkingSet 834.8 → 244.4 MiB（下降 590.4）；`linux-reviewed` WSLg 软件渲染＋swap 下 PSS 528.6 → 385.4（下降 143.2），RSS 879.1 → 707.2（下降 171.9，仍超标）。这段区间同时关闭 13 个标签并静置，不能将全部差值归因于某个 API 或新缓存。

## Windows 定时回收三进程对照（非 Electron）

独立观察进程每秒定向读 6 个自建 PID 的 GetProcessMemoryInfo.WorkingSetSize，不计观察进程。两组各 1 个 Node 父进程和 2 个子进程，每个持有并填充 48 MiB（字节 73）。两组都用生产 startBackgroundTrim 真实时钟、固定 idle，PID 列表仅本组 3 个；试验组调用 windowsWorkingSetTrim，对照组回调不执行原生回收。分别于 150.404、150.438 秒结束首次定时回调。147.59/148.60/149.61 秒两组总和每次均为 314.57 MiB；155.66/156.67/157.68 秒试验组每次 3.71 MiB，对照组每次 314.58 MiB。两组均在回调后约 12 秒逐字节读回验证成功。试验组驻留下降 310.86 MiB；两组都低于 400 MiB 起点，不能据此证明超预算的实际 Electron 客户端回落到 400 MiB，也不是释放了 310.86 MiB 的提交量。

## 双 Pi 离线并发（非 Electron）

`node scripts/benchmark-pi-concurrent.mjs --turns=2000`：2 个 Pi 1.10.0 独立进程各恢复 6000 条消息，17 个共同存活采样点，合计工作集最高 310.8 MiB（两次读取间隔 0.2 ms），内容校验通过。`.tmp/memory-benchmark/pi-concurrent-2026-12-15T03-11-35Z.json`。这不是在线模型并发，不与客户端历史峰值相加。

## 完整渲染构建后的 Windows 复测

第三轮在36.3分钟/1510次切换后因PowerShell进程表读取失败终止：峰值980.3MiB，漏采1次，状态failed/incomplete，未完成72h或静置回收；原检查点保留。随后实际运行完整 `electron-vite build`，main/preload/renderer均构建成功，renderer入口 `out/renderer/assets/index-CP_DQgB3.js` 的sha256为 `78db7844c626484231250a3726cbfab1e84cf4575f83a71e9845f79a06830e26`，mtime为2026-12-15T03:30:27.728Z。本地渲染产物预检通过，26项预检/报告测试通过；mtime和入口hash只用于构建身份记录，不覆盖所有动态chunk。

该完整构建串行跑完3项Windows E2E，退出码0：12会话×40轮，36次切换最高919.9MiB；关闭13个Tab自动回收后3点最大270.1MiB；可见Agent静置最高278.0MiB并可恢复历史；启动静置最高153.2MiB。报告 `.tmp/memory-benchmark/windows-full-cache-2026-12-15T03-35-13-480Z.json`。这次覆盖最新渲染缓存清理，但不是新旧缓存整树A/B，因此不能归因降幅；短测通过不替代多日浸泡。截至本次复测结束，没有运行中的72h基准。

## Windows 原生采样长测（正在运行）

高频PowerShell/CIM已替换为Toolhelp32快照获取pid/ppid/name，GetProcessMemoryInfo读取目标树的WorkingSetSize与PrivateUsage；app.getAppMetrics补入Chromium进程。31项原生采样/重试/树选择测试通过，本机自身快照工作集97,914,880字节、Node RSS98,172,928字节（比值0.9974），快照＋读取16ms。失败不以0放行，句柄finally关闭。**Toolhelp没有命令行，Windows marker孤儿兜底不覆盖**；元数据明确orphanCoverage=not-covered与app-metric补助，不得与旧覆盖直接作降幅归因。

`windows-native72h` 使用完整渲染产物，于2026-12-15 12:09:19（UTC+8）从零开始4320分钟基准。首个已读检查点12:10:31显示1.2分钟、108次切换、峰值965.6MiB、114/114采样成功、0漏采/重试/页面错误。状态running/incomplete。证据 `.tmp/memory-benchmark/windows-native72h-progress.json`；前面“无运行中72h”是启动前历史状态。当前不能认定多日稳定性通过；macOS、无swap裸机Linux、在线Agent并发仍缺实测，Linux原RSS静置仍未达400MiB。

## 2026-12-15 后续失败定位与实验

原生长测检查点2026-12-15T05:51:58.771Z：102.7分钟、10128次切换、峰值1110.0MiB，最近1092.7MiB，10134/10134采样成功、零漏采/重试，仍running/incomplete。活跃预算已确定失败，后续即便回落也不能抹掉峰值。只读目标树快照（04:44:21Z，主PID28272，启动04:09:17Z吻合）：主进程272.4MiB、GPU311.4MiB、renderer301.4MiB；不是单个冷缓存足以解释全部驻留。

独立完整构建的软件渲染候选15分钟/1368次切换，Electron确认accelerated=false、gpu_compositing=disabled_software；最大1092.7MiB，活跃失败，关闭13标签后自动回收3点最大289.9MiB，静置通过；1381次采样零漏采。报告 `.tmp/memory-benchmark/sw15-2026-12-15T05-45-04-293Z.json`，退出1。实验与原长测共享机器，不作严格A/B收益归因；软件渲染不能单独解决预算。独立构建/链接/源码副本已清理，仅保留报告。Windows软件渲染仍显式opt-in，默认硬件加速未变。

新增实验性 `PIDECK_MAIN_PRESSURE_TRIM=1`（默认关闭，仅Windows）：每30秒检查主进程RSS≥192MiB，连续两次满足且所有Agent明确idle、窗口无加载/音频才允许只trim主进程，5分钟冷却，执行前复核安全状态；不碰renderer/GPU、不杀Agent。18项策略/装配测试与typecheck通过；尚无Electron整树收益证据。该策略只归还驻留页，不减少commit，可能引入缺页开销，不能声称根因已修复。现有正在运行的长测不包含该新模块。


### 思考流段重绑定的无界保留（2026-12-15）

检查 renderer 会话生命周期时发现，`agents:thinking` 用新 thinking id 替换 live id 时，旧 `streamingThinkingByIdAtom` 条目和 atomFamily 实例不会释放；主进程 `liveStreamChannel` 可在流中重绑定段 id，旧段因而可能永远不等到 done/history 交接。修复位于 `src/renderer/src/atoms/session-atoms.ts`：新 id 认领时仅释放同 session 的旧段并 dispose family；detach 时清该 session 所有残留段。History 文本仍作为 live 条目缺失时的展示回退；draft 和 pending requests 不动。

`tests/thinkingSupersedeRelease.test.mjs` 验证1000次更换后每 session最多一条、跨 session 同 id 安全、detach 清理不串会话、1000次三会话交替后总条目3且草稿/待答保留。复跑相关10个测试文件：全部通过（约12.3秒）。这是**对象数量有界的源码/单测证据**，不等于工作集下降证据；条目文字通常KB级，不声称解释数百MiB的树占用。当前72h进程仍运行旧 renderer，不能在其运行时覆盖构建。最近检查点2026-12-15T08:10:16.829Z为241分钟/23256次切换、峰值1184.6MiB、最近1160.4MiB、23262次采样零漏采，状态running/incomplete；修复尚未进入任何 Electron 整树复测。

## GitHub Actions 手动入口

文件：`.github/workflows/memory-benchmark.yml`。只有 `workflow_dispatch`，默认不跑，不随 push/PR 触发。入口页面：仓库 Actions → `Memory benchmark (manual)` → Run workflow；或用 `gh workflow run memory-benchmark.yml -f label=manual -f linux=true -f macos=true -f windows=false`。

覆盖范围：

- Linux `ubuntu-latest`：矩阵 `default` / `software`，两者都先 `sudo swapoff -a` 并校验 `/proc/swaps` 只剩表头，关不掉直接失败（不会把带 swap 的结果标成 no-swap）。软件渲染通过 `PIDECK_SOFTWARE_RENDERING=1` 开启；无 swap 时 `MADV_PAGEOUT` 路径不会启用，因此这一档隔离的是「无 swap + 关 GPU 加速」，不包含页回收。
- macOS `macos-latest`：只跑原生默认渲染。产品代码在 Linux/Windows 消费 `PIDECK_SOFTWARE_RENDERING`（`src/main/index.ts`），本工作流不伪造 macOS software 档。
- Windows `windows-latest`：默认不跑，需勾选 `windows=true`。

构建只覆盖基准运行所需：`build:packages`、五个原生 sidecar（xue-index/session-index/file-index/session-store/remote-sftp）、`build:fast`（electron-vite）。不跑全量 `npm run build`、不打包。Linux 额外安装 xvfb/GTK 依赖并修正 `chrome-sandbox` 的 root+4755 权限；Electron 以 `xvfb-run -a` 启动。

输入项：`label`、`sessions`、`turns`、`loops`、`soak_minutes`。`soak_minutes` 在 hosted 上**硬上限 300**，超过直接失败；job `timeout-minutes: 330`，低于 GitHub hosted 6 小时上限。报告以 artifact 上传（`.tmp/memory-benchmark/*.json`，保留 14 天）。

读报告时先看 `meta.gate.primaryBasis`、`meta.swap`、`meta.softwareRendering` 和 `phases[].gateMetric`：Linux 主门禁是 PSS；`checks.legacyRssActiveUnderTarget` / `legacyRssReclaimUnderTarget` 以及打印表的 `legacy-rss` 列用**同一阈值**保留旧 RSS 结果，但只是信息列，Linux 上不得用 RSS 通过替换 PSS 未通过。macOS 主门禁为 RSS，与 legacy 列同源，表里标 `(same)`；Windows 主门禁为 WorkingSet，legacy 列仍是 RSS 信息列，两者不可互换。

当前只完成入口与单元验证，**尚未实际触发该 workflow**；真实 runner 的无 swap、xvfb、macOS 窗口服务和 Windows 可选档都需要真机跑过才算验证。

## 72 小时 soak（仅本地）

hosted runner 不跑长测。72 小时（4320 分钟）在本机执行，先按上面的「复测」构建最小产物，然后：

```bash
# Linux / macOS（终端保持前台，或自行接 nohup + 日志）
PIDECK_MEMORY_BENCHMARK=1 \
PIDECK_MEMORY_BENCHMARK_LABEL=soak72h \
PIDECK_MEMORY_BENCHMARK_SOAK_MINUTES=4320 \
PIDECK_MEMORY_BENCHMARK_SESSIONS=16 \
PIDECK_MEMORY_BENCHMARK_TURNS=40 \
PIDECK_MEMORY_BENCHMARK_LOOPS=3 \
PIDECK_MEMORY_DIAGNOSTICS=0 \
node node_modules/@playwright/test/cli.js test e2e/memory-process-tree-benchmark.spec.ts --workers=1 --trace=off
```

```powershell
# Windows PowerShell
$env:PIDECK_MEMORY_BENCHMARK="1"
$env:PIDECK_MEMORY_BENCHMARK_LABEL="soak72h"
$env:PIDECK_MEMORY_BENCHMARK_SOAK_MINUTES="4320"
$env:PIDECK_MEMORY_BENCHMARK_SESSIONS="16"
$env:PIDECK_MEMORY_BENCHMARK_TURNS="40"
$env:PIDECK_MEMORY_BENCHMARK_LOOPS="3"
$env:PIDECK_MEMORY_DIAGNOSTICS="0"
node node_modules/@playwright/test/cli.js test e2e/memory-process-tree-benchmark.spec.ts --workers=1 --trace=off
```

运行条件与注意事项：

- `SOAK_MINUTES=4320` 时 Playwright 单测超时自动放宽到 `(15 + 4320)` 分钟；不要额外设 `--timeout` 压小。
- 机器必须全程不休眠、不锁屏挂起：macOS `caffeinate -dimsu`，Linux 可用 `systemd-inhibit --what=idle:sleep`，Windows 关闭睡眠并保持电源计划。
- 这是单机持续切换，报告只代表该机器的 CPU/内存/swap/驱动组合；不要外推到所有 Linux 或 macOS。
- 报告仍在 `.tmp/memory-benchmark/`；长测只保留数值序列与整树最高点明细（`SOAK_MINUTES >= 120` 时 `config.perSwitchPoints=false`，不再逐切换点写 `points`），但 72 小时仍会持续增长，预留磁盘并监控进程自身 RSS。
- 判定口径与短基准一致：Linux PSS 主门禁 + 同阈值 RSS 信息列；macOS/Windows 分别 RSS/WorkingSet。

本次未运行 72 小时 soak，也未在真实裸机 Linux/macOS 上运行 benchmark；仅验证入口、报告计算与单元测试。

## 2026-12-26 启动按需加载与 sidecar 延迟预热（未整树复测）

- 主进程可选依赖按需加载：`cloudSync` 的 S3 / WebDAV adapter 改为工厂内动态 import（工厂改为 async），`acpElicitationForm` 的 `@agentclientprotocol/sdk` 改为 `createRequire(__filename)` 惰性加载（保持 request 同步语义），`tar` 在 DSH runtime/plugin 解包路径动态 import。本机 Node 24.19 测量入口原先会顶层 require 的 10 个外部包合计约 238ms、RSS 50.3→106.5 MiB（纯 Node 对照，不是 Electron 整树降幅）；`npm run build:main` 后 `out/main/index.js` 顶层 require 已不再包含 `@agentclientprotocol/sdk`、`@aws-sdk/client-s3`、`@smithy/node-http-handler`、`webdav`，并拆出 `S3ObjectStorage-*.js` / `WebDAVObjectStorage-*.js` 动态 chunk。
- Go sidecar 预热延后（`src/main/startup/sidecarWarmup.ts`）：session-store 从 whenReady 立即预热改为约 10s 后（仍每次现读 `sessionStoreEnabled`），session-index 从 5s 改为约 15s 后、且到点再解析 roots；session-index 首次搜索的按需 `warmup(roots)` 保留。新增 `tests/sidecarWarmup.test.mjs` 覆盖延迟错峰、设置现读、空 roots 与错误收口。
- 渲染层 Markdown 栈（`MarkdownStream.tsx` → `MarkdownStreamImpl.tsx`）：入口改为 `React.lazy + Suspense` 按首次正文渲染拉取实现，Suspense 占位保留原文与 `data-markdown-pending`（避免零高度占位/导出空白），局部 ErrorBoundary 在 chunk 两次读取失败时降级纯文本，避免冒泡到根错误页触发整页 reload。构建对照：首屏 HTML JS preload 合计 12,421,865 → 10,713,755 字节（-1.63 MiB，-13.7%）；但 `FileDiffViewer` / `ScratchPadPanel` 仍静态 import `rehype-katex`/`remark-*`，`markdownPlainText` 仍静态 import `remark-parse`/`unified`，所以 `vendor-markdown` 1.7 MiB 仍被首屏 modulepreload，**未宣称整块移除**。
- 以上改动已通过 `npm run typecheck` 与相关单测（ACP elicitation、cloudSync adapter、DSH tar/plugin、Markdown 源契约、sidecar warmup）；尚无本轮改动后的 Electron 整树或长测数据，需按上文复测命令重新取证据。

## 2026-12-27 实机归因与进一步内存治理（未整树复测）

### 实机归因（用户实例诊断 CSV + 真实 ACP 归档 + 独立 Node 复现）

- **`@streamdown/code` 无界高亮缓存 + 多 Shiki 实例**：`node_modules/@streamdown/code/dist/index.js` 使用无上限 `Map` 永久保留所有流式代码块 token，且按 `(lang, themes)` 创建多个 `Highlighter`。本机 Node `--expose-gc` 独立复现（10 个代码块 × 40 个流式步、最终文本合计 250 KB、2× GC 后）：`heapUsed` 6.3 → 247.1 MiB（净留存 **+240.8 MiB**）。
- **渲染端会话缓存保护过宽与 `meta` 漏算**：`reclaimIdleSessionStateAtom` 此前无条件保护全部 `sessionTabIdsAtom`（含不可见、无活跃运行时的旧 Tab）；`estimateSessionCacheEntryBytes` 此前只统计 `text` / `thinking` / `images.data`，忽略 `message.meta`。真实 ACP 归档（`94f43539*.json`）单条 `edit` 工具消息的 `meta.args.{oldText,newText}` 达 1.46 MB，导致 8 MB 会话被按 KB 级估算并绕过 64 MB 关闭预算。
- **ACP 80ms 全量数组 IPC 广播**：`AcpUpdatePipeline.flushMessages` 此前不发 `upsertFrom` 增量，流式期间每 80ms 全量序列化 `all.slice(windowStart)`。
- **一次性常驻助手进程**：`EnhancePromptService`（`pi-enhance-host.mjs`）和 `windowsToastHost`（PowerShell + WinRT）首次使用后常驻至应用退出。
- **首屏 `vendor-markdown` 静态引用**：`SurfaceComponents.tsx`（`katex.min.css`、`stripMarkdown`）、`FileDiffViewer.tsx`、`ScratchPadPanel.tsx`、`FavoritesPage.tsx` → `FavoritesWorkspace.tsx` 及 `TurnRow` / `SessionMessageTimeline` / `useMessageContextMenu` 仍把 `vendor-markdown`（1.75 MB JS + 26.6 KB KaTeX CSS）拉入 `out/renderer/index.html` preload。

### 改动摘要

- **共享补全侧车池 + 低内存 V8 旗标 + 通知宿主常驻与工作集回收（A 方案演进）**：原「10/15 分钟闲置退出」调研后撤回——`windowsToastHost` 退出会让已改写为 `foreground` 的旧通知丢失会话跳转且每次重启重新跑 `Add-Type`/`csc.exe`；`pi-enhance-host.mjs` 在本机冷缓存 `import` 实测达 20.5s（历史日志 5.5–25.1s）且 `suggest` 调用间隔 ≥10 分钟占 37%–91%。改为：
  - 新增 `src/main/pi/enhance/EnhanceHostPool.ts`：5 个命名空间仍保留各自独立的 `EnhancePromptService` 单飞道/取消/systemPrompt，底层按启动指纹共享 1 个常驻 `pi-enhance-host.mjs`（指纹切换时忙旧进程 `draining` 排空自退）；`pi-enhance-host.mjs` 增加 `refreshLocalConfig` 串行单飞与等待者引用计数取消。Node 运行时统一补齐 `--optimize-for-size --max-semi-space-size=1`（非 Node 如 bun 不注入；本机实测热态 Private Commit **159.6–163.0 → 96.0–97.6 MB**，-40%，`K32EmptyWorkingSet` 后 WS **0.0–0.3 MB**，热启动仅 +53 ms）。
  - `windowsToastHost.ts` 恢复常驻并导出 `getWindowsToastHostIdlePid()`（本机实测 `K32EmptyWorkingSet` 后 WS **85.2 → 2.1–2.4 MB**，通知中心点击零退化）。
  - `idleMemoryTrim.ts` 新增 Windows 可选 `listExtraPids`，在空闲回收时把通知宿主与空闲补全侧车 PID 一并交给 `K32EmptyWorkingSet`。
- **Bounded 单例 Shiki 插件（B1）**：新增 `src/renderer/src/components/session/markdown/boundedCodePlugin.ts` 替换 `MarkdownStreamImpl.tsx` 的 `@streamdown/code`：单一共享 `Highlighter` 按需加载语言/主题；token 缓存改为 LRU（120 条 / 8 MiB 估算预算 / 15 分钟 TTL，单条超预算不缓存，key 附加 FNV-1a 校验）；零依赖注册表 `streamdownCodeCacheSweep.ts` 接入既有 `useIdleSessionReclaim` 5 分钟 sweep，不把 `shiki` 拉进首屏。
- **后台闲置 Tab 回收与 `meta` 计字节（B2/B3）**：`sessionVisibility.ts` 导出 `getVisibleSessionIds()` 由 `useIdleSessionReclaim` 传入；`reclaimIdleSessionStateAtom` 改为只保护聚焦会话、当前可见分屏、活跃/绑定运行时以及无磁盘副本的 `noSession` 打开 Tab；`estimateSessionCacheEntryBytes` 增加有界浅层 `meta` 字符串估算（无 `meta` 零额外开销）。
- **ACP 增量 `upsertFrom`（B4）**：`AcpUpdatePipeline.flushMessages` 跟踪 `lastFlushedMessages` / `lastFlushedWindowStart`，非强制且长度不缩时跳过未变化 flush 或仅发送 `upsertFrom` 尾部切片（`force: true` 与 `replay` 仍全量校准）；`AcpChannelToPiEvents` 在收到不含 `user` 的增量尾部切片时保留同回合游标。
- **移除首屏 `vendor-markdown` 预载（D）**：KaTeX CSS 移至 `MarkdownStreamImpl.tsx`；`FileDiffViewer` / `ScratchPadPanel` 改用 `preset="file-preview" | "scratch-pad"`（插件实现位于 lazy chunk 内的 `markdownPresets.ts`）；复制纯文本改用按需加载的 `stripMarkdownAsync.ts`；`FavoritesPage.tsx` 懒加载 `FavoritesWorkspace.tsx`。

### 验证与边界

- `npx electron-vite build`：主/预加载/渲染构建成功；`out/renderer/index.html` 中已不再包含 `vendor-markdown-*.js` 与 `vendor-markdown-*.css`（仅留在 `__vite__mapDeps` 动态加载表），首屏 HTML JS 预载合计 **10,713,755 → 8,987,364 字节（-1.65 MiB，-16.1%）**。
- `npm run typecheck`、`check:hooks`、`check:ipc-wiring`、`check:file-size`、`check:test-shape`、`check:format` 及上述相关单测（详见收尾汇报）全部通过。
- **未整树复测**：本轮改动尚无新的 Electron 长跑/进程树内存采样报告，实际 RSS/私有提交降幅需按上文复测命令重新取证；未改动任何用户设置（如 `developerDiagnostics`、`idleAgentKeepCount`、`standbyRuntimeEnabled`）。

