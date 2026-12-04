import { useAtomValue } from "jotai";
import { Check, ChevronDown, ChevronRight, CircleStop, CircleX, Copy, FileDown, FileText, Fingerprint, Folder, Globe, Link2, ListChecks, MessagesSquare, Pencil, PanelLeft, PanelRight, Pin, PinOff, ListRestart, Play, Plus, RefreshCcw, RotateCw, Star, StarOff, Target, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, sessionRecordsAtom, projectInventoryByIdAtom, projectByIdAtomFamily, acpEnabledAtom, acpToolsAtom } from "../../atoms";
import { t } from "../../i18n";
import { displayProjectDirectoryName } from "../../rendererUtils";
import { copyTextWithCopiedNotice } from "../../utils/clipboardNotice";
import { motion, useReducedMotion } from "motion/react";
import { AnimatedBadge } from "../motion/animated-badge";
import { EASE_OUT } from "../../lib/ease";
import { resolveTabLayoutGeneration } from "../../utils/sessionTabMotion";
import { handleRadioGroupKeys, radioGroupTabIndex } from "../../utils/radioGroupKeys";
import { sessionStatusBadge } from "../../utils/sessionStatusBadge";
import { canRunSessionAction, type SessionReloadMode, type SessionRunAction, type SessionRunCapabilities, type SessionRunControlView } from "../../utils/sessionCommands";
import { sessionDisplayName } from "../../utils/sessionDisplayName";
import { Button } from "../ui-shadcn/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../ui-shadcn/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "../ui-shadcn/popover";
import { Tooltip, TooltipContent, TooltipTrigger, useHoverOnlyTooltip } from "../ui-shadcn/tooltip";
import { cn } from "../../lib/utils";
import { AcpBackendMark, AcpToolLogo, SessionBackendBadge, SessionChannelMark, SideTaskMark } from "./SessionSourceBadge";
import { TitleScrollText } from "../sidebar/TitleScrollText";
import { SessionHeader } from "./SessionHeader";
import type { SessionMenuRunControl } from "./SessionActionsMenu";
import { SessionActivityIndicator } from "./SessionActivityIndicator";
import { useFavorites } from "../../hooks/useFavorites";
import { TAB_CLOSE_BUTTON_CLASS } from "../../utils/tabCloseButton";
import { handleTabActivationKeys, isTabCloseActivationKey } from "../../utils/tabActivationKeys";

import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { buildSessionTabBarEntries, flattenSessionTabBarEntries, GROUP_COLOR_VALUES } from "../../utils/sessionTabGroups";
import { buildSessionTabDropUnits, resolveSessionTabDropTarget, type SessionTabDropUnit } from "../../utils/sessionTabDrag";
import { SESSION_TAB_BADGE_EXTRA_WIDTH } from "../../../../shared/sessionTabWidth";

/**
 * 分屏组预设色板（浏览器标签组风格）。
 * 第一个为默认色，与 SPLIT_GROUP_DEFAULT_COLOR 保持一致；labelKey 走 i18n。
 */
const SPLIT_GROUP_COLOR_NAMES = ["blue", "green", "yellow", "orange", "red", "purple", "pink", "gray"] as const;

/**
 * Tab 本体的键盘焦点环：画在整颗胶囊上（含关闭钮），因为 tab 与关闭钮是同级节点，
 * 任何一个拿到键盘焦点都该让整颗 Tab 亮起来。
 *
 * `focus-visible:*` 负责焦点落在 Tab 本体：`:has(:focus-visible)` 只匹配「有后代被聚焦」，
 * 匹配不到自己，两者必须都写。`focus-visible:outline-none` 由关闭钮自己抵消
 * foundation.css legacy 层的 button 黑色外环，避免双环。
 */
const TAB_KEYBOARD_FOCUS_CLASS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring";
/** Tab 关闭钮的键盘可见性：焦点到它就直接显形，不用先 hover。 */
const TAB_CLOSE_KEYBOARD_CLASS = "focus-visible:opacity-100 focus-visible:outline-none";

/**
 * 色值来源是 utils/sessionTabGroups 的 GROUP_COLOR_VALUES（项目分组与分屏组共用同一套）。
 * 这里只补 name 与 i18n key，**不再重复写字面色**——两处各存一份正是色板漂移的老路。
 */
export const SPLIT_GROUP_COLOR_PALETTE = SPLIT_GROUP_COLOR_NAMES.map((name, index) => ({
	name,
	value: GROUP_COLOR_VALUES[index],
	labelKey: `session.splitGroup.color.${name}` as const,
}));

/**
 * 会话 Tab 栏（浏览器式多 Tab）：标题栏下方展示当前打开的所有会话。
 *
 * 生命周期约定（省内存 + 复用 Agent 的最佳实践）：
 * - 点击 Tab = 切换会话（只改 currentSessionId，不启动/停止任何 Agent）；
 * - 关闭 Tab = 仅从列表移除，**不 kill Agent**——后台 Agent 保持运行，
 *   再次打开同一会话时复用已绑定运行时并重新加载最新历史；
 * - 全部 Agent 只在应用整体退出时统一停止（main 进程 before-quit 路径）。
 *
 * 固定（pin）与排序：
 * - 固定 Tab 前置、宽度更小、无关闭按钮，右键/下拉菜单可取消固定；
 * - 拖拽 Tab 可排序，固定/普通区间交叉拖动会自动转换固定状态；
 * - 拖到聊天区边缘可分屏（见 SessionSplitStage）。
 *
 * 操作入口（融合对方收敛方案）：
 * - 每个会话 Tab 的下拉按钮（或右键）打开操作菜单：切换到该会话、固定、
 *   停止 Agent（仅当前 Tab，保留会话与 Tab）、重启（仅当前 Tab）、关闭/关闭其他/关闭全部；
 * - 当前 Tab 识别：灰色柔和实底（选中态背景 = --color-bg-active，与左侧 SessionTree 选中态
 *   同一套语义），直接画在激活 Tab 自己身上、切换瞬时出现；不做滑动/浮起/阴影/底部横条
 *   （2026-10 用户指定取消 beui 同款 layoutId 共享投影：旧实现下选中底色会从上一个 Tab 滑到新 Tab）。
 *   （曾因过粗被弃用）。

/** “+” 下拉里的新建目标：聊天对话区或已打开项目 */
export type NewSessionTarget = {
	projectId: string;
	label: string;
	isChat: boolean;
};

