# 时间线分片审查与能力对照

本轮基线 dev 280a5c55b，状态：集成验证中。#793 保留为集成对照，不把整包净差异当作可合入分片。按相邻提交的新增与删除行数之和控制每片不超过 1,500 行。各片在明确的前置版本上构建，不以全集成结果代替分片验证。

| 迁移顺序 | 不变的能力 | 重新验收的条件 |
|---|---|---|
| 编译器 | 应用保持严格类型检查，旧测试仍能转译生产模块 | 分开调用 TypeScript 7 编译器和旧版 JS API；在干净依赖树验证类型、测试、构建，不能靠跳过检查兼容。 |
| 渲染与打包 | 相同数据的节点身份、工具数、选择区、阅读锚点及应用启动能力 | 分别核对 React 与 Jotai 更新、Vite 构建、Electron 原生依赖及 Playwright 实机结果。锁文件用 npm 11 生成，不能修改其他工作树的依赖。 |
| 回归与发布 | 已有会话只读、已有设置生效、未挂载的内容可寻址 | 在隔离目录执行下方矩阵，分清源码、解包和远端运行的版本与证据。任一分片不通过，保留前一可复验点。 |

| 跨分片验收主题 | 继承能力 | 本轮反例与验收门禁 |
|---|---|---|
| SCHED | 离窗取消、旧响应拒绝、最多八个并发 | 换向时可见项先于预取；缩减预算不释放在途槽位；缓存按字节淘汰但保留阅读窗口。对照重建模型和延迟响应测试。 |
| LAYOUT | 复用设置源、全宽滚动、正文与输入同列 | 60/75/91/100% × 窄宽窗口 × 缩放；切换字体、折叠、面板、动效及代码换行后检查实际边界与锚点。误差均小于 1 CSS px。 |
| REPLAY | 四份隔离会话、不动源文件 | 确定性微滚、反转、翻页、跳转、重挂、并发写入；检查身份、顺序、计数、空洞和位移。与下方规模门禁分别报告。 |

交付链：DEP → DSH → CI。时间线：INDEX → READ → ROWS → VIEW → TREE → STATE → UI。CI 不改业务代码，时间线分片复用已验证的交付链。回退单个末端分片时撤销对应提交，若有后继必须先逆序撤销后继。切勿单独移除已被后续片使用的运行时依赖。

- ROWS 连同无状态行组件和翻页意图一起验证半开区间边界；VIEW 负责实际测量与唯一位置提交。每个需求队列最多同时执行 8 次读取，离窗取消未发任务，已发 IPC 结算前仍占槽位，过代响应不发布。延迟 96 个请求、换向 100 次后应只派发当前窗口的新任务。
- READ 测读取契约；跨层的 sessionTimelinePageProjection 与 groupMessages 放在 TREE，与它实际加载的投影器一起验证。批注清单沿用 dev 的临时弹层标记；关闭即卸载，新增与保存仍受 maxAnnotations 限制。

## 交付链与时间线分开审

| 分片 | 必须保留的能力 | 变化、反例与门禁 |
|---|---|---|
| DEP | 应用启动时 proper-lockfile 能找到文件系统适配器 | 在生产依赖里明确 graceful-fs ^4.2.11。dev 已锁定同一个 4.2.11（ISC），满足 proper-lockfile 的 ^4.2.4；不升级间接版本。避免打包时把它当作无主依赖裁掉。核对锁文件、生产依赖解析和 ASAR，需人工审查。 |
| DSH | Windows 临时目录长短路径都能启动离线运行时 | 加载前规范化真实路径，避免两份模块符号。ASAR 内路径不走 realpath。运行 DSH host 测试及 release-core DSH 用例。 |
| CI | 只校验交付包，不改变产品逻辑 | 单独审查 workflow、ASAR 检查及其反例。完整归档接受；缺 graceful-fs、lockfile 实现或 retry 清单要拒绝。PR 不上传安装包。安装验证只在隔离 CI runner；本机只解包验证，不安装。 |

先审查 DEP / DSH，再审查 CI。CI 在时间线接入前也要能独立运行，不依赖尚不存在的 spec。确认保护路径没有与产品代码混合、没有二进制上传后，再提交会触发 Windows 构建的时间线片。

