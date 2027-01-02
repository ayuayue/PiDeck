import { sessionTimelineControllerSource } from "./helpers/sessionTimelineControllerSources.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { configModalSource } from "./helpers/configModalSources.mjs";
import { gitPanelSource } from "./helpers/gitPanelSources.mjs";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

const rendererRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "renderer", "src");

const read = (relative) => readFileSync(join(rendererRoot, relative), "utf8");

const PAGE_HEADER = read("components/common/PageHeader.tsx");
const ASYNC_STATE = read("components/common/AsyncState.tsx");
const DIALOG_SIZE = read("components/common/workbenchDialogSize.ts");
const CHANGELOG_SHELL = read("components/app/settings/ChangelogReaderDialog.tsx");
const CHANGELOG_DESKTOP = read("components/app/settings/ChangelogDialog.tsx");
const CHANGELOG_PI = read("components/app/settings/PiChangelogDialog.tsx");
const SKILL_PICKER = read("components/session/ComposerSkillPicker.tsx");
const COMPOSER = read("components/session/ComposerComponents.tsx");
const THEME_SECTION = read("components/app/settings/CustomThemeSection.tsx");
const WALLPAPER = read("components/app/wallpaper/WallpaperVideoLayer.tsx");
const TIMELINE_CONTROLLER = sessionTimelineControllerSource;
const CONFIG_MODAL = configModalSource;

