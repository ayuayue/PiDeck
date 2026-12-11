# 性能审计：renderer 压缩评估

## 结论

不保留 `renderer.build.minify: "esbuild"` / `renderer.esbuild.keepNames` 改动。压缩产物明显减少，但该收益仅属 renderer 文件体积，且没有证明其带来更快启动或交互；现有三次 built 测量启动和文件抽屉反而较慢。`keepNames` 会额外保留/恢复函数和类名，和缩减体积目标相抵，且不提供可测的用户收益。运行时压缩通常改变函数名/堆栈可读性；保留名称也不能保证压缩前后 `Function.name` 等边界行为完全等价。因此在缺少跨关键场景回归覆盖及有意义性能收益的情况下，安全选择是恢复默认配置。

这不是声称压缩不安全或性能必然退化，而是当前证据不足以将其作为生产优化。保留了仅显式启用的性能审计 E2E、产物报告工具及其单测；默认 E2E 不运行审计。

## 环境与方法

- 平台：Windows 11（`win32`），x64。
- 硬件：Intel Core Ultra 5 225H，14 个逻辑 CPU；31 GiB RAM。
- 三组 built baseline、三组 built after；另有一个 packaged 单次样本。内存为 Electron `app.getAppMetrics()` 进程集合 working set 求和，不是整个系统或外部子进程 RSS。交互时间通过 Playwright 计时；E2E 使用屏幕外窗口，关闭后台节流。测试工程创建 1200 个小文件，抽屉实际挂载 200 行。
- 产物大小比较来自 Windows 解包目录的逻辑文件字节数，并非磁盘分配大小或安装包下载体积。
- 审计命令：`PIDECK_PERFORMANCE_AUDIT=1 PIDECK_PERFORMANCE_LABEL=baseline npx playwright test e2e/performance-audit.spec.ts --repeat-each=3`；after 使用 `PIDECK_PERFORMANCE_LABEL=after` 重跑；汇总使用 `node scripts/analyze-performance-audit.mjs .tmp/performance-audit baseline after`。实际采样前需分别构建 baseline/after 对应配置，并准备相同的隔离 E2E 用户数据；`PIDEK_E2E_EXECUTABLE_PATH`（项目 fixture 使用的变量名）可指定打包程序。审计用例的 package mode 检测也使用此变量。
- 产物比对：`node scripts/performance-artifact-report.mjs <解包目录>`。

## 结果

| 指标 | baseline | 压缩后 | 变化 |
|---|---:|---:|---:|
| Built ready 中位数 | 2696 ms | 2945 ms | +9.2%（变慢）|
| 项目/抽屉中位数 | 349 ms | 370 ms | +6.0%（变慢）|
| 设置打开中位数 | 545 ms | 535 ms | -1.8% |
| Idle 进程工作集和 | 796.68 MiB | 787.01 MiB | -1.2% |
| Idle renderer JS heap | 45.20 MiB | 48.07 MiB | +6.4% |
| 解包产物总字节 | 382,673,809 | 371,622,587 | -2.9% |
| `app.asar` | 75,875,759 | 64,824,537 | -14.6% |
| renderer 输出目录 | 34,269,858 | 23,218,728 | -32.2% |

两组 built 均仅 3 次，启动值区间 baseline 2640–3014ms、after 2831–3247ms，存在明显抖动，不能据此归因配置。桌面 Electron 原生运行时（主体可执行文件）不受 renderer 压缩影响；renderer 体积降低约 11MB，但整个解包目录只减少约 11MB，远非 100 倍改善。packaged 只有 1 次、不能与 built 基准直接比较，也不能用于推断生产性能。

## 测量局限与语义

