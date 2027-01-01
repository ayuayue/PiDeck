import { ChevronRight, FilePlus, FileText, Globe, Image, ListChecks, MessageCircleQuestion, Network, Puzzle, Search, Sparkles, SquareCode, SquarePen, Terminal, Wrench, type LucideIcon } from "lucide-react";
import type { ChatMessage } from "../../../../../shared/types";
import { getToolName } from "../../../../../shared/fileChanges";
import { t } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { ShimmerText } from "../ShimmerText";
import { RowText } from "../RowText";
import type { TurnProcessNode } from "../timeline/groupTurnProcess";
import { lastRunningTool } from "../timeline/groupTurnProcess";
import { activityCategoryLabelKey, toolActivityCategory, topActivityKinds, type ToolActivityCategory } from "../timeline/toolCategory";
import { getToolPhraseFromArgs } from "../timeline/toolPhrase";

type ProcessGroup = Extract<TurnProcessNode, { kind: "group" }> & { toolActivity?: { name: string; status: "running" | "error" | "aborted" | "done" } };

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
function doneGroupLabel(group: Pick<ProcessGroup, "counts" | "extensionCount" | "toolActivity">): string {
	const tool = group.toolActivity;
	if (tool && (tool.status === "error" || tool.status === "aborted")) return [tool.name, t(tool.status === "aborted" ? "tool.statusAborted" : "tool.statusError")].join(t("timeline.processGroup.separator"));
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
/** 单视口共享组头；已存索引提供分类统计，活动数据还提供正在运行的成员。 */
export function ProcessGroupHead(props: { running: boolean; open: boolean; onToggle: (open: boolean) => void; group: Pick<ProcessGroup, "counts" | "extensionCount" | "members" | "toolActivity">; bodyId?: string }) {
	const topKind = topActivityKinds(props.group.counts, 1)[0];
	// 运行中的「正在…」必须用**当前**工具类别，不能用 topKind（整组摘要）：
	// 组内从搜索切到读取后，摘要仍是搜索 → 组头写「正在搜索代码」，右侧实时详情却是
	// 「正在读取 main.ts」，同一行自相矛盾（2026-08 审计）。已结束的组头仍用摘要。
	const runningTool = props.running ? lastRunningTool(props.group.members) : undefined;
	const runningKind = (runningTool ? toolActivityCategory(getToolName(runningTool)) : undefined) ?? (props.group.toolActivity ? toolActivityCategory(props.group.toolActivity.name) : undefined);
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

	/* 组头：w-full 占满内容列（与流式输出同宽），hover 底色因此铺满整行；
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
			    data-process-group-head 是 e2e/结构测试的稳定锚点（组头、组体、内容各一个）。 */
	return (
		<button
			type="button"
			data-process-group-head=""
			className="flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md pl-1 pr-2 text-left text-chat-row font-medium text-text-tertiary transition-colors duration-fast hover:bg-[color:color-mix(in_srgb,var(--color-text-primary)_4%,transparent)] hover:text-text-secondary focus-visible:-outline-offset-[var(--space-1)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
			aria-expanded={props.open}
			aria-controls={props.bodyId}
			onClick={() => props.onToggle(!props.open)}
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
	);
}
