import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

/**
 * 侧栏「活动」页「最近会话」区：模型纯函数 + 组件契约。
 *
 * 背景：活动区只显示 runtime 绑定的 Agent，应用重启后活动区会空，
 * 用户找不到刚才用过的会话。于是活动行下面补一个「最近会话」（默认 10 条 + 手动加载更多）。
 * 这里守两类不变量：
 * 1. 模型规则（谁算最近、排除谁、排多少条）——纯函数，可直接断言；
 * 2. 组件契约（与 SessionTree 行样式逐字一致、分段顺序、空态与计数）——源码扫描断言。
 */

const sidebarDir = "src/renderer/src/components/sidebar/";
const activeSessionsTree = readFileSync(`${sidebarDir}ActiveSessionsTree.tsx`, "utf8");
const recentSessionsSection = readFileSync(`${sidebarDir}RecentSessionsSection.tsx`, "utf8");
const sessionTree = readFileSync(`${sidebarDir}SessionTree.tsx`, "utf8");
const foundationStyles = readFileSync("src/renderer/src/styles/foundation.css", "utf8");
const workspaceStyles = readFileSync("src/renderer/src/styles/workspace.css", "utf8");
const sidebarContent = readFileSync(`${sidebarDir}SidebarContent.tsx`, "utf8");
const appSource = rendererAppSource;
const zhCopy = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
const enCopy = readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");

const { collectActiveSessionRows, collectRecentActivityRows, resolveBoundSession } = loadTsCommonJs("src/renderer/src/components/sidebar/activitySessionsModel.ts");
const { DEFAULT_RECENT_PAGE_SIZE, DEFAULT_SESSION_PAGE_SIZE, MAX_SIDEBAR_PAGE_SIZE, canCollapseVisible, growVisibleCount, initialVisibleCount, normalizeSidebarPageSize } = loadTsCommonJs("src/shared/sidebarPaging.ts");

/** 按 `const name = "..."` 抽取类名常量：不做正则转义，避免格式改动让断言整组失效。 */
function extractStringConst(source, name) {
	const start = source.indexOf(`const ${name} =`);
	assert.notEqual(start, -1, `${name} must exist`);
	const quoteStart = source.indexOf('"', start);
	const quoteEnd = source.indexOf('";', quoteStart);
	assert.ok(quoteStart !== -1 && quoteEnd !== -1, `${name} must be a double-quoted string`);
	return source.slice(quoteStart + 1, quoteEnd);
}

// ── 测试数据工厂：只用模型真正读取的字段，其余给稳定默认值 ──────────────────
const makeProject = (id) => ({ id, name: id, path: `/code/${id}` });
const makeSession = (overrides = {}) => ({
	id: "s1",
	projectId: "p1",
	title: "会话",
	updatedAt: 1,
	source: "pi",
	environment: "local",
	status: "ready",
	filePath: "/sessions/s1.jsonl",
	...overrides,
});
const makeAgent = (overrides = {}) => ({
	id: "a1",
	projectId: "p1",
	title: "Agent",
	status: "idle",
	backend: "pi",
	createdAt: 1,
	sessionPath: undefined,
	...overrides,
});
const makeCatalog = ({ projects = ["p1"], agents = [], sessionsByProject = {}, runtimeBySessionId = {} } = {}) => ({
	projects: projects.map(makeProject),
	agents,
	sessionsByProject,
	runtimeBySessionId,
});