计时从 E2E 页面/选择器等待及自动化交互构成，受进程调度、缓存、后台任务及固定等待影响；没有随机交叉 ABBA 次序、足够重复数或置信区间。E2E ready 不等于冷启动到用户可交互；Windows `workingSetSize` 易受共享页/回收影响。Heap 的读数是 JS 堆而非总内存，并非压缩代码会直接缩减堆的证明。压缩会剥除注释/空白并改写标识符、堆栈帧；`Function.name`、依赖反射或按名字识别的逻辑可能受影响。esbuild `keepNames` 用兼容性辅助逻辑尽量保留名称，但可能增加字节，并不能恢复源码堆栈或覆盖所有名称观测行为。

配置核对：项目锁定 Vite 7.3.5 / electron-vite 4。虽然 Vite 通用文档描述默认 minifier，但本地 electron-vite 的 renderer production 配置明确把 `minify` 设为 `false`（`node_modules/electron-vite/dist/chunks/lib-ClgyQuZx.js`）；故候选配置 `minify: "esbuild"` 确实启用 renderer 压缩。`keepNames` 是 esbuild 编译选项，作用于所配置的 renderer 编译，不是 Electron/V8 的运行时优化开关。文档入口：[electron-vite 配置](https://electron-vite.org/config/)、[Vite 7 build options](https://v7.vite.dev/config/build-options.html)、[esbuild keep names](https://esbuild.github.io/api/#keep-names)。

## 本轮延续（进程归因与语音设备唤醒优化）

本轮保留 renderer 默认 minify 设置，仅增加性能 E2E 的进程身份字段（`name`、`serviceName`、`creationTime`），并使用相同隔离 profile、工作负载/阶段做前后采样。性能改动只在 renderer 输出；交错复验固定 main/preload 构建，分别保存优化前 renderer 输出并恢复，与候选 renderer 构成交替的 built 测量。顺序为 before / after / after / before / before / after（各 3 轮），原始数据 `.tmp/performance-audit/interleaved-before-{1,2,3}-0.json` 与 `interleaved-after-{1,2,3}-0.json`；初始带进程身份探索轮次为 `identity-{0,1,2}.json`。

身份数据确认：

- 优化前 settled 阶段：三轮均有 `Utility / pideck-dsh-host / node.mojom.NodeService`，working set 为 **205、269、269 MiB**。它与代码路径一致，确为安装 runtime 后启动的 DSH host；本轮没有关闭其预热，功能与首用延迟取舍保持不变。
- 优化前 settled 阶段：三轮均有 `Utility / Video Capture / video_capture.mojom.VideoCaptureService`，working set **152、151、151 MiB**。优化后 settled 阶段三轮均无此进程。对照到 renderer：`VoiceTranscriptionSettingsSection` 默认 config 的 `enabled=false`，但设备枚举 effect 原先无条件运行；调用 `navigator.mediaDevices.enumerateDevices()` 即使下拉控件不可见也会触发媒体设备服务。设置页只在语音输入打开时显示设备选择器，因此这项枚举/监听在关闭态没有用户可见用途。
- 真实 UI 回归 `e2e/voice-device-lifecycle.spec.ts` 先以默认关闭态断言媒体设备枚举次数为 0（改前红：2 次），再验证打开时枚举、设备选择可用、关闭或切走设置页后设备变化不再触发枚举；改后通过。该测试对浏览器 MediaDevices 作替身，避免依赖真实麦克风/权限；进程 E2E 前后样本另验证真实 Electron Video Capture 进程的有无。

| 交错复验三轮中位数/观察 | 优化前 | 优化后 | 解释 |
|---|---:|---:|---|
| settled `Video Capture` 进程出现次数 | 3/3 | 0/3 | 关闭语音输入的相同工作负载；计入探索/初测则为 6/6→0/6 |
| settled 进程工作集总和 | 1490.16 MiB（1490.16 / 1501.20 / 1483.40） | 1337.80 MiB（1345.52 / 1337.80 / 1327.29） | 中位数 **-152.37 MiB（-10.2%）**；单个约 151 MiB 的 Video Capture 消失是可归因量，GPU/DSH 初始化等仍影响总量 |
| DSH host working set | 268.42 / 267.77 / 272.56 MiB | 269.84 / 264.32 / 270.97 MiB | 两版本始终存在；不属于本次改动 |
| ready uptime | 2835 / 2889 / 2597 ms | 2683 / 3099 / 2617 ms | 中位数 2835→2683 ms，区间重叠；本改动发生在打开设置时，不能归因启动加速 |
| 项目+抽屉耗时 | 318 / 354 / 337 ms | 318 / 380 / 378 ms | 中位数 337→378 ms，+12.2%；本改动尚未触发，展示时序噪声，不能宣称交互整体变快 |
| 设置打开耗时 | 516 / 525 / 523 ms | 515 / 537 / 516 ms | 中位数 523→516 ms，-1.3%，区间重叠；无可证明加速 |

非交错的探索/初测三轮总 working-set 中位数 1447.70→1337.32 MiB（-7.6%），与后续交错复验方向一致，但不混进交错统计。以上是 app.getAppMetrics 的 Electron 进程工作集和，可能重复计入共享页，不是全进程树 RSS，也不含任意外部子进程。没有清 OS 文件缓存、没有对真实用户 profile 采样；不能外推长时间运行、启用语音/已授权媒体设备的 profile 或 packaged 构建，不能承诺 100 倍。


采用的小改动仅将设备枚举与 `devicechange` 监听绑定到语音输入的 `config.enabled` 生命周期。打开语音设置仍枚举，切换关闭/组件卸载会退订，重新启用重新枚举，因此不改变语音录制、设备选择、热插拔刷新功能。没有修改 DSH、用量查询、默认配置、安全设置或公共契约。100 倍目标不能由本轮证据支持。

## 本轮延续（项目会话摘要缓存命中路径）

审查 `sessionSummariesByProjectIdAtomFamily` 后发现：即便摘要缓存命中，selector 仍先对项目全部 session id 执行 `map(...).filter(...)` 创建临时数组，再逐条比较记录引用。这个命中路径的临时数组分配与排序/摘要均可避免；当前热点覆盖侧栏读取及 App/composer 的派生消费。修改以同一 ids + records 引用直接核验缓存，保持记录不可变前提下输出相同，并保留变更时重建逻辑。运行式 `tests/sessionSummariesCache.test.mjs` 和 `npm run typecheck` 通过。

局部同机微基准（Node，2,000 条会话、20,000 次缓存命中读取、7 轮交错；对照旧 map+filter 路径和新 id→record 直接核验路径）：旧路径耗时样本 649.74、431.96、480.51、526.57、613.39、618.63、621.00ms；新路径 272.64、176.46、181.16、178.13、240.10、239.16、244.89ms。中位数 **613.39→239.16ms（-61.0%）**。实测工作负载上每次命中临时数组从 2 个降为 0；20,000 次读取即少创建 40,000 个短命数组。分配数来自代码路径的确定性计数，基准计时存在 GC/运行时热身影响，且比较的是 selector 缓存命中核心而非全 React 渲染；不外推为应用整体交互提速，也不代表非命中构建更快。缓存准确性（同项目重复读取、跨项目变更稳定、实际会话更新替换摘要）由原有行为测试覆盖。

## 本轮延续（裁剪计划的重复成员扫描）

当前检查到 `planSessionCacheTrim` 由停止会话 hook 在挂载及聚焦/Tab 变化时调用，另有会话解绑路径复用；不是消息流每帧路径。缓存写入通常将 LRU 控制在 `SESSION_MESSAGE_CACHE_LIMIT = 8`，但打开中的受保护条目可超过 8，不能据常量断言实际缓存永不超限。裁剪函数按 cache 实际键数运行，先按 LRU 顺序保留现有键，再将未列入 LRU 的键按最旧追加。旧实现对每个 cache id 再扫描整个 LRU（`includes`），是可证明的重复成员检查；候选采用短 LRU（≤16）仍走 `includes`、较长 LRU 一次构造 `Set(lruIds)` 后 membership 查询，后续裁剪与产出保持原顺序/重复项语义不变。Set 仅为单次调用的临时索引，没有新增持久缓存或失效条件。

新增运行式回归测试覆盖两条成员查询路径阈值两侧（长度 16/17）、稀疏数组、重复/缺失/空 id、冻结数组、异常 limit/byte budget、输入数组修改后的重调用，并用确定种子的 1,500 组随机输入逐项对照旧算法结果。新旧基准脚本可用 `node scripts/benchmark-session-cache-trim.mjs` 在 Node 24 复现，逐轮 old/new 交错、每个规模先预热并先比对结果；常见 8 条做 9 轮×100,000 次，128 条压力规模做 9 轮×20,000 次。

本机（Node v24.22.3）一次复测中位数：8 条旧 57.84ms / 新 54.06ms（-6.5%，短路径仍执行原 `includes`，差异属于基准噪声，不能算性能收益）；128 条旧 319.22ms / 新 192.24ms（-39.8%，压力规模局部结果）。128 条仅为多开/旧缓存键的可重复压力工作负载，不是已观测到的用户常态；缓存裁剪由生命周期变化触发，非流式每帧。不能把局部压力基准等同应用提速、不能推断内存节省。新路径不持久缓存任何索引，没有失效/状态正确性影响。

复核补充：运行 `node --test tests/sessionCacheTrimPolicy.test.mjs tests/sessionSummariesCache.test.mjs` 共 5 项通过，`npm run typecheck`、相关 Biome 检查与 `git diff --check` 通过。两次独立九轮交错复测中，128 条 LRU 压力场景的耗时中位数分别为 402.48→233.71ms（-41.9%）、461.95→252.95ms（-45.2%）。脚本另用不参与计时的 Proxy 实测 LRU 元素读取次数：128 条从每次调用 8,384 次降至 256 次；8 条仍为 44→44 次，128 条缓存但仅 8 条 LRU 的对照仍为 1,004→1,004 次。后两类短路径的计时变化分别为 +0.7% / +3.6%、+1.7% / -3.0%，不将其视作收益，也未通过这些少量测量证明常态耗时严格不变。读取次数包含顺序对齐的一次遍历；计数证明重复扫描确实减少，不等于整个应用提速。可复现脚本保留在 `scripts/benchmark-session-cache-trim.mjs`，不加入默认测试计时门禁。

## 本轮延续（VirtualStack 测量 ref 生命周期）

初查 `virtual-stack.tsx`：现有 `measureRefs` 在 ref(null) 时已删除对应 key，因此普通长滚动并不是「所有历史 callback key 永久驻留」。`getItemKey` / `estimateSize` 也已有稳定 callback，virtual-core 的 `getMeasurementOptions` 确实依赖 getItemKey 引用；本轮保持这两个 callback 及测量 options 的稳定性，没有通过逐帧更换 callback、清空测量或缩减列表来回收。

真实 React 19 + 本地 `@tanstack/react-virtual` 的 headless Chromium 隔离 fixture 复现了两个具体问题（先红后绿）：

- StrictMode 的 ref(node) → ref(null) → ref(node) 重放删除缓存后，第二次 attach 未恢复原 callback；后续 render 新建 callback，旧 callback 的 detach 又删除新缓存项。200 条、首屏 12 行、10 次无关父组件更新：改前 **120 次 attach + 120 次 detach**，callback 缓存为 0；改后 **0 + 0**，缓存为 12。非 StrictMode 同一工作负载原本就是 0 + 0，改后仍然如此。改后 getKey 调用为 240 / 120 次（StrictMode 双 render / 普通模式），仅覆盖可见 JSX 行，没有逐次重算 200 条测量。
- 同 count 替换 item key 时，稳定 getItemKey 允许 virtual-core 的 measurement memo 暂存旧 `virtualItem.key`。React 若用这个旧 key、ref 却用当前 item key，就会复用本应随旧 item 卸载的 DOM；`elementsCache` 的旧 key 因仍指向 connected 节点而无法通过 null 清理。前 10 轮交替滚动、随后原位继续替换的复现里，两种模式在第 14 轮都测到 **72 个 elementsCache 条目，实际仅 12 个 DOM 行**；这些是历史 key 对同一批节点的重复引用，不是 72 个不同 DOM。改后 React 与 ref 均用当前 getKey 结果，30 轮替换两种模式的 callback / elementsCache 峰值均为 **17**（滚动中最多 17 行），结束时均为 **12**；callback 中没有旧代 key。删除旧 item 会走正常卸载，仍存在的 keyed 行重排保留原 DOM、callback 身份、局部选择状态和焦点。

生产改动仅三处：attach 时恢复自身 callback；null 只删除仍属于自己的缓存项（迟到旧 null 不淘汰同 key 的新 callback）；React 行 key 与当前 item/ref key 对齐。没有新增生产缓存，没有直接操纵 virtual-core 内部表，也未改估高、overscan、translateY、滚动或选择策略。

可复现：`npx playwright test e2e/virtual-stack-lifecycle.spec.ts`，6 个运行式用例，fixture 为 `e2e/fixtures/virtual-stack-lifecycle.{html,tsx}`。除上述计数外，还验证离屏 key 回收/返回、旧 ref 的迟到 null、重放已移除节点的真实 ResizeObserver entry 后缓存及调用数不变、虚拟→短列表及直接卸载时 callback 缓存归零。重排用例直接比较 ref 函数与 DOM 身份，并验证焦点/局部状态/scrollTop/scrollHeight；React 可对移动的 host 节点正常重放 ref，因此不将重排时所有生命周期调用强求为零。42 项相关单测（`node --test tests/rendererVirtualization.test.mjs tests/scrollContainerGuard.test.mjs`）、项目 typecheck（Windows 使用 `npm.cmd run typecheck`）、相关 Biome 检查及新增 E2E/fixture 单独 tsc 检查通过。最终标准单轮 6/6 通过、退出码 0；此前两次较长 repeat-each 尝试均在已完成 12 个断言通过的用例后触及工具 60 秒上限，未算作完整通过轮次。测试只启动/关闭自身隔离 Vite server，不依赖应用构建或运行中的应用服务，未跑全量 build。临时 Vite cache 使用系统临时目录并在 afterAll 删除。

局限：计数只对应 200 条固定行高的局部可重复工作负载，不是整 App 内存、heap、RSS 或耗时基准，也未证明所有可变高度/并发渲染场景。StrictMode 重放收益限开发模式；同 count 替换后的历史 key 回收也在关闭 StrictMode 的真实 React 模式验证。fixture 为观察私有 Map 和迟到测量会主动持有 callback/RO entry，只用于测表内条目数与调用次数，不能用它的 heap 读数推算 GC/真实节点释放量。稳定 getItemKey 下 measurement memo 本身的 key 失效策略不在本轮更改范围；本轮对齐 React item 生命周期以消除 connected DOM 的重复历史引用，未宣称重写 virtual-core 的测量缓存策略。

## 下一步

若要继续追求启动/内存收益，应先对启动阶段 CPU/主进程与 renderer 时间线、启动加载的同步 IO/模块图和动态 chunk 做采样；再针对真实热点优化，而非全局 minify。高内存阶段应调查 settled-usage 的 utility process 数量从 1 增至 3、语音/用量等后台服务及其驻留生命周期。优化须使用交错、重复、冷/热启动分层的 packaged 测量，并把 `Function.name`、错误堆栈、按名反射组件列入回归验证。
