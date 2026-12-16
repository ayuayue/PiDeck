import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readRendererStyles } from "./helpers/rendererStyles.mjs";

/**
 * pure official P2-2：子行尺寸/hover 由组件 Tailwind 承担。
 * 仍保留 session-card 透明容器与状态徽标契约。
 */

const styles = readRendererStyles();
const titleScrollText = readFileSync("src/renderer/src/components/sidebar/TitleScrollText.tsx", "utf8");
const sessionTree = readFileSync("src/renderer/src/components/sidebar/SessionTree.tsx", "utf8");
const childRows = readFileSync("src/renderer/src/components/sidebar/SessionChildRows.tsx", "utf8");
const activeSessionsTree = readFileSync("src/renderer/src/components/sidebar/ActiveSessionsTree.tsx", "utf8");
const recentSessionSection = readFileSync("src/renderer/src/components/sidebar/RecentSessionsSection.tsx", "utf8");
const dshSearchResults = readFileSync("src/renderer/src/components/sidebar/DshSearchResults.tsx", "utf8");
const projectTree = readFileSync("src/renderer/src/components/sidebar/ProjectTree.tsx", "utf8");
const rowStyles = readFileSync("src/renderer/src/components/sidebar/sidebarRowStyles.ts", "utf8");
const agentListDisplay = readFileSync("src/renderer/src/agentListDisplay.ts", "utf8");
const tabBar = readFileSync("src/renderer/src/components/session/SessionTabsBar.tsx", "utf8");
const sessionView = readFileSync("src/renderer/src/components/session/SessionView.tsx", "utf8");
const sourceBadge = readFileSync("src/renderer/src/components/session/SessionSourceBadge.tsx", "utf8");