describe("collectActiveSessionRows（活动行收集）", () => {
	test("按 runtimeBySessionId 反查到绑定会话，并用会话更新时间排序", () => {
		const older = makeSession({ id: "old", updatedAt: 10 });
		const newer = makeSession({ id: "new", updatedAt: 99 });
		const rows = collectActiveSessionRows(
			makeCatalog({
				agents: [makeAgent({ id: "a-old", sessionPath: "/sessions/old.jsonl", createdAt: 1 }), makeAgent({ id: "a-new", sessionPath: "/sessions/new.jsonl", createdAt: 2 })],
				sessionsByProject: { p1: [older, newer] },
				runtimeBySessionId: { old: { agentId: "a-old" }, new: { agentId: "a-new" } },
			}),
		);
		// 模型在 vm 沙箱里求值，数组原型与测试不同 realm：用 join 断言顺序而非 deepEqual。
		assert.equal(rows.map((row) => row.record?.id).join(","), "new,old");
	});

	test("runtime 未绑定时回退按 sessionPath 匹配历史会话", () => {
		const bound = makeSession({ id: "s-path", updatedAt: 5, filePath: "/sessions/path.jsonl" });
		const rows = collectActiveSessionRows(makeCatalog({ agents: [makeAgent({ sessionPath: "/sessions/path.jsonl" })], sessionsByProject: { p1: [bound] }, runtimeBySessionId: {} }));
		assert.equal(rows[0]?.record?.id, "s-path");
	});

	test("无绑定会话的全新 Agent 用 createdAt 排序（排在有会话的行之后）", () => {
		const rows = collectActiveSessionRows(makeCatalog({ agents: [makeAgent({ id: "a-new-agent", createdAt: 1000, sessionPath: undefined })], sessionsByProject: { p1: [makeSession({ updatedAt: 5 })] }, runtimeBySessionId: {} }));
		// sessionPath 不匹配任何会话 => record 为空，sortAt 取 createdAt
		assert.equal(rows[0]?.record, undefined);
		assert.equal(rows[0]?.sortAt, 1000);
	});

	test("终态（error/closed）Agent 仍出现在活动行，便于从活动页重启失败会话", () => {
		const rows = collectActiveSessionRows(makeCatalog({ agents: [makeAgent({ id: "a-err", status: "error" }), makeAgent({ id: "a-closed", status: "closed" })] }));
		assert.equal(
			rows
				.map((row) => row.agent.id)
				.sort()
				.join(","),
			"a-closed,a-err",
		);
	});

	test("项目已删除但 Agent 清单未刷新时跳过该行（不渲染孤儿行）", () => {
		const rows = collectActiveSessionRows(makeCatalog({ projects: ["p1"], agents: [makeAgent({ id: "a-orphan", projectId: "gone" }), makeAgent({ id: "a-ok", projectId: "p1" })] }));
		assert.equal(rows.map((row) => row.agent.id).join(","), "a-ok");
	});
});