test("设置页在 ≤820px 恢复上下横排导航，窄内容列下 SettingRows 换行且搜索栏不重复放大镜", () => {
	const source = settingsModalSource,
		search = read("components/app/settings/SettingsSearchBox.tsx"),
		rows = read("components/app/settings/SettingRows.tsx"),
		surfaces = read("styles/surfaces.css");
	assert.match(source, /settings-layout flex min-h-0 flex-1 flex-row gap-0 bg-transparent max-\[820px\]:flex-col/);
	assert.match(source, /max-\[820px\]:w-full max-\[820px\]:border-r-0 max-\[820px\]:border-b/);
	assert.match(source, /settings-tabs flex min-h-0 flex-1 flex-col items-stretch overflow-auto border-0 rounded-none bg-transparent max-\[820px\]:flex-none max-\[820px\]:flex-row/);
	assert.match(source, /max-\[820px\]:hidden/);
	assert.match(surfaces, /\.settings-layout \{[^}]*grid-template-columns: 196px minmax\(0, 1fr\)/);
	assert.match(surfaces, /@media \(max-width: 820px\)\s*\{[\s\S]*?\.settings-tabs\s*\{[^}]*flex-direction:\s*row/);
	assert.match(search, /node\.clientWidth < 620/);
	assert.match(search, /compactSearch \? null :/);
	assert.doesNotMatch(search, /<Button[\s\S]*?<Search/);
	assert.match(rows, /@container rounded-lg border border-border-subtle\/70 bg-bg-muted\/30 p-1/);
	assert.match(rows, /@max-\[460px\]:grid-cols-1 @max-\[460px\]:items-start @max-\[460px\]:gap-2/);
	assert.match(rows, /@max-\[460px\]:justify-start/);
});
test("PageHeader 壳契约：语义化标题层级 + 统一 header 排版", () => {
	// h1 语义标题 + truncate，供全部工作区页复用（Wave 2 §3.1）
	assert.match(PAGE_HEADER, /<h1[^>]*truncate[^>]*>/, "PageHeader 必须渲染 h1 语义标题");
	assert.match(PAGE_HEADER, /border-b border-border\/40 px-5 py-3/, "统一 header 底边与内边距契约");
	assert.match(PAGE_HEADER, /aria-labelledby=\{headingId\}/, "header 需要可访问名称（指向 h1）");
	assert.match(PAGE_HEADER, /<h1 id=\{headingId\}/, "h1 携带 id 供 labelledby 引用");
	// 调用点：4 个工作区页都消费共享壳而非各自排版
	for (const [src, icon] of [
		["components/agents/market/AgentMarketHeader.tsx", /icon=\{Bot\}/],
		["components/favorites/FavoritesWorkspace.tsx", /icon=\{Star\}/],
		["components/automation/AutomationWorkspace.tsx", /icon=\{Clock\}/],
	]) {
		const content = read(src);
		assert.match(content, /<PageHeader/, `${src} 应使用 PageHeader`);
		assert.match(content, icon, `${src} 应传语义图标`);
	}
});

test("AsyncState 契约：loading 是 status live region，空态有标题与说明槽", () => {
	assert.match(ASYNC_STATE, /role="status"/, "AsyncLoadingBlock 必须是 status role");
	assert.match(ASYNC_STATE, /aria-live="polite"/, "loading 提示须为 polite live region（屏幕阅读器可感知加载完成）");
	assert.match(ASYNC_STATE, /AsyncEmptyBlock[\s\S]*?title[\s\S]*?description[\s\S]*?action/, "空态组件需要 title/description/action 三槽");
	// 调用点
	assert.match(read("components/favorites/FavoritesWorkspace.tsx"), /AsyncLoadingBlock/);
	assert.match(read("components/automation/AutomationTaskList.tsx"), /AsyncEmptyBlock/);
	assert.match(read("components/agents/market/AgentMarketGrid.tsx"), /AsyncEmptyBlock/);
});

test("Workbench Dialog 尺寸常量单源（Wave 2 §5.3）", () => {
	assert.match(DIALOG_SIZE, /WORKBENCH_DIALOG_SIZE_CLASS/, "常量必须导出");
	// 设置面板已是**页面内**surface（失活 hidden、不用 Radix Dialog），不再有弹窗尺寸问题；
	// 单源规则只约束真正的 Workbench Dialog（ConfigModal 等）。
	assert.match(CONFIG_MODAL, /WORKBENCH_DIALOG_SIZE_CLASS/, "ConfigModal 引用共享尺寸");
	// 设置自 f66a4eec0 起是会话列里的页面 Tab（铺满整列），不再共用弹框尺寸。
	assert.doesNotMatch(settingsModalSource, /WORKBENCH_DIALOG_SIZE_CLASS/, "设置页面不应再套弹框尺寸");
	assert.match(settingsModalSource, /className="settings-modal flex min-h-0 flex-1 flex-col/, "设置页面铺满会话列");
});

test("Changelog 阅读壳单源：桌面/pi 两消费方不自带 markdown 载体", () => {
	// 壳承担 ScrollArea+markdown-body+footer；消费方只保留领域差异
	assert.match(CHANGELOG_SHELL, /markdown-body/, "壳持有 markdown-body 载体");
	assert.match(CHANGELOG_SHELL, /ScrollArea/, "壳持有滚动区");
	assert.doesNotMatch(CHANGELOG_DESKTOP, /markdown-body/, "桌面 Changelog 不应自带 markdown 载体");
	assert.doesNotMatch(CHANGELOG_PI, /markdown-body/, "pi Changelog 不应自带 markdown 载体");
	assert.match(CHANGELOG_DESKTOP, /ChangelogReaderDialog/, "桌面消费共享壳");
	assert.match(CHANGELOG_PI, /ChangelogReaderDialog/, "pi 消费共享壳");
});

test("Picker 统一：Skill/Prompt 列表走 CommandPickerDialog，不再自建 Command 壳", () => {
	assert.match(COMPOSER, /export function CommandPickerDialog/, "CommandPickerDialog 必须导出供各 picker 复用");
	// 列表态迁移后：Skill/Prompt 均不再直接用 CommandInput/CommandList
	assert.doesNotMatch(SKILL_PICKER, /CommandInput/, "Skill 列表壳应由 CommandPickerPanel 承担");
	assert.doesNotMatch(SKILL_PICKER, /<Command>/, "Skill 列表不应自建 Command 根");
	assert.match(SKILL_PICKER, /CommandPickerGroup id="skills:project"/, "项目技能分组");
	assert.match(SKILL_PICKER, /CommandPickerGroup id="skills:global"/, "全局技能分组");
	// Prompt 列表态（预览态保留 PickerDialog 合法）
	const promptList = COMPOSER.slice(COMPOSER.indexOf("prompt-template-picker"));
	assert.match(promptList, /<CommandPickerDialog/, "Prompt 列表走共享壳");
	assert.doesNotMatch(promptList, /CommandInput/, "Prompt 列表壳应由 CommandPickerPanel 承担");
});

test("Toast 单通道：迁移清单内的组件不再直接 import sonner（Wave 2 §4）", () => {
	assert.doesNotMatch(THEME_SECTION, /from "sonner"/, "CustomThemeSection 须经 showNotice");
	assert.doesNotMatch(THEME_SECTION, /\btoast\(/, "CustomThemeSection 不得直呼 toast()");
	assert.doesNotMatch(WALLPAPER, /from "sonner"/, "WallpaperVideoLayer 须经 showNotice");
	assert.doesNotMatch(TIMELINE_CONTROLLER, /from "sonner"/, "时间线不直接调用 sonner");
	assert.match(THEME_SECTION, /showNotice/, "CustomThemeSection 使用 showNotice");
	const timeline = read("components/session/SessionMessageTimeline.tsx");
	const viewport = read("components/session/timeline/SessionTimelineViewport.tsx");
	assert.match(TIMELINE_CONTROLLER, /loadMoreError/);
	assert.match(timeline, /failure: controller\.loadMoreError/);
	assert.match(viewport, /page\.failure \? \([\s\S]*?role="alert"[\s\S]*?page\.failure\.reason/);
	assert.match(viewport, /page\.failure\?\.direction[\s\S]*?page\.latest[\s\S]*?page\[direction\][\s\S]*?common\.retry/);
});

test("z-layer 语义 token：不再新增 9999 旁路（Wave 2 §5）", () => {
	const gitPanel = gitPanelSource;
	assert.doesNotMatch(gitPanel, /zIndex: 9999/, "GitPanel 分支下拉须用 --z-popover");
	assert.match(gitPanel, /var\(--z-popover\)/, "GitPanel 分支下拉用语义 token");
	const popoverMorph = read("components/motion/popover-morph.tsx");
	assert.doesNotMatch(popoverMorph, /z-\[9999\]/, "popover-morph 须用 --z-drawer");
	assert.match(popoverMorph, /z-\[var\(--z-drawer\)\]/, "popover-morph 用语义 token");
});

function walkRendererFiles(dir, prefix = "") {
	const results = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) results.push(...walkRendererFiles(join(dir, entry.name), rel));
		else if (/\.(ts|tsx|css)$/.test(entry.name)) results.push(rel);
	}
	return results;
}

test("回归：--drawer-width 是右抽屉运行时宽度（关闭时为 0px、portal 外 IACVT），禁止被其他组件当静态尺寸 token 借用", () => {
	const allowed = new Set(["styles/foundation.css", "components/app/AppShell.tsx", "styles/surfaces.css"]);
	const offenders = [];
	for (const rel of walkRendererFiles(rendererRoot)) {
		if (allowed.has(rel)) continue;
		const content = read(rel);
		if (/var\(--drawer-width\)/.test(content)) offenders.push(rel);
	}
	assert.deepEqual(offenders, [], `禁止在普通组件/浮层中借用 var(--drawer-width)：${offenders.join(", ")}`);
	// surfaces.css 中只允许 .outline-hover 用来做右缘抽屉避让，不得在弹窗/内容区借用
	const surfacesRefs = read("styles/surfaces.css").match(/var\(--drawer-width\)/g) ?? [];
	assert.equal(surfacesRefs.length, 1, "surfaces.css 仅允许 .outline-hover 一处引用 var(--drawer-width)");
	// 定时任务空态不使用固定 h-64（与 AsyncEmptyBlock 的 py-16 叠加会在多行文案下裁切顶部）
	assert.doesNotMatch(read("components/automation/AutomationTaskList.tsx"), /<AsyncEmptyBlock[\s\S]*?className="[^"]*(?<![\w-])h-64(?![\w-])/);
});

test("回归：Calendar 使用 Tailwind v4 变量简写并保留默认 root 类名（日期弹层不再塌缩）", () => {
	const calendar = read("components/ui-shadcn/calendar.tsx");
	// v3 的 `h-[--cell-size]` 在 v4 会输出非法声明 `height:--cell-size` 被浏览器丢弃；必须写 `(--cell-size)`。
	assert.doesNotMatch(calendar, /\[--cell-size\]/, "不得使用 Tailwind v3 方括号变量简写 [--cell-size]");
	for (const util of ["h-(--cell-size)", "w-(--cell-size)", "px-(--cell-size)", "min-w-(--cell-size)", "size-(--cell-size)"]) {
		assert.ok(calendar.includes(util), `Calendar 需使用 v4 变量简写 ${util}`);
	}
	// 调用方传 `classNames={{ root: "w-full" }}` 固定弹层宽度时，不能把默认的 rdp-root / w-fit 覆盖丢掉。
	assert.match(calendar, /root:\s*cn\("w-fit",\s*defaultClassNames\.root,\s*classNames\?\.root\)/, "Calendar 需合并调用方 root classNames");
});