test("sidebar child rows use shared official hover/active classes", () => {
	// 62b741a1e：浅色下 muted/60 反向变亮不可见，hover 底改用 --color-bg-hover。
	assert.match(rowStyles, /hover:border-border-subtle hover:bg-bg-hover hover:text-foreground/);
	// 选中态对标 dsh-web：只有叶子会话灰底，无 accent / 描边 / 阴影；
	// hover/focus 保持 bg-active，避免悬停已选中行时掉回更浅的 bg-hover。
	assert.match(rowStyles, /SESSION_ROW_SELECTED_CLASS = "active bg-bg-active text-foreground hover:bg-bg-active focus-visible:bg-bg-active"/);
	assert.doesNotMatch(sessionTree, /bg-accent\/20/);
	assert.match(sessionTree, /sessionRowClass/);
	assert.match(projectTree, /treeRowClass/);
	assert.match(projectTree, /flex min-h-8 w-full/);
	assert.match(projectTree, /project-fold grid size-6/);
	assert.match(rowStyles, /hover:border-border-subtle hover:bg-bg-hover hover:text-foreground/);
	// 父项目行永不挂选中底，避免和当前会话双高亮。
	assert.doesNotMatch(projectTree, /isCurrent && "active/);
	assert.doesNotMatch(projectTree, /bg-accent\/20/);
	// legacy 层把会话选中底收成灰，不得再混 accent-soft / 内描边。
	const sessionActive = styles.match(/\.session-row\.active \{([\s\S]*?)\n\}/)?.[1] ?? "";
	assert.match(sessionActive, /background:\s*var\(--color-bg-active\)/);
	assert.match(sessionActive, /box-shadow:\s*none/);
	assert.doesNotMatch(sessionActive, /accent-soft/);
});

test("sidebar workspace wrapper stays transparent", () => {
	const workspaceCard = styles.match(/\.chat-list-pane\.v3-braun \.sidebar-body \.session-card \{([\s\S]*?)\n\}/)?.[1];
	assert.ok(workspaceCard, "sidebar workspace card styles must exist");
	assert.match(workspaceCard, /background:\s*transparent;/);
	assert.match(workspaceCard, /border:\s*0;/);
	assert.match(workspaceCard, /overflow:\s*visible;/);
});

test("sidebar child titles use the shared width clamp and hover-scroll component", () => {
	assert.match(sessionTree, /import \{ TitleScrollText \} from "\.\/TitleScrollText"/);
	assert.match(sessionTree, /<TitleScrollText\s+text=\{displayTitle\}\s+className="font-medium"\s+\/>/);
	assert.match(sessionTree, /标题被截断时 hover 滚动展示全文/);
	assert.match(activeSessionsTree, /import \{ TitleScrollText \} from "\.\/TitleScrollText"/);
	assert.match(activeSessionsTree, /<TitleScrollText text=\{displayTitle\} className="font-medium" \/>/);
	assert.match(dshSearchResults, /import \{ TitleScrollText \} from "\.\/TitleScrollText"/);
	assert.match(dshSearchResults, /text=\{record\.title\}/);
	assert.doesNotMatch(titleScrollText, /title=\{overflowing \? text : undefined\}/);
	assert.match(titleScrollText, /titleScrollDurationMs\(overflow\)/);
	assert.match(titleScrollText, /titleScrollTiming/);
	assert.doesNotMatch(titleScrollText, /TITLE_SCROLL_MIN_DURATION_MS|TITLE_SCROLL_MAX_DURATION_MS/);
	assert.match(projectTree, /truncate font-medium/);
});

test("all sidebar session rows allow hover scrolling while tab strategy stays scoped", () => {
	// 选中背景仍由行 class 保留；TitleScrollText 不应因聚焦/选中而禁用，便于查看完整标题。
	for (const source of [sessionTree, activeSessionsTree, dshSearchResults]) {
		assert.doesNotMatch(source, /<TitleScrollText\b[^>]*\bdisabled\b/);
	}
	// 顶部 Tab 保留独立的激活态禁用和 500ms 防抖策略。
	assert.match(tabBar, /<TitleScrollText[\s\S]*?disabled=\{active\}[\s\S]*?hoverDelayMs=\{500\}/);
});

test("session status indicators stay on the concrete session row", () => {
	// Tab 与侧栏会话行共享蓝/黄/红状态点语义。
	assert.match(agentListDisplay, /export function sessionStatusDotClass/);
	assert.match(agentListDisplay, /case "idle"/);
	assert.match(agentListDisplay, /return "bg-info"/);
	assert.match(agentListDisplay, /case "error"/);
	assert.match(agentListDisplay, /return "bg-danger"/);
	assert.match(agentListDisplay, /case "running"/);
	assert.match(agentListDisplay, /return "bg-warning"/);
	// 未启动/无 runtime（含 detached）不渲染色点。
	assert.match(agentListDisplay, /if \(!status \|\| status === "detached"\) return undefined/);
	// SessionTree 不再渲染带文本的状态徽标；无 runtime 的历史记录不显示状态点。
	assert.doesNotMatch(sessionTree, /\/agent-status-indicator/);
	// 状态点已收口到共享组件 SessionRuntimeStatusDot（Tab 与侧栏同一套颜色映射）。
	assert.match(childRows, /<SessionRuntimeStatusDot status=\{props\.status\} \/>/);
	assert.match(sessionTree, /<SessionRuntimeStatusDot status=\{child\.agent\.status\} \/>/);
	assert.match(sessionTree, /<SessionRuntimeStatusDot status=\{runtimeSnapshot\?\.status\} \/>/);
	// Tab 同样未启动不显示徽章，已启动按状态映射渲染（beui AnimatedBadge 替换裸圆点）。
	assert.match(tabBar, /import \{ sessionStatusBadge \} from "\.\.\/\.\.\/utils\/sessionStatusBadge"/);
	assert.match(tabBar, /const badge = sessionStatusBadge\(status, \{/);
	assert.match(tabBar, /AnimatedBadge/);
	assert.match(tabBar, /badge &&/);
	assert.doesNotMatch(tabBar, /dotClass &&/);
});

test("project children use spacing without connector lines and chat uses the shared row", () => {
	assert.doesNotMatch(projectTree, /border-l/);
	assert.match(styles, /\.worktree-children \{[\s\S]*?border-left:\s*0;/);
	assert.doesNotMatch(projectTree, /chat-project-guide/);
	assert.doesNotMatch(styles, /\.project-group\.chat-project-group/);
});

test("sidebar omits the redundant projects heading and tabs shrink to their titles", () => {
	const sidebarContent = readFileSync("src/renderer/src/components/sidebar/SidebarContent.tsx", "utf8");

	assert.doesNotMatch(sidebarContent, /FolderTree/);
	// 项目标签不再作为独立分组标题，而是收拢到 Chats/项目分段 beUI Tab 的 trigger 文案
	assert.match(sidebarContent, /<TabsTrigger[\s\S]{0,500}value="projects"[\s\S]{0,500}\{t\("app\.sidebarProjects"\)\}/);
	// 固定 Tab 与普通 Tab 同宽策略：不再用 w-20 固定宽度（Pin 图标挤占标题空间）
	// 宽度上限改为外观设置可调（sessionTabMaxWidth）：会话 Tab 与工作台文件/Diff Tab 同栏同源，
	// 统一读根节点注入的 CSS 变量 --session-tab-max-w；带前置徽章（Pin/DSH/plan chip）的 Tab
	// 读 +SESSION_TAB_BADGE_EXTRA_WIDTH 的 --session-tab-max-w-badged（见 shared/sessionTabWidth.ts）。
	assert.match(tabBar, /"w-fit max-w-\(--session-tab-max-w\)",/);
	assert.match(tabBar, /hasLeadingBadges \? "w-fit max-w-\(--session-tab-max-w-badged\)" : "w-fit max-w-\(--session-tab-max-w\)",/);
	// 回潮守卫：宽度上限不得再写死像素值（104/116/132/148/176/224 等历史上限），必须走 CSS 变量
	assert.doesNotMatch(tabBar, /w-fit max-w-\[?\d/);
	assert.doesNotMatch(tabBar, /max-w-(?:44|52|56|64)\b/);
	assert.doesNotMatch(tabBar, /pinned \? "w-20"/);
	assert.match(tabBar, /session-tabs-scroll relative -mx-1 flex h-full min-w-0 flex-1/);
	assert.match(tabBar, /session-tabs-actions flex shrink-0/);
	assert.match(sidebarContent, /sidebar-body flex min-h-0 flex-1 flex-col gap-2 px-2 pt-2 pb-1/);
	assert.match(rowStyles, /min-h-8 w-full/);
	assert.match(sessionTree, /history-session-row mx-0 min-h-8 pl-2 pr-2 py-0/);
	assert.match(sessionTree, /历史会话不是运行中的 Agent/);
	assert.match(sessionTree, /flex flex-col gap-0/);
	assert.match(styles, /\.chat-list-pane\.v3-braun \.sidebar-body \.session-row[\s\S]*?margin: 0;/);
	// 项目是组间：12px，大于组内会话行距 0。半步 mb-1.5 会和会话行糊成同一层。
	assert.match(projectTree, /project-group mb-3/);
	assert.doesNotMatch(projectTree, /project-group mb-1\.5/);
	assert.match(styles, /\.chat-list-pane\.v3-braun \.sidebar-body \.project-group \{[\s\S]*?margin-bottom: var\(--space-3\);/);
	const conversationTitleSpan = styles.match(/\.conversation-title span \{([\s\S]*?)\n\}/)?.[1];
	assert.ok(conversationTitleSpan, "conversation title span styles must exist");
	assert.doesNotMatch(conversationTitleSpan, /color:/);
	assert.match(styles, /\.conversation-title span\.running \{[\s\S]*color:/);
	assert.match(sourceBadge, /<Badge[\s\S]*variant="outline"/);
	assert.match(sourceBadge, /<BrandMark brand=\{props\.source\} \/>/);
	assert.match(sourceBadge, /aria-label=\{label\}/);
	assert.doesNotMatch(sourceBadge, />\{label\}<\//);
	assert.doesNotMatch(sessionTree, /session-source-badge/);
	assert.doesNotMatch(sourceBadge, /bg-(?:indigo|amber|emerald)-/);
});

test("text backend badge keeps its width instead of covering tab actions", () => {
	// DSH 标记是文字徽标，不能继续复用图标徽标的固定正方形宽度；否则文本会溢出并覆盖右侧操作按钮。
	assert.doesNotMatch(tabBar, /SessionBackendBadge className=\"size-4 shrink-0\"/);
	assert.match(sourceBadge, /h-4 rounded px-1/);
});

test("session tabs stay outside SessionView; header is standalone in pane", () => {
	assert.match(tabBar, /actions\?: ReactNode/);
	// 抽屉开关：关闭态在 Tab 栏（打开后并入抽屉活动栏左端）
	assert.match(tabBar, /props\.onToggleDrawer && !props\.drawerOpen \? \(/);
	// Tab 栏外置后，SessionView 只渲染独立 Header，不再把操作嵌入 Tab 的 actions 槽。
	assert.doesNotMatch(sessionView, /SessionTabsBar/);
	// header 不再接收 widget chips（2026-08 移除：待办统一走输入框上方常驻条）
	assert.doesNotMatch(sessionView, /widgetChips/);
	assert.doesNotMatch(sessionView, /embedded/);
});

/**
 * 身份标位置契约（用户反馈）：会话列表里 agent/backend logo 原先在标题右侧，
 * 要求与顶部 Tab 一致放在标题左侧。源码顺序断言（空白容忍），防止后续重排又挪回去。
 */
test("sidebar session rows put backend/source marks left of the title (like tabs)", () => {
	const indexOf = (source, pattern, label) => {
		const index = source.search(pattern);
		assert.ok(index >= 0, label);
		return index;
	};
	const assertMarkBeforeTitle = (source, markPattern, titlePattern, label) => {
		const mark = indexOf(source, markPattern, label + "：缺少身份标");
		const title = indexOf(source, titlePattern, label + "：缺少标题组件");
		assert.ok(mark < title, label + "：agent logo 必须在标题左侧（与顶部 Tab 一致）");
	};

	// 项目树：运行中 Agent 行 / 历史会话行 / 草稿行 / 子会话行
	assertMarkBeforeTitle(sessionTree, /<AcpBackendMark acpToolId=\{agentSession\?\.acpToolId\}/, /<TitleScrollText text=\{displayTitle\}/, "SessionTree 运行中 Agent 行");
	assertMarkBeforeTitle(sessionTree, /<AcpBackendMark acpToolId=\{child\.session\.acpToolId\}/, /<TitleScrollText text=\{child\.session\.name/, "SessionTree 历史会话行");
	assertMarkBeforeTitle(sessionTree, /<AcpBackendMark acpToolId=\{session\.acpToolId\}/, /<TitleScrollText text=\{session\.title/, "SessionTree 草稿行");
	assertMarkBeforeTitle(childRows, /\{props\.icon\}/, /<TitleScrollText text=\{props\.title\}/, "SessionChildRows 子项行");
	// 历史会话行的来源徽标（codex 等）同样在标题左侧
	assertMarkBeforeTitle(sessionTree, /<SessionSourceBadge source=\{child\.session\.source\}/, /<TitleScrollText text=\{child\.session\.name/, "SessionTree 历史会话来源标");
	// 活动树与最近会话区
	assertMarkBeforeTitle(activeSessionsTree, /<AcpBackendMark acpToolId=\{record\?\.acpToolId\}/, /<TitleScrollText text=\{displayTitle\}/, "ActiveSessionsTree 活动行");
	assertMarkBeforeTitle(recentSessionSection, /<AcpBackendMark acpToolId=\{row\.session\.acpToolId\}/, /<TitleScrollText text=\{displayTitle\}/, "RecentSessionsSection 最近会话行");
});
