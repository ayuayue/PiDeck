/**
 * F3 · IPC 通道快照守卫（TEST-PLAN §F3，6 例，锚定数字见 TEST-PLAN §0）。
 *
 * src/shared/ipc.ts 的 ipcChannels 常量表是全部 IPC 通道的唯一来源；本测试把它的
 * 规模与形状锚定为快照（TOTAL 通道 / PREFIX 前缀 / 排序摘要），同文件里另有 agentEventTags
 * （8 个 Agent 内部事件标签，**不是** IPC 通道）单独锚定。快照变更只允许显式发生
 * 且附领域正当理由——本轮（T4 契约层）任何快照红 = 违例。
 *
 * 2026-10-18 远端合并显式刷新（678 → 743，+65 通道，均附领域正当理由）：
 *   远端开发面 39 条 remote:*（SSH 主机/项目/文件/会话/信任/模型探测）；
 *   远端 Git 面 21 条 git:*（status/log/commit/refs/diff/compare/init/branch/recovery/fetch/push/pull/cancel-reads）；
 *   远端会话归档 3 条 sessions:*（unarchive/delete/answerDelete archived remote）；
 *   远端终端输出 ACK 1 条 terminal:acknowledge；
 *   以上 64 条为远端特性通道，另 1 条为 dev 并行演进通道（dev 已到 679）。
 * 2026-10-16 显式刷新（+4 通道，均附领域正当理由）：
 *   yaoPromptsDbState / yaoPromptsDbRetry（#2 提示词库 db 远程化：下载进度与重试）
 *   sessionsSearchContent（#3 跨会话正文全文搜索：session-index sidecar）
 *   skillHubInstallProgress（技能商店安装进度：spawn 流式解析推送）
 * 2026-10-17 显式刷新（+1 通道，附领域正当理由）：
 *   filesSearchContent（工作区文件内容检索：Go file-index sidecar；未就绪/不可用返回 null）
 * 2026-10-18 显式刷新（+1 通道，附领域正当理由）：
 *   sessionsSearchInSession（会话内查找：session-index sidecar 的 search-session）
 * 2026-10-19 显式刷新：hostPluginsInstallGitHub（从 GitHub 仓库安装宿主插件，并行改动）+1；
 *   下线 GUI 扩展桥与插件开发支持 −5（sessionsBridgeEvent / sessionsBridgeResync /
 *   pluginDevStatus / pluginDevWriteGuide / pluginDevCopyDemo），`plugin-dev` 前缀随之消失（84 → 83）。
 * 2026-10-21 合并刷新：selectionToolResize（划词浮窗折叠 / 展开高度上报）入场，同时下线
 *   sessionsCatalogReadOutlineTitle 与 sessionsCatalogReadDshSystemPrompt（轨迹索引 preview 与事实读取取代），净 −2 → 700。
 * 2026-10-23 刷新（+5）：favoritesList / favoritesAdd / favoritesRemove（收藏功能提交 f3075f08c 漏刷快照，
 *   favorites 前缀随入场 → 88）+ agentProfilesReorder / favoritesReorder（智能体与收藏列表拖拽排序，
 *   入参为完整 id 顺序，主进程剔除未知 id 后落盘）。
 * 2026-10-24 刷新（+1）：favoritesRemoveMany（收藏批量删除：一次 IPC、一次写盘，未知 id 忽略）→ 706，前缀数不变。
 * 2026-10-24 合并刷新：并入上游 26de030fc 的 configDiscoverExternalAgents / configResolveExternalAgentKey
 *   （导入本机其他 Agent 工具的供应商配置，origin 707）+ 本地 favoritesRemoveMany → 708，前缀数仍 88。
 * 2026-10-23 刷新（+3）：wallpaperEnginePickDir / wallpaperEngineList / wallpaperEngineSelect
 *   （Wallpaper Engine 视频壁纸：选工坊目录 / 列出视频条目 / 校验选中条目），新增 wallpaper-engine 前缀 → 711 / 89。
 * 2026-10-26 语义拆分（总数不变，仅换表）：agentsRuntimeState / agentsState / agentsMessage /
 *   agentsLog / agentsThinking / agentsTextStream / agentsNotice / agentsUiRequest 这 8 个从来不走 IPC，
 *   只作为 emitSessionRuntimeEvent 的 sourceChannel 标签（preload 里根本不存在）——
 *   它们会让「三处同步」失去机械可判定性，因此迁到 agentEventTags；ipcChannels 711 → 703，
 *   agents 前缀因 agentsRpcLog 仍在而保留（前缀数仍 89）。新增 npm run check:ipc-wiring 守两张表边界。
 * 刷新方式：entries.map(([k, v]) => `${k}=${v}`).sort().join("\n") 重算 sha256，写入 CHANNEL_DIGEST。
 * 2026-11-01 刷新（+1）：hostPluginsMarketSearch（插件市场双源搜索：官方收录 registry.json +
 *   GitHub topic:pideck-plugin 全网搜索，提交 3a64d7aeb），host-plugins 前缀早已存在，前缀数仍 91。
 * 2026-11-02 合并刷新（+12）：agentMemory 域入场，agent-memory 前缀同时进入清单；
 *   ipcChannels 796→808，前缀 91→92。通道总数仍与 check:ipc-wiring 一致。
 * 2026-11-02 SFTP-0 刷新（+3）：remoteProjectTransfer{Start,Cancel,Event} 入场；
 *   ipcChannels 808→811，remote 前缀已存在，前缀数仍 92。
 * 2026-11-03 合并刷新（+3）：codebuddySessions 的 start/answer/cancel 入场；
 *   ipcChannels 811→814，新增 codebuddy 前缀，前缀数 92→93。
 * 2026-11-03 SFTP-2 刷新（-3）：legacy remoteProjectTransfer{Start,Cancel,Event} 下线；
 *   ipcChannels 814→811，remote 前缀仍存在，前缀数仍 93。
 * 2026-11-04 本地 dev 集成刷新（+32）：CloudSyncManager 的 cloud-sync 域入场，
 *   ipcChannels 811→843，新增 cloud-sync 前缀，前缀数 93→94。
 * 2026-11-04 上游刷新（净 +1）：WSL 目录浏览（Wave 0，提交 0f91282e4）退役 projects:add-wsl，
 *   新增 projects:list-wsl-directory / projects:add-wsl-path → 815，projects 前缀已存在，前缀数仍 93。
 * 2026-11-07 合并刷新（+1）：上面两条并轨后 ipcChannels 843→844、前缀仍 94（无新增前缀）。
 * 2026-11-07 兼容壳下线（-3）：git:remote-repos / remote-log / remote-compare 删除，
 *   ipcChannels 844→842，git 前缀 62→59，前缀数仍 94。
 * 2026-11-07 兼容壳下线（-1）：files:search 旧形状删除（调用方一律用 files:search-page），
 *   ipcChannels 842→841，前缀数仍 94。
 * 2026-11-07 兼容壳下线（-6）：remote:project-entry-stat / file-create / directory-create /
 *   entry-rename / entry-delete / project-search 删除（renderer 已全走公共 files:*），
 *   ipcChannels 841→835，前缀数仍 94。
 * 2026-11-07 rebind 向导（+4）：remote:rebind-plan / answer / describe / resume，
 *   ipcChannels 835→839，前缀数仍 94（remote 前缀已存在）。
 * 2026-11-07 P1-2（+1）：files:move-to（单源移动到目标全路径），ipcChannels 839→840。
 * 2026-11-08 合并 origin/dev（+4）：linked-sessions 域入场（+4 通道），ipcChannels 840→844，
 *   前缀数 94→95；git 前缀仍 59（兼容壳下线未被远端改回）。
 * 2026-11-07 刷新（+1）：agentMemoryDeleteEntries（记忆条目批量删除，一次 IPC 按落盘文件分组写入，
 *   提交 483a52dfe 漏刷快照）→ 816，agent-memory 前缀已存在，前缀数仍 93。
 * 2026-11-08 刷新（+4）：关联会话（子对话，host-boundaries 例外九）linked-sessions:snapshot/answer/archive/changed
 *   → 820，新增 linked-sessions 前缀，前缀数 93→94。
 * #520 安全分享：HEAD b5d559fd1 的实际基线已是 847（旧快照 844 滞后）；新增
 *   sessions:share-prepare / share-save / share-release 三条 → 850，前缀仍 95。
 * 2026-11-10 Pi 环境（+1）：config:get-raw（源文件页统一读取，本机/WSL 回原文、ssh 回脱敏快照）
 *   ipcChannels 850→851，前缀数仍 95（config 前缀已存在）。
 * 2026-11-16 #546 分诊账本（+2）：gtd:state-get / gtd:state-patch（读全量意图水位 / 写单个会话水位），
 *   ipcChannels 851→853，新增 gtd 前缀（95→96）；渲染面是 sessions.gtdState / sessions.gtdPatch。
 * 2026-11-18 远端 Git 面板对齐（helper 1.32.0，+6，855 → 861；git 前缀 59 → 65，前缀总数不变）：
 *   gitRemoteStagedDiff（暂存区 diff，AI 摘要的远端输入）、gitRemoteWatchRefs / gitRemoteUnwatchRefs
 *   （`.git` 目录族订阅，只标脏）、gitRecoveryList / gitRecoveryRestore / gitRecoveryDrop（本机可还原丢弃）。
 * 2026-11-19 远端 MCP（+1）：remote:pi-mcp（配置快照/保存 + 主机上的 pi mcp list/logout），
 *   ipcChannels 855→856，前缀数仍 96（remote 前缀已存在）。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 2026-11-18 显式刷新（+4 通道，均附领域正当理由）：远端提交图谱写动词与本机同形——
 *   gitRemoteCherryPick / gitRemoteRevert / gitRemoteReset / gitRemoteDropCommit（git 前缀 65 → 69），
 *   每个动作一枚 main 签发、按 (窗口, 项目, 动作, 仓库) 绑定的令牌；helper 未声明能力时不签发，入口缺席。
 */
