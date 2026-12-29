import { ChevronDown, ChevronRight, CircleX } from "lucide-react";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { isComposingImeEvent } from "../../../utils/imeKeyboard";
import { handleRadioGroupKeys, radioGroupTabIndex } from "../../../utils/radioGroupKeys";
import { GROUP_COLOR_VALUES } from "../../../utils/sessionTabGroups";
import { Input } from "../../ui-shadcn/input";
import { Popover, PopoverAnchor, PopoverContent } from "../../ui-shadcn/popover";

/**
 * 分屏组预设色板（浏览器标签组风格）。
 * 第一个为默认色，与 SPLIT_GROUP_DEFAULT_COLOR 保持一致；labelKey 走 i18n。
 */
const SPLIT_GROUP_COLOR_NAMES = ["blue", "green", "yellow", "orange", "red", "purple", "pink", "gray"] as const;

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
 * 分组组头胶囊（分屏组/项目分组共用）：浏览器标签组风格。
 *
 * 旧版「虚线边框 + 灰色底 + 裸数字」太粗糙；新版改为：
 * - 整块淡组色底（10%），focused 时加深（18%）+ 组色边框——颜色来自内联 CSS 变量，
 *   Tailwind 的 color-mix 类（bg-(--group-color)/xx）在运行时解析该变量，无需静态色值；
 * - 文字用组色与主文字色 color-mix（45%），保证亮黄等哈希色在明/暗主题下都可读；
 * - 计数改为小圆徽章（组色 25% 底）而非裸数字。
 */