describe("collectRecentActivityRows（最近会话收集）", () => {
	test("默认只返回 10 条，但回传总条数供「加载更多」显示 x/y", () => {
		const sessions = Array.from({ length: 25 }, (_, index) => makeSession({ id: `s${index}` }));
		const activity = sessions.map((session, index) => ({ sessionId: session.id, at: 1000 - index }));
		const { rows, totalCount } = collectRecentActivityRows({ catalog: makeCatalog({ sessionsByProject: { p1: sessions } }), activity, activeRows: [], visibleCount: initialVisibleCount(DEFAULT_RECENT_PAGE_SIZE) });
		assert.equal(initialVisibleCount(DEFAULT_RECENT_PAGE_SIZE), 10);
		assert.equal(rows.length, 10);
		assert.equal(totalCount, 25);
		// 最近访问的排最前
		assert.equal(rows[0]?.session.id, "s0");
	});

	test("已在活动行出现的会话不会在「最近」里重复出现", () => {
		const shared = makeSession({ id: "shared" });
		const onlyHistory = makeSession({ id: "history" });
		const activeRows = collectActiveSessionRows(makeCatalog({ agents: [makeAgent({ status: "running" })], sessionsByProject: { p1: [shared] }, runtimeBySessionId: { shared: { agentId: "a1" } } }));
		const { rows } = collectRecentActivityRows({
			catalog: makeCatalog({ sessionsByProject: { p1: [shared, onlyHistory] }, runtimeBySessionId: { shared: { agentId: "a1" } } }),
			activity: [
				{ sessionId: "shared", at: 2 },
				{ sessionId: "history", at: 1 },
			],
			activeRows,
			visibleCount: 10,
		});
		assert.equal(rows.map((row) => row.session.id).join(","), "history");
	});

	test("活动行不渲染（activeRows 传空）时，运行中的会话仍出现在「最近」——否则简洁模式下会从侧栏消失", () => {
		const running = makeSession({ id: "running" });
		const catalog = makeCatalog({ agents: [makeAgent({ status: "running" })], sessionsByProject: { p1: [running] }, runtimeBySessionId: { running: { agentId: "a1" } } });
		const activity = [{ sessionId: "running", at: 1 }];
		// 标签模式（传活动行）去重后为空；简洁模式（传空）保留。两种模式因此不会一有一无。
		assert.equal(collectRecentActivityRows({ catalog, activity, activeRows: collectActiveSessionRows(catalog), visibleCount: 10 }).rows.length, 0);
		assert.equal(collectRecentActivityRows({ catalog, activity, activeRows: [], visibleCount: 10 }).rows[0]?.session.id, "running");
	});

	test("排除匿名会话与无文件且未绑定 runtime 的记录，保留 dsh / 生图 / 已绑定 runtime 的会话", () => {
		const sessions = [
			makeSession({ id: "no-session", noSession: true }),
			// 没有会话文件又不是 dsh/生图，且未绑定 runtime：sessionRecordToSummary 返回 undefined，渲染是空标题行
			makeSession({ id: "orphan", filePath: undefined, backend: "pi" }),
			makeSession({ id: "runtime-only", filePath: undefined, backend: "pi" }),
			makeSession({ id: "dsh", backend: "dsh", filePath: undefined }),
			makeSession({ id: "imagegen", backend: "imagegen", filePath: undefined }),
		];
		const activity = sessions.map((session, index) => ({ sessionId: session.id, at: 100 - index }));
		const { rows, totalCount } = collectRecentActivityRows({ catalog: makeCatalog({ sessionsByProject: { p1: sessions }, runtimeBySessionId: { "runtime-only": { agentId: "a1" } } }), activity, activeRows: [], visibleCount: 10 });
		assert.equal(rows.map((row) => row.session.id).join(","), "runtime-only,dsh,imagegen");
		assert.equal(totalCount, 3);
	});

	test("访问记录指向已删除 / 尚未扫到 catalog 的会话时跳过（不渲染空行）", () => {
		const { rows, totalCount } = collectRecentActivityRows({
			catalog: makeCatalog({ sessionsByProject: { p1: [makeSession({ id: "kept" })] } }),
			activity: [
				{ sessionId: "gone", at: 10 },
				{ sessionId: "kept", at: 5 },
			],
			activeRows: [],
			visibleCount: 10,
		});
		assert.equal(rows.map((row) => row.session.id).join(","), "kept");
		assert.equal(totalCount, 1);
	});

	test("跨项目平铺，按访问时间倒序（同时间戳保留访问记录顺序，存储被改写也兜底重排）", () => {
		const catalog = makeCatalog({
			projects: ["p1", "p2"],
			sessionsByProject: {
				p1: [makeSession({ id: "a", projectId: "p1" }), makeSession({ id: "b", projectId: "p1" })],
				p2: [makeSession({ id: "c", projectId: "p2" })],
			},
		});
		const { rows } = collectRecentActivityRows({
			catalog,
			activity: [
				{ sessionId: "a", at: 10 },
				{ sessionId: "b", at: 10 },
				{ sessionId: "c", at: 20 },
			],
			activeRows: [],
			visibleCount: 10,
		});
		assert.equal(rows.map((row) => row.session.id).join(","), "c,a,b");
		assert.equal(rows.map((row) => row.projectId).join(","), "p2,p1,p1");
		assert.equal(rows.map((row) => row.sortAt).join(","), "20,10,10");

		// 输入乱序（存储被外部改写）时仍按访问时间倒序输出
		const shuffled = collectRecentActivityRows({
			catalog,
			activity: [
				{ sessionId: "a", at: 10 },
				{ sessionId: "c", at: 20 },
				{ sessionId: "b", at: 30 },
			],
			activeRows: [],
			visibleCount: 10,
		});
		assert.equal(shuffled.rows.map((row) => row.session.id).join(","), "b,c,a");
	});

	test("visibleCount 为 0/负数时不渲染任何行", () => {
		const catalog = makeCatalog({ sessionsByProject: { p1: [makeSession({ id: "s1" })] } });
		const activity = [{ sessionId: "s1", at: 1 }];
		assert.equal(collectRecentActivityRows({ catalog, activity, activeRows: [], visibleCount: 0 }).rows.length, 0);
		assert.equal(collectRecentActivityRows({ catalog, activity, activeRows: [], visibleCount: -5 }).rows.length, 0);
	});
});

