import { useAtomValue } from "jotai";
import { useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ListChecks, X } from "lucide-react";
import { sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, sessionRuntimeUiBySessionIdAtomFamily } from "../../atoms";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { VirtualStack, VIRTUAL_STACK_MIN_ROWS } from "../ui-shadcn/virtual-stack";
import { Collapsible, CollapsibleContent } from "../ui-shadcn/collapsible";
import { isCoherentComposerRuntimeUi, type RuntimeHandle } from "./ComposerRuntimeIntegrations";
import { ComposerWidgetFrame, useComposerWidgetCollapsed } from "./ComposerWidgetLayout";
import { parseAgentTodoItems, runtimeTodosToItems, sessionTodoSnapshotToItems, stripPiDeckTodoWidgetMetadata, type AgentTodoItem } from "./agentTodoParser";
import { useSessionTodoSnapshot } from "../../hooks/useSessionTodoSnapshot";
import { useToolDerivedActivity } from "../../hooks/useToolDerivedActivity";

/**
 * composer 上方的 todo 常驻条（移植自 dsh-web 的 TodoPanel）。
 *
 * 形态：与输入框同宽同列的折叠卡（36px 高：图标 + 标题 + 进度文案 + chevron），
 * 点击展开列表（180px 内滚动）。数据三源归一化成同构行式：
 * - pi 扩展 widget（pi-deck-todo / pi-deck-plan-todos）的行快照；
 * - DSH 官方 todo（AgentRuntimeState.todos 的 TodoItem[]）；
 * - 历史会话的 todo 快照（session 文件 record 解析，无活 runtime 时兜底）。
 * 无任何 todo 行时整体不渲染（「有那个显示那个」，与 dsh 一致）。
 *
 * 尊重历史 dismiss 记录（同一 localStorage 指纹 v2）：手动关闭后内容指纹
 * 不变则保持隐藏，工具更新列表（指纹变化）后重新出现。
 */

// dismiss 语义从 v2 保留：key 按「内容指纹」记录（旧数据形状（数组）不兼容，
// 直接启用新 key，旧记录自然作废——dismiss 是轻量 UX 状态，不做迁移）。
const DISMISSED_WIDGETS_KEY = "pid:session-dismissed-widgets-v2";

/** 手动关闭记录：key = widgetDismissalId(sessionId, widgetKey)，value = 关闭时的内容指纹。 */
type DismissedWidgets = Record<string, string>;
/** 一个 todo 数据源的行快照（pi widget / DSH todos / 历史快照归一化后的同构行式）。 */
export type TodoWidgetLines = { key: string; lines: readonly string[] };
type WidgetLines = TodoWidgetLines;

/** 列表内容指纹（djb2）：只需稳定区分「工具是否更新过列表」，不需要密码学强度。 */
export function widgetLinesSignature(lines: readonly string[]): string {
	const text = lines.join("\n");
	let hash = 5381;
	for (let i = 0; i < text.length; i += 1) {
		hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
	}
	// 带上行数，降低「哈希相同但行数不同」的碰撞概率
	return `${lines.length}:${hash >>> 0}`;
}

export function widgetDismissalId(sessionId: string, widgetKey: string): string {
	return `${sessionId}:${widgetKey}`;
}

/**
 * 是否保持隐藏：已手动关闭且内容指纹未变 → 永久隐藏；
 * 工具再次调用使列表变化（指纹不同）→ 视为新内容，重新显示。
 */
export function isWidgetDismissed(dismissed: DismissedWidgets, sessionId: string, widgetKey: string, lines: readonly string[]): boolean {
	return dismissed[widgetDismissalId(sessionId, widgetKey)] === widgetLinesSignature(lines);
}

/** Record every visible source so a manual close is reversible on content changes. */
export function dismissWidgetEntries(dismissed: DismissedWidgets, sessionId: string, widgets: readonly WidgetLines[]): DismissedWidgets {
	const next = { ...dismissed };
	for (const widget of widgets) {
		next[widgetDismissalId(sessionId, widget.key)] = widgetLinesSignature(widget.lines);
	}
	return next;
}