/** 工作台文件/Diff Tab：与会话 Tab 共用同一条栏、同一套视觉（不再单独绿条栏） */
export type WorkbenchEditorTabItem = {
	id: string;
	label: string;
	title?: string;
	preview?: boolean;
	active?: boolean;
};

/**
 * 页面式工作区 Tab（定时任务 / 智能体）：与会话 Tab 同栏并列的伪 Tab，但不是会话。
 * 不参与会话固定/拖拽/分屏，也不进 sessionTabIds；点击激活页面，关闭即卸载页面。
 */
export type WorkspacePageTabItem = {
	id: string;
	title: string;
	icon?: React.ComponentType<{ className?: string }>;
	/** 该页面当前正在呈现（active=false 表示 Tab 仍打开但会话在前台）。 */
	active?: boolean;
	onSelect: () => void;
	onClose: () => void;
};

/** Tab 栏工具开关项：App 层装配（与抽屉活动栏动作同构），本栏只负责渲染与激活态展示。 */
export type SessionToolAction = {
	id: string;
	label: string;
	icon: ReactNode;
	active?: boolean;
	/** 参数放宽到 HTMLElement：按钮既可直渲染也可作为下拉菜单项挂载。 */
	onClick: (event: React.MouseEvent<HTMLElement>) => void;
};

export type SessionTabsBarProps = {
	simple?: boolean;
	tabs: readonly string[];
	/**
	 * 会话 Tab 最大宽度（px，80–400）：来自外观设置 sessionTabMaxWidth，
	 * 经 SESSION_TAB_BADGE_EXTRA_WIDTH 换算后写入 CSS 变量控制各 Tab 封顶。
	 * 不设下限宽度：Tab 仍按内容收缩，短标题不受影响。
	 */
	tabMaxWidth: number;
	pinnedTabs: readonly string[];
	/** VS Code 式预览 Tab（斜体）；至多一个 */
	previewTabId?: string | null;
	currentSessionId?: string;
	onSelect: (sessionId: string) => void;
	/** 双击预览 Tab → 常驻（与侧栏双击同语义） */
	onPromotePreview?: (sessionId: string) => void;
	onClose: (sessionId: string) => void;
	onCloseOthers: (sessionId: string) => void;
	onCloseAll: () => void;
	/** 新建会话目标（聊天区置顶 + 已打开项目），由 App 从项目库存装配 */
	newSessionTargets: readonly NewSessionTarget[];
	onNewSessionInProject: (projectId: string) => void;
	/** 新建 ACP 工具会话（acpEnabled 门控后由 App 提供；菜单里按工具→项目二级选择） */
	onNewAcpSession?: (projectId: string, toolId: string) => void;
	onTogglePin: (sessionId: string) => void;
	onReorder: (sourceId: string, targetId: string, position: "before" | "after") => void;
	/** 右侧抽屉总开关：打开/关闭整块右侧面板（活动栏在抽屉内、系统按钮下方）。 */
	onToggleDrawer?: () => void;
	drawerOpen?: boolean;
	/** 左侧栏已收起时，在 Tab 栏左侧提供展开入口（替代浮动按钮）。 */
	listCollapsed?: boolean;
	onToggleListCollapsed?: () => void;
	/** 当前会话的状态/操作区；嵌入 Tab 栏后不再单独占用标题行。 */
	actions?: ReactNode;
	/** 工具开关（草稿纸/终端/外部编辑器等）：原右侧悬浮工具条上收至此，排在抽屉开关左侧。 */
	toolActions?: readonly SessionToolAction[];
	/** 开始/结束拖拽会话 Tab 时通知外层（用于分屏落点预览）。 */
	onDragSessionChange?: (sessionId: string | null) => void;
	/** 分屏组：分屏内会话聚合为组（浏览器标签组风格：颜色标记 + 展开/收起）。 */
	splitGroupIds?: readonly string[];
	/** 分屏组胶囊收起状态（收起时组内 Tab 隐藏，只显示组头） */
	splitGroupCollapsed?: boolean;
	onToggleSplitGroup?: () => void;
	/** 分屏组自定义名称（空则用默认文案） */
	splitGroupName?: string;
	/** 分屏组颜色（组色条 + 组内 Tab 竖条） */
	splitGroupColor?: string;
	onSplitGroupRename?: (name: string) => void;
	onSplitGroupColorChange?: (color: string) => void;
	/** 取消分屏：全部会话退出分屏布局 */
	onExitAllSplit?: () => void;
	/**
	 * 中间栏打开的文件/Diff Tab。挂在同一条 session-tabs-bar 上，
	 * 避免内容区再开第二套「绿条」Tab 栏。
	 */
	editorTabs?: readonly WorkbenchEditorTabItem[];
	/**
	 * 页面式宿主插件面板（presentation:"page"）作为伪 Tab 挂进本栏：打开时占据会话区，
	 * 会话 Tab 全部退为非选中（currentSessionId 由装配层置 undefined）；关闭伪 Tab 即收起插件页。
	 * simple 模式不渲染（无 Tab 栏语义，插件页直接铺满会话区）。
	 */
	pluginTab?: { title: string; icon?: React.ComponentType<{ className?: string }>; onClose: () => void } | null;
	/**
	 * 页面式工作区 Tab（定时任务 / 智能体）：挂在会话 Tab 之后、与会话同栏，
	 * 激活时页面覆盖会话列（装配层把 currentSessionId 置 undefined，会话 Tab 退非选中）。
	 */
	pageTabs?: readonly WorkspacePageTabItem[];
	onSelectEditorTab?: (tabId: string) => void;
	onCloseEditorTab?: (tabId: string) => void;
	onPromoteEditorPreview?: (tabId: string) => void;
	/**
	 * 当前会话的运行控制（全状态）：能力由 renderer 侧策略纯函数给出，
	 * 本组件只按结论渲染与置灰，不做状态分叉。undefined = 无当前会话。
	 * 会话头部控制钮（SessionActionsControl）与 Tab 右键菜单共用同一份快照。
	 */
	runControl?: SessionMenuRunControl;
	/**
	 * 打开当前会话的代理设置弹框（网络代理）。
	 * 与侧栏「会话代理」同源：改完保存即自动重启 runtime 生效，不需要手动「停止 → 启动」。
	 * undefined = 无当前会话或宿主不支持（如 DSH 共享 host）。
	 */
	onOpenProxySetting?: () => void;
	/**
	 * 当前会话的「会话操作」组：重命名 / 复制会话 / 导出 HTML / 复制会话文件路径 / 打开会话文件。
	 * 搜索定位到的会话可能不在侧栏可见（侧栏只渲染部分行），⋯ 菜单是唯一稳定入口；
	 * 可见性判定与侧栏会话右键菜单同一套（DSH 历史会话无宿主文件 → 隐藏复制/导出/路径组）。
	 * undefined = 无当前会话（引导页等），整组不渲染。
	 */
	sessionActions?: SessionTabActions;
	/**
	 * Tab 右键菜单的「会话操作」组：按被右键 Tab 的 sessionId 参数化（后台 Tab 同样可操作）。
	 * 装配层与 sessionActions 同一工厂（能力闸门一致）；返回 undefined = 无该会话记录，整组不渲染。
	 */
	contextSessionActions?: (sessionId: string) => SessionTabActions | undefined;
	/**
	 * Tab 右键菜单的运行控制组：按被右键 Tab 的 sessionId 现算能力（后台 Tab 同样可操作）。
	 * 与右上角 ⋯ 菜单共用同一套策略函数；返回 undefined = 无 runtime/会话，整组不渲染。
	 */
	contextRunControl?: (sessionId: string) => SessionRunControlView | undefined;
};

