import { ChevronRight, ChevronUp, FilePlus, FileText, Globe, Image, ListChecks, MessageCircleQuestion, Network, Puzzle, Search, Sparkles, SquareCode, SquarePen, Terminal, Wrench, type LucideIcon } from "lucide-react";
import { ReadingScope, nestedReadingScope, useReadingState, useResetReadingScope } from "../timeline/useReadingState";
import { memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatMessage } from "../../../../../shared/types";
import { getToolName } from "../../../../../shared/fileChanges";
import { t } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { CollapseMotion, useCollapsePresence } from "../../motion/collapse-motion";
import { ShimmerText } from "../ShimmerText";
import { RowText } from "../RowText";
import type { TurnProcessNode } from "../timeline/groupTurnProcess";
import { lastRunningTool } from "../timeline/groupTurnProcess";
import { activityCategoryLabelKey, toolActivityCategory, topActivityKinds, type ToolActivityCategory } from "../timeline/toolCategory";
import { getToolPhraseFromArgs } from "../timeline/toolPhrase";
import { boundMountedSteps, PROCESS_GROUP_MEMBER_LIMIT } from "../timeline/turnMountBudget";
import type { TurnProcessEntry } from "../timeline/types";
import { VirtualStack } from "../../ui-shadcn/virtual-stack";
import { ThinkingStep } from "./ThinkingStep";
import { ToolStep } from "./ToolStep";
import { ExtensionEntryStep } from "./ExtensionEntryStep";
import { MessageScrollerGeometryContext, usePauseSessionFollow } from "../../agents/message-scroller-context";
import { useStickToBottom } from "../../../lib/stick-to-bottom";
import { registerNestedScrollerRestore } from "../timeline/nestedScrollerReveal";
import { ProcessGroupBodyScrollContext, ProcessGroupScrollControlsContext } from "./processGroupScrollContext";
import { useProcessGroupBodyOverflow } from "./useProcessGroupBodyOverflow";
import { useProcessGroupScrollGeometry } from "./useProcessGroupScrollGeometry";
import { useFreshEntryIds } from "./useFreshEntryIds";
import { PROCESS_GROUP_REVEAL_SETTLE_MS, revealScrollTopForGroupBottom } from "./processGroupReveal";

/**
 * 过程组（组头 + 可折叠组体）。
 *
 * 契约见 `docs/process-group-implementation-contract.md` §4。三件事必须守住：
 * 1. **组头全宽**：`<button>` 是 `flex w-full`（绝不是 `inline-flex`/`self-start`）——
 *    用户反复强调「悬停/触控框要和流式输出同宽」，按内在宽度收缩就是返工。
 * 2. **组体限高 + 组内一条滚轮（滚动条隐藏）**：`max-h-[min(640px,60vh)]`（行高 28px
 *    ≈ 22 行）`overflow-y-auto [scrollbar-width:none]`，外层沿用现有「思考展开正文」的
 *    缩进语言（`ml-5` + 2px 竖线 + `pl-3`）。限高 flex 列里的子项必须 `shrink-0`
 *    （AGENTS.md 记录过的塌陷事故）。**刻意不写 `overscroll-behavior: contain`**：
 *    到边后浏览器把滚轮继续交给会话，外层时间线的 `resolveGestureOwner` 按
 *    「内层有余量 → nested（不动外层跟随态）／内层到边 → timeline（正常滚会话）」判定，
 *    不会出现旧版「到边后谁都不滚」的死区。组内工具卡/差分继续让位
 *    （`ProcessGroupBodyScrollContext`），保证整组只有这一条滚轮。
 *    隐藏滚动条后没有「下面还有」的线索，所以左侧竖线上带上下两条渐隐提示
 *    （见 `useProcessGroupBodyOverflow`）。
 * 3. **组内挂载预算**：一个组可能有几百个成员，全挂 DOM 会重演 2026-08 渲染进程 OOM
 *    事故（见 `timeline/turnMountBudget.ts` 注释），故对 `group.members` 套
 *    `boundMountedSteps`，超出部分给「显示更早的 N 条步骤」入口。
 *
 * 行标题随内容一起滚动，阅读定位相对于组体视口。
 */