// browser:stage-html-preview 接收已读取的 HTML 内容，返回隔离浏览器的快照地址。
// 2026-12-02：原生全屏查询与状态推送入场（868→870）；撤掉全屏标题栏拖拽区，避免 Tab 点击丢失。
// 仅新增 appWindowIsFullScreen / appWindowFullScreenChanged，无旧通道删除或改值，前缀数不变。
// Merge refresh: dev's acp:tool-usage plus mobile's web:mobile-pairing (872→874).
// 2026-12-16 #737 原生 ACP 按需扫描与接入：新增 acp:sessions-scan / acp:sessions-import（874→876，前缀数仍 96）。
// 2026-12-18：web:mobile-apk 与 pi-resources:set-package-resource（876→878，前缀数仍 96）。
// 2026-12-19：sessionsUiTouch（提问卡在用户继续作答时续期 30 分钟兜底超时）入场（878→879，前缀数不变）。
// dev 另增远程电脑连接/会话流 9 条、豆包工作会话导入 2 条；#748 仅在 dev 的 889 条上增加 ui-touch。
// 2026-12-24 内置浏览器页面批注（元素检查/编号层/滚动转发/按需局部截图）入场：890→894，browser 前缀与命名空间已存在，前缀数不变。
// 2026-12-27 技能沉淀 Phase 1+3：skill-sediment:* 13 条通道入场（905→908，前缀 99 不变）。
// 2026-12-28 引导与并行分叉：pi:runtime-install-progress（启动引导实时安装进度）与
// sessions:runtime-fork-independent（独立分叉会话）入场（908→910，前缀仍 99）。
// 文件图标主题导入包（+3：listIconThemePacks / importIconThemePacks / removeIconThemePack，themes 前缀已存在 → 913，前缀仍 99）。
// 2026-12-27 技能沉淀项目级覆盖：projects:set-skill-sediment-auto 入场（913→914，projects 前缀已存在，前缀仍 99）。
// 2026-12-28 自动任务重构：automationMarkRunsRead / automationGenerateDraft / automationRewritePrompt 入场（914→917，automation 前缀已存在，前缀仍 99）。
// 2026-12-29 技能沉淀：删除单条历史记录与解除会话静音，前缀不变。
// #811 新增按时间线节点读取正文的通道。剔除此项后必须完整还原 919 项基线。
const CHANNEL_TOTAL = 920;
const PREFIX_COUNT = 99;
const CHANNEL_DIGEST = "19a467873a0ce40c5ca7f267d8d33d2f591598c96c1e77a4afc9c8ee6b1299c3";
// agentEventTags：Agent 内部事件标签（emit 的 sourceChannel），不是 IPC 通道，不进 preload。
const EVENT_TAG_TOTAL = 8;
const EVENT_TAG_DIGEST = "aab959e88353903d214ac0276ccbdc0c90a31240dabc6469b6174a902c76d44b";