/** 会话操作组（⋯ 菜单与 Tab 右键菜单共用）：能力闸门由装配层按目标会话算好
 *  （草稿/DSH/无文件路径），渲染层只按 flags 与回调存在性出菜单项。 */
export type SessionTabActions = {
	/** 复制会话：live 走 clone 分流（DSH 亦可），历史走 copyRecord；草稿会话隐藏 */
	canCopySession: boolean;
	/** 导出 HTML：DSH 无实现，隐藏 */
	canExportHtml: boolean;
	/** 有会话文件：无（草稿/DSH）则隐藏「复制路径 / 打开文件」 */
	hasFilePath: boolean;
	onCopySession: () => void;
	onCopySessionFilePath: () => void;
	onOpenSessionFile?: () => void;
	onExportSessionHtml?: () => void;
	/** 重命名回调；undefined（草稿期）时隐藏入口——草稿自动命名前先钉名字会进 manual 终态 */
	onRename?: () => void;
	/** 以目标会话的项目/后端新建一条侧边任务；undefined 时隐藏入口 */
	onCreateSideTask?: () => void;
};

export function SessionTabsBar(props: SessionTabsBarProps) {
	const embeddedHeaderRef = useRef<HTMLDivElement>(null);
	const { tabs, pinnedTabs, currentSessionId, previewTabId, tabMaxWidth } = props;
	const dragSourceRef = useRef<string | null>(null);
	const dragTargetRef = useRef<{ targetId: string; position: "before" | "after" } | null>(null);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	// 拖拽插入指示：当前悬停的目标 Tab 与插入侧（before=左缘 / after=右缘）
	const [dragIndicator, setDragIndicator] = useState<{ targetId: string; position: "before" | "after" } | null>(null);
	// 分屏组管理菜单（右键胶囊打开）：重命名草稿
	const [splitGroupMenuOpen, setSplitGroupMenuOpen] = useState(false);
	const [splitGroupNameDraft, setSplitGroupNameDraft] = useState("");
	// 色板是 role="radiogroup"：整组一个 Tab 停靠点，方向键换项（null=尚未用键盘进入，停靠在已选中项）
	const [colorFocusIndex, setColorFocusIndex] = useState<number | null>(null);
	const colorSwatchRefs = useRef<(HTMLButtonElement | null)[]>([]);
	// 菜单关闭后把焦点还给胶囊：Popover 没有 Trigger，Radix 无处可还，焦点会掉到 body
	const splitGroupCapsuleRef = useRef<HTMLButtonElement | null>(null);

	// —— 按项目分组 + 分屏组折叠（始终生效，不再受开关控制）——
	// 分组排序是会话 Tab 的固有行为：新会话归入其所属项目组的尾部（按 tabs 原序归组，天然保证
	// “新开会话加到自己项目组尾”）；组在视觉上只以 `|` 边界体现，不渲染胶囊/颜色/折叠。
	// 2026-09 收敛：旧“浏览器标签组胶囊 + 开关”已废弃，分组成为默认。
	const sessionRecords = useAtomValue(sessionRecordsAtom);
	const projectsById = useAtomValue(projectInventoryByIdAtom);

	// 显示单元序列：渲染顺序与 Ctrl+Tab 循环顺序的唯一来源（issue #346）——快捷键侧
	// （useSessionWorkspaceChrome）消费同一纯函数，避免一边按底层打开顺序切换、一边按聚拢顺序显示。
	// 分屏组在渲染层折叠成「组头胶囊 + 组内 Tab」节点，组内 Tab 不参与项目分组。
	const tabBarEntries = useMemo(
		() =>
			buildSessionTabBarEntries(tabs, pinnedTabs, props.splitGroupIds ?? [], (sessionId) => {
				const record = sessionRecords[sessionId];
				const projectId = record?.projectId;
				if (!projectId) return undefined;
				return { projectId, name: projectsById[projectId]?.name };
			}),
		[props.splitGroupIds, tabs, pinnedTabs, sessionRecords, projectsById],
	);

	// —— 关 Tab 后剩余 Tab 收拢 ——
	// 生成数只在 Tab 集合变化时 +1（见 resolveTabLayoutGeneration）：其余渲染里
	// layoutDependency 不变，motion 不再重新测量，避免状态徽章刷新拖慢整条 Tab 栏。
	// 显示顺序复用 flattenSessionTabBarEntries（与 Ctrl+Tab 循环同源），不再手写一遍展开逻辑。
	const tabLayoutIds = useMemo(() => flattenSessionTabBarEntries(tabBarEntries), [tabBarEntries]);
	const tabLayoutRef = useRef<{ ids: readonly string[]; generation: number } | null>(null);
	const tabLayoutGeneration = resolveTabLayoutGeneration(tabLayoutRef.current?.ids ?? null, tabLayoutIds, tabLayoutRef.current?.generation ?? 0);
	useLayoutEffect(() => {
		tabLayoutRef.current = { ids: tabLayoutIds, generation: tabLayoutGeneration };
	}, [tabLayoutIds, tabLayoutGeneration]);
	const reduceMotion = useReducedMotion();

	// —— 滚动容器 ref（拖拽排序与新建菜单共用）——
	const scrollRef = useRef<HTMLDivElement>(null);

	// —— Tab 横向溢出检测 + 当前 Tab 自动滚动可见 ——
	// Tab 多到横向溢出（会话恢复/新建/关组/分屏收起都会改变内容宽度）时，当前会话
	// Tab 可能被挤到屏幕外。核心解决方式：**把当前 Tab 自动滚到可见**（而不是提示用户
	// 怎么滚）—— 任何时刻用户都能看到自己在哪个会话。策略：
	// 1) 检测溢出（供右侧渐变显示「还有更多」）：ResizeObserver（容器自身变化）+
	//    依赖数组（Tab 内容变化时重建 effect 重检；这些只改 scrollWidth 不改容器自身尺寸，
	//    单靠 ResizeObserver 永远不触发）。
	// 2) 自动滚动：currentSessionId 变化时，若当前 Tab 不在滚动容器可视区内，
	//    立即调整 scrollLeft 让当前 Tab 居中可见（仅移动容器横向滚动，不滚动页面）。
	//    效果：切换/恢复会话后，当前 Tab 永远出现在可视区域，无需手动滚动。
	const [tabsOverflow, setTabsOverflow] = useState(false);

	// 确保当前会话 Tab 滚入容器可视区：仅当它被挤出视口（左/右侧不可见）才滚动。
	// 不直接调 scrollIntoView（会滚动整页/干扰上下文），而是手动调 scrollLeft，
	// 目标位置 = 当前 Tab 居中（容器宽度一半处），这样视觉上当前 Tab 在中央。
	const ensureActiveTabVisible = useCallback(() => {
		const container = scrollRef.current;
		const tabEl = container?.querySelector<HTMLElement>(`[data-session-id="${currentSessionId}"]`);
		if (!container || !tabEl) return;
		const cRect = container.getBoundingClientRect();
		const tRect = tabEl.getBoundingClientRect();
		// 当前 Tab 完整在可视区内（左右 1px 容差），无需滚动
		if (tRect.left >= cRect.left - 1 && tRect.right <= cRect.right + 1) return;
		// 定位：当前 Tab 相对于滚动内容的位置（offsetLeft 相对容器内容流）
		const left = tabEl.offsetLeft - (container.clientWidth - tabEl.offsetWidth) / 2;
		container.scrollLeft = Math.max(0, left);
	}, [currentSessionId]);

	// 挂载时 + 当前会话变化时 + Tab 列表变化时：始终把当前 Tab 滚到可见。
	// 注意依赖数组要把 props.tabs 也纳入：会话恢复是异步的（挂载后 sessionRecords
	// 才补齐），仅依赖 currentSessionId 时「恢复完成、Tab 变多」这一时间点不会重跑，
	// 当前 Tab 仍可能被新恢复的 Tab 挤到屏幕外。
	useLayoutEffect(() => {
		ensureActiveTabVisible();
	}, [ensureActiveTabVisible, props.tabs]);

	// —— 溢出检测（仅供右侧渐变判断）——
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const check = () => {
			// +1 容差：亚像素误差（如 0.5px 溢出）不视为溢出，避免抖动。
			const overflow = el.scrollWidth > el.clientWidth + 1;
			setTabsOverflow(overflow);
		};
		check();
		const resizeObserver = new ResizeObserver(check);
		resizeObserver.observe(el);
		return () => {
			resizeObserver.disconnect();
		};
	}, [props.tabs, props.pinnedTabs, props.splitGroupIds, props.splitGroupCollapsed, props.editorTabs, props.pageTabs]);

	// —— 拖拽排序：容器级落点解析 ——
	// 旧实现把 dragover/drop 挂在 Tab 自身。HTML5 拖放只给「指针下方元素」派发 drop，
	// Tab 之间的 gap、末尾空白、「+」按钮都没有处理器 —— 指针滑进缝隙后不再有 drop，
	// 指示线却还停在上一帧的位置（issue #453 根因一）。现在容器统一接事件，落点按
	// **屏幕上看到的矩形**解析（缝隙/留白退化为最近的 Tab，见 utils/sessionTabDrag）。
	const dragOverFrameRef = useRef<number | null>(null);
	const dragPointerXRef = useRef<number | null>(null);

	const measureDropUnits = useCallback((): SessionTabDropUnit[] => {
		const container = scrollRef.current;
		if (!container) return [];
		return buildSessionTabDropUnits(tabBarEntries, (sessionId) => {
			const element = container.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(sessionId)}"]`);
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			return { left: rect.left, width: rect.width };
		});
	}, [tabBarEntries]);

	const applyDropTarget = useCallback(
		(pointerX: number) => {
			const sourceId = dragSourceRef.current;
			if (!sourceId) return;
			const resolved = resolveSessionTabDropTarget(measureDropUnits(), pointerX, sourceId);
			// 落在自己身上 = 拖回原位：不显示指示线，松手也不写盘。
			const next = resolved && resolved.targetId !== sourceId ? resolved : null;
			dragTargetRef.current = next;
			// 指示线随悬停实时更新；仅位置变化时 setState，避免高频 re-render
			setDragIndicator((current) => {
				if (current === next) return current;
				if (current && next && current.targetId === next.targetId && current.position === next.position) return current;
				return next;
			});
		},
		[measureDropUnits],
	);

	const cancelDragOverFrame = useCallback(() => {
		if (dragOverFrameRef.current !== null) {
			cancelAnimationFrame(dragOverFrameRef.current);
			dragOverFrameRef.current = null;
		}
		dragPointerXRef.current = null;
	}, []);
	// 拖拽结束/组件卸载时取消在帧回调：迟到的判定不得再写状态。
	useEffect(() => cancelDragOverFrame, [cancelDragOverFrame]);

	const resetDrag = useCallback(() => {
		cancelDragOverFrame();
		dragSourceRef.current = null;
		dragTargetRef.current = null;
		setDraggingId(null);
		setDragIndicator(null);
		props.onDragSessionChange?.(null);
	}, [cancelDragOverFrame, props.onDragSessionChange]);

	const handleTabsDragOver = (event: React.DragEvent<HTMLDivElement>) => {
		// 不是从本栏起拖的（外部文件/文本）：不接管，保持浏览器默认拒绝。
		if (!dragSourceRef.current) return;
		// preventDefault 必须同步留在事件里（浏览器契约），几何判定合并到每帧一次。
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
		dragPointerXRef.current = event.clientX;
		if (dragOverFrameRef.current !== null) return;
		dragOverFrameRef.current = requestAnimationFrame(() => {
			dragOverFrameRef.current = null;
			const pointerX = dragPointerXRef.current;
			if (pointerX === null || !dragSourceRef.current) return;
			applyDropTarget(pointerX);
		});
	};

	const handleTabsDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
		const related = event.relatedTarget;
		// 在 Tab 之间移动时 relatedTarget 仍在容器内：不要闪烁清空指示线。
		if (related instanceof Node && event.currentTarget.contains(related)) return;
		dragTargetRef.current = null;
		setDragIndicator(null);
	};

	const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
		const sourceId = dragSourceRef.current;
		if (!sourceId) return;
		event.preventDefault();
		// 松手点可能已经落在缝隙/末尾空白：按当前指针重算，而不是复用上一帧的指示线状态。
		const target = resolveSessionTabDropTarget(measureDropUnits(), event.clientX, sourceId);
		resetDrag();
		if (target && target.targetId !== sourceId) {
			props.onReorder(sourceId, target.targetId, target.position);
		}
	};

	const handleDragEnd = () => resetDrag();

	// Tab 超宽时用贯穿滚动：垂直滚轮（无 shift）在 tab 条上改为横向滚动，
	// 否则 overflow-x-auto + [scrollbar-width:none] 下只用触控板横扭/shift+滚轮，
	// 普通鼠标滚轮无法浏览溢出 Tab。这里显式取纵/横向量较大者重定向到 scrollLeft。
	//
	// 2027-02 修正：React onWheel 挂在根容器上是 passive 监听，preventDefault
	// 实际无效（只打 "passive event listener" 告警，穿透语义与注释意图不符）。
	// 改为原生非 passive 监听（与 SurfaceComponents 的会话区滚轮同款写法）。
	// 边界读集中在写 scrollLeft 之前，避免同一次事件里读→写→读交错强制布局。
	const handleTabsWheel = useCallback((event: WheelEvent) => {
		const el = scrollRef.current;
		if (!el) return;
		// 仅在确有横向溢出时接管（未溢出时任何滚轮都无副作用）
		const scrollWidth = el.scrollWidth;
		const clientWidth = el.clientWidth;
		if (scrollWidth <= clientWidth) return;
		const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
		const prevScrollLeft = el.scrollLeft;
		el.scrollLeft = prevScrollLeft + delta;
		// 已滚到横向边界时才让事件穿透（垂直滚动仍留个边角用）；否则吞掉避免页面晃动
		if (event.deltaY && el.scrollLeft > 0 && el.scrollLeft < scrollWidth - clientWidth) {
			event.preventDefault();
		}
	}, []);
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const handler = (event: WheelEvent) => handleTabsWheel(event);
		el.addEventListener("wheel", handler, { passive: false });
		return () => el.removeEventListener("wheel", handler);
	}, [handleTabsWheel]);

	// 下拉经 Portal 挂到 body；勿写 px-*（会盖掉自定义标题栏为窗口控件留的 padding-right）。
	// 抽屉开关始终在本栏最右侧；打开抽屉后靠 CSS 取消窗口控件让位，避免按钮被空出一截。
	// --session-tab-max-*：外观设置可调的 Tab 宽度上限，徽标 Tab 额外加 28px（见 shared/sessionTabWidth.ts）。
	return (
		<div
			className={cn(
				"session-tabs-bar flex h-10 shrink-0 items-center gap-1 overflow-x-clip border-b border-border/40 bg-bg-page pl-[max(0.5rem,var(--session-tabs-left-inset,0.5rem))]",
				// 简洁模式与会话栏同高（40px），去掉底边线靠底色差分区。
				// 左内距只在侧栏展开时固定 16px：侧栏收起后本栏顶到窗口左缘，mac 上必须
				// 让位系统红绿灯——留给 foundation.css 的 .list-collapsed 规则算
				// calc(红绿灯宽 + 8px)，这里写死会把它盖掉（utilities 层高于 legacy）。
				props.simple && cn("simple-session-header border-0 bg-transparent", !props.listCollapsed && "[--session-tabs-left-inset:16px]"),
			)}
			style={
				{
					"--session-tab-max-w": `${tabMaxWidth}px`,
					"--session-tab-max-w-badged": `${tabMaxWidth + SESSION_TAB_BADGE_EXTRA_WIDTH}px`,
				} as CSSProperties
			}
		>
			{/* 侧栏收起后的唯一恢复入口：简洁模式同样需要（该模式不再有独立的顶部导航行）。 */}
			{props.listCollapsed && props.onToggleListCollapsed ? (
				<Button type="button" variant="ghost" size="icon-sm" className="list-toggle-native size-7 shrink-0" aria-label={t("app.expandList")} title={t("app.expandList")} onClick={props.onToggleListCollapsed}>
					<PanelLeft className="size-3.5" aria-hidden="true" />
				</Button>
			) : null}
			{/* h-full 不是为了排版：Tab 的键盘焦点环画在胶囊外侧（2px 宽 + 2px 偏移），
			   滚动容器的裁剪盒必须比 Tab 高，否则上下两段环被切掉、只剩左右两条竖线。 */}
			<div className="relative flex h-full min-w-0 flex-1 items-center">
				<div
					ref={scrollRef}
					/* -mx-1 px-1：Tab 的焦点环画在胶囊外侧 4px，滚动容器的裁剪盒要留出这段余量，
					   否则第一个/最后一个 Tab 的环被切成半截（负外边距把 4px 内距「还」回去，Tab 位置不变）。 */
					className="session-tabs-scroll relative -mx-1 flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden px-1 [scrollbar-width:none]"
					onDragOver={handleTabsDragOver}
					onDragLeave={handleTabsDragLeave}
					onDrop={handleDrop}
				>
					{(() => {
						// 分屏组：组内会话聚合渲染（组头胶囊 + 颜色标记）；收起时组内 Tab 隐藏
						const hasSplitGroup = tabBarEntries.some((entry) => entry.kind === "split");
						const groupCollapsed = hasSplitGroup && Boolean(props.splitGroupCollapsed);
						// 包装层只负责布局位移：关闭中间 Tab 后右侧 Tab 播 0.16s 收拢，而不是瞬移。
						// layoutDependency 用集合生成数（见 resolveTabLayoutGeneration）：状态徽章/标题刷新不触发重测。
						const renderTab = (sessionId: string) => (
							<motion.div key={sessionId} layout="position" layoutDependency={tabLayoutGeneration} transition={{ layout: { duration: reduceMotion ? 0 : 0.16, ease: EASE_OUT } }} className="flex shrink-0">
								<SessionTab
									simple={props.simple}
									sessionId={sessionId}
									active={sessionId === currentSessionId}
									pinned={pinnedTabs.includes(sessionId)}
									preview={sessionId === previewTabId}
									dragging={draggingId === sessionId}
									// 指示线插在目标 Tab 的边缘：before=左缘，after=右缘
									indicator={dragIndicator && dragIndicator.targetId === sessionId ? dragIndicator.position : null}
									// 运行中反馈徽章只对当前会话有意义（作用于其绑定的 Agent 运行时），非当前 Tab 不显示；
									// 运行控制菜单项已上收右上角 ⋯ 菜单，Tab 只保留转动态展示
									isStopping={sessionId === currentSessionId ? props.runControl?.isStopping : undefined}
									isRestarting={sessionId === currentSessionId ? props.runControl?.isRestarting : undefined}
									isReloading={sessionId === currentSessionId ? props.runControl?.isReloading : undefined}
									onSelect={props.onSelect}
									onPromotePreview={props.onPromotePreview}
									onClose={props.onClose}
									onCloseOthers={props.onCloseOthers}
									onCloseAll={props.onCloseAll}
									onTogglePin={props.onTogglePin}
									// 右键菜单的「会话操作」组（重命名/复制/导出/路径/打开）：按本 Tab 的 sessionId 现取，
									// 后台 Tab 也能操作；工厂与 ⋯ 菜单 sessionActions 同源（App 同一装配）。
									sessionActions={props.contextSessionActions?.(sessionId)}
									// 运行控制组：按被右键 Tab 现算能力，后台 Tab 的停止/重启/重载也走这里。
									runControl={props.contextRunControl?.(sessionId)}
									onDragStart={(event) => {
										dragSourceRef.current = sessionId;
										dragTargetRef.current = null;
										setDraggingId(sessionId);
										props.onDragSessionChange?.(sessionId);
										event.dataTransfer.effectAllowed = "move";
										event.dataTransfer.setData(SESSION_TAB_DRAG_MIME, sessionId);
										event.dataTransfer.setData("text/plain", sessionId);
									}}
									onDragEnd={handleDragEnd}
								/>
							</motion.div>
						);
						if (props.simple)
							return (
								<>
									{currentSessionId && renderTab(currentSessionId)}
									{/* 页面式工作区 Tab（定时任务 / 智能体）：简洁模式也保留入口与关闭按钮 */}
									{props.pageTabs?.map((tab) => (
										<WorkspacePageTab key={tab.id} tab={tab} />
									))}
									{currentSessionId && !hasSplitGroup && <SessionHeader mode="session" sessionId={currentSessionId} embedded headerRef={embeddedHeaderRef} runControl={props.runControl} menu={{ sessionActions: props.sessionActions, toolActions: props.toolActions, onOpenProxySetting: props.onOpenProxySetting }} />}
									{hasSplitGroup && (
										<Button variant="ghost" size="icon-sm" aria-label={t("session.splitGroup.exitAll")} title={t("session.splitGroup.exitAll")} onClick={props.onExitAllSplit}>
											<X className="size-3.5" />
										</Button>
									)}
								</>
							);
						// —— 顶层 Tab 节点：普通 Tab / 项目分组 / 分屏组胶囊。显示单元由共享纯函数
						// buildSessionTabBarEntries 给出（与 Ctrl+Tab 循环同源），这里只负责渲染节点 + 在单元边界插分隔线。
						// 分隔线策略：单元边界插线（进入/离开分组、分屏组之间），连续两个自由 Tab 之间不插；
						// 同一项目分组内相邻 Tab 不插线（保持组内连续），避免浏览器式分隔线把分组切散。
						// 强度：border-default（#dfdfdf）再打五折后与白底几乎无差（用户报「看不清」），
						// 必须用不透明的 border-strong（浅 #d7d7d7 / 暗 #3a3a3a），高度也从 h-4 提到 h-5。
						const nodes: ReactNode[] = [];
						const emitDivider = () => {
							if (nodes.length > 0) {
								nodes.push(<span key={`tab-sep:${nodes.length}`} className="mx-0.5 h-5 w-px shrink-0 bg-border-strong" aria-hidden="true" />);
							}
						};
						// 分屏组节点：胶囊 +（展开时）组内全部 Tab；组内顺序 = 传入的 sessionIds（分屏 layout 视觉顺序）。
						const renderSplitGroup = (sessionIds: readonly string[]) => {
							const splitSet = new Set(sessionIds);
							const groupHasFocus = currentSessionId != null && splitSet.has(currentSessionId);
							const groupName = props.splitGroupName?.trim() || t("session.splitGroup.label");
							const groupColor = props.splitGroupColor || SPLIT_GROUP_COLOR_PALETTE[0].value;
							// 色板停靠点：未用键盘进入时落在已选中项（色值来自旧版本色板时无匹配，退回首项）
							const checkedColorIndex = Math.max(
								0,
								SPLIT_GROUP_COLOR_PALETTE.findIndex((c) => c.value === groupColor),
							);
							// role="group" 挂在外层容器（容纳胶囊 + 组内 Tab），按钮保持原生 button 语义；
							// aria-expanded/aria-controls 挂在按钮上；右键打开组管理菜单（Popover），
							// 左键点击仍是展开/收起（与浏览器标签组一致）
							return (
								<Popover open={splitGroupMenuOpen} onOpenChange={setSplitGroupMenuOpen} key={`split-group:${sessionIds[0]}`}>
									<PopoverAnchor asChild>
										<div role="group" aria-label={groupName} className="flex min-w-0 items-center gap-1">
											<GroupCapsuleButton
												ref={splitGroupCapsuleRef}
												color={groupColor}
												name={groupName}
												count={sessionIds.length}
												expanded={!groupCollapsed}
												focused={groupHasFocus}
												ariaLabel={groupCollapsed ? t("session.splitGroup.expand") : t("session.splitGroup.collapse")}
												ariaControls="session-split-group-tabs"
												onToggle={props.onToggleSplitGroup}
												onContextMenu={(event) => {
													// 右键：打开组管理菜单（重命名/颜色/取消分屏）
													event.preventDefault();
													setSplitGroupNameDraft(groupName);
													setSplitGroupMenuOpen(true);
												}}
											/>
											{!groupCollapsed && (
												<div id="session-split-group-tabs" className="flex min-w-0 items-center gap-1">
													{sessionIds.map((id) => renderTab(id))}
												</div>
											)}
										</div>
									</PopoverAnchor>
									{/* 组管理菜单：重命名 + 颜色选择 + 取消分屏（其余按钮不要） */}
									<PopoverContent
										align="start"
										sideOffset={6}
										className="w-64 p-3"
										onCloseAutoFocus={(event) => {
											// 没有 PopoverTrigger，Radix 无处可还焦点 → 键盘关闭（Esc / 回车取消分屏）后
											// 焦点会掉到 body，后续 Tab 从文档头开始。焦点已落到别处（鼠标点外部）时不抢。
											if (document.activeElement !== document.body) return;
											event.preventDefault();
											splitGroupCapsuleRef.current?.focus();
										}}
									>
										<div className="flex flex-col gap-3">
											<input
												type="text"
												value={splitGroupNameDraft}
												placeholder={t("session.splitGroup.renamePlaceholder")}
												maxLength={24}
												aria-label={t("session.splitGroup.rename")}
												onChange={(event) => setSplitGroupNameDraft(event.target.value)}
												onKeyDown={(event) => {
													if (event.key === "Enter") {
														event.currentTarget.blur();
													}
												}}
												onBlur={() => {
													const next = splitGroupNameDraft.trim();
													if (next && next !== (props.splitGroupName ?? "")) {
														props.onSplitGroupRename?.(next);
													}
												}}
												className="h-8 w-full rounded-md border border-border-strong bg-background px-2 text-caption text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-accent focus:ring-1 focus:ring-accent/40"
											/>
											{/* 颜色选择排（浏览器标签组同款：预设色板）。role="radio" 的方向键与 Tab 停靠点
											    必须自己实现（原生 input[type=radio] 才有浏览器行为）：整组一个停靠点，
											    左右/上下环绕换项并立即选中，Home/End 到首尾。 */}
											<div
												className="flex items-center gap-2"
												role="radiogroup"
												aria-label={t("session.splitGroup.color")}
												onBlur={(event) => {
													// 焦点离开整组后重置停靠点：下次 Tab 进入落在已选中项（ARIA 推荐行为）
													if (!event.currentTarget.contains(event.relatedTarget)) setColorFocusIndex(null);
												}}
											>
												{SPLIT_GROUP_COLOR_PALETTE.map((c, index) => (
													<button
														key={c.name}
														ref={(element) => {
															colorSwatchRefs.current[index] = element;
														}}
														type="button"
														role="radio"
														aria-checked={groupColor === c.value}
														aria-label={t(c.labelKey)}
														title={t(c.labelKey)}
														tabIndex={radioGroupTabIndex(index, colorFocusIndex, checkedColorIndex)}
														onFocus={() => setColorFocusIndex(index)}
														onKeyDown={(event) => {
															handleRadioGroupKeys(event, {
																index,
																count: SPLIT_GROUP_COLOR_PALETTE.length,
																onMove: (target) => {
																	setColorFocusIndex(target);
																	colorSwatchRefs.current[target]?.focus();
																	props.onSplitGroupColorChange?.(SPLIT_GROUP_COLOR_PALETTE[target].value);
																},
															});
														}}
														onClick={() => props.onSplitGroupColorChange?.(c.value)}
														className={cn("size-5 rounded-full transition-transform hover:scale-110", groupColor === c.value && "ring-2 ring-offset-2 ring-offset-popover")}
														style={{
															backgroundColor: c.value,
															...(groupColor === c.value ? { boxShadow: `0 0 0 1px ${c.value}` } : {}),
														}}
													/>
												))}
											</div>
											{/* 取消分屏：全部会话退出分屏布局 */}
											<button
												type="button"
												onClick={() => {
													setSplitGroupMenuOpen(false);
													props.onExitAllSplit?.();
												}}
												className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-caption text-muted-foreground transition-colors hover:bg-accent/10 hover:text-foreground"
											>
												<CircleX className="size-3.5" aria-hidden="true" />
												{t("session.splitGroup.exitAll")}
											</button>
										</div>
									</PopoverContent>
								</Popover>
							);
						};
						// 显示单元 → 节点：单元边界插分隔线（连续两个自由 Tab 之间不插）。
						let previousGroupKey: string | null = null;
						for (const entry of tabBarEntries) {
							const entryGroupKey = entry.kind === "project" ? `project:${entry.projectId}` : entry.kind === "split" ? "split" : null;
							if (previousGroupKey !== null || entryGroupKey !== null) emitDivider();
							if (entry.kind === "split") nodes.push(renderSplitGroup(entry.sessionIds));
							else if (entry.kind === "project") {
								for (const sessionId of entry.sessionIds) nodes.push(renderTab(sessionId));
							} else nodes.push(renderTab(entry.sessionId));
							previousGroupKey = entryGroupKey;
						}
						return nodes;
					})()}
					{/* 浏览器式新建入口：跟在最后一张标签后面，下拉选择新建到哪个项目。
            （新建会话保留独立「+」按钮；⋯ 菜单只收运行控制与工具） */}
					{!props.simple && <NewSessionMenu targets={props.newSessionTargets} onSelect={props.onNewSessionInProject} onNewAcpSession={props.onNewAcpSession} />}
					{/* 页面式工作区 Tab（定时任务 / 智能体）：与会话 Tab 同栏并列，可关闭、不参与会话拖拽/固定 */}
					{!props.simple && props.pageTabs && props.pageTabs.length > 0 ? (
						<>
							<span className="mx-0.5 h-5 w-px shrink-0 bg-border-strong" aria-hidden="true" />
							{props.pageTabs.flatMap((tab, index) => {
								const node = <WorkspacePageTab key={tab.id} tab={tab} />;
								if (index === 0) return [node];
								return [<span key={`page-tab-sep:${tab.id}`} className="mx-0.5 h-5 w-px shrink-0 bg-border-strong" aria-hidden="true" />, node];
							})}
						</>
					) : null}
					{/* 页面式插件面板伪 Tab：始终选中态（它就是当前呈现的视图），与会话 Tab 之间加竖线分隔 */}
					{!props.simple && props.pluginTab ? (
						<>
							<span className="mx-0.5 h-5 w-px shrink-0 bg-border-strong" aria-hidden="true" />
							<HostPluginTab tab={props.pluginTab} />
						</>
					) : null}
					{/* 文件/Diff 与会话共用本栏：同一套 session-tab 皮，不另开绿条栏 */}
					{props.editorTabs && props.editorTabs.length > 0 ? (
						<>
							<span className="mx-0.5 h-5 w-px shrink-0 bg-border-strong" aria-hidden="true" />
							{props.editorTabs.flatMap((tab, index) => {
								const node = <EditorWorkbenchTab key={tab.id} tab={tab} onSelect={props.onSelectEditorTab} onClose={props.onCloseEditorTab} onPromotePreview={props.onPromoteEditorPreview} />;
								if (index === 0) return [node];
								return [<span key={`editor-tab-sep:${tab.id}`} className="mx-0.5 h-5 w-px shrink-0 bg-border-strong" aria-hidden="true" />, node];
							})}
						</>
					) : null}
				</div>
				{/* 右缘渐变：溢出时提示「右侧还有 Tab」（纯装饰，不拦截鼠标）。
          放在滚动容器外层（absolute 子元素放 overflow-x-auto 容器内会随内容滚走）。 */}
				{tabsOverflow && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-background/90 to-transparent" />}
			</div>
			{/* 抽屉开关：关闭态在会话 Tab 栏最右侧开启；打开后开关并入抽屉活动栏左端（
          贴抽屉左边界），本栏隐藏，否则同一动作在相邻两行各出现一颗按钮。
          运行控制 / 会话操作 / 工具开关已并入会话头部控制钮（SessionActionsControl），
          本栏只保留「+」新建会话与抽屉开关；Tab 级操作（固定/关闭等）在 Tab 右键菜单。 */}
			{props.onToggleDrawer || props.actions != null ? (
				<div className="session-tabs-actions flex shrink-0 items-center gap-1 border-l border-border/30 pl-1">
					{props.actions}
					{props.onToggleDrawer && !props.drawerOpen ? (