export type ProcessGroupStepProps = {
	group: Extract<TurnProcessNode, { kind: "group" }>;
	/** 该组是否「最新组且在跑」→ 组头走「正在…」文案 + shimmer */
	running: boolean;
	/** 该组当前是否展开 */
	open: boolean;
	onToggle: (open: boolean) => void;
	showThinking?: boolean;
	revealMessageId?: string;
	sessionId?: string;
	onOpenFile?: (path: string) => void;
	onOpenExternal: (url: string) => void;
};

/**
 * 类别 → 组头图标（契约 §4 冻结的映射）。
 * 类别是「做了哪类事」的概括，图标只做辅助识别，不承载状态。
 */
const CATEGORY_ICONS: Record<ToolActivityCategory, LucideIcon> = {
	read: FileText,
	readImage: Image,
	search: Search,
	write: FilePlus,
	edit: SquarePen,
	commands: Terminal,
	code: SquareCode,
	webSearch: Globe,
	webFetch: Globe,
	subagents: Network,
	plan: ListChecks,
	questions: MessageCircleQuestion,
	tools: Wrench,
};

/**
 * 类别文案 key → 文案。
 *
 * `activityCategoryLabelKey` 返回的是模板字面量联合（13 类 × 2 态 = 26 个真实键），
 * 本身就是 `TranslationKey` 的子集，因此这里不需要任何断言。
 * 返回 `string` 是因为下游要做 `join` 拼接，不是类型收窄不够。
 */
function categoryLabel(kind: ToolActivityCategory, phase: "running" | "done"): string {
	return t(activityCategoryLabelKey(kind, phase));
}

/** 组头「正在…」文案；纯思考组（无工具活动）退回「正在分析请求」。 */
function runningGroupLabel(kind: ToolActivityCategory | undefined): string {
	if (!kind) return t("timeline.processGroup.analyzing");
	return categoryLabel(kind, "running");
}

/**
 * 组头「已…」文案：取前 3 类 done 文案组装。
 *
 * - 1 类 → 直出；2 类 → `joinTwo`；3 类 → `joinList` + `listSeparator`；
 * - 类别数 > 3 时用 `more` 包裹（组头只列前 3 类，不说明会让人以为这是全部活动）；
 * - 组内含扩展输出时追加扩展段（用户决策 2026-10：appendEntry 折进过程组后组头要有踪迹）；
 * - `counts` 为空且无扩展 = 组内只有思考（无工具活动）→「已完成分析」；纯扩展组只报扩展段。
 */
function doneGroupLabel(group: Extract<TurnProcessNode, { kind: "group" }>): string {
	const kinds = topActivityKinds(group.counts, 3);
	const extension = group.extensionCount > 0 ? extensionLabel(group.extensionCount) : "";
	if (kinds.length === 0) return extension || t("timeline.processGroup.analyzed");
	const labels = kinds.map((kind) => categoryLabel(kind, "done"));
	let label: string;
	if (labels.length === 1) label = labels[0] ?? "";
	else if (labels.length === 2) label = t("timeline.processGroup.joinTwo", { first: labels[0] ?? "", second: labels[1] ?? "" });
	else {
		const joined = t("timeline.processGroup.joinList", { items: labels.join(t("timeline.processGroup.listSeparator")) });
		const kindTotal = group.counts.filter((entry) => entry.count > 0).length;
		label = kindTotal > 3 ? t("timeline.processGroup.more", { title: joined }) : joined;
	}
	return extension ? t("timeline.processGroup.joinTwo", { first: label, second: extension }) : label;
}

function extensionLabel(count: number): string {
	return t("timeline.processGroup.extension", { count });
}

/**
 * 组头「正在…」的实时详情：只看当前（最后）工具条目的**作用对象**（命令 / 路径 / 查询词）。
 *
 * 不拼 loadingVerb（「正在执行 …」）：组头的类别标签已经说明了在做什么
 * （「正在运行命令」「等待你的操作」），再拼一个「正在」就是同一句里两个正在，
 * 而且详情里多五个字反而更容易挤掉标签（2026-11 用户截图反馈）。
 *
 * 无对象的工具（如 ask_question 这类只有工具名、参数里没有可读摘要的）直接不给详情：
 * 「等待你的操作 · 正在ask_question...」只是把原始工具名重复一遍。
 *
 * 若最新成员已切回思考，旧工具详情必须一起消失。
 */
