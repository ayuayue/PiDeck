/**
 * F8 · preload 暴露面快照守卫（TEST-PLAN §F8，6 例=4 正+2 负）。
 *
 * 捕获 src/preload/index.ts 经 contextBridge 实际暴露的 piDesktop API，对
 * 87 命名空间清单与每命名空间方法清单做 sha256 快照（A10：暴露面零变化），
 * 并核对数量锚点（sessions 124 / config 56 / git 71 / app 34）与订阅形态。
 * 摘要来源：T7 只读探针实测（2026-10-14；2026-10-16 合并刷新随 dev 演进重算：
 * yaoPrompts 方法与 sessions.searchContent、skillHub.onInstallProgress 入场，命名空间数不变；
 * 2026-10-17 再刷新：files.searchContent（file-index 工作区文件内容检索）入场，命名空间/方法数锚点不变；
 * 2026-10-18 再刷新：sessions.searchInSession（会话内查找）入场，sessions 111→112，命名空间数不变；
 * 2026-10-19 再刷新：sessions.reloadResources（pi 热重载扩展/技能）入场，sessions 112→113；
 *   同版下线 GUI 扩展桥（sessions.sendBridgeEvent / requestBridgeResync）与插件开发支持
 *   （整份 pluginDev 命名空间 3 方法）：命名空间 70→69、sessions 113→111；
 * 2026-10-21 刷新：轨迹 S4（sessions.readOutline / readOutlineTitle 入场）+ 远端市场/划词/
 *   技能目录等改动合并：命名空间 69→73、sessions 111→114（config/git/app 不变）；
 * 2026-10-21：下线 readDshSystemPrompt 与 readOutlineTitle（轨迹事实/索引 preview 取代），114→112；
 *   同批合并 selectionTool.resize（划词浮窗折叠 / 展开高度上报）入场，命名空间数与数量锚点不变。
 * 2026-10-23 刷新：favorites 命名空间入场（收藏功能提交 f3075f08c 漏刷快照，73→74）；
 *   agentProfiles.reorder / favorites.reorder（智能体与收藏列表拖拽排序）各 +1 方法。
 * 2026-10-24 刷新：favorites.removeMany（收藏批量删除，一次 IPC 一次写盘）+1 方法；命名空间数不变。
 * 2026-10-24 合并刷新：并入上游 26de030fc 的 config.discoverExternalAgents / resolveExternalAgentKey
 *   （导入本机其他 Agent 供应商配置）；命名空间数与锚点数不变，仅方法清单摘要变化。
 * 2026-10-23：dialog.pickWallpaperEngineDir / listWallpaperEngine / selectWallpaperEngine
 *   （Wallpaper Engine 视频壁纸）各 +1 方法，命名空间数与数量锚点不变。
 * 2026-10-24 第四轮追赶 origin/dev（274 提交）：并入上游会话数据面/终端/文件管理器等改动，
 *   命名空间 77→78（新增上游域），sessions 118→116、config 48→50、git 59 不变。
 * 2026-10-31 刷新：git.refreshRemoteGitFacts（纯事实强刷：越过事实缓存，但不撤/不签授权令牌）入场，
 *   git 63→64；命名空间数与其他数量锚点不变。
 * 2026-11-01 刷新：hostPlugins.searchMarket（插件市场双源搜索，提交 3a64d7aeb）+1 方法；
 *   命名空间数与数量锚点不变，仅方法清单摘要变化。
 * 2026-11-02 合并刷新：远端 agentMemory 与本地 remoteHosts 两条并行命名空间同时入场，
 *   79→80；sessions 117 / config 52 / git 64 / app 32 不变。
 * 2026-11-02 SFTP-0 刷新：remoteTransfers（start/cancel/onEvent）入场，80→81；
 *   方法清单摘要随三方法变化，数量锚点不变。
 * 2026-11-03 刷新：codebuddySessions（CodeBuddy 会话导入，与 WorkBuddy 同一家族管线）入场，
 *   与 SFTP-0 的 remoteTransfers 并行合入后命名空间 80→82。
 *   同批把 config 锚点 52→53：上一提交 b383f3709 加了 config.getTokendancePriceTags
 *   却漏刷本快照，dev 上 F8-3 一直是红的；此处按实测暴露面刷新，未改动断言强度。
 * 2026-11-03 SFTP-1 收口：下线 remoteHosts 的三个旧上传/下载方法，任务式入口不变。
 * 2026-11-04 本地 dev 集成刷新：cloudSync 命名空间与 31 个同步/Provider 方法入场，
 *   82→83；既有 sessions/config/git/app 数量锚点不变。
 * 2026-11-04 上游刷新：WSL 目录浏览（Wave 0，提交 0f91282e4）把 projects.addWsl 换成
 *   listWslDirectory + addWslPath（净 +1 方法）；命名空间数与四个数量锚点均不变。
 * 2026-11-07 合并刷新：并轨后命名空间仍 83、sessions 117 / config 53 / git 64 / app 32 均不变，
 *   仅方法清单摘要随两条线合并后重算。
 * 2026-11-07 兼容壳下线：git.remoteRepos / remoteLog / remoteCompare 三方法移除（公共
 *   git:repos / git:history-page / git:compare-refs 已在 main 内按位置路由），git 64→61；
 *   命名空间数与其他数量锚点不变，仅方法清单摘要重算。
 * 2026-11-07 兼容壳下线（-1）：files.search 旧形状移除（调用方一律用 files.searchPage），
 *   files 21→20；命名空间数与四个数量锚点均不变。
 * 2026-11-07 兼容壳下线（-6）：remoteHosts 的 statProjectEntry / createProjectFile /
 *   createProjectDirectory / renameProjectEntry / deleteProjectEntry / searchProject 移除
 *   （renderer 已全走公共 files:*），remoteHosts 40→34；其余锚点不变。
 * 2026-11-07 rebind 向导（+4）：remoteHosts.planRebind / answerRebind / describeRebind /
 *   resumeRebind 入场，remoteHosts 34→38；命名空间数与四个数量锚点不变。
 * 2026-11-07 P1-2（+1）：files.moveTo（单源移动到目标全路径），files 20→21。
 * 2026-11-04 刷新：WSL 目录浏览（Wave 0，提交 0f91282e4）把 projects.addWsl 换成
 *   listWslDirectory + addWslPath（净 +1 方法）；命名空间数 82 与 sessions 117 / config 53 /
 *   git 64 / app 32 钓点均不变，仅方法清单摘要变化。
 * 2026-11-07 刷新：agentMemory.deleteEntries（记忆条目批量删除，提交 483a52dfe 漏刷快照）+1 方法；
 *   命名空间数 82 与 sessions 117 / config 53 / git 64 / app 32 钓点均不变。
 * 2026-11-08 刷新：关联会话（host-boundaries 例外九）新增 linkedSessions 命名空间（snapshot / answer / archive / onChanged），
 *   命名空间 82→83；sessions 117 / config 53 / git 64 / app 32 钓点均不变。
 * 2026-11-16 #546 分诊账本：sessions 新增 gtdState / gtdPatch 两法（与 catalog 子域归属同步），
 *   命名空间 84 与 config 54 / git 61 / app 32 钓点均不变。
 * 2026-11-18 远端 Git 面板对齐（git +6 方法）：remoteStagedDiff / remoteWatchRefs / remoteUnwatchRefs /
 *   localRecoveryList / localRecoveryRestore / localRecoveryDrop；git 61 → 67，命名空间数与其余锚点不变。
 * 2026-11-18 刷新：远端提交图谱写动词入场，preload 增 cherryPickRemote / revertRemote / resetRemote /
 *   dropCommitRemote（git 67 → 71）；命名空间数与其余锚点不变。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// 2026-12-27 技能沉淀（skillSediment 10 方法）与漏刷快照的 sessions.treeRewindRuntimeSession 入场。
const NS_LIST_SHA256 = "1b8de9e7e9ac0c6d041807a15938938ee3bf3a608228fbec3cb4e19f5e7d4fcd";
// #520：sessions 新增安全分享 prepare/save/release 三个方法，其他命名空间不变。
// #546：sessions 新增 gtdState / gtdPatch（GTD 分诊账本），其他命名空间不变。
// Cmd/Ctrl+W 新增 terminal.liveCount，统计当前工作区实例的存活终端；其余暴露面不变。
// 2026-12-02：app 新增 isWindowFullScreen / onWindowFullScreenChange（32→34），
// 对应原生全屏查询/推送；剔除这两方法后的摘要与旧快照一致，其余暴露面不变。
// Merge refresh: dev's acp.fetchToolUsage plus mobile settings.mobilePairing and sessions.countDiscoveredAcp.
// 2026-12-16 #737：acp 新增 scanProjectSessions / importSessions（原生 ACP 外部会话按需扫描与接入），其余命名空间不变。
// 2026-12-18：config 新增 piResourcesSetPackageResource。剔除后摘要回到上一快照。
// 2026-12-19：sessions.touchUiRequest（提问卡输入时续期兜底超时）入场，sessions 123→124。
// 2026-12-19 dev 对齐：合入 countDiscoveredAcp（归 catalog），此处回溯摘要同时刷新，方法数锚点维持 124。
// dev 新增 doubaoworkSessions（扫描/导入）和 settings 的原始配置读取、远程电脑连接与会话流。
// 2026-12-24 browser.annotation 新增 inspect / setPins / scrollAt / capture（内置浏览器批注，命名空间数不变）。
// 2026-12-27 技能沉淀项目级覆盖：projects 新增 setSkillSedimentAuto（项目三态覆盖），命名空间数与数量锚点不变。
// 2026-12-28 自动任务重构：automation 新增 markRunsRead / generateDraft / rewritePrompt，命名空间数与数量锚点不变。
const FULL_METHODS_SHA256 = "a7a918b362305a4ece9cf81ed36b4b27c76295a3808174ec738b4cbfad5f30d6";
const BEFORE_TIMELINE_SHA256 = "3c1dbd65aaa498bed8f12cef76ba1ac44b1134cfbf02ab0e0dc77ce5920a968d";
const NAMESPACE_COUNT = 88;

/** 捕获 preload 暴露的 piDesktop；null/undefined/形态不符时显式红并给诊断（F8-6 共用）。 */
function assertValidCapture(capture) {
	if (capture === null || capture === undefined) {
		throw new Error(`preload 捕获失败: capture=${String(capture)}（electron stub 未收到 exposeInMainWorld 调用，preload 顶层可能已抛错或被跳过）`);
	}
	if (typeof capture !== "object" || capture.name !== "piDesktop" || typeof capture.api !== "object" || capture.api === null) {
		throw new Error(`preload 捕获失败: 捕获物形态不符（name=${String(capture?.name)}），应 exposeInMainWorld("piDesktop", api)`);
	}
	return capture;
}