const shared = loadTsCommonJs("src/shared/ipc.ts");
const ipcChannels = shared.ipcChannels;
const agentEventTags = shared.agentEventTags;
const entries = Object.entries(ipcChannels);
const values = entries.map(([, value]) => value);
const tagEntries = Object.entries(agentEventTags);
const sortedDigest = (pairs) => {
	const serialized = pairs
		.map(([key, value]) => `${key}=${value}`)
		.sort()
		.join("\n");
	return createHash("sha256").update(serialized, "utf8").digest("hex");
};

test("F3-1 通道常量总数与快照一致", () => {
	assert.equal(entries.length, CHANNEL_TOTAL);
});

test("F3-2 通道值唯一数与快照一致（无重复通道字符串）", () => {
	assert.equal(new Set(values).size, CHANNEL_TOTAL);
});

test("F3-3 全部通道值匹配 domain:action 形态", () => {
	for (const [key, value] of entries) {
		assert.match(value, /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/, `通道 ${key}=${value} 形态非法`);
	}
});

test("F3-4 key=value 排序串联 sha256 与快照摘要一致", () => {
	assert.equal(sortedDigest(entries), CHANNEL_DIGEST);
});

test("F3-8 逐批剔除新增通道后恢复 dev、#748 与历史快照", () => {
	assert.equal(ipcChannels.acpToolUsage, "acp:tool-usage");
	assert.equal(ipcChannels.webMobilePairing, "web:mobile-pairing");
	assert.equal(ipcChannels.acpSessionsScan, "acp:sessions-scan");
	assert.equal(ipcChannels.acpSessionsImport, "acp:sessions-import");
	assert.equal(ipcChannels.sessionsUiTouch, "sessions:ui-touch");
	assert.equal(ipcChannels.browserAnnotationInspect, "browser:annotation-inspect");
	assert.equal(ipcChannels.browserAnnotationSetPins, "browser:annotation-set-pins");
	assert.equal(ipcChannels.browserAnnotationScroll, "browser:annotation-scroll");
	assert.equal(ipcChannels.browserAnnotationCapture, "browser:annotation-capture");
	assert.equal(ipcChannels.sessionsRuntimeTreeRewind, "sessions:runtime-tree-rewind");
	assert.equal(ipcChannels.sessionsCatalogReadTimelineNode, "sessions:catalog-read-timeline-node");
	const prior = entries.filter(([key]) => key !== "sessionsCatalogReadTimelineNode");
	assert.equal(prior.length, 919);
	assert.equal(sortedDigest(prior), "28dbef5309076e656a1c5088f99324ac491f3a2ddf8bef645030b5330afd0214");
	const lifecycle = new Set(["skillSedimentDeleteProposal", "skillSedimentUnmuteAll"]);
	assert.equal(sortedDigest(prior.filter(([key]) => !lifecycle.has(key))), "6af25ea5f8ee1815f7431c43ab939eeaf9bc4d766f86d1a111a4d6481be68292");
	const skillSedimentKeys = new Set([
		"skillSedimentStatus",
		"skillSedimentList",
		"skillSedimentTrigger",
		"skillSedimentMaterialize",
		"skillSedimentApprove",
		"skillSedimentDismiss",
		...lifecycle,
		"skillSedimentCancel",
		"skillSedimentResetCooldown",
		"skillSedimentListManaged",
		"skillSedimentArchive",
		"skillSedimentRestore",
		"skillSedimentProposeFromMemory",
		"skillSedimentChanged",
	]);
	for (const key of skillSedimentKeys) assert.ok(ipcChannels[key]?.startsWith("skill-sediment:"), key);
	const annotationKeys = new Set(["browserAnnotationInspect", "browserAnnotationSetPins", "browserAnnotationScroll", "browserAnnotationCapture"]);
	assert.equal(ipcChannels.listIconThemePacks, "themes:icon-packs-list");
	assert.equal(ipcChannels.importIconThemePacks, "themes:icon-packs-import");
	assert.equal(ipcChannels.removeIconThemePack, "themes:icon-packs-remove");
	assert.equal(ipcChannels.automationMarkRunsRead, "automation:mark-runs-read");
	assert.equal(ipcChannels.automationGenerateDraft, "automation:generate-draft");
	assert.equal(ipcChannels.automationRewritePrompt, "automation:rewrite-prompt");
	const extraKeys = new Set([
		...annotationKeys,
		...skillSedimentKeys,
		"sessionsRuntimeTreeRewind",
		"sessionsRuntimeForkIndependent",
		"piRuntimeInstallProgress",
		"listIconThemePacks",
		"importIconThemePacks",
		"removeIconThemePack",
		"projectsSetSkillSedimentAuto",
		"automationMarkRunsRead",
		"automationGenerateDraft",
		"automationRewritePrompt",
	]);
	const dev = prior.filter(([key]) => key !== "sessionsUiTouch" && !extraKeys.has(key));
	assert.equal(dev.length, 889);
	assert.equal(sortedDigest(dev), "a9d92f84609040241d9c5d26b43cfd8a3f17066018c7fcaa1f4dfe46c0090386");

	const devAdditions = {
		list: "remote-computers:list",
		pair: "remote-computers:pair",
		remove: "remote-computers:remove",
		state: "remote-computers:state",
		messages: "remote-computers:messages",
		prompt: "remote-computers:prompt",
		streamOpen: "remote-computers:stream-open",
		streamClose: "remote-computers:stream-close",
		streamEvent: "remote-computers:stream-event",
		doubaoworkSessionsScan: "doubaowork-sessions:scan",
		doubaoworkSessionsImport: "doubaowork-sessions:import",
	};
	for (const [key, value] of Object.entries(devAdditions)) assert.equal(ipcChannels[key], value, key);
	const pr = prior.filter(([key]) => !Object.hasOwn(devAdditions, key) && !extraKeys.has(key));
	assert.equal(pr.length, 879);
	assert.equal(new Set(pr.map(([, value]) => value.split(":")[0])).size, 96);
	assert.equal(sortedDigest(pr), "cab77c5ec7cec6239bdaa8c48f23fe5fb19f310b5361230a4db4368d3c9959ea");
	const withoutUiTouch = pr.filter(([key]) => key !== "sessionsUiTouch");
	assert.equal(withoutUiTouch.length, 878);
	assert.equal(sortedDigest(withoutUiTouch), "537431f4d11a2fe54b20416637d7ecebf313e219d35315ceed9c2ce7d56aa815");
	assert.equal(ipcChannels.webMobileApk, "web:mobile-apk");
	assert.equal(ipcChannels.piResourcesSetPackageResource, "pi-resources:set-package-resource");
	const withoutNew = withoutUiTouch.filter(([key]) => key !== "webMobileApk" && key !== "piResourcesSetPackageResource");
	assert.equal(withoutNew.length, 876);
	assert.equal(sortedDigest(withoutNew), "f9c68e34b2aefb7d5dcf0c2215d2849699ba9d8a2aa65842867dc3a9df0a8ece");
	const withoutAcpImport = withoutNew.filter(([key]) => key !== "acpSessionsScan" && key !== "acpSessionsImport");
	assert.equal(withoutAcpImport.length, 874);
	assert.equal(sortedDigest(withoutAcpImport), "2a995d38851f83eb430ef8c5bef89e09334385d3ffce077b645174f54e85b633");
	const withoutMobile = withoutAcpImport.filter(([key]) => key !== "webMobilePairing");
	assert.equal(withoutMobile.length, 873);
	assert.equal(sortedDigest(withoutMobile), "a6e5cde0bfddeeb06942af604e869b827bccde0d7be3e2a04d14676109a43b17");
	const baseline = withoutMobile.filter(([key]) => key !== "acpToolUsage");
	assert.equal(baseline.length, 872);
	assert.equal(sortedDigest(baseline), "cb32d32bddedd743376c6089f61152882a69efc2fa205ef64eeb966bfcd70d29");
});

