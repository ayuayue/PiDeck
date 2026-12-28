import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { readRendererStyles } from "./helpers/rendererStyles.mjs";
import { gitPanelSource } from "./helpers/gitPanelSources.mjs";

import { systemIpcSource } from "./helpers/systemIpcSources.mjs";
import { preloadSource } from "./helpers/preloadSources.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const panel = gitPanelSource;
const resourceTree = readFileSync("src/renderer/src/components/app/git/GitResourceTree.tsx", "utf8");
const graph = readFileSync("src/renderer/src/components/app/git/GitGraph.tsx", "utf8");
const graphFilter = readFileSync("src/renderer/src/components/app/git/gitGraphFilter.ts", "utf8");
const panelControls = readFileSync("src/renderer/src/components/app/git/GitPanelControls.tsx", "utf8");
const gitSurface = [panel, resourceTree, graph, panelControls].join("\n");
const styles = readRendererStyles();
const i18n = [readFileSync("src/renderer/src/i18n.ts", "utf8"), readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8")].join("\n");
const app = [
	readFileSync("src/renderer/src/hooks/useFileEditor.ts", "utf8"),
	rendererAppSource,
	readFileSync("src/renderer/src/hooks/app/useAppBootstrapInfo.ts", "utf8"),
	readFileSync("src/renderer/src/components/app/AppShell.tsx", "utf8"),
	readFileSync("src/renderer/src/components/workspace/DrawerSurface.tsx", "utf8"),
	readFileSync("src/renderer/src/hooks/workspace/useSessionFileLinks.ts", "utf8"),
].join("\n");
const preload = preloadSource;
const main = mainIpcSource;
const systemIpc = systemIpcSource;
const gitIpc = readFileSync("src/main/ipc/gitIpc.ts", "utf8");
const gitService = readFileSync("src/main/git/GitService.ts", "utf8");

function sourceBetween(startMarker, endMarker) {
	const start = gitSurface.indexOf(startMarker);
	const end = gitSurface.indexOf(endMarker, start + startMarker.length);
	assert.notEqual(start, -1, `${startMarker} must exist`);
	assert.notEqual(end, -1, `${endMarker} must follow ${startMarker}`);
	return gitSurface.slice(start, end);
}

function cssRule(selector) {
	return styles.match(new RegExp(`${selector} \\{([^}]*)\\}`))?.[1] ?? "";
}

const gitKeys = ["git.sourceControl", "git.changes", "git.mergeChanges", "git.stagedChanges", "git.sourceControlGraph", "git.compareChanges", "git.commit", "git.resizePanes", "git.relativeSeconds", "git.loadingCommitDetails", "git.loadingCommitFiles", "git.renamedFrom"];

describe("Git panel VS Code Source Control contract", () => {
	test("twistie and stage glyphs use lucide icons instead of text glyphs", () => {
		// 折叠箭头与 ＋/− 暂存符号统一走 lucide 矢量图标：字符字形（▶ / text-xl ＋/－）跨平台笔画不稳、基线靠 translateY 补丁，与全局图标体系不一致
		const twistie = sourceBetween("function Twistie(", "function GitStageGlyph(");
		assert.match(twistie, /<ChevronDown\s/);
		assert.match(twistie, /transition-transform\s+duration-fast\$\{open\s\?\s*""\s*:\s*"\s*-rotate-90"\}/);
		assert.doesNotMatch(twistie, /before:content-\['▶'\]/);
		assert.doesNotMatch(twistie, /\.git-twistie/);
		const glyph = sourceBetween("function GitStageGlyph(", "\n}");
		assert.match(glyph, /const\s+Glyph\s*=\s*unstage\s*\?\s*Minus\s*:\s*Plus/);
		assert.doesNotMatch(glyph, /text-xl/);
		assert.doesNotMatch(glyph, /-translate-y-px/);
	});

	test("uses exactly three independently collapsible persisted panes with Changes open by default", () => {
		assert.match(panel, /type PaneId = "changes" \| "graph" \| "compare"/);
		assert.match(panel, /open: \{ changes: true, graph: false, compare: false \}/);
		assert.match(panel, /\[id\]: !current\.open\[id\]/);
		assert.doesNotMatch(panel, /id === "changes" \? true/);
		assert.match(panel, /pideck:git-panel:\$\{projectId\}:\$\{encodeURIComponent\(repoScopeKey\)\}:pane-state:\$\{suffix\}/);
		assert.match(panel, /id=\{`git-pane-\$\{paneIdPrefix\}-changes`\}/);
		assert.match(graph, /id=\{`git-pane-\$\{props\.paneIdPrefix\}-graph`\}/);
		assert.match(panel, /id=\{`git-pane-\$\{props\.paneIdPrefix\}-compare`\}/);
		assert.match(styles, /\.git-panel\s*\{[\s\S]*?overflow:\s*hidden/);
		assert.match(panel, /min-h-0 flex-1 overflow-x-hidden overflow-y-auto/);
	});

	test("provides visible-adjacent pointer and keyboard-accessible resize sashes", () => {
		assert.match(panel, /function PaneSash/);
		assert.match(panel, /role="separator"/);
		assert.match(panel, /aria-orientation="horizontal"/);
		assert.match(panel, /setPointerCapture/);
		assert.match(panel, /pointercancel/);
		assert.match(panel, /ArrowUp/);
		assert.match(panel, /ArrowDown/);
		assert.match(panel, /adjacentVisiblePane\(\s*visibleOpen,\s*"changes",\s*1,?\s*\)/);
		assert.match(panel, /renderSash\(\s*"changes",\s*visibleSashAfterChanges\s*\)/);
		assert.match(panel, /renderSash\(\s*"graph",\s*visibleSashAfterGraph\s*\)/);
		assert.match(styles, /\.git-pane-sash\s*\{/);
		assert.match(styles, /cursor:\s*row-resize/);
	});

	test("keeps resource groups inside Changes and retains VS Code decorations", () => {
		// 「未暂存的更改」只渲染工作区侧资源：已暂存文件必须离开该组（并进本组会重复一行且点开 diff 失败，issue #391）
		assert.match(panel, /collectUnstagedResources\(groups\)/);
		assert.doesNotMatch(panel, /\.\.\.groups\.workingTree, \.\.\.groups\.untracked, \.\.\.groups\.index/);
		assert.match(panel, /groups\.merge\.length \+ stagedCount \+ workingChanges\.length/);
		assert.match(resourceTree, /function GitStageGlyph/);
		assert.match(resourceTree, /className=\{`size-6 rounded/);
		// 状态字母挂 .git-decoration 让 workspace.css 的 status-* 语义色（A 绿/M 黄/D 红）生效，不再被内联 text-[var(--git-desc-fg)] 锁灰
		assert.match(resourceTree, /git-decoration\s+flex\s+items-center\s+justify-end/);
		assert.doesNotMatch(resourceTree, /text-\[var\(--git-desc-fg\)\][^"]*"\s*aria-hidden="true">\s*\{opening/);
		assert.match(resourceTree, /case GitStatus\.INDEX_ADDED:/);
		assert.match(resourceTree, /case GitStatus\.BOTH_MODIFIED:/);
		assert.doesNotMatch(gitSurface, /status === [0-9]/);
	});

	test("does not badge the source-control graph header with the loaded commit page size", () => {
		// 图默认一次只拉 30 条，徽章显示的是已加载条数而不是仓库提交总数，信息量低且容易误解。
		assert.doesNotMatch(graph, /count=\{commits\.length\}/);
		// 标题徽章改显示与当前过滤一致的仓库/分支提交总数。
		assert.match(graph, /count=\{totalCount\}/);
		assert.match(graph, /title=\{t\("git\.sourceControlGraph"\)\}/);
	});

	test("renders SVG graph lanes and does not retain the old fixed graph height", () => {
		assert.match(graph, /function GraphLanes/);
		assert.match(graph, /function buildGraphRows/);
		assert.match(graph, /<svg\s+className="block max-w-none/);
		assert.match(graph, /const GRAPH_ROW_HEIGHT = 28/);
		assert.match(graph, /lastNodeIndex\(\s*output,\s*commit\.parents\[parentIndex\],?\s*\)/);
		assert.match(gitService, /"--topo-order"/);
		assert.doesNotMatch(graph, /graphPrefix/);
		assert.doesNotMatch(graph, /<pre className="git-commit-graph"/);
		assert.doesNotMatch(styles, /\.git-history-list\s*\{[^}]*max-height:\s*310px/);
	});

	test("localizes all Git drawer labels through i18n", () => {
		for (const key of gitKeys) {
			assert.match(i18n, new RegExp(`"${key}"`, "g"));
		}
		assert.match(panel, /from "\.\.\/\.\.\/i18n"/);
		assert.match(panel, /t\("git\.sourceControl"\)/);
		assert.match(panel, /t\("git\.compareChanges"\)/);
		assert.equal(i18n.match(/"drawer\.sourceControl"\s*:\s*"[^"]+"/g)?.length, 2);
		assert.equal(i18n.match(/"drawer\.tabShort\.git"\s*:\s*"[^"]+"/g)?.length, 2);
		assert.doesNotMatch(panel, />SOURCE CONTROL GRAPH</);
		assert.doesNotMatch(panel, />COMPARE CHANGES</);
	});

	test("prefers Electron system language data while preserving explicit locale choices", () => {
		assert.match(systemIpc, /app\.getPreferredSystemLanguages\(\)/);
		assert.match(preload, /preferredSystemLanguages/);
		assert.match(app, /api\.app\s*\.preferredSystemLanguages\(\)/);
		assert.match(i18n, /navigator\.languages\?\.\[0\]/);
		assert.match(i18n, /mode === "zh-CN" \|\| mode === "zh-TW" \|\| mode === "en-US" \|\| mode === "pseudo"/);
		assert.match(i18n, /isTraditionalChineseLanguageTag\s*\(normalized\)\s*\?\s*"zh-TW"\s*:\s*"zh-CN"/);
	});

	test("aligns the commit-log IPC boundary with allBranches filtering", () => {
		assert.match(preload, /allBranches\?: boolean/);
		assert.match(gitIpc, /allBranches\?: boolean/);
		assert.match(graph, /allBranches:\s*!ref/);
		assert.doesNotMatch(graph, /setAllBranches/);
		assert.doesNotMatch(graph, /git-branch-filter-icon/);
	});

	test("opens the source control graph on the checked-out branch instead of every branch", () => {
		// 默认跟随当前分支（对齐 VS Code Source Control Graph 的 Auto），「全部」仍在下拉里可手选。
		const { initialGraphRef } = loadTsCommonJs("src/renderer/src/components/app/git/gitGraphFilter.ts");
		assert.equal(initialGraphRef("dev", ["dev", "main"]), "dev");
		assert.equal(initialGraphRef(null, ["dev"]), ""); // detached HEAD
		assert.equal(initialGraphRef("dev", []), ""); // 分支信息还没到
		assert.equal(initialGraphRef("dev", ["dev"], false), ""); // 远端旧 helper 只有 HEAD 分页
		// 过滤状态由独立模块持有，GitGraph 不再自己存 ref 默认值。
		assert.match(graphFilter, /export function initialGraphRef\(currentBranch: string \| null, branches: string\[\], refFilter\?: boolean\): string/);
		assert.match(graphFilter, /if \(refFilter === false\) return "";/);
		assert.match(graphFilter, /export function useGraphRefFilter/);
		assert.match(graph, /useGraphRefFilter\(\{ projectId: props\.projectId, sourceKey: props\.sourceKey, currentBranch: props\.currentBranch, branches: props\.branches, refFilter: props\.refFilter \}\)/);
		// 旧实现是 useState("") + 换仓 setRef("")，会把默认值拉回「全部」。
		assert.doesNotMatch(graph, /setRef\(""\)/);
		assert.doesNotMatch(graph, /const \[ref, setRef\] = useState/);
		// 分支信息不换引用，手选的「全部」才不会被轮询后的 effect 抹掉。
		assert.match(graphFilter, /const branchesKey = input\.branches\.join\("\\n"\)/);
		assert.match(graphFilter, /\}, \[input\.projectId, input\.sourceKey, input\.currentBranch, branchesKey, input\.refFilter\]\)/);
		// 用户手选过就不再自动跟随（否则切分支时会把「全部」抹回当前分支）。
		assert.match(graphFilter, /if \(userPickedRef\.current\) return;/);
		assert.match(graphFilter, /userPickedRef\.current = true;/);
	});

	test("guards async state and constrains visible pane heights", () => {
		assert.match(panel, /function fitPaneHeights/);
		assert.match(panel, /ResizeObserver/);
		// 迟到读由共用闸门回答（与远端 remoteGitViewState 同一份实现），项目/仓库身份仍由本组件再核一次。
		assert.match(panel, /gate\.isCurrent\(request\)\s*&&\s*projectId === projectIdRef\.current/);
		assert.match(panel, /requestSequence/);
		assert.match(panel, /const PANE_MIN_BODY_HEIGHT = 24/);
		// 头部实际 h-8=32px；26px 旧预算会让折叠按钮被 overflow 裁切、视觉偏下
		assert.match(panel, /const PANE_HEADER_HEIGHT = 32/);
		assert.match(panel, /h-\[calc\(var\(--git-pane-height\)\+var\(--control-height-md\)\)\]/);
		assert.match(panel, /h-\[var\(--control-height-md\)\]/);
		assert.match(panel, /availableHeight - PANE_IDS\.length \* PANE_HEADER_HEIGHT/);
		assert.match(panel, /Math\.min\(\s*requestedBefore,\s*startBeforeHeight \+ startAfterHeight - PANE_MIN_BODY_HEIGHT,?\s*\)/);
		assert.match(panel, /flushPendingHeights\(\)/);
		assert.match(panel, /const hasChangesToCommit\s*=\s*stagedCount > 0\s*\|\|\s*\(workingChanges\.length > 0/);
		assert.match(panel, /if \(stagedCount > 0\)[\s\S]*?runCommit\(false\)/);
		assert.match(panel, /smartCommitPreference\.enableSmartCommit[\s\S]*?runCommit\(true\)/);
		assert.match(panel, /setShowSmartCommitPrompt\(true\)/);
		assert.match(panel, /chooseSmartCommit\("yes"\)/);
		assert.match(panel, /chooseSmartCommit\("always"\)/);
		assert.match(panel, /chooseSmartCommit\("never"\)/);
		assert.match(panel, /await props\.stageFiles\(projectId, paths\)[\s\S]*?await props\.commit\(projectId, message\)/);
		assert.match(i18n, /"git\.smartCommitPrompt"/);
		assert.match(i18n, /"git\.smartCommitAlways"/);
		assert.match(i18n, /"git\.smartCommitNever"/);
		assert.match(graph, /min-w-\[var\(--space-12\)\] flex-\[0_1_78px\]/);
		assert.match(styles, /--space-12:\s*48px/);
		assert.doesNotMatch(graph, /git-history-date/);
		assert.doesNotMatch(graph, /selectedHash/);
		assert.doesNotMatch(graph, /git-commit-detail/);
		assert.match(styles, /grid-template-columns:\s*auto minmax\(0, 1fr\) auto/);
		assert.match(styles, /font-size:\s*var\(--font-size-body\)/);
		// Git 紧凑筛选下拉已迁移到 shadcn Select（#115 U5 交互原语统一）；手写定位契约只保留在 GitPanel 分支下拉。
		assert.match(panelControls, /value=\{toSelectValue\(props\.value\)\}/);
		assert.match(panelControls, /fromSelectValue\(next\)/);
		assert.doesNotMatch(panelControls, /className="fixed min-w-0 max-w-\[calc\(100vw-16px\)\]/);
		assert.doesNotMatch(panelControls, /menuRef\.current\?\.contains\(target\)/);
		assert.match(panel, /getViewportBoundMenuPlacement/);
		assert.match(panel, /const preferredWidth = Math\.max\(Math\.ceil\(rect\.width\),\s*160\)/);
		assert.match(panel, /\{\s*preferredWidth,\s*maxHeight:\s*300,\s*gap:\s*2\s*\}/);
		assert.doesNotMatch(panel, /preferredWidth:\s*240/);
		assert.doesNotMatch(panel, /git-branch-label[^"]*max-w-\[120px\]/);
		assert.match(panel, /git-branch-label min-w-0 flex-1 truncate/);
		assert.doesNotMatch(panel, /min-w-48 overflow-auto rounded-md border border-border bg-popover/);
		assert.match(panel, /branchDropdownRef\.current\?\.contains\(target\)/);
		assert.match(panelControls, /max-w-full min-w-0 gap-1 overflow-hidden/);
		assert.doesNotMatch(panelControls, /max-w-\[80px\]/);
		assert.match(panelControls, /SelectValue/);
		assert.match(panelControls, /position="popper"/);
		// 面板标题不截断，避免被右侧筛选挤成「源…」；且不用 mono，与 --git-ui-font / 项目中文栈对齐
		assert.match(panelControls, /whitespace-nowrap text-control font-semibold/);
		assert.doesNotMatch(panelControls, /font-mono text-\[13px\] font-semibold/);
		assert.doesNotMatch(panelControls, /min-w-0 flex-1 truncate font-mono text-\[13px\] font-semibold/);
		// 路径 / 提交说明 / 作者 / 分支徽标走面板 UI 字体；仅 commit hash 保留 mono
		assert.doesNotMatch(resourceTree, /font-mono/);
		assert.doesNotMatch(panel, /font-mono/);
		assert.equal((graph.match(/font-mono/g) ?? []).length, 1);
		assert.match(graph, /font-mono text-xs text-\[var\(--git-desc-fg\)\]">\{commit\.hash\}/);
		assert.match(styles, /--git-ui-font:\s*var\(--font-family-base\)/);
		assert.match(cssRule("\\.git-commit-hover-avatar"), /font-family:\s*var\(--git-ui-font\)/);
	});

	test("groups panel actions by function and lifts repository sync into the branch bar", () => {
		// 一列 6 个混排图标（视图切换 / 全部收起 / 全部展开 / 刷新 / 推送 / 拉取）挤在「更改」标题栏里分不清主次：
		// 视图组只作用于下方变更列表，留在标题栏；同步组作用在仓库/分支上，升到顶部仓库/分支栏与分支同一行。
		assert.doesNotMatch(panel, /const\s+changeToolbar\s*=/);
		const viewStart = panel.indexOf("const changesViewToolbar = (");
		const syncStart = panel.indexOf("const repoSyncToolbar = (");
		const bodyStart = panel.indexOf("\n\treturn (", syncStart);
		assert.ok(viewStart > 0 && syncStart > viewStart && bodyStart > syncStart, "两组工具栏必须在组件 return 之前定义");
		const viewGroup = panel.slice(viewStart, syncStart);
		const syncGroup = panel.slice(syncStart, bodyStart);
		// 视图组：树形/平铺切换 + 全部收起/展开；不得混进同步动作
		assert.match(viewGroup, /changesViewMode\s*===\s*"tree"\s*\?/);
		assert.match(viewGroup, /ChevronsDownUp/);
		assert.match(viewGroup, /ChevronsUpDown/);
		assert.doesNotMatch(viewGroup, /RefreshCw|ArrowUpFromLine|ArrowDownToLine|Loader2/);
		// 同步组：刷新 / 推送 / 拉取（含 ahead·behind 角标与 loading 指示）；不得混进视图动作
		assert.match(syncGroup, /RefreshCw/);
		assert.match(syncGroup, /ArrowUpFromLine/);
		assert.match(syncGroup, /ArrowDownToLine/);
		assert.match(syncGroup, /\{\s*loading\s*&&\s*<Loader2/);
		assert.doesNotMatch(syncGroup, /ChevronsDownUp|ChevronsUpDown|ListTree/);
		// 「更改」标题栏只拿视图组；同步组挂在顶部仓库/分支栏（branchBarRef 那个 div 内，与布局无关）
		const changesHeader = sourceBetween("<PaneHeader id={`${paneIdPrefix}-changes`}", "</PaneHeader>");
		assert.match(changesHeader, /changesViewToolbar/);
		assert.doesNotMatch(changesHeader, /repoSyncToolbar|t\("git\.push"\)|t\("common\.refresh"\)/);
		const branchBar = sourceBetween("ref={branchBarRef}>", "<section");
		assert.match(branchBar, /repoSyncToolbar/);
		// 多仓没有「更改」标题栏：视图组并进顶部栏，并用 1px 竖线与同步组分隔
		assert.match(branchBar, /layout\s*===\s*"changesOnly"\s*&&[\s\S]{0,200}?changesViewToolbar[\s\S]{0,200}?h-4 w-px/);
		// 顶部栏几何：py-1 + 24px 图标按钮 = 32px（BRANCH_BAR_HEIGHT），与 PaneHeader 同行高；size-7 会撑到 40px、顶穿 pane 高度预算
		assert.match(panel, /const BRANCH_BAR_HEIGHT = 32/);
		assert.match(panel, /className="flex shrink-0 items-center gap-1 border-b[^"]*px-2 py-1" ref=\{branchBarRef\}/);
		assert.doesNotMatch(`${viewGroup}${syncGroup}`, /className="size-7"/);
		assert.match(viewGroup, /className="size-6"/);
		// 分组语义：role="group" 必须带 i18n 名字，否则读屏只念「组」
		assert.match(panel, /role="group"\s+aria-label=\{t\("git\.changesViewActions"\)\}/);
		assert.match(panel, /role="group"\s+aria-label=\{t\("git\.repoSyncActions"\)\}/);
		assert.match(i18n, /"git\.changesViewActions"/);
		assert.match(i18n, /"git\.repoSyncActions"/);
	});

	test("runs silent refreshes without overlapping slow status requests", () => {
		// 静默读不重叠（exclusive 闸门），显式刷新总是抢先；在途 mutation 仍然先短路。
		assert.match(panel, /if \(silent && mutationRunningRef\.current\) return;/);
		assert.match(panel, /const request = gate\.beginRead\(\{ exclusive: silent \}\);/);
		assert.match(panel, /if \(request === undefined\) return;/);
		assert.match(panel, /gate\.endRead\(request\);/);
		// 旧的手写单飞簿记已退役：只允许闸门一处维护“在途读”。
		assert.doesNotMatch(panel, /statusRunningRequestRef/);
		assert.doesNotMatch(panel, /statusRequestRef/);
	});

	test("keeps mutation locked until IPC settles and times out the real git commands", () => {
		assert.doesNotMatch(panel, /mutationTimerRef/);
		assert.doesNotMatch(panel, /setTimeout\([\s\S]*?mutationRunningRef\.current = false/);
		assert.match(gitService, /const GIT_MUTATION_TIMEOUT_MS = 30_000;/);
		assert.ok((gitService.match(/timeout(?:Ms)?: GIT_MUTATION_TIMEOUT_MS/g) ?? []).length >= 7, "all mutation and mutation-validation git commands should have a process timeout");
	});

	test("shows details only after a short mouse hover and lazily expands files on click", () => {
		assert.match(graph, /function CommitHoverCard/);
		assert.match(graph, /createPortal\([\s\S]*?document\.body/);
		assert.match(graph, /const COMMIT_HOVER_OPEN_DELAY_MS = 500/);
		assert.match(graph, /window\.setTimeout\([\s\S]*?COMMIT_HOVER_OPEN_DELAY_MS/);
		assert.match(graph, /const COMMIT_HOVER_DISMISS_DELAY_MS = 400/);
		assert.match(graph, /window\.setTimeout\([\s\S]*?COMMIT_HOVER_DISMISS_DELAY_MS/);
		assert.match(graph, /onClick=\{\(\) => \{[\s\S]*?dismissHover\(\);[\s\S]*?toggleCommit\(commit\.hash\);/);
		assert.doesNotMatch(graph, /onFocus=\{\(event\) => scheduleHover/);
		assert.match(graph, /void loadCommitDetail\(commit\.hash\)/);
		assert.match(graph, /detailRequests\.current\.get\(hash\)/);
		assert.match(graph, /pointer-events-auto absolute z-\[var\(--z-popover\)\]/);
		assert.doesNotMatch(graph, /pointer-events-none absolute z-\[1800\]/);
		assert.match(graph, /role="dialog"/);
		assert.match(graph, /onMouseEnter=\{handleCardMouseEnter\}/);
		assert.match(graph, /onMouseLeave=\{handleCardMouseLeave\}/);
		assert.match(graph, /role="list"/);
		assert.match(graph, /role="listitem"/);
		assert.match(graph, /className=\{`git-history-row grid h-7/);
		assert.match(graph, /type="button"/);
		assert.match(graph, /aria-expanded=\{expanded\}/);
		assert.doesNotMatch(graph, /role="tree"/);
		assert.doesNotMatch(graph, /role="treeitem"/);
		assert.match(graph, /function CommitFileRow/);
		assert.match(graph, /function GraphContinuation/);
		assert.match(gitSurface, /<FileTypeIcon name=\{name\}/);
		assert.doesNotMatch(graph, /title=\{`\$\{commit\.message\}/);
		assert.match(app, /gitApi:/);
		assert.match(app, /<ProjectGitDrawer/);
		assert.match(app, /gitApi=\{git\.gitApi\}/);
		assert.match(preload, /Promise<CommitDetail \| null>/);
		assert.match(graph, /\[--git-panel-bg:var\(--color-bg-panel\)\]/);
		assert.match(graph, /git-history-file-row grid min-h-\[26px\]/);
	});

	test("opens committed files as isolated read-only first-parent diffs", () => {
		assert.match(panel, /onOpenCommitFileDiff/);
		assert.match(graph, /aria-label=\{t\("git\.openFileDiff"/);
		assert.match(graph, /props\.onOpenCommitFileDiff\(commit, file\)/);
		assert.match(app, /api\.git\.commitFileDiff/);
		assert.match(app, /showGitDiff\(\{/);
		assert.match(app, /label: `\$\{diff\.displayPath\.split[\s\S]*?\$\{commit\.shortHash\}/);
		assert.match(app, /WorkbenchContent/);
		assert.match(preload, /gitCommitFileDiff/);
		assert.match(gitIpc, /gitCommitFileDiff/);
		assert.match(gitService, /async getCommitFileDiff/);
		assert.match(gitService, /detail\.commit\.parents\[0\]/);
		assert.match(gitService, /4b825dc642cb6eb9a060e54bf8d69288fbee4904/);
		assert.match(gitService, /file\.originalPath \?\? file\.path/);
		assert.match(i18n, /"git\.openFileDiff"/);
		assert.match(graph, /focus-visible:shadow-\[inset_var\(--focus-ring\)\]/);
	});

	test("opens workspace resources into the middle workbench without drawer overlays", () => {
		assert.match(resourceTree, /focus-visible:shadow-\[inset_var\(--focus-ring\)\]/);
		// 未跟踪文件按实际状态传 untracked 组（否则服务端在 workingTree 组找不到而打不开）
		assert.match(resourceTree, /ctx\.groupType === "workingTree" && r\.status === GitStatus\.UNTRACKED/);
		assert.match(resourceTree, /"untracked"/);
		assert.match(panel, /groupType: "merge"/);
		assert.match(panel, /groupType: "index"/);
		assert.match(panel, /groupType: "workingTree"/);
		assert.match(resourceTree, /ctx\.groupType === "workingTree" \|\| ctx\.groupType === "untracked"/);
		assert.match(resourceTree, /kind: "stage"/);
		assert.match(app, /api\.git\.workspaceFileDiff/);
		assert.match(app, /showGitDiff\(\{[\s\S]*?projectId,[\s\S]*?filePath: diff\.path/);
		assert.match(app, /className="git-drawer-stack"/);
		assert.match(app, /className="git-drawer-source"/);
		assert.doesNotMatch(app, /className="git-drawer-detail"/);
		assert.match(app, /setGitDrawerDiff\(null\)/);
		assert.match(preload, /workspaceFileDiff:/);
		assert.match(gitIpc, /gitWorkspaceFileDiff/);
		assert.match(gitService, /async getWorkspaceFileDiff/);
		assert.match(gitService, /effectiveGroup === "untracked"/);
		assert.match(gitService, /effectiveGroup === "index"/);
		assert.match(gitService, /effectiveGroup === "workingTree"/);
		assert.match(resourceTree, /disabled:cursor-progress disabled:opacity-70/);
		assert.match(i18n, /"git\.openWorkspaceDiff"/);
	});

	test("hosts Git Diff in the middle workbench with split/maximize toggle", () => {
		assert.match(styles, /\.file-diff-viewer\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?width:\s*100%/);
		assert.match(app, /useState<WorkspaceContentOpenMode>/);
		assert.match(app, /const toggleGitDiffDisplayMode = useCallback/);
		assert.match(app, /setGitDiffDisplayMode\(\(mode\) => \(mode === "maximize" \? "split" : "maximize"\)\)/);
		const workbenchContent = readFileSync("src/renderer/src/components/workspace/WorkbenchContent.tsx", "utf8");
		assert.match(workbenchContent, /displayMode=\{props\.gitDiffDisplayMode\}/);
		assert.match(workbenchContent, /onToggleMode=\{props\.onToggleGitDiffMode\}/);
		assert.doesNotMatch(app, /gitDiffDisplayMode === "modal"/);
		assert.doesNotMatch(app, /gitDiffDisplayMode === "drawer"/);
	});

	test("keeps only the newest Git diff request and invalidates pending work on every close", () => {
		assert.match(app, /const gitDiffRequestSequenceRef = useRef\(0\)/);
		assert.match(app, /const request = \+\+gitDiffRequestSequenceRef\.current/g);
		assert.match(app, /request !== gitDiffRequestSequenceRef\.current/g);
		// 关闭 Git Diff 的 invalidate 逻辑已随重构收拢进 useFileEditor：
		// dismissGitDiffOnly（仅关 Diff 保留文件 tab）先递增 sequence 使在途请求失效，再清 drawer
		assert.match(app, /const dismissGitDiffOnly = useCallback\(\(\) => \{[\s\S]*?gitDiffRequestSequenceRef\.current \+= 1;[\s\S]*?setGitDrawerDiff\(null\)/);
		// 工具切换命令仍优先关闭 Git diff，统一侧栏的 Tab 则只激活面板。
		// 依赖数组可能被格式化换行（[workspace, gitDrawerDiff] 跨行）：容忍内部空白。
		const toolDrawerAction = app.match(/handleToolDrawerAction = useCallback[\s\S]*?\},?\s*\[\s*workspace,\s*gitDrawerDiff/)?.[0] ?? "";
		assert.match(toolDrawerAction, /if \(panel === "git" && gitDrawerDiff\) \{\s*closeGitDiff\(\);\s*return;\s*\}/);
		// Git 入口和已打开的标签共用开关、项目与激活回调，具体门控和点击由 gitManagementSetting 测试执行。
		assert.match(app, /const\s+rightSidebarInput\s*=\s*\{[^}]*enableGit:\s*settings\.enableGitManagement,\s*activeProjectId,[^}]*onActivatePanel:\s*workspace\.activateDrawerPanel,/);
		assert.match(app, /drawerTabs\s*=\s*buildRightSidebarTabs\(rightSidebarInput\)/);
		assert.match(app, /launcherItems\s*=\s*buildRightSidebarLauncherItems\(rightSidebarInput\)/);
	});

	test("discard flows through literal-pathspec restore and trash for untracked files", () => {
		assert.match(preload, /discard: \(projectId: string, group: "workingTree" \| "untracked", fileTarget: ProjectFileTarget, repoPath\?: ProjectFileTarget\)/);
		assert.match(gitIpc, /ipcChannels\.gitDiscard/);
		assert.match(gitService, /async discardFile/);
		assert.match(gitService, /"--literal-pathspecs", "add"/);
		assert.match(gitService, /"--literal-pathspecs", "restore", "--staged"/);
		assert.match(gitService, /"--literal-pathspecs", "restore", "--worktree"/);
		assert.match(gitService, /await unlink\(resource\.path\)/);
		// 回滚是行内 hover 按钮（label 用 discardChanges，避开 dev-divergent 的 discard label）
		assert.doesNotMatch(resourceTree, /label: t\("git\.discard"\)/);
		assert.match(resourceTree, /label: t\("git\.discardChanges"\)/);
		assert.match(resourceTree, /kind: "discard"/);
		// Changes 组只含工作区侧资源，每行都能再次暂存/回滚：GitPanel 不再算「已暂存集合」
		// 往树里传（stagedPathSet 已下线）。树组件仍保留可选 stagedPaths prop（VS Code 语义的
		// 兜底过滤），但生产装配不传它 —— 断言落在「装配不传」而不是「组件不许有这个字段」。
		assert.doesNotMatch(panel, /stagedPathSet/);
		assert.doesNotMatch(panel, /stagedPaths=\{/);
		assert.match(panel, /from "\.\/git\/GitResourceTree"/);
		assert.match(panel, /<ConfirmDialog/);
		assert.match(i18n, /"git\.discardConfirmMessage"/);
		assert.match(i18n, /"git\.discardUntrackedConfirmMessage"/);
	});
	test("provides a right-click paste menu on the commit input", () => {
		// textarea 外包 ContextMenu，单一“粘贴”项走 i18n
		assert.match(panel, /<ContextMenu>/);
		assert.match(panel, /<ContextMenuTrigger asChild>/);
		assert.match(panel, /t\("common\.paste"\)/);
		assert.match(panel, /pasteCommitClipboard/);
		// 粘贴：有 HTML 时先转纯文本（textarea 只能纯文本），无 HTML 降级纯文本
		assert.match(panel, /htmlToPlainText\(html\)/);
		assert.doesNotMatch(panel, /pasteAsPlainText|pasteAsIs/);
		// 剪贴板读取走 preload 同步 API，不依赖 document focus
		assert.match(preload, /clipboard: \{[\s\S]*?readText: \(\) => clipboardSync\(ipcChannels\.clipboardReadText, ""\)/);
		assert.match(preload, /readHtml: \(\) => clipboardSync\(ipcChannels\.clipboardReadHtml, ""\)/);
		assert.match(i18n, /"common\.paste"/);
		assert.doesNotMatch(i18n, /"common\.pasteAsPlainText"|"common\.pasteAsIs"/);
	});

	test("bounds Git diff memory and validates renderer-controlled Git inputs", () => {
		assert.match(gitService, /commitDetailCacheLimit = 16/);
		assert.match(gitService, /commitDetailCacheByteLimit = 2 \* 1024 \* 1024/);
		assert.match(gitService, /maxBuffer:\s*limit \+ 1/);
		assert.match(gitService, /Buffer\.byteLength\(stdout, "utf8"\) > limit/);
		assert.match(gitService, /metadata\.size > limit/);
		assert.match(gitService, /stdout\.includes\("\\0"\)/);
		assert.match(gitService, /resolveCommitHash/);
		assert.match(gitService, /--end-of-options/);
		assert.match(gitService, /Math\.min\(500/);
		assert.match(gitService, /resolveMutationPaths/);
		assert.match(gitService, /"--porcelain", "-z", "--untracked-files=all", "--", "\."/);
	});

	test("loads commit files against the first parent and preserves rename origins", () => {
		assert.match(gitService, /commit\.parents\[0\]/);
		assert.match(gitService, /\["diff", "--name-status", "-z", "--find-renames", commit\.parents\[0\], commit\.hash\]/);
		assert.match(gitService, /\["diff-tree", "--root", "--no-commit-id", "--name-status", "-r", "-z", "--find-renames", commit\.hash\]/);
		assert.match(gitService, /originalPath:\s*originalOrCurrentPath/);
		assert.match(gitService, /fullMessage:\s*message/);
		assert.match(i18n, /"git\.loadingCommitDetails"/);
		assert.match(i18n, /"git\.loadingCommitFiles"/);
		assert.match(i18n, /"git\.renamedFrom"/);
	});
});