function saveDismissedWidgets(dismissed: DismissedWidgets): void {
	try {
		localStorage.setItem(DISMISSED_WIDGETS_KEY, JSON.stringify(dismissed));
	} catch {
		// Private browsing or quota failures should not prevent dismissing for this render.
	}
}

function loadDismissedWidgets(): DismissedWidgets {
	try {
		const parsed = JSON.parse(localStorage.getItem(DISMISSED_WIDGETS_KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as DismissedWidgets) : {};
	} catch {
		return {};
	}
}

/** 状态字形：completed=实心勾圈（成功色）、in_progress=渐变环旋转（品牌色）、
 *  pending=虚线环（弱化色）。画板放宽至 16×16（viewBox -1 -1 16 16），
 *  半径保持 6.4 原生大小（外径 14px 绝对不缩小），四周（尤其是右侧）自然留出
 *  1px 防裁切安全边距，并配 overflow-visible，彻底根除高分屏/DPI 缩放下右侧被截断。 */
function CompletedGlyph() {
	return (
		<svg width={16} height={16} viewBox="-1 -1 16 16" fill="none" aria-hidden="true" className="overflow-visible text-[var(--color-success)]">
			<circle cx="7" cy="7" r="6.4" stroke="currentColor" strokeWidth="1.2" />
			<path
				d="M10.9631 5.71411L7.70154 8.97571C7.48011 9.19714 7.27736 9.40099 7.09229 9.54993C6.89742 9.70669 6.66314 9.85279 6.3634 9.90027C6.2049 9.92534 6.04339 9.92534 5.88489 9.90027C5.58515 9.85279 5.35087 9.70669 5.15601 9.54993C4.97093 9.40099 4.76818 9.19714 4.54675 8.97571L3.03516 7.46411L3.96313 6.53613L5.47473 8.04773C5.7169 8.28989 5.86196 8.43389 5.97888 8.52795C6.08597 8.61409 6.10875 8.60701 6.08997 8.604C6.11259 8.60758 6.13571 8.60758 6.15833 8.604C6.13954 8.60701 6.16232 8.61409 6.26941 8.52795C6.38633 8.43389 6.53139 8.28989 6.77356 8.04773L10.0352 4.78613L10.9631 5.71411Z"
				fill="currentColor"
			/>
		</svg>
	);
}

/** 进行中：品牌色渐变环，CSS 动画整体旋转（渐变从实到透明，转起来有扫光感）。
 *
 * ⚠️ 旋转必须留在 <svg> 根上，不能下放到 <circle>（2027-01 两个坑连在一起）：
 * 1) Chromium 给 SVG 子元素（circle）的默认 transform-origin 是 **0 0**（不是 50% 50%），
 *    旋转 circle 会围绕 viewBox 左上角甩出去，圆环被甩出 16×16 盒子、再被行
 *    overflow-hidden 裁成一道小弧（实测 circleRect 跑到 svgRect 外面）；
 *    svg 根是有 CSS 盒子的替换元素，origin 才是盒中心，旋转才是原地转。
 * 2) 而旋转的方盒 AABB 会涨到 16×√2 ≈ 22.6px，超出 20px 行高约 1.3px；
 *    Chromium 算滚动溢出时取后代变换后的 AABB，会把外层 ul（overflow-y:auto，
 *    max-h-[180px]）的 scrollHeight 从 104 顶到 105 → 原生滚动条以旋转频率
 *    出现/消失（只有末行底部溢出计入，所以「最后一条进行中」才看得到闪）。
 * 所以这里的解法是「旋转留在 svg 根 + 行 overflow-hidden 把 AABB 关在行内」：
 * 行高 20px、圆环墨迹 16px（居中留 2px），裁切不会切到可见像素，
 * 而 scrollHeight 恒定（e2e/todo-strip-scrollbar.spec.ts 逐帧断言）。 */
function ProgressGlyph() {
	const gradientId = useId();
	return (
		<svg width={16} height={16} viewBox="-1 -1 16 16" fill="none" aria-hidden="true" className="overflow-visible animate-pideck-spin text-[var(--color-accent)] [animation-duration:1s]">
			<defs>
				<linearGradient id={gradientId} x1="2.5" y1="12" x2="10.5" y2="3.5" gradientUnits="userSpaceOnUse">
					<stop stopColor="currentColor" />
					<stop offset="1" stopColor="currentColor" stopOpacity="0" />
				</linearGradient>
			</defs>
			<circle cx="7" cy="7" r="6.4" stroke={`url(#${gradientId})`} strokeWidth="1.2" />
		</svg>
	);
}

/** 待处理：虚线未开始环。 */
function PendingGlyph() {
	return (
		<svg width={16} height={16} viewBox="-1 -1 16 16" fill="none" aria-hidden="true" className="overflow-visible text-text-tertiary">
			<circle cx="7" cy="7" r="6.4" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2.4 2.4" />
		</svg>
	);
}

export function StatusGlyph({ status }: { status: AgentTodoItem["status"] }) {
	if (status === "completed") return <CompletedGlyph />;
	if (status === "in-progress") return <ProgressGlyph />;
	// cancelled 与 pending 同形（解析器不会产生 cancelled，兜底即可）
	return <PendingGlyph />;
}

/** 头部进度文案：「n 完成 · n 进行中 · n 待处理」，零计数段省略（非空列表至少一段）。
 *  导出供契约测试断言分段/省略/分隔符行为。 */
export function progressLabel(items: AgentTodoItem[]): string {
	const done = items.filter((item) => item.status === "completed").length;
	const active = items.filter((item) => item.status === "in-progress").length;
	const pending = items.length - done - active;
	// 段间用 en-space（U+2002）：HTML 会折叠连续 ASCII 空格，宽空格保留呼吸感
	return [done > 0 ? t("sessionTodo.done", { done }) : null, active > 0 ? t("sessionTodo.active", { active }) : null, pending > 0 ? t("sessionTodo.pending", { pending }) : null].filter(Boolean).join("\u2002·\u2002");
}

/** TodoItem → 行式（☑/◐/☐ 前缀）：DSH 与历史快照都归一化成与 Pi widget 同构的文本行，
 *  复用同一套 dismiss/解析/字形链路。 */
function todoItemsToLines(items: readonly AgentTodoItem[]): string[] {
	return items.map((item) => {
		const mark = item.status === "completed" ? "☑" : item.status === "in-progress" ? "◐" : "☐";
		return `${mark} ${item.title}`;
	});
}

/**
 * 会话 todo 数据源（三源归一化成统一行式）。折叠条与右侧边栏「会话状态」面板共用：
 * 折叠条在此之上叠加 dismiss 过滤，常驻面板直接展示完整列表。
 */
export function useSessionTodoSources(sessionId: string): TodoWidgetLines[] {
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(sessionId));
	const runtimeUi = useAtomValue(sessionRuntimeUiBySessionIdAtomFamily(sessionId));

	const runtimeHandle: RuntimeHandle | undefined = runtime?.agentId
		? {
				agentId: runtime.agentId,
				runtimeGeneration: runtime.runtimeGeneration,
			}
		: undefined;
	const coherent = isCoherentComposerRuntimeUi(runtimeHandle, runtimeUi) ? runtimeUi : undefined;
	const widgets = coherent?.widgets ?? {};

	// 会话级 todo 快照：仅历史会话（无 coherent runtime）拉取，避免活会话多余 IPC
	const todoSnapshot = useSessionTodoSnapshot(sessionId, !coherent);

	// ACP 的待办常常只存在于工具调用参数里（CodeBuddy 的 TaskCreate/TaskUpdate、Claude 的
	// TodoWrite、Codex 的 update_plan），协议层并不总有 plan 帧。冷会话（无 runtime）也要
	// 认后端，所以以 catalog 记录的 backend 兜底。推导同时覆盖活会话与历史归档回放。
	const record = useAtomValue(sessionRecordByIdAtomFamily(sessionId));
	const isAcp = (runtime?.backend ?? record?.backend) === "acp";
	const derived = useToolDerivedActivity(sessionId, isAcp);

	// 数据源归一化成统一行式，再整体走 dismiss 指纹与解析链路
	return useMemo<WidgetLines[]>(() => {
		// DSH 不产出 Pi widget，优先消费其运行时的结构化 todos；ACP 同路：主进程把 CLI
		// 的 plan 投影整表推进 agents:runtime-state（AcpUpdatePipeline 对 todos/usage
		// 变更主动 emitRuntimeState），不消费的话 ACP 会话的任务列表永远不渲染（#428）。
		// Pi 活会话仍以 widget 为实时真源；历史会话用快照兜底。
		if (runtime?.backend === "dsh" || runtime?.backend === "acp") {
			const todos = runtime.state?.todos;
			// plan 帧（规范真源）优先；没有 plan 帧时回落到工具调用推导（ACP 专用）
			const list = Array.isArray(todos) && todos.length > 0 ? todos : derived.todos;
			if (list.length === 0) return [];
			// key 沿用 dsh-todos：两后端是同构 TodoItem[] 消费，dismiss 指纹按内容算，不区分来源。
			return [{ key: "dsh-todos", lines: todoItemsToLines(runtimeTodosToItems(list)) }];
		}
		// ACP 历史会话：runtime 已释放，只剩归档消息 → 用工具调用推导的清单
		if (isAcp && derived.todos.length > 0) {
			return [{ key: "dsh-todos", lines: todoItemsToLines(runtimeTodosToItems(derived.todos)) }];
		}
		if (!coherent) {
			const snapshot = sessionTodoSnapshotToItems(todoSnapshot);
			return snapshot.length > 0 ? [{ key: "snapshot", lines: todoItemsToLines(snapshot) }] : [];
		}
		const result: WidgetLines[] = [];
		for (const key of ["pi-deck-todo", "pi-deck-plan-todos"]) {
			const raw = widgets[key];
			if (raw?.length) result.push({ key, lines: raw });
		}
		return result;
	}, [coherent, isAcp, derived, runtime?.backend, runtime?.state?.todos, todoSnapshot, widgets]);
}

