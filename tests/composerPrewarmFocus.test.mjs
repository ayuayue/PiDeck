import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

const nodeRequire = createRequire(import.meta.url);

function compile(filePath, imports = {}, globals = {}) {
	const output = ts.transpileModule(readFileSync(filePath, "utf8"), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(output, {
		module,
		exports: module.exports,
		require: (id) => imports[id] ?? nodeRequire(id),
		Date,
		...globals,
	});
	return module.exports;
}

// 分批扩窗的纯函数（2026-11 从控制器提出）：控制器 import 它，测试里补真模块而不是 stub，
// 因为这层逻辑本身有行为测试，stub 掉等于让控制器测试跑在假实现上。
// 流式跳转仲裁的纯判定（2026-11 新增）：同样编译真模块；stub 成恒 false 会让
// 「点刻度时该忽略贴底上报」的行为测试永远绿在假实现上。
const timeline = compile("src/renderer/src/hooks/useSessionTimelineController.ts", {
	react: {},
	jotai: { atom: (value) => ({ _mockInit: value }) },
	"jotai/utils": {},
	"../atoms": {},
	"../atoms/historySeam": compile("src/renderer/src/atoms/historySeam.ts", { "../../../shared/historyIdentity": compile("src/shared/historyIdentity.ts") }),
	"./useHistoryRead": compile("src/renderer/src/hooks/useHistoryRead.ts", { react: {}, jotai: {}, "../atoms": {} }),
	// 轨道揭示（2026-10 新增）：控制器只存/取标量 atom，stub 成稳定占位即可。
	"../lib/pinTurnScroll": { animateScrollTop: () => () => undefined, pinScrollDurationMs: () => 320 },
	"../desktopApi": {},
	// 合并 origin/dev 后 controller 直接引用首屏分页函数；测试不驱动磁盘分页，给最小 stub。
	"../components/session/sessionSubagentTranscript": { readSessionFirstScreenPage: async () => ({ messages: [], hasMore: false }) },
	// 分批扩窗的纯函数（2026-11 从 controller 提出）：编译真模块而不是 stub ——
	// 这层逻辑自己有行为测试，stub 掉等于让本测试跑在假实现上。
	// 一次取页的 hook（2026-11 本片新增）：controller 在 pendingJump 分支里调它。
	// 本测试只驱动 composer 预热焦点，不驱动跳转取页，所以给「不取页」的最小 stub；
	// 缺失时 loader 会回落到以 tests/ 为基准的 nodeRequire，解析 .ts 必掉 —— 与上面两条同因。
	"../components/session/timeline/useJumpPageFetch": { useJumpPageFetch: () => () => false },
	// 流式跳转仲裁的纯判定（2026-11 新增）：同样编译真模块，别 stub 成恒 false。
	// 控制器用 t() 播报「DSH 已停止」文案，而 i18n.ts 会拉起整份字典 → 给最小 stub；
	// sessionHistoryAvailability 是纯函数（只有 type import），照 browsePin 的做法编译真模块。
	// 两个都必须在 stub 表里：缺失时 loader 回落到以 tests/ 为基准的 nodeRequire，解析 .ts 必失败。
	"../i18n": { t: (key) => key },
	// showNotice 是 Wave 1（feec43b90）从 sonner toast 迁移过来的单通道通知；拉真模块会
	// 带起 sonner 依赖，这里给最小 stub（跳转失败 toast 在控制器测试里不在断言范围）。
	"../utils/notice": { showNotice: () => undefined },
	"../utils/sessionHistoryAvailability": compile("src/renderer/src/utils/sessionHistoryAvailability.ts"),
	// 磁盘页游标归一（dev 引入）：纯函数，无内部 import，直接编译真模块。
	"../utils/sessionDiskPageCursor": compile("src/renderer/src/utils/sessionDiskPageCursor.ts"),
	"./timeline/autoExpandThreshold": { TURN_WINDOW_AUTO_EXPAND_THRESHOLD: 120, resolveAutoExpandThreshold: (h) => Math.max(120, Math.round(h * 0.4)) },
	// programmaticScrollGuard 是纯模块（无内部 import），直接编译真模块；缺这一条时 loader 会
	// 回落到以 tests/ 为基准的 nodeRequire，解析 .ts 必失败（模块已搬到 hooks/timeline）。
	"./timeline/programmaticScrollGuard": compile("src/renderer/src/hooks/timeline/programmaticScrollGuard.ts"),
	// 会话内查找落位归一（1055e794b 引入）：纯函数 + DOM 兜底，无内部 import。
	// 子代理首屏分页读取（dev 引入）：控制器只调用 readSessionFirstScreenPage，stub 成空实现。
	"../components/session/sessionSubagentTranscript": { readSessionFirstScreenPage: () => undefined },
	// 拆分出的两个域子 hook（2026-12）：本测试只用控制器导出的纯函数（surface 派生 / 锚点选择），
	// 不驱动 hook 本体；缺这两条时 loader 会回落到以 tests/ 为基准的 nodeRequire 解析 .ts 失败。
	"./session/timeline/useTimelineHistoryPaging": {},
	"./session/timeline/useTimelineScrollOwnership": {},
	// 纯策略模块（2026-12 从控制器提出：贴底判定 / 顶部补偿 / 浏览钉选择 / 首屏读盘跳过）。
	// 里面有纯函数行为用例（assert 直接打控制器导出的这些函数），编译真模块而不是 stub。
	"./session/timeline/timelineSurfacePolicy": compile("src/renderer/src/hooks/session/timeline/timelineSurfacePolicy.ts", {}),
	// SendScrollPositioner（612bb51c1 从 controller 迁出）：真实模块自身只依赖
	// ../../lib/pinTurnScroll，与 ../lib/pinTurnScroll 同名 mock 共享即可。
	"./timeline/sendScroll": compile("src/renderer/src/hooks/timeline/sendScroll.ts", {
		"../../lib/pinTurnScroll": { animateScrollTop: () => () => undefined, pinScrollDurationMs: () => 320 },
	}),
	// 磁盘分页游标（控制器把 SessionMessagePage 收敛成缓存游标）：纯函数，直接编译真模块。
	"../utils/sessionDiskPageCursor": compile("src/renderer/src/utils/sessionDiskPageCursor.ts"),
	// 宿主插件 entryId 定位的轮询计划（reveal 通道）：controller 已改为值导入，
	// 缺这一条时 loader 会回落到以 tests/ 为基准的 nodeRequire，解析 .ts 必失败。
	"./timeline/timelineRevealChannel": compile("src/renderer/src/hooks/timeline/timelineRevealChannel.ts"),
	"../components/session/timeline/historyPagePolicy": compile("src/renderer/src/components/session/timeline/historyPagePolicy.ts", {
		"./timelineTurnCount": { countUserTurns: () => 0 },
	}),
	// 跳转收敛判据（2026-11 新增）：纯函数、无内部 import，编译真模块而不是 stub ——
	// 它自己有 tests/jumpSettle.test.mjs，stub 掉会让控制器测试跑在假实现上。
	"../components/session/timeline/restoreAnchorPolicy": compile("src/renderer/src/components/session/timeline/restoreAnchorPolicy.ts"),
});

const composerController = readFileSync("src/renderer/src/hooks/useSessionComposerController.ts", "utf8");
const runtimeController = readFileSync("src/renderer/src/hooks/useSessionRuntimeController.ts", "utf8");
const composerArea = readFileSync("src/renderer/src/components/session/ComposerArea.tsx", "utf8");
const header = readFileSync("src/renderer/src/components/session/SessionHeader.tsx", "utf8");
const headerCss = readFileSync("src/renderer/src/styles/foundation.css", "utf8");

test("background runtime start is not a user-facing start", () => {
	// 输入预热会把 runtime 打成 starting，但 send 仍是 idle：不能当成「正在启动」去锁 UI。
	assert.equal(timeline.isUserFacingSessionStart("idle"), false);
	assert.equal(timeline.isUserFacingSessionStart(undefined), false);
	assert.equal(timeline.isUserFacingSessionStart("sending"), false);
	assert.equal(timeline.isUserFacingSessionStart("activating"), true);
});

test("prewarming an empty ready session does not flash the history skeleton", () => {
	const prewarm = timeline.deriveSessionSurfaceRuntime(0, "ready", "idle", "starting", undefined, true);
	assert.equal(prewarm.isLoading, false);
	assert.equal(prewarm.isStarting, false);
	assert.equal(prewarm.isBusy, false);
});

test("send activating still counts as starting, but does not replace start surface with skeleton", () => {
	// 空会话点发送：保留起始页，等首条消息上屏；不要先闪一轮骨架屏。
	const sending = timeline.deriveSessionSurfaceRuntime(0, "ready", "activating", "starting", undefined, true);
	assert.equal(sending.isStarting, true);
	assert.equal(sending.isBusy, true);
	assert.equal(sending.isLoading, false);
	assert.equal(sending.status, "starting");
});

test("composer lock follows send activating, not background runtime starting", () => {
	// 预热只创建进程，不能 setEditable(false)，否则输入一半失焦。
	assert.match(composerController, /isUserFacingSessionStart\(sendState\.status\)/);
	assert.doesNotMatch(composerController, /runtime\?\.status === "starting" \|\| sendState\.status === "activating"/);
	assert.match(composerArea, /disabled=\{composer\.isStarting\}/);
});

test("session header does not grow when agent is only prewarming", () => {
	assert.match(runtimeController, /isUserFacingSessionStart\(/);
	assert.doesNotMatch(runtimeController, /activeConversationStatus === "starting" \|\s*currentSessionSendState\.status === "activating"/);
	assert.match(header, /isStarting \? " loading"/);
	// 标题行是 h-7（28px）；loading 再写 min-height:36px 会把整栏顶高一截。
	assert.doesNotMatch(headerCss, /\.chat-header-actions\.loading \{[\s\S]*?min-height:\s*36px/);
});
