import { useAtomValue } from "jotai";
import { PanelLeft, PanelRight, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SESSION_TAB_BADGE_EXTRA_WIDTH } from "../../../../shared/sessionTabWidth";
import { projectInventoryByIdAtom, sessionRecordsAtom } from "../../atoms";
import { sidebarToggleTitle, useSidebarShortcutHint } from "../../hooks/useSidebarToggleShortcut";
import { t } from "../../i18n";
import { EASE_OUT } from "../../lib/ease";
import { cn } from "../../lib/utils";
import { SESSION_TAB_DRAG_MIME } from "../../utils/sessionSplitEdge";
import { buildSessionTabDropUnits, resolveSessionTabDropTarget, type SessionTabDropUnit } from "../../utils/sessionTabDrag";
import { buildSessionTabBarEntries, flattenSessionTabBarEntries } from "../../utils/sessionTabGroups";
import { resolveTabLayoutGeneration } from "../../utils/sessionTabMotion";
import { Button } from "../ui-shadcn/button";
import { SessionHeader } from "./SessionHeader";
import { NewSessionMenu } from "./tabs/NewSessionMenu";
import { SessionTab } from "./tabs/SessionTab";
import { SPLIT_GROUP_COLOR_PALETTE, SplitGroupTabCluster } from "./tabs/SplitGroupTabCluster";
import { EditorWorkbenchTab, HostPluginTab, TAB_DIVIDER_CLASS, WorkspacePageTab } from "./tabs/WorkbenchAuxTabs";
import type { NewSessionTarget, SessionTabActions, SessionTabsBarProps, SessionToolAction, WorkbenchEditorTabItem, WorkspacePageTabItem } from "./tabs/sessionTabsBarTypes";

export { SPLIT_GROUP_COLOR_PALETTE };
export type { NewSessionTarget, SessionTabActions, SessionTabsBarProps, SessionToolAction, WorkbenchEditorTabItem, WorkspacePageTabItem };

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
 */
export function SessionTabsBar(props: SessionTabsBarProps) {
	const { kbd: sidebarShortcutKbd, aria: sidebarShortcutAria } = useSidebarShortcutHint();
	const embeddedHeaderRef = useRef<HTMLDivElement>(null);
	const { tabs, pinnedTabs, currentSessionId, previewTabId, tabMaxWidth } = props;
	const dragSourceRef = useRef<string | null>(null);
	const dragTargetRef = useRef<{ targetId: string; position: "before" | "after" } | null>(null);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	// 拖拽插入指示：当前悬停的目标 Tab 与插入侧（before=左缘 / after=右缘）
	const [dragIndicator, setDragIndicator] = useState<{ targetId: string; position: "before" | "after" } | null>(null);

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
				"session-tabs-bar flex h-10 shrink-0 items-center gap-1 overflow-x-clip border-b border-border/40 bg-bg-page pl-[max(var(--space-2),var(--session-tabs-left-inset,var(--space-2)))]",
				// 简洁模式与会话栏同高（40px），去掉底边线靠底色差分区。
				// 左内距只在侧栏展开时固定 16px：侧栏收起后本栏顶到窗口左缘，mac 上必须
				// 让位系统红绿灯——留给 foundation.css 的 .list-collapsed 规则算
				// calc(红绿灯宽 + 8px)，这里写死会把它盖掉（utilities 层高于 legacy）。
				props.simple && cn("simple-session-header border-0 bg-transparent", !props.listCollapsed && "[--session-tabs-left-inset:var(--space-4)]"),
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
				<Button type="button" variant="ghost" size="icon-sm" className="list-toggle-native size-7 shrink-0" aria-label={t("app.expandList")} aria-keyshortcuts={sidebarShortcutAria} title={sidebarToggleTitle(true, sidebarShortcutKbd)} onClick={props.onToggleListCollapsed}>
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
						// 保持实色分隔线，高度 h-5。
						const nodes: ReactNode[] = [];
						const emitDivider = () => {
							if (nodes.length > 0) {
								nodes.push(<span key={`tab-sep:${nodes.length}`} className={TAB_DIVIDER_CLASS} aria-hidden="true" />);
							}
						};
						// 显示单元 → 节点：单元边界插分隔线（连续两个自由 Tab 之间不插）。
						let previousGroupKey: string | null = null;
						for (const entry of tabBarEntries) {
							const entryGroupKey = entry.kind === "project" ? `project:${entry.projectId}` : entry.kind === "split" ? "split" : null;
							if (previousGroupKey !== null || entryGroupKey !== null) emitDivider();
							if (entry.kind === "split")
								nodes.push(
									<SplitGroupTabCluster
										key={`split-group:${entry.sessionIds[0]}`}
										sessionIds={entry.sessionIds}
										currentSessionId={currentSessionId}
										collapsed={groupCollapsed}
										splitGroupName={props.splitGroupName}
										splitGroupColor={props.splitGroupColor}
										onToggleSplitGroup={props.onToggleSplitGroup}
										onSplitGroupRename={props.onSplitGroupRename}
										onSplitGroupColorChange={props.onSplitGroupColorChange}
										onExitAllSplit={props.onExitAllSplit}
										renderTab={renderTab}
									/>,
								);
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
							<span className={TAB_DIVIDER_CLASS} aria-hidden="true" />
							{props.pageTabs.flatMap((tab, index) => {
								const node = <WorkspacePageTab key={tab.id} tab={tab} />;
								if (index === 0) return [node];
								return [<span key={`page-tab-sep:${tab.id}`} className={TAB_DIVIDER_CLASS} aria-hidden="true" />, node];
							})}
						</>
					) : null}
					{/* 页面式插件面板伪 Tab：始终选中态（它就是当前呈现的视图），与会话 Tab 之间加竖线分隔 */}
					{!props.simple && props.pluginTab ? (
						<>
							<span className={TAB_DIVIDER_CLASS} aria-hidden="true" />
							<HostPluginTab tab={props.pluginTab} />
						</>
					) : null}
					{/* 文件/Diff 与会话共用本栏：同一套 session-tab 皮，不另开绿条栏 */}
					{props.editorTabs && props.editorTabs.length > 0 ? (
						<>
							<span className={TAB_DIVIDER_CLASS} aria-hidden="true" />
							{props.editorTabs.flatMap((tab, index) => {
								const node = <EditorWorkbenchTab key={tab.id} tab={tab} onSelect={props.onSelectEditorTab} onClose={props.onCloseEditorTab} onPromotePreview={props.onPromoteEditorPreview} />;
								if (index === 0) return [node];
								return [<span key={`editor-tab-sep:${tab.id}`} className={TAB_DIVIDER_CLASS} aria-hidden="true" />, node];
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
						<Button type="button" variant="ghost" size="icon-sm" className="header-drawer-toggle relative size-7" title={t("app.openDrawer")} aria-label={t("app.openDrawer")} onClick={props.onToggleDrawer}>
							<PanelRight className="size-3.5" aria-hidden="true" />
							{(props.drawerBadgeCount ?? 0) > 0 ? <span data-testid="drawer-toggle-badge" aria-hidden="true" className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-primary" /> : null}
						</Button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