/** 行快照 → 待办项：pi-deck-todo 先剥离元数据行，再统一解析。 */
export function todoWidgetsToItems(widgets: readonly TodoWidgetLines[]): AgentTodoItem[] {
	const lines: string[] = [];
	for (const widget of widgets) {
		lines.push(...(widget.key === "pi-deck-todo" ? stripPiDeckTodoWidgetMetadata(widget.lines) : widget.lines));
	}
	return parseAgentTodoItems(lines);
}

/** 单条待办行（折叠条与右侧边栏面板共用）。 */
export function TodoItemRow({ item, as: ItemTag = "li" }: { item: AgentTodoItem; as?: "li" | "div" }) {
	return (
		/* 行内 overflow-hidden：旋转方盒的「变换后包围盒（AABB）」不得外溢到列表
		    scrollHeight（旋转 svg 的 AABB ≈ 22.6px > 20px 行高，会让外层 ul 的
		    scrollHeight 反复越界 → 原生滚动条闪）。行高 20px、图标墨迹 16px，
		    居中留 2px 余量，裁切不会切到可见像素。

		    ⚠️ li 必须 shrink-0：ul 是「flex 列 + max-h-[180px]」容器，flex 子项
		    默认 flex-shrink:1，而行上的 overflow-hidden 会把 flex 的自动最小尺寸
		    （min-height:auto，通常等于内容高）清零 → 内容超过 180px 时每行都能被
		    继续压缩。于是 Chromium 把 13 行实测从 20px 线性压到 6.47px：文字被行
		    overflow-hidden 切成横条、相邻行叠在一起，且 scrollHeight 收缩到与
		    clientHeight 相等 → 滚动条根本不出现，用户滚不动（2027-01 排版事故）。
		    shrink-0 让行保持固有高度，超出部分交还给 overflow-y-auto 滚动。 */
		<ItemTag role={ItemTag === "div" ? "listitem" : undefined} className="flex min-w-0 items-center gap-2.5 overflow-hidden shrink-0 text-control leading-5 text-text-secondary">
			<span className="grid size-4 shrink-0 place-items-center" aria-hidden="true">
				<StatusGlyph status={item.status} />
			</span>
			<span className="min-w-0 truncate">{item.title}</span>
		</ItemTag>
	);
}