test("F3-7 agentEventTags 单独锚定：8 个标签 + 摘要（与 ipcChannels 不重叠）", () => {
	assert.equal(tagEntries.length, EVENT_TAG_TOTAL);
	assert.equal(sortedDigest(tagEntries), EVENT_TAG_DIGEST);
	const channelValues = new Set(values);
	for (const [key, value] of tagEntries) assert.ok(!channelValues.has(value), `事件标签 ${key}=${value} 与 IPC 通道同名`);
});

test("F3-5 锚点抽查：appGetChannel=update:get-channel、sessionsRuntimeEvent=sessions:runtime-event、git=69、enhance=3", () => {
	assert.equal(ipcChannels.appGetChannel, "update:get-channel");
	assert.equal(ipcChannels.sessionsRuntimeEvent, "sessions:runtime-event");
	assert.equal(ipcChannels.appWindowIsFullScreen, "app:window-is-full-screen");
	assert.equal(ipcChannels.appWindowFullScreenChanged, "app:window-full-screen-changed");
	const countByPrefix = (prefix) => values.filter((value) => value.startsWith(`${prefix}:`)).length;
	assert.equal(countByPrefix("git"), 69);
	assert.equal(countByPrefix("enhance"), 3);
});

test(`F3-6 通道域前缀种类 === ${PREFIX_COUNT}`, () => {
	const prefixes = new Set(values.map((value) => value.split(":")[0]));
	assert.equal(prefixes.size, PREFIX_COUNT);
});
