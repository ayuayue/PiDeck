import type { ReactNode } from "react";
import type { SessionRunControlView } from "../../../utils/sessionCommands";
import type { SessionMenuRunControl } from "../SessionActionsMenu";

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
	/** 当前主会话在右侧边栏内隐藏的侧边提问数量（收起态给开关按钮挂轻提示点）。 */
	drawerBadgeCount?: number;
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
	/** 从当前会话沉淀为 Skill；不支持的后端/远端/匿名会话传 undefined。 */
	onSedimentSkill?: () => void;
	/** 重命名回调；undefined（草稿期）时隐藏入口——草稿自动命名前先钉名字会进 manual 终态 */
	onRename?: () => void;
	/** 以目标会话的项目/后端新建一条侧边任务；undefined 时隐藏入口 */
	onCreateSideTask?: () => void;
};