export function SessionTodoStrip(props: { sessionId: string }) {
	// dismiss records are loaded once, then updated locally when the user closes this strip.
	const [dismissed, setDismissed] = useState(loadDismissedWidgets);
	const { collapsed, toggleCollapsed } = useComposerWidgetCollapsed(`todo:${props.sessionId}`, true);
	const linesByKey = useSessionTodoSources(props.sessionId);

	// A source stays dismissed only while its raw lines stay identical. Keep raw metadata here
	// until after the decision so a new plan with matching tasks becomes visible again.
	const visibleWidgets = useMemo(() => linesByKey.filter((w) => !isWidgetDismissed(dismissed, props.sessionId, w.key, w.lines)), [linesByKey, dismissed, props.sessionId]);

	const items = useMemo(() => todoWidgetsToItems(visibleWidgets), [visibleWidgets]);
	const listRef = useRef<(HTMLUListElement & HTMLDivElement) | null>(null);
	const virtualizeRows = items.length > VIRTUAL_STACK_MIN_ROWS;
	// 虚拟化分支的行是 `<div data-index>` 的子节点，`<li>` 此时父元素不再是 `ul/ol`，
	// 属于非法 HTML、列表语义也随之丢失。所以两条路径各用合法标签：
	// 短列表 `ul > li`（DOM 与接入虚拟化前逐字节一致），虚拟化 `div[role=list] > div[role=listitem]`。
	const ListTag: "ul" | "div" = virtualizeRows ? "div" : "ul";
	const ItemTag: "li" | "div" = virtualizeRows ? "div" : "li";

	const dismissVisibleWidgets = () => {
		const next = dismissWidgetEntries(dismissed, props.sessionId, visibleWidgets);
		saveDismissedWidgets(next);
		setDismissed(next);
	};

	if (items.length === 0) return null;

	return (
		<ComposerWidgetFrame data-testid="session-todo-strip" aria-label={t("sessionTodo.title")}>
			{/* 受控呈现：折叠状态仍归 composer 通道（useComposerWidgetCollapsed）单一持有。
			    刻意不用 CollapsibleTrigger——本行右侧并列 dismiss 按钮，trigger 包住整行会把
			    它变成嵌套交互元素；aria-expanded/onClick 按既有契约显式接在按钮上。 */}
			<Collapsible open={!collapsed}>
				<div className="flex h-9 w-full items-center gap-2.5 px-3">
					<button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left transition-[color,background-color,opacity] duration-fast ease-out-quint hover:bg-muted/60 active:opacity-80" aria-expanded={!collapsed} onClick={toggleCollapsed}>
						<ListChecks size={14} aria-hidden="true" className="shrink-0 text-text-tertiary" />
						<span className="shrink-0 text-control font-medium leading-6 text-foreground">{t("sessionTodo.title")}</span>
						<span className="min-w-0 flex-1 truncate text-control leading-5 text-text-tertiary">{progressLabel(items)}</span>
						<span className="shrink-0 text-text-tertiary" aria-hidden="true">
							{collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
						</span>
					</button>
					<Button variant="ghost" size="icon-xs" className="size-7 shrink-0 rounded-full text-text-tertiary hover:bg-muted/70 hover:text-foreground" aria-label={t("sessionTodo.dismiss")} title={t("sessionTodo.dismiss")} onClick={dismissVisibleWidgets}>
						<X size={14} aria-hidden="true" />
					</Button>
				</div>
				<CollapsibleContent>
					{/* 限高 flex 列：行的 overflow-hidden 必须配 shrink-0（见 TodoItemRow），否则条目溢出时整列被线性压扁且不出现滚动条。 */}
					<ListTag ref={listRef} role={virtualizeRows ? "list" : undefined} className={`mb-2 max-h-[180px] overflow-y-auto [contain:layout_paint] px-3${virtualizeRows ? "" : " flex flex-col gap-2"}`}>
						<VirtualStack items={items} getKey={(item) => item.id} scrollRef={listRef} minRows={VIRTUAL_STACK_MIN_ROWS} estimateHeight={56} rowClassName="pb-2" renderItem={(item) => <TodoItemRow item={item} as={ItemTag} />} />
					</ListTag>
				</CollapsibleContent>
			</Collapsible>
		</ComposerWidgetFrame>
	);
}