export function GroupCapsuleButton(props: {
	color: string;
	name: string;
	count: number;
	/** 展开态（组内 Tab 可见）；收起时 chevron 朝右 */
	expanded: boolean;
	/** 组内有当前会话：底色/边框加深，显示聚焦态 */
	focused: boolean;
	ariaLabel: string;
	ariaControls: string;
	/** 可选：分屏组场景下由 App 层传入；为空则按钮不可切换（无操作） */
	onToggle?: () => void;
	onContextMenu?: (event: React.MouseEvent) => void;
	/** React 19：ref 作为普通 prop 透传，供组管理菜单关闭后把焦点还给胶囊 */
	ref?: React.Ref<HTMLButtonElement>;
}) {
	const { color, name, count, expanded, focused } = props;
	return (
		<button
			ref={props.ref}
			type="button"
			aria-expanded={expanded}
			aria-controls={props.ariaControls}
			aria-label={props.ariaLabel}
			title={props.ariaLabel}
			onClick={props.onToggle}
			onContextMenu={props.onContextMenu}
			style={
				{
					"--group-color": color,
					// 组色文字：混入主文字色（45% 组色 + 55% 主文字色），明暗主题均可读
					"--group-color-text": `color-mix(in srgb, ${color} 45%, var(--color-text-primary))`,
				} as CSSProperties
			}
			className={cn(
				"flex h-7 shrink-0 cursor-pointer select-none items-center gap-1 rounded-md border px-2 text-caption transition-colors",
				"border-solid border-transparent bg-(--group-color)/10 text-(--group-color-text)",
				"hover:bg-(--group-color)/18",
				focused && "border-(--group-color)/40 bg-(--group-color)/18 font-medium",
			)}
		>
			<span className="max-w-40 truncate whitespace-nowrap">{name}</span>
			{/* 计数徽章：小圆底（组色 25%）+ 组色文字，替代旧版“名字 + 裸数字” */}
			<span className="inline-grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-(--group-color)/25 px-1 text-micro leading-none font-medium text-(--group-color-text)">{count}</span>
			{expanded ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
		</button>
	);
}

export type SplitGroupTabClusterProps = {
	sessionIds: readonly string[];
	currentSessionId?: string;
	collapsed: boolean;
	splitGroupName?: string;
	splitGroupColor?: string;
	onToggleSplitGroup?: () => void;
	onSplitGroupRename?: (name: string) => void;
	onSplitGroupColorChange?: (color: string) => void;
	onExitAllSplit?: () => void;
	renderTab: (sessionId: string) => ReactNode;
};

/**
 * 分屏组节点：胶囊 +（展开时）组内全部 Tab；组内顺序 = 传入的 sessionIds（分屏 layout 视觉顺序）。
 * role="group" 挂在外层容器（容纳胶囊 + 组内 Tab），按钮保持原生 button 语义；
 * aria-expanded/aria-controls 挂在按钮上；右键打开组管理菜单（Popover），
 * 左键点击仍是展开/收起（与浏览器标签组一致）。
 */
export function SplitGroupTabCluster(props: SplitGroupTabClusterProps) {
	const { sessionIds, currentSessionId, collapsed } = props;
	// 分屏组管理菜单（右键胶囊打开）：重命名草稿
	const [splitGroupMenuOpen, setSplitGroupMenuOpen] = useState(false);
	const [splitGroupNameDraft, setSplitGroupNameDraft] = useState("");
	// 色板是 role="radiogroup"：整组一个 Tab 停靠点，方向键换项（null=尚未用键盘进入，停靠在已选中项）
	const [colorFocusIndex, setColorFocusIndex] = useState<number | null>(null);
	const colorSwatchRefs = useRef<(HTMLButtonElement | null)[]>([]);
	// 菜单关闭后把焦点还给胶囊：Popover 没有 Trigger，Radix 无处可还，焦点会掉到 body
	const splitGroupCapsuleRef = useRef<HTMLButtonElement | null>(null);

	const splitSet = new Set(sessionIds);
	const groupHasFocus = currentSessionId != null && splitSet.has(currentSessionId);
	const groupName = props.splitGroupName?.trim() || t("session.splitGroup.label");
	const groupColor = props.splitGroupColor || SPLIT_GROUP_COLOR_PALETTE[0].value;
	// 色板停靠点：未用键盘进入时落在已选中项（色值来自旧版本色板时无匹配，退回首项）
	const checkedColorIndex = Math.max(
		0,
		SPLIT_GROUP_COLOR_PALETTE.findIndex((c) => c.value === groupColor),
	);

	return (
		<Popover open={splitGroupMenuOpen} onOpenChange={setSplitGroupMenuOpen}>
			<PopoverAnchor asChild>
				<div role="group" aria-label={groupName} className="flex min-w-0 items-center gap-1">
					<GroupCapsuleButton
						ref={splitGroupCapsuleRef}
						color={groupColor}
						name={groupName}
						count={sessionIds.length}
						expanded={!collapsed}
						focused={groupHasFocus}
						ariaLabel={collapsed ? t("session.splitGroup.expand") : t("session.splitGroup.collapse")}
						ariaControls="session-split-group-tabs"
						onToggle={props.onToggleSplitGroup}
						onContextMenu={(event) => {
							// 右键：打开组管理菜单（重命名/颜色/取消分屏）
							event.preventDefault();
							setSplitGroupNameDraft(groupName);
							setSplitGroupMenuOpen(true);
						}}
					/>
					{!collapsed && (
						<div id="session-split-group-tabs" className="flex min-w-0 items-center gap-1">
							{sessionIds.map((id) => props.renderTab(id))}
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
					<Input
						size="sm"
						type="text"
						value={splitGroupNameDraft}
						placeholder={t("session.splitGroup.renamePlaceholder")}
						maxLength={24}
						aria-label={t("session.splitGroup.rename")}
						onChange={(event) => setSplitGroupNameDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !isComposingImeEvent(event)) {
								event.currentTarget.blur();
							}
						}}
						onBlur={() => {
							const next = splitGroupNameDraft.trim();
							if (next && next !== (props.splitGroupName ?? "")) {
								props.onSplitGroupRename?.(next);
							}
						}}
						className="text-caption"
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
								className={cn("size-5 rounded-full transition-transform hover:scale-110", groupColor === c.value && "ring-2 ring-offset-[var(--space-1)] ring-offset-popover")}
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
}