function capturePreloadApi() {
	let captured = null;
	const electronStub = {
		contextBridge: {
			exposeInMainWorld: (name, api) => (captured = { name, api }),
		},
		ipcRenderer: {
			invoke: () => Promise.resolve(undefined),
			on: () => () => {},
			once: () => {},
			removeListener: () => {},
			send: () => {},
			sendSync: () => ({}),
		},
		webUtils: { getPathForFile: () => "" },
	};
	const preloadMod = loadTsCommonJs("src/preload/index.ts", {
		stubs: { electron: electronStub },
	});
	captured = preloadMod.__pideckPreloadCapture ?? captured;
	return assertValidCapture(captured).api;
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const sortedKeys = (obj) => Object.keys(obj).sort();

const api = capturePreloadApi();
const namespaces = sortedKeys(api);
const priorNamespaces = namespaces.filter((ns) => ns !== "doubaoworkSessions" && ns !== "skillSediment");
const priorAllNamespaces = namespaces.filter((ns) => ns !== "skillSediment");
const annotationMethods = ["browser.annotation", "sessions.treeRewindRuntimeSession"];
const timelineMethod = "sessions.readTimelineNode";
const postDevMethods = [
	timelineMethod,
	"sessions.forkIndependentRuntimeSession",
	"pi.onRuntimeInstallProgress",
	"customThemes.listIconThemePacks",
	"customThemes.importIconThemePacks",
	"customThemes.removeIconThemePack",
	"projects.setSkillSedimentAuto",
	"automation.markRunsRead",
	"automation.generateDraft",
	"automation.rewritePrompt",
];

/** 全量与历史快照共用排序规则，只按完整方法名剔除已核对的新增项。 */
function snapshotLines(names, exclude = []) {
	return names.map((ns) => {
		const methods = sortedKeys(api[ns]).filter((method) => !exclude.includes(`${ns}.${method}`));
		return `${ns}=${methods.join(",")}`;
	});
}
const methodLines = snapshotLines(namespaces);

test(`F8-1 preload 顶层命名空间数 === ${NAMESPACE_COUNT} 且排序清单摘要零漂移`, () => {
	assert.equal(namespaces.length, NAMESPACE_COUNT, `命名空间数 ${namespaces.length} ≠ ${NAMESPACE_COUNT}`);
	assert.equal(sha256(namespaces.join(",")), NS_LIST_SHA256, "命名空间清单摘要漂移：preload 暴露面发生变化（A10 红线）");
	assert.equal(priorNamespaces.length, 86);
	assert.equal(sha256(priorNamespaces.join(",")), "6932e90a8051354deb1e881b5acea04ff47ed41ebe75747e29328b79ab4f5a77");
});

test("F8-2 逐批剔除新增方法后恢复 dev、#748 与历史快照", () => {
	for (const m of ["listIconThemePacks", "importIconThemePacks", "removeIconThemePack"]) assert.equal(typeof api.customThemes[m], "function");
	assert.equal(typeof api.projects.setSkillSedimentAuto, "function");
	assert.equal(typeof api.automation.markRunsRead, "function");
	assert.equal(typeof api.automation.generateDraft, "function");
	assert.equal(typeof api.automation.rewritePrompt, "function");
	assert.equal(sha256(methodLines.join(";")), FULL_METHODS_SHA256, "方法清单摘要漂移：任一命名空间的方法暴露面发生变化（A10 红线）");
	assert.equal(typeof api.sessions.readTimelineNode, "function");
	assert.equal(sha256(snapshotLines(namespaces, [timelineMethod]).join(";")), BEFORE_TIMELINE_SHA256);
	assert.equal(typeof api.sessions.touchUiRequest, "function");
	assert.equal(typeof api.browser?.annotation?.inspect, "function");
	assert.equal(typeof api.browser?.annotation?.setPins, "function");
	assert.equal(typeof api.browser?.annotation?.scrollAt, "function");
	assert.equal(typeof api.browser?.annotation?.capture, "function");
	assert.equal(typeof api.sessions.treeRewindRuntimeSession, "function");
	for (const method of ["status", "list", "trigger", "materialize", "approve", "dismiss", "deleteProposal", "unmuteAll", "cancel", "resetCooldown", "listManaged", "archive", "restore", "proposeFromMemory", "onChanged"]) {
		assert.equal(typeof api.skillSediment[method], "function", `skillSediment.${method}`);
	}
	assert.equal(sha256(snapshotLines(namespaces, [timelineMethod, "skillSediment.deleteProposal", "skillSediment.unmuteAll"]).join(";")), "1dffb5a178451c6acfc9c70f1829aaedd97726c98afc907f4cdfffd0d9727c7e");
	const touch = "sessions.touchUiRequest";
	assert.equal(sha256(snapshotLines(priorAllNamespaces, [...annotationMethods.slice(1), ...postDevMethods]).join(";")), "30a4d5483c771da97f1fbdae4cafd2e38a52247d931470d6eab37689d250d8b3", "仅剔除 skillSediment、treeRewind 与并行分叉/安装进度后必须回到上一快照");
	assert.equal(sha256(snapshotLines(priorAllNamespaces, [touch, ...annotationMethods, ...postDevMethods]).join(";")), "20da39c2804b34e31af6a04e6e5a013933c3c534fc409caf4aeab6b8604e09f2", "仅剔除 touch 后必须回到 dev 暴露面");
	assert.deepEqual(sortedKeys(api.doubaoworkSessions), ["import", "scan"]);
	assert.equal(typeof api.doubaoworkSessions.scan, "function");
	assert.equal(typeof api.doubaoworkSessions.import, "function");
	const settingsAdded = ["getRaw", "remoteComputers", "pairRemoteComputer", "removeRemoteComputer", "remoteComputerState", "remoteComputerMessages", "remoteComputerPrompt", "openRemoteComputerStream", "closeRemoteComputerStream", "onRemoteComputerStream"];
	for (const method of settingsAdded) assert.equal(typeof api.settings[method], "function", `settings.${method}`);
	const devMethods = settingsAdded.map((method) => `settings.${method}`);
	const previousDigest = (exclude) => sha256(snapshotLines(priorNamespaces, [...devMethods, ...annotationMethods, ...postDevMethods, ...exclude]).join(";"));
	assert.equal(typeof api.acp.fetchToolUsage, "function");
	assert.equal(typeof api.acp.scanProjectSessions, "function");
	assert.equal(typeof api.acp.importSessions, "function");
	assert.equal(typeof api.settings.mobilePairing, "function");
	const added = ["config.piResourcesSetPackageResource", "settings.mobileApk", "settings.pendingMobilePairingApproval", "settings.answerMobilePairingApproval", "settings.onMobilePairingApproval", "settings.onMobilePairingApprovalDismiss"];
	assert.equal(typeof api.config.piResourcesSetPackageResource, "function");
	assert.equal(typeof api.settings.mobileApk, "function");
	// 每一代都同时验证 #748 带 touch 的快照和 dev 原有的不带 touch 的快照。
	const checkBaseline = (exclude, withTouch, withoutTouch) => {
		assert.equal(previousDigest(exclude), withTouch);
		assert.equal(previousDigest([...exclude, touch]), withoutTouch);
	};
	checkBaseline([], "b5413cd37897c6a0d4ab022c56c91cd9ad370441434566f39c0251f6c36caccf", "830ccf68c728a641bd24bdd12b9e1ebc4d692c29bf5f675e1a030a08f4280304");
	checkBaseline(added, "5093b88ea70c2c4c4be920a7c9f8112fe0fcffe8e751ff6bd54818a52ababf42", "2b300fce71c257e878a4b3fd94a2a8104d8cf1807d410327cd6f9a3f25c82512");
	const acpImport = [...added, "acp.scanProjectSessions", "acp.importSessions"];
	checkBaseline(acpImport, "985b3fa71ceb1a26943be747a9b769f4498135f2db19055e78995399ad23c747", "06a3c604a49570da13dc01eb5a1ceee11226f07e915cbf762932fe098660ae59");
	const mobile = [...acpImport, "settings.mobilePairing"];
	checkBaseline(mobile, "c8a629d183ae5e98fbed96d1014c9c6aabc64cfe6287b462c095edc0646fbfab", "9e1905242dcaf409c33bc76a55fc4a298b6e5d2416cf1b81a37f8c0c11f4f67f");
	checkBaseline([...mobile, "acp.fetchToolUsage"], "919a40a6e389c3881073153758523d8e89a6762156e9863141c5fe3795fa4ba8", "f7e3f67023d4b640dfef2e572b1310940fa0634615f44cda1c664de0f6e175bf");
});

test("F8-3 数量锚点：sessions 127 / config 56 / git 71 / app 34", () => {
	assert.equal(Object.keys(api.sessions).length, 127, "sessions 方法数漂移");
	assert.equal(Object.keys(api.config).length, 56, "config 方法数漂移");
	assert.equal(Object.keys(api.git).length, 71, "git 方法数漂移");
	assert.equal(Object.keys(api.app).length, 34, "app 方法数漂移");
});

test("F8-4 订阅形态：全部 on* 方法调用返回退订函数", () => {
	const subscriptionNames = [];
	for (const ns of namespaces) {
		for (const method of Object.keys(api[ns])) {
			// 只认 on* 前缀：watch* 里 git.watchRefs 是返回 Promise<string> 的 watch 句柄请求（配对 unwatchRefs），不是事件订阅。
			if (/^on[A-Z]/.test(method)) subscriptionNames.push(`${ns}.${method}`);
		}
	}
	assert.ok(subscriptionNames.length >= 40, `订阅方法数 ${subscriptionNames.length} 异常缩水`);
	for (const qualified of subscriptionNames) {
		const [ns, method] = qualified.split(".");
		const unsubscribe = api[ns][method](() => {});
		assert.equal(typeof unsubscribe, "function", `${qualified} 必须返回退订函数`);
	}
});

test("F8-5[负] 摘要灵敏度：任一命名空间/方法变动必破 F8-1/F8-2 摘要", () => {
	const droppedNs = namespaces.slice(1);
	assert.notEqual(sha256(droppedNs.join(",")), NS_LIST_SHA256, "删任一命名空间后摘要必须变化");
	const tampered = methodLines.slice();
	tampered[0] = tampered[0].split("=")[0] + "=" + sortedKeys(api[namespaces[0]]).slice(1).join(",");
	assert.notEqual(sha256(tampered.join(";")), FULL_METHODS_SHA256, "删任一方法后摘要必须变化");
	const renamed = methodLines.map((line, index) => (index === 0 ? line.replace("=", "=rogueExtra,") : line));
	assert.notEqual(sha256(renamed.join(";")), FULL_METHODS_SHA256, "增任一方法后摘要必须变化");
});

test("F8-6[负] 捕获物 null/undefined/形态不符 → 显式红并诊断", () => {
	assert.throws(() => assertValidCapture(null), /preload 捕获失败: capture=null/);
	assert.throws(() => assertValidCapture(undefined), /preload 捕获失败: capture=undefined/);
	assert.throws(() => assertValidCapture({ name: "other", api: {} }), /preload 捕获失败: 捕获物形态不符/);
	assert.throws(() => assertValidCapture({ name: "piDesktop" }), /preload 捕获失败: 捕获物形态不符/);
	assert.equal(assertValidCapture({ name: "piDesktop", api: { a: {} } }).name, "piDesktop");
});