describe("growVisibleCount（加载更多）", () => {
	test("默认每次一页（+10，与历史行为一致）", () => {
		assert.equal(DEFAULT_RECENT_PAGE_SIZE, 10);
		assert.equal(growVisibleCount(10, DEFAULT_RECENT_PAGE_SIZE, 100), 20);
	});

	test("封顶总数：总数因会话删除变小时不会超过它", () => {
		assert.equal(growVisibleCount(20, DEFAULT_RECENT_PAGE_SIZE, 24), 24);
		assert.equal(growVisibleCount(20, DEFAULT_RECENT_PAGE_SIZE, 0), 0);
	});

	test("步长 0 = 一次展开全部（首屏即全部，仍封顶在总数）", () => {
		assert.equal(initialVisibleCount(0), Number.MAX_SAFE_INTEGER);
		assert.equal(growVisibleCount(initialVisibleCount(0), 0, 42), 42);
	});

	test("步长脏值回落默认值，0 合法", () => {
		assert.equal(normalizeSidebarPageSize(undefined, DEFAULT_SESSION_PAGE_SIZE), 5);
		assert.equal(normalizeSidebarPageSize(Number.NaN, DEFAULT_SESSION_PAGE_SIZE), 5);
		assert.equal(normalizeSidebarPageSize(-3, DEFAULT_SESSION_PAGE_SIZE), 0);
		assert.equal(normalizeSidebarPageSize(0, DEFAULT_SESSION_PAGE_SIZE), 0);
		assert.equal(normalizeSidebarPageSize(7.9, DEFAULT_SESSION_PAGE_SIZE), 7);
		assert.equal(normalizeSidebarPageSize(MAX_SIDEBAR_PAGE_SIZE + 100, DEFAULT_SESSION_PAGE_SIZE), MAX_SIDEBAR_PAGE_SIZE);
	});
});