function lastToolDetail(message: ChatMessage | undefined): string | undefined {
	if (!message) return undefined;
	const name = getToolName(message);
	// 带 meta.kind：ACP 的 toolName 是 agent 标题，靠类别取动词/对象，不把标题拼两遍。
	return name ? getToolPhraseFromArgs(name, message.meta?.args, message.meta?.kind).object || undefined : undefined;
}

// 与组体 max-h-[min(640px,60vh)] 和成员标题 min-h-7（28px）对应，按最矮的行预留一屏。
const GROUP_MAX_HEIGHT = 640;
const TAIL_SCREEN_ROWS = Math.ceil(GROUP_MAX_HEIGHT / 28);
// 单屏约 19 行；短组直接自然排版，长组保留虚拟化和相同的行节点。
const GROUP_VIRTUAL_MIN_ROWS = 20;

export const ProcessGroupStep = memo(function ProcessGroupStep(props: ProcessGroupStepProps) {
	// 组体 id 走 useId：同页多组共存时 aria-controls 不会串。
	const bodyId = useId();
	const groupRef = useRef<HTMLDivElement | null>(null);

	const parentScope = useContext(ReadingScope);
	const groupScope = useMemo(() => nestedReadingScope(parentScope, "process-group", props.group.id), [parentScope, props.group.id]);
	const resetInnerReading = useResetReadingScope(groupScope);
	const pendingInnerReset = useRef(false);
	const [memberGeneration, setMemberGeneration] = useState(0);
	const [memberExpansion, setExpandedMembers] = useReadingState("steps", props.group.id, groupScope);
	const mounted = useMemo(() => boundMountedSteps(props.group.members, PROCESS_GROUP_MEMBER_LIMIT, memberExpansion), [props.group.members, memberExpansion]);

	// ── 组体限高视口（滚动条隐藏）──
	//
	// 组头之外的成员默认只显示最近的一屏（行高 28px，`min(640px,60vh)` ≈ 22 行），
	// 其余在组内滚动到达。回到这个形状的原因：一个组可能有几十条，全铺开会把
	// 一轮正文抛在后面，用户真正关心的“结论”要翻几屏才看得到。
	//
	// 跟底：视口被限高后外层时间线就收不到增高通知了，所以组体必须自己贴底
	// （复用时间线同一个引擎 `lib/stick-to-bottom`，不另写简化版：引擎里沉淀的
	// 离散增高/弹簧滞后/clamp 误判等修复重新踩一遍就是“跟底偶发跳动”的回归）。
	// 刻意**不传** `reportUserIntent`：组内滚动不改变外层时间线的跟随态；
	// 外层自己做手势归属判定（见 followState.resolveGestureOwner）。
	// 收起过渡期间（240ms）需继续保留行数据，动画播完卸载后再清空，避免收缩前内容瞬间塌空。
	const bodyPresence = useCollapsePresence(props.open);
	// 一条 tool-entry 可能有上百个调用；按命令而非按外层分组计算可见范围。
	const rows = useMemo(() => {
		if (!bodyPresence.mounted) return [];
		const out: TurnProcessEntry[] = [];
		for (const item of mounted.items) {
			if (item.kind !== "tool-entry") {
				out.push(item);
				continue;
			}
			for (const message of item.group.messages) {
				const id = message.id;
				out.push({ kind: "tool-entry", id, group: { kind: "tool-group", id: "tool:" + id, messages: [message] } });
			}
		}
		return out;
	}, [bodyPresence.mounted, mounted.items]);
	const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(() => new Set());
	// 运行中展开状态下新到达的思考/工具/扩展动作卡片从底部轻滑入，已展开旧条目不重播。
	const freshRowIds = useFreshEntryIds(
		rows.map((entry) => entry.id),
		Boolean(props.running && props.open),
	);
	const stick = useStickToBottom({ initial: "instant", resize: "instant" });
	// 跟底引擎在 ResizeObserver 里同步滚到末尾，虚拟列表要到下一次 scroll 才会换窗。
	// 跟底时提前保留一屏末行（手动/自动展开都先落底）；上滚阅读时只保留搜索命中和展开的行。
	const target = props.revealMessageId;
	const followTail = stick.isAtBottom;
	const pinned = useMemo(() => {
		const tailStart = followTail ? rows.length - TAIL_SCREEN_ROWS : rows.length;
		return rows.flatMap((entry, index) => (index >= tailStart || entry.id === target || expandedRows.has(entry.id) ? [index] : []));
	}, [expandedRows, followTail, rows, target]);
	// 解构出稳定引用：stick 每次渲染是新对象，effect 依赖与 ref 都得用具体字段。
	const stickScrollRef = stick.scrollRef;
	const stickContentRef = stick.contentRef;
	const stickScrollToBottom = stick.scrollToBottom;
	const stickRestoreAt = stick.restoreAt;
	const stickNoteWheel = stick.noteWheel;
	// 回到开头和展开后的阅读位置相对组体视口，不使用外层会话的滚动位置。
	const scrollControls = useProcessGroupScrollGeometry(props.open, stickScrollRef, stickContentRef, stickRestoreAt);
	// 会话跳转落位前要先把目标从组体里露出来，且必须走引擎的 restoreAt（裸写 scrollTop 不解锁锁底，
	// 下一帧增长又会把视口拽回底部）。注册到「嵌套窗口露出」表里，由跳转侧按需调用。
	useLayoutEffect(() => {
		const scroll = props.open ? stickScrollRef.current : null;
		return scroll ? registerNestedScrollerRestore(scroll, stickRestoreAt) : undefined;
	}, [props.open, stickScrollRef, stickRestoreAt]);
	// 隐藏滚动条后的方向线索（只有两个布尔量，不写文字、不占高度）；复用组体同一套几何订阅。
	const overflow = useProcessGroupBodyOverflow(props.open, scrollControls);
	// 「显示更早」会当场长高（组体本身还没到限高时连会话一起撑高）：先停两层跟底。
	// 组头展开按阅读态分流：跟底读者保留外层跟底（引擎贴住组底）；浏览态读者由下方 reveal 效果
	// 最小滚动露出组底。组内成员展开仍走 useProcessEntryStickyHeader 的 pauseFollowForGrowth。
	const pauseSessionFollow = usePauseSessionFollow();
	const sessionGeometry = useContext(MessageScrollerGeometryContext);
	const pauseInnerFollow = useCallback(() => {
		const scroll = stickScrollRef.current;
		if (scroll) stickRestoreAt(scroll.scrollTop);
	}, [stickRestoreAt, stickScrollRef]);
	// 「显示更早」这类组内增高动作：先停组体、再停会话（组内成员展开走同一套 pauseFollowForGrowth 语义）。
	const pauseFollowForGrowth = useCallback(() => {
		pauseInnerFollow();
		pauseSessionFollow();
	}, [pauseInnerFollow, pauseSessionFollow]);
	// 手动展开组头时记下：点开前外层是否真的在跟底。跟底读者保持外层跟底（组底由引擎贴住）；
	// 浏览历史的读者由下面的 reveal 效果把组底滚进视口，不重新锁底。
	const pendingRevealRef = useRef<{ at: number } | null>(null);
	useLayoutEffect(() => {
		if (!props.open) {
			pendingRevealRef.current = null;
			return;
		}
		const pending = pendingRevealRef.current;
		if (!pending) return;
		pendingRevealRef.current = null;
		if (Date.now() - pending.at > PROCESS_GROUP_REVEAL_SETTLE_MS) return;
		const geometry = sessionGeometry;
		const scroller = geometry?.scrollRef.current;
		if (!geometry || !scroller) return;
		let stopped = false;
		let unsubscribe: (() => void) | undefined;
		let timer: number | undefined;
		const apply = () => {
			if (stopped) return;
			const group = groupRef.current;
			const currentScroller = geometry.scrollRef.current;
			if (!group || !currentScroller) return;
			const scrollerRect = currentScroller.getBoundingClientRect();
			const groupRect = group.getBoundingClientRect();
			const target = revealScrollTopForGroupBottom({
				groupBottomPx: groupRect.bottom,
				viewportBottomPx: scrollerRect.bottom,
				scrollTop: currentScroller.scrollTop,
				maxScrollTop: Math.max(0, currentScroller.scrollHeight - currentScroller.clientHeight),
			});
			if (target !== null) geometry.restoreAt(target);
		};
		const stop = () => {
			if (stopped) return;
			stopped = true;
			unsubscribe?.();
			if (timer !== undefined) window.clearTimeout(timer);
			scroller.removeEventListener("wheel", stop);
			scroller.removeEventListener("touchstart", stop);
			scroller.removeEventListener("pointerdown", stop);
			scroller.removeEventListener("keydown", stop);
		};
		unsubscribe = geometry.subscribeGeometry(apply);
		timer = window.setTimeout(stop, PROCESS_GROUP_REVEAL_SETTLE_MS);
		// 用户一介入就交出滚动权，避免校正窗口抢回阅读位置。
		scroller.addEventListener("wheel", stop, { passive: true });
		scroller.addEventListener("touchstart", stop, { passive: true });
		scroller.addEventListener("pointerdown", stop);
		scroller.addEventListener("keydown", stop);
		apply();
		return stop;
	}, [props.open, sessionGeometry]);
	// 展开定位只在“关→开”上升沿执行一次：手动点开和自动展开都直接落底到最新内容
	// （组体限高，长组从头读要滚一屏才能看到最新）；开着期间的重渲染不得重新定位，
	// 否则会把正在上滚阅读的用户拽走。layout 阶段执行，无可见跳动。
	const wasOpenRef = useRef(false);
	useLayoutEffect(() => {
		if (!props.open) {
			wasOpenRef.current = false;
			return;
		}
		if (wasOpenRef.current) return;
		wasOpenRef.current = true;
		stickScrollToBottom({ animation: "instant" });
	}, [props.open, stickScrollToBottom]);
	// 收起动画彻底播完卸载后再清空展开行集合，避免收起第 0 帧触发 VirtualStack 重算跳变。
	useLayoutEffect(() => {
		if (!bodyPresence.mounted) {
			if (pendingInnerReset.current) {
				pendingInnerReset.current = false;
				resetInnerReading();
			}
			setExpandedRows((prev) => (prev.size === 0 ? prev : new Set()));
		}
	}, [bodyPresence.mounted, resetInnerReading]);

	const topKind = topActivityKinds(props.group.counts, 1)[0];
	// 运行中的「正在…」必须用**当前**工具类别，不能用 topKind（整组摘要）：
	// 组内从搜索切到读取后，摘要仍是搜索 → 组头写「正在搜索代码」，右侧实时详情却是
	// 「正在读取 main.ts」，同一行自相矛盾（2026-08 审计）。已结束的组头仍用摘要。
	const runningTool = props.running ? lastRunningTool(props.group.members) : undefined;
	const runningKind = runningTool ? toolActivityCategory(getToolName(runningTool)) : undefined;
	const headKind = props.running ? runningKind : topKind;
	// 纯扩展组（无工具类别）：已结束用 Puzzle 标识来源；运行中退回 Sparkles（无工具活动可报）。
	const Icon = headKind ? CATEGORY_ICONS[headKind] : !props.running && props.group.extensionCount > 0 ? Puzzle : Sparkles;
	// 实时详情只对「运行中且收起」的组有意义：
	// - 结束后组头是类别摘要，不再报「正在执行…」；
	// - 展开后组体里就有那条运行中的工具行（命令 + 状态 + 活秒表），组头再报一遍同一命令，
	//   等于同一行「执行 …」在一屏里出现两次，长命令还会铺满整行挤压右侧 chevron
	//   （2026-11 用户截图反馈）。收起时组体不可见，组头才是唯一的实时线索。
	const detail = props.running && !props.open ? lastToolDetail(runningTool) : undefined;
	const runningLabel = props.running ? runningGroupLabel(runningKind) : "";
	const doneLabel = props.running ? "" : doneGroupLabel(props.group);

	const renderMember = (entry: TurnProcessEntry, fresh: boolean): ReactNode => {
		// 组员有思考/工具/扩展输出三类（重试/错误是组边界，由分组层挡在外面）；其余分支兜底跳过。
		if (entry.kind === "thinking-entry") {
			return <ThinkingStep group={entry.group} hidden={false} stopped={!props.running} showThinking={props.showThinking} fresh={fresh} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />;
		}
		if (entry.kind === "tool-entry") {
			return <ToolStep group={entry.group} hidden={false} stopped={!props.running} sessionId={props.sessionId} onOpenFile={props.onOpenFile} />;
		}
		if (entry.kind === "extension-entry") {
			return <ExtensionEntryStep messages={entry.messages} />;
		}
		return null;
	};

	return (
		<div ref={groupRef} className="flex min-w-0 flex-col" data-process-group-id={props.group.id}>
			{/* 组头：w-full 占满内容列（与流式输出同宽），hover 底色因此铺满整行；
			    内部与现有过程行同构：22px 类别图标方块 → 文案 → chevron，左对齐右侧留白。
			    尺寸规则（2026 用户反馈修正）：组头**不得小于组体里的行**——成员行是
			    text-chat-row（正文 −2px，默认档 13px）/min-h-7/图标 16px，组头取同档才不会出现
			    「容器比内容小」的倒置层级。
			    轨道规则（2026-08）：组头与整个过程层都在**会话正文轨道**上（字号由 --font-size-chat
			    派生，见 foundation.css 的 --font-size-chat-row/-detail/-micro），随「会话正文字号」
			    缩放、**不随界面字号**。因此这里用 min-h-7 而不是固定 h-7：字号放大后固定高度会裁切行。
			    自重规则（2026-08 用户反馈「组头喧宾夺主」修正）：降权只能走**颜色 / 填充 / 字重**，
			    **不得再靠缩小字号**（那会退回上面的倒置）。
			      ① 不填色：类别图标方块去掉底色，只留图标；运行中保留工具身份色作为「正在跑」信号。
			      ④ 静止降色：标签 text-tertiary（#636b79，对白底 5.37:1，过 WCAG AA），hover 回 secondary。
			         **不用 opacity**——text-secondary 压到 60% 实测只有约 2.87:1，不过 AA。
			      ② 降字重：标签 600 → 500（font-medium）。降之前组头是**整轮唯一的 600**：
			         大折叠栏胶囊与「显示更早」都是 500，过程行与正文都是 400 —— 也就是说它是
			         一屏里最粗的一行，这才是「比中间回复还重」的机械原因。降到 500 后与胶囊同档。
			         不再降到 400：那样组头与成员行完全同权，只剩颜色可区分，会失去「这是一组」的形态。
			         hover **不改字重**（CJK 下字重变化会改宽度，导致行内 chevron 抖动）；
			         hover 已有颜色 + 底色两重反馈。
			    于是层级由字重（500 vs 400）+ 颜色承担，中间回复（text-chat，默认 15px / text-primary）成为正文主角。
			    回归守卫：tests/processGroupRendering.test.mjs「组头不得靠填充/字号抢戏」。
			    data-process-group-head 是 e2e/结构测试的稳定锚点（组头、组体、内容各一个）。 */}
			<button
				type="button"
				data-process-group-head=""
				className="flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md pl-1 pr-2 text-left text-chat-row font-medium text-text-tertiary transition-colors duration-fast hover:bg-[color:color-mix(in_srgb,var(--color-text-primary)_4%,transparent)] hover:text-text-secondary focus-visible:-outline-offset-[var(--space-1)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
				aria-expanded={props.open}
				aria-controls={bodyId}
				onClick={() => {
					// 只会变大时才处理：收起不会把读者拽走，停了反而要多点一次回底。
					if (props.open) {
						pendingInnerReset.current = true;
						pendingRevealRef.current = null;
					} else {
						// 组头展开会当场长高：跟底读者保留外层跟底（组底由引擎贴住）；
						// 浏览历史的读者先停外层跟底，再由 reveal 效果把组底滚进视口。
						const following = sessionGeometry?.isFollowing?.() === true;
						if (following) {
							pendingRevealRef.current = null;
						} else {
							pauseSessionFollow();
							pendingRevealRef.current = { at: Date.now() };
						}
						// 组体自己的关→开落底由下方 layout effect 统一执行，这里只取消组内在途动画。
						pauseInnerFollow();
						// A rapid reopen may interrupt the close animation before it unmounts the body.
						pendingInnerReset.current = false;
						resetInnerReading();
						setExpandedRows((prev) => (prev.size === 0 ? prev : new Set()));
						setMemberGeneration((prev) => prev + 1);
					}
					props.onToggle(!props.open);
				}}
			>
				{/* 类别图标：① 不填色——运行中 = 工具身份色图标，已结束 = 中性灰，
				    两者都不再有底色（底色曾是整屏唯一的实心块，正是「喧宾夺主」的来源） */}
				<span aria-hidden="true" className={`grid size-[22px] shrink-0 place-items-center rounded-md ${props.running ? "text-[var(--color-tool)]" : "text-text-tertiary"}`}>
					<Icon size={14} aria-hidden="true" />
				</span>
				{props.running ? (
					/* 文本段：主标签（text-chat-row）与「·」后的 12px 等宽实时详情必须共基线，
					   否则详情整体高出约 3px、看起来「没纵向居中」（原理解释见 RowText）。
					   伸缩分工固定：标签 shrink-0（状态词永远完整可读，不被长命令压成省略号），
					   详情 flex-[1_1_auto] + truncate 吃掉剩余宽度并在尾部截断——
					   两者都不设 min-w-0 收缩竞争，就不会出现「中间两个词挤在一起/互相盖住」。 */
					<RowText className="flex-[1_1_auto]">
						<ShimmerText text={runningLabel} className="shrink-0 whitespace-nowrap" />
						{detail && (
							<>
								<span aria-hidden="true" className="shrink-0 text-text-faint">
									{t("timeline.processGroup.separator")}
								</span>
								<span className="min-w-0 flex-[1_1_auto] truncate font-mono text-chat-detail font-normal text-text-tertiary">{detail}</span>
							</>
						)}
					</RowText>
				) : (
					<span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{doneLabel}</span>
				)}
				<span aria-hidden="true" className="inline-flex shrink-0 text-text-faint">
					<ChevronRight size={14} strokeWidth={2.4} aria-hidden="true" className={cn("transition-transform duration-base ease-out-quint", props.open && "rotate-90")} />
				</span>
			</button>

			<CollapseMotion open={props.open} presence={bodyPresence} overflowVisibleWhenOpen>
				{/* 组体：缩进 + 竖线沿用现有展开区语言；限高交给内层 scroller。
				    滚轮交给引擎才能产生“上滚逃逸 / 回底重锁”：引擎的 wheel 意图从外部路由进来
				    （noteWheel），它不自己注册 wheel 监听。同一事件会冒泡到外层时间线，外层
				    会先判定滚动链归属：组内有余量时由组体认领，到边后继续滚会话。 */}
				<ProcessGroupBodyScrollContext.Provider value={true}>
					<ProcessGroupScrollControlsContext.Provider value={scrollControls}>
						<div id={bodyId} data-process-group-body="" className="relative ml-5 mt-1 border-l-2 border-border-subtle pl-3">
							{/* 不加 `overscroll-contain`：到边后让浏览器把滚轮继续交给会话。
							   加了就是旧版的死区——组体到底、会话一像素不动。
							   组内按命令虚拟化，超出成员预算时保留原有“显示更早”入口。 */}
							<div
								ref={stickScrollRef}
								data-process-group-scroller=""
								// 锁底时禁用浏览器锚定：预算替换顶部旧成员而总高度不变时，锚定会把视口挪离底部。
								// 上滚阅读后恢复锚定，旧成员移出窗口时继续保留正在看的行。
								className={`flex max-h-[min(640px,60vh)] flex-col overflow-y-auto [scrollbar-width:none] focus-visible:-outline-offset-[var(--space-1)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] ${stick.isAtBottom ? "[overflow-anchor:none]" : ""}`}
								onWheel={(event) => stickNoteWheel(event.deltaY, event.target)}
								// 隐藏滚动条后键盘是另一条入口：仅当真有可滚内容时才能 Tab 进来（不占无谓标签位）。
								tabIndex={overflow.up || overflow.down ? 0 : undefined}
							>
								{/* 内容包装盒：引擎的 ResizeObserver 观察这一层才能感知“内容变高”——
								    限高后的 scroller 尺寸不随成员增长，观察它收不到通知。 */}
								<div ref={stickContentRef} data-process-group-content="" className="flex min-w-0 shrink-0 flex-col">
									{mounted.hiddenCount > 0 && (
										// 超出挂载预算的早期成员入口：与 TurnRow 的「显示更早的 N 条步骤」同款观感。
										<button
											type="button"
											className="mt-1 inline-flex h-[26px] shrink-0 items-center gap-2 self-start rounded-[var(--radius-md)] border border-border-subtle bg-[var(--color-chat-card-bg)] px-3 text-chat-detail font-medium text-text-secondary transition-colors hover:border-border-strong hover:bg-bg-hover hover:text-text-primary"
											onClick={() => {
												// 这是真实的长高动作（下方多挂一批成员）：先停组体跟底，阅读位置才不会被抽走。
												pauseFollowForGrowth();
												setExpandedMembers((prev) => ({ anchor: prev?.anchor ?? props.group.members.length, batches: (prev?.batches ?? 0) + 1 }));
											}}
											title={t("timeline.showEarlierSteps", { count: Math.min(PROCESS_GROUP_MEMBER_LIMIT, mounted.hiddenCount) })}
										>
											<ChevronUp size={12} aria-hidden="true" />
											<span>{t("timeline.showEarlierSteps", { count: Math.min(PROCESS_GROUP_MEMBER_LIMIT, mounted.hiddenCount) })}</span>
										</button>
									)}
									<ReadingScope.Provider key={memberGeneration} value={groupScope}>
										<VirtualStack
											items={rows}
											scrollRef={stickScrollRef}
											estimateHeight={34}
											overscan={3}
											// 单屏约 19 行；短组直接自然排版，长组保留虚拟化和相同的行节点。
											minRows={GROUP_VIRTUAL_MIN_ROWS}
											initialViewportHeight={GROUP_MAX_HEIGHT}
											anchorTo={stick.isAtBottom ? "start" : "end"}
											getKey={(entry) => entry.id}
											pinnedIndexes={pinned}
											renderItem={(entry) => {
												const isFresh = freshRowIds.has(entry.id);
												// 思考行可能先以空文本入列，把入场动画交给 ThinkingStep 在首次有文本时挂载；
												// 工具/扩展行统一走纯合成层底部剪裁滑入：VirtualStack 在 initialViewportHeight 下
												// 从第 1 行就用 ResizeObserver 实测并缓存行高，避免 0fr→1fr 改高污染 itemSizeCache
												// （尤其是读取图片 ToolResultImages 等高行错位），也避免跨 20 行或运行结束时切换包裹层触发重挂。
												const animateOuter = isFresh && entry.kind !== "thinking-entry";
												const memberNode = renderMember(entry, isFresh);
												return (
													<div
														className={animateOuter ? "shrink-0 motion-safe:animate-pideck-step-clip-in" : "shrink-0"}
														onClickCapture={(event) => {
															const control = (event.target as Element).closest("button[aria-expanded]");
															if (!control || control !== event.currentTarget.querySelector("button[aria-expanded]")) return;
															const opening = control.getAttribute("aria-expanded") === "false";
															setExpandedRows((prev) => {
																const next = new Set(prev);
																if (opening) next.add(entry.id);
																else next.delete(entry.id);
																return next;
															});
														}}
													>
														{memberNode}
													</div>
												);
											}}
										/>
									</ReadingScope.Provider>
								</div>
							</div>
							{/* 方向提示：只沿左侧竖线画两条渐隐，不盖文字、不占高度、不报数字。
							    上/下各自独立——自动贴底时只露上面一条，短组两条都不画。 */}
							{overflow.up && <span aria-hidden="true" data-process-group-overflow="up" className="pointer-events-none absolute -left-[2px] top-1 h-3 w-[2px] rounded-full bg-[linear-gradient(to_bottom,color-mix(in_srgb,var(--color-text-tertiary)_75%,transparent),transparent)]" />}
							{overflow.down && <span aria-hidden="true" data-process-group-overflow="down" className="pointer-events-none absolute -left-[2px] bottom-0 h-3 w-[2px] rounded-full bg-[linear-gradient(to_top,color-mix(in_srgb,var(--color-text-tertiary)_75%,transparent),transparent)]" />}
						</div>
					</ProcessGroupScrollControlsContext.Provider>
				</ProcessGroupBodyScrollContext.Provider>
			</CollapseMotion>
		</div>
	);
});