## 时间线能力对照

| 顺序 | 旧能力与保持项 | 新边界与最小验证 |
|---|---|---|
| INDEX | 冷索引、增量索引、旧快照可恢复 | Go 仅返回有界索引页。运行 native/session-store 的 go test ./... 及 sessionStoreService 测试；覆盖分页、截断、旧快照和大表。 |
| READ | 跳转、分支、压缩、编辑、图片和工具总数不依赖当前页 | 文件范围、角色、节点代际和正文绑定同一快照。sessionHistoryReader、sessionTimelineNodeReads、sessionTimelinePageProjection、sessionTimelineNodeIpc 与 agentHistoryRuntimeOwnership：旧压缩后普通追加可读，新编辑或换枝要失效。 |
| ROWS | 旧顺序、子树展开状态和阅读位置 | 只根据节点身份投影；不访问 DOM 或读取正文。timelineVisibleRows、timelineRowGeometry、timelineTurnBranch：空树、嵌套折叠、估高修正和丢页不能混作折叠。 |
| VIEW | 翻页、跳转、滚动和跟底 | 唯一视口提交范围和位置。timelineNodeDemand 与 flat-timeline-viewport：乱序返回不能复活；滚动事件到达前先重绘正文再折叠，必须回父标题。独立 Electron fixture 断言子进程 HOME、USERPROFILE、userData、sessionData 均隔离。 |
| TREE | 工具标题、思考、正文和已结束回复 | 索引计数与挂载量分离，按需读取并退役窗口外请求。timelineToolBranch 与 timelineStoredToolRows 核对跨游标、未加载区间、长组和增量结果与重建结果相同。 |
| STATE | 双向翻页、实时追加、切换与过期拒绝 | 提交时保留可见行与接缝，游标取自实际保留区间；请求发起时读取版本，不能在返回时改绑新版。sessionAtoms、timelinePageOwnership、reconcileRuns、toolCallComponents 验证正反例。 |
| UI | 本地 Pi 活动和结束会话都能搜索、滚动、折叠、展开和切回 | 默认接入单视口；保留 SSH、其他后端、多选兼容路径。运行 stored-history-timeline-pilot、running-session-scroll、timeline-live-scale、四份隔离回放和整包冒烟。只显示“✓ read”不算正文。 |

## 集成后的补充检查

- CARET、REGRESSION、CATALOG、MEASURE：输入光标与反向选区、长正文卸载与重挂、模型目录和打包版本、切回首帧和追加位移。
- SURFACE、FOCUS、LONG：回复操作和浮动提问计入同一视口；菜单与划选使用当前内容列。区分运行中的关闭确认与空闲后的焦点恢复。长回答用挂载观察器和大纲交叉检查，不能要求滚出屏幕的提问仍在 DOM 里。
- IDENTITY、REGRESSION22、MOBILE：工具完成后保留语义动词、原始名称与参数。文件用例先选文件面板。移动端检查退出菜单后键盘回焦，以及用户已点入输入框时不被抢焦。
- WIDTH、TOOL_LABEL：渲染真实视口检查宽度只在内容列生效；滚轮和刻度跳转用例同时检查可访问名称与工具原名。恢复锚点比较使用小于 1 CSS px 的门槛。

## 合入与回退

- 各片独立检查净 diff、格式、类型、单元测试与上述领域门禁；提交后执行 node scripts/prGate.mjs --pr 编号。人工复核不等于自动放行。不得因总集成测试通过而略过分片测试。
- 集成验收覆盖 100、1,000、10,000、100,000 轮，后者含 5 GB / 10 GB，单轮 10,000 次工具调用。交错持续写入、换向、跳转和重挂。额外位移须小于 1 CSS px，主动折叠回到祖先标题。记录输入字节、追加量、挂载量、交互阶段工作集和滚轮到两帧延迟。采样不是全生命周期内存证明。
- 若失败，先停止后续片。UI 可用渲染 URL 参数 storedHistoryPilot=0 临时回退。已合入的关联片逆序 revert；不能单独撤掉运行中仍被依赖的 IPC、索引或启动依赖。不得重写用户 JSONL，不把私人回放材料提交到仓库。