describe("最近会话区渲染契约", () => {
	test("行样式与 SessionTree 会话行同源（Wave 3 起共享 sidebarRowStyles 单源，同段列表不能有两种行皮）", () => {
		// 三处行皮已收敛到 sidebar/sidebarRowStyles.ts 常量：本地 const 只是指向共享基座的别名，
		// 断言三者都引用共享常量（引用面不变，class 字符串单源）。
		for (const [source, name] of [
			[recentSessionsSection, "recentRowClass"],
			[sessionTree, "sessionRowClass"],
			[activeSessionsTree, "activeRowClass"],
			[recentSessionsSection, "selectedRowClass"],
			[sessionTree, "selectedRowClass"],
			[recentSessionsSection, "rowMoreActionsClass"],
			[sessionTree, "rowMoreActionsClass"],
		]) {
			const decl = `const ${name} =`;
			const start = source.indexOf(decl);
			assert.notEqual(start, -1, `${name} must exist`);
			const line = source.slice(start, source.indexOf("\\n", start));
			assert.match(line, /sidebarRowStyles|SESSION_ROW|ROW_MORE_ACTIONS/, `${name} 必须从共享基座 sidebarRowStyles 引入（发现: ${line.trim()}）`);
		}
	});

	test("最近会话行沿用历史会话行标识（history-session-row / session-row）", () => {
		assert.match(recentSessionsSection, /history-session-row/);
		assert.match(recentSessionsSection, /session-row/);
		// 同一个 TitleScrollText 标题截断 + hover 滚动组件，不另起一套截断逻辑
		assert.match(recentSessionsSection, /<TitleScrollText\s+text=\{displayTitle\}/);
		assert.doesNotMatch(recentSessionsSection, /<TitleScrollText\b[^>]*\bdisabled\b/);
	});

	test("分段顺序：活动行在上、最近会话在下，两段各自成区（下半部分常驻）", () => {
		const paneStart = activeSessionsTree.indexOf('"active-sessions-pane');
		const listStart = activeSessionsTree.indexOf('"active-sessions-list');
		// GTD 分诊视图（#546 阶段 2）也会把 nestedLiveRows 交给 GtdInboxView，那个出现得更早；
		// 本条判据只关心「活动列表容器内的行渲染」，所以从 listStart 之后开始找。
		const activeRowsIndex = activeSessionsTree.indexOf("nestedLiveRows.map(", listStart);
		const recentPaneIndex = activeSessionsTree.indexOf('"recent-sessions-pane', activeRowsIndex);
		const recentIndex = activeSessionsTree.indexOf("<RecentSessionsSection", activeRowsIndex);
		const simpleStart = activeSessionsTree.indexOf("if (props.recentOnly)");
		const simpleSection = activeSessionsTree.slice(simpleStart, paneStart);
		assert.match(simpleSection, /<RecentSessionsSection/);
		assert.doesNotMatch(simpleSection, /liveRows\.map\(/);
		assert.ok(paneStart !== -1, "活动页需要一个上下分区的容器");
		assert.ok(listStart !== -1, "活动页需要上半列表容器");
		assert.ok(activeRowsIndex !== -1, "活动行仍在该组件内渲染");
		assert.ok(recentIndex !== -1, "最近会话区区必须挂在活动页");
		assert.ok(paneStart < listStart, "上半列表包在分区容器内");
		assert.ok(listStart < activeRowsIndex, "上半列表容器必须包裹活动行");
		assert.ok(recentPaneIndex !== -1 && recentIndex !== -1, "最近会话需要自己的下半区容器");
		assert.ok(activeRowsIndex < recentIndex, "最近会话区必须排在活动行下方");
		assert.match(activeSessionsTree, /if \(props\.recentOnly\)/);
		assert.match(activeSessionsTree, /className="active-sessions-pane flex h-full min-h-0 flex-col"/);
		// 上下两半共用 1fr 平分：行数多时不会把另一半挤走，各自滚动
		assert.ok((activeSessionsTree.match(/flex min-h-0 flex-1 flex-col/g) ?? []).length >= 2, "上下两半都要 min-h-0 + flex-1");
		assert.ok((activeSessionsTree.match(/overflow-y-auto/g) ?? []).length >= 2, "上下两半各自滚动");
	});

	test("分页条常驻本区下缘（悬浮，不用滚到底）", () => {
		assert.match(recentSessionsSection, /sticky bottom-0/);
	});

	test("两段之间有分界线与段落标题，总数贴近标题、右上只给展示进度", () => {
		// 分界线：上边框 + 段落标题、总数、展示进度；标题左对齐，总数紧跟标题
		assert.match(recentSessionsSection, /border-t border-border\/40/);
		const headerIndex = recentSessionsSection.indexOf('t("app.sidebarRecentSessions")');
		const totalIndex = recentSessionsSection.indexOf('t("app.sidebarRecentTotal"');
		assert.match(recentSessionsSection, /const shownCount = Math\.min\(props\.visibleCount, props\.totalCount\)/);
		assert.ok(headerIndex !== -1, "段落标题必须显示「最近会话」");
		assert.ok(totalIndex !== -1, "段落标题必须显示总数");
		assert.ok(headerIndex < totalIndex, "总数跟在标题之后（不再右对齐到时间列）");
		// 标题加粗：与项目页分组标题同档（否则会被当成又一行会话）
		assert.match(recentSessionsSection, /text-caption font-semibold text-muted-foreground">/);
		// 回归 #491：标题栏不得再出现裸 `shown/total`——它与会话时间戳（3/15）同列同色调，会被读成日期。
		assert.doesNotMatch(recentSessionsSection, /\{shownCount\}\/\{props\.totalCount\}/);
		// 右上换成自然语言进度，全部展示后切换为「全部已显示」。
		assert.match(recentSessionsSection, /allShown \? t\("app\.sidebarRecentShownAll"\) : t\("app\.sidebarRecentShownPartial", \{ shown: shownCount \}\)/);
	});

	test("首屏条数由步长设置驱动（settings.sidebarRecentPageSize），不写死数字", () => {
		// 步长由侧栏控制器统一归一化后下发，树里只读取，不再各自 normalize
		assert.match(activeSessionsTree, /const recentPageSize = props\.controller\.recentPageSize;/);
		assert.match(activeSessionsTree, /const recentVisibleCount = resolveVisibleCount\(recentVisibleOverride, recentPageSize\)/);
	});

	test("「加载更多」按步长递增可见条数（懒加载，不一次性渲染全部）", () => {
		assert.match(recentSessionsSection, /onClick=\{props\.onLoadMore\}/);
		assert.match(recentSessionsSection, /remainingCount > 0/);
		assert.match(activeSessionsTree, /onLoadMore=\{\(\) => setRecentVisibleOverride\(growVisibleCount\(recentVisibleCount, recentPageSize, recent\.totalCount\)\)\}/);
	});

	test("展开过就并列给「收起」，回到首屏条数（与项目页「查看更多 / 收起」同语义）", () => {
		assert.match(recentSessionsSection, /onClick=\{props\.onCollapse\}/);
		assert.match(recentSessionsSection, /canCollapse &&/);
		assert.match(activeSessionsTree, /onCollapse=\{\(\) => setRecentVisibleOverride\(undefined\)\}/);
		// 收起门槛与模型同源：首屏本身收不起来，故以「超过首屏条数」为准；步长 0 时收起无意义。
		assert.equal(canCollapseVisible(DEFAULT_RECENT_PAGE_SIZE, initialVisibleCount(DEFAULT_RECENT_PAGE_SIZE)), false);
		assert.equal(canCollapseVisible(DEFAULT_RECENT_PAGE_SIZE, initialVisibleCount(DEFAULT_RECENT_PAGE_SIZE) + DEFAULT_RECENT_PAGE_SIZE), true);
		assert.equal(canCollapseVisible(0, 999), false);
	});

	test("分页行与项目页「查看更多 / 收起」逐字同款（行高/布局必须一致）", () => {
		// 基座逐字相等：同一功能在两页不能长出两套行皮
		assert.equal(extractStringConst(recentSessionsSection, "moreRowClass"), "session-more-btn session-more-row h-auto min-w-0 w-auto flex-1 justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100");
		assert.equal(extractStringConst(recentSessionsSection, "collapseRowClass"), "session-more-row h-auto shrink-0 w-auto justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100");
		assert.match(sessionTree, /className=\{`session-more-btn h-auto min-w-0 w-auto flex-1 justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100/);
		assert.match(sessionTree, /className=\{`h-auto shrink-0 w-auto justify-start px-2 text-micro opacity-80 transition-opacity hover:opacity-100/);
	});

	test("分页行比会话行矮一档（26px 对 32px，两处共用同一条高度）", () => {
		// 项目页（legacy 作用域）+ 活动页（基座）都得压到 26px，否则两处又会长短不一
		assert.match(foundationStyles, /\.session-more-row,\s*\n\.session-more-btn\s*\{[\s\S]{0,300}?min-height:\s*26px/);
		assert.match(workspaceStyles, /\.chat-list-pane\.v3-braun[\s\S]{0,400}?\.worktree-sessions-more\s*\{[\s\S]{0,200}?min-height:\s*26px/);
		// 会话行仍是 32px（min-h-8）：层级差不能被反转
		assert.match(sessionTree, /min-h-8/);
	});

	test("分页行与会话行左对齐（不再往右推 14px）", () => {
		// 基座不能再用 margin-left / padding-left 把入口推离会话标题列
		assert.doesNotMatch(foundationStyles, /\.session-more-row\s*\{[\s\S]{0,200}?margin-left:\s*8px/);
		// 基座（.agent-more-row, .session-more-row）也不得再往右推；`.worktree-sessions-more`
		// 是子树专用类（width: calc(100% - 8px)），不在本次对齐范围内。
		assert.doesNotMatch(foundationStyles, /\.agent-more-row,\s*\n\.session-more-row\s*\{[\s\S]{0,600}?margin:[^;]*8px/);
		assert.doesNotMatch(foundationStyles, /\.agent-more-row,\s*\n\.session-more-row\s*\{[\s\S]{0,600}?padding:[^;]*14px/);
	});

	test("关闭/解绑的会话不留状态点占位（#390：标题左侧不再多出一截内边距）", () => {
		// 两处会话行都走共享组件：组件自身在无色点语义时返回 null（行为见 sidebarStatusDot.test.mjs）
		assert.match(recentSessionsSection, /<SidebarStatusDot status=\{runtime\?\.status\} \/>/);
		assert.match(activeSessionsTree, /<SidebarStatusDot status=\{agent\.status\} \/>/);
		// 旧写法只判 runtime 真值：detached/closed 时渲染空 span，连 gap 一起占位
		assert.doesNotMatch(recentSessionsSection, /runtime && <span className=\{cn\("size-1\.5/);
		assert.doesNotMatch(activeSessionsTree, /<span className=\{cn\("size-1\.5/);
	});

	test("最近会话为空时整段消失（不留悬空分界线）", () => {
		assert.match(recentSessionsSection, /if\s*\(\s*props\.rows\.length === 0\s*\)\s*return null/);
	});

	test("只有活动区与最近区都空时才显示整页空态", () => {
		assert.match(activeSessionsTree, /if\s*\(\s*liveRows\.length === 0\s*&&\s*!hasRecent\s*\)/);
		// 活动区为空但最近区有数据时，改用一行提示顶替活动区，不占满高度
		assert.match(activeSessionsTree, /liveRows\.length === 0 \?/);
	});

	test("最近会话跨项目展示：活动页挂载时按需预加载尚未扫描的项目 catalog", () => {
		assert.match(activeSessionsTree, /props\.actions\.sessions\.ensureCatalogsLoaded/);
		// 只请求一次，避免动作引用变化时反复触发扫描
		assert.match(activeSessionsTree, /requestedProjectIdsRef/);
		// 三处同步：类型声明 + App 实现 + 组件调用
		assert.match(sidebarContent, /ensureCatalogsLoaded: \(projectIds: readonly string\[\]\) => void/);
		assert.match(appSource, /ensureCatalogsLoaded: \(projectIds\) => \{/);
		assert.match(appSource, /ensureProjectCatalogLoaded/);
	});

	test("新增文案在中英文两份 copy 中都存在", () => {
		for (const key of ["app.sidebarRecentSessions", "app.sidebarRecentTotal", "app.sidebarRecentShownPartial", "app.sidebarRecentShownAll", "app.sidebarRecentLoadMore", "app.sidebarRecentLoadMoreHint", "app.sidebarRecentCollapse", "app.sidebarRecentCollapseHint"]) {
			assert.match(zhCopy, new RegExp(`"${key}":`), `zh-CN 缺少 ${key}`);
			assert.match(enCopy, new RegExp(`"${key}":`), `en-US 缺少 ${key}`);
		}
		// 收起文案与项目页「收起」同字面，两处入口名字一致
		assert.match(zhCopy, /"app\.sidebarRecentCollapse": "收起"/);
		assert.match(enCopy, /"app\.sidebarRecentCollapse": "Collapse"/);
	});
});

describe("Agent 行会话绑定（resolveBoundSession）", () => {
	test("ACP Agent 即使没有 sessionPath，也按 deckSessionId 绑回自己的会话", () => {
		// ACP/草稿记录都没有 filePath：旧实现用 undefined === undefined 会绑到别的无 filePath 记录，
		// 真正的会话因此留在「最近」，同一会话出现两行（2026-10 ACP 实测）。
		const acpSession = makeSession({ id: "deck-acp", filePath: undefined, acpSessionId: "ses_x", title: "你好", updatedAt: 7 });
		const otherDraft = makeSession({ id: "deck-dsh", filePath: undefined, title: "你好", updatedAt: 99 });
		const agent = makeAgent({ id: "acp:1", backend: "acp", title: "你好", sessionPath: undefined, deckSessionId: "deck-acp" });
		const rows = collectActiveSessionRows(makeCatalog({ agents: [agent], sessionsByProject: { p1: [otherDraft, acpSession] }, runtimeBySessionId: {} }));
		assert.equal(rows[0]?.record?.id, "deck-acp");
		assert.equal(rows[0]?.sortAt, 7, "排序时间用会话自身的 updatedAt，不再是 agent.createdAt");
	});

	test("没有 deckSessionId 的无 sessionPath Agent 不会误绑 filePath 为空的记录", () => {
		const draft = makeSession({ id: "deck-draft", filePath: undefined, updatedAt: 5 });
		const agent = makeAgent({ id: "a-unbound", sessionPath: undefined, createdAt: 1000 });
		assert.equal(resolveBoundSession(agent, [draft], {}), undefined);
		const rows = collectActiveSessionRows(makeCatalog({ agents: [agent], sessionsByProject: { p1: [draft] }, runtimeBySessionId: {} }));
		assert.equal(rows[0]?.record, undefined);
		assert.equal(rows[0]?.sortAt, 1000);
	});

	test("deckSessionId 指向的记录不在本页时仍回退 runtime 反查", () => {
		const session = makeSession({ id: "deck-bound", filePath: undefined, updatedAt: 3 });
		const agent = makeAgent({ id: "a1", deckSessionId: "deck-missing", sessionPath: undefined });
		assert.equal(resolveBoundSession(agent, [session], { "deck-bound": { agentId: "a1" } })?.id, "deck-bound");
	});

	test("pi Agent 的历史会话仍按 sessionPath 绑定（旧行为不变）", () => {
		const session = makeSession({ id: "s-path", filePath: "/sessions/path.jsonl" });
		const agent = makeAgent({ id: "a-pi", sessionPath: "/sessions/path.jsonl" });
		assert.equal(resolveBoundSession(agent, [session], {})?.id, "s-path");
	});
});

describe("侧栏 Agent 行绑定契约（源码扫描）", () => {
	test("SessionTree 的活动行与会话抑制都用 resolveBoundSession，退回 summaries 前先判 sessionPath", () => {
		const matches = sessionTree.match(/resolveBoundSession\(/g) ?? [];
		assert.equal(matches.length, 2, "两处绑定（displayedSessionIds 与 renderChild）都要走统一解析");
		// 裸兜底（未判 sessionPath 直接比较）必须消失：三元守卫后收尾是 `: undefined);`，不会是 `sessionPath);`
		assert.doesNotMatch(sessionTree, /=== agent\.sessionPath\);/);
		assert.doesNotMatch(sessionTree, /=== child\.agent\.sessionPath\);/);
		assert.match(sessionTree, /agent\.sessionPath \? summaries\.find/);
		assert.match(sessionTree, /child\.agent\.sessionPath \? summaries\.find/);
	});
});

describe("活动页步长设置（settings.sidebarRecentPageSize）", () => {
	function makeSettingsStore(seedExtra) {
		const userData = mkdtempSync(join(tmpdir(), "pideck-recent-page-size-"));
		const home = mkdtempSync(join(tmpdir(), "pideck-recent-page-size-home-"));
		writeFileSync(join(userData, "settings.json"), JSON.stringify({ installationType: "installed", chatContentWidthPct: 80, ...seedExtra }));
		const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
			stubs: {
				electron: {
					app: { getPath: (key) => (key === "userData" ? userData : key === "home" ? home : tmpdir()) },
					BrowserWindow: class {},
					Menu: { setApplicationMenu: () => undefined },
				},
				"../logging/sharedLogger": { getAppLogger: () => undefined },
				"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
			},
		});
		return { SettingsStore };
	}

	test("默认 10 条，0 合法（= 全部），脏值被夹回默认值", async () => {
		const { SettingsStore } = makeSettingsStore({});
		const store = new SettingsStore();
		await store.load();
		assert.equal(store.get().sidebarRecentPageSize, DEFAULT_RECENT_PAGE_SIZE);
		assert.equal((await store.update({ sidebarRecentPageSize: 0 })).sidebarRecentPageSize, 0);
		assert.equal((await store.update({ sidebarRecentPageSize: "lots" })).sidebarRecentPageSize, 0);
	});

	test("旧配置脏值在载入时归零（负数夹到 0 = 全部）", async () => {
		const { SettingsStore } = makeSettingsStore({ sidebarRecentPageSize: -4 });
		const store = new SettingsStore();
		await store.load();
		assert.equal(store.get().sidebarRecentPageSize, 0);
	});

	test("设置项、搜索索引与中英文案齐全", () => {
		const copy = readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
		assert.match(sidebarListSettingsSource(), /anchor="appearance-sidebar-recent-page-size"/);
		assert.match(readFileSync("src/renderer/src/utils/settingsFieldAnchorsSidebar.ts", "utf8"), /slug: "appearance-sidebar-recent-page-size"/);
		assert.match(copy, /"settings\.sidebarRecentPageSize":/);
	});
});

/** 侧栏四组设置（滚动条 / 两个步长 / 新建项目位置）已从外观 tab 抽成独立组件。 */
function sidebarListSettingsSource() {
	return readFileSync("src/renderer/src/components/app/settings/SidebarListSettings.tsx", "utf8");
}
