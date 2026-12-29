import { X } from "lucide-react";
import { t } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { handleTabActivationKeys, isTabCloseActivationKey } from "../../../utils/tabActivationKeys";
import { TAB_CLOSE_BUTTON_CLASS } from "../../../utils/tabCloseButton";
import type { WorkbenchEditorTabItem, WorkspacePageTabItem } from "./sessionTabsBarTypes";

/**
 * Tab 本体的键盘焦点环：画在整颗胶囊上（含关闭钮），因为 tab 与关闭钮是同级节点，
 * 任何一个拿到键盘焦点都该让整颗 Tab 亮起来。
 *
 * `focus-visible:*` 负责焦点落在 Tab 本体：`:has(:focus-visible)` 只匹配「有后代被聚焦」，
 * 匹配不到自己，两者必须都写。`focus-visible:outline-none` 由关闭钮自己抵消
 * foundation.css legacy 层的 button 黑色外环，避免双环。
 */
export const TAB_KEYBOARD_FOCUS_CLASS = "focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[var(--space-1)] has-[:focus-visible]:outline-ring";
/** Tab 关闭钮的键盘可见性：焦点到它就直接显形，不用先 hover。 */
export const TAB_CLOSE_KEYBOARD_CLASS = "focus-visible:opacity-100 focus-visible:outline-none";
// border-strong 在默认皮肤是半透明色。按栏底色混合出实色，避免分隔线透出底下的内容。
export const TAB_DIVIDER_CLASS = "mx-1 h-5 w-px shrink-0 bg-[color-mix(in_srgb,var(--color-text-primary)_18%,var(--color-bg-page))]";

/**
 * 工作台文件/Diff Tab：视觉复用 session-tab，不引入第二套绿条样式。
 * 与会话 Tab 正交：不参与会话拖拽/固定，只转发选中/关闭/预览晋升。
 */
export function EditorWorkbenchTab(props: { tab: WorkbenchEditorTabItem; onSelect?: (tabId: string) => void; onClose?: (tabId: string) => void; onPromotePreview?: (tabId: string) => void }) {
	const { tab } = props;
	return (
		<div
			role="tab"
			data-close-scope="editor"
			data-close-id={tab.id}
			aria-selected={Boolean(tab.active)}
			aria-label={tab.title ?? tab.label}
			className={cn(
				// 显式标明 length 只设字号、不带行高（行高紧随其后用 leading-(--line-height-tab)）。
				"session-tab group relative flex h-7 shrink-0 cursor-pointer select-none items-center rounded-md border px-2 text-[length:var(--font-size-tab)] leading-(--line-height-tab) transition-[color,background-color,border-color,box-shadow,transform] duration-base",
				TAB_KEYBOARD_FOCUS_CLASS,
				// 工作台文件/Diff Tab 宽度上限跟随外观设置（--session-tab-max-w 由 SessionTabsBar 根注入），
				// 与会话 Tab 统一宽度来源，不再保留旧固定值。
				"w-fit max-w-(--session-tab-max-w)",
				tab.active ? "border-transparent font-medium text-foreground" : "border-transparent text-muted-foreground",
				tab.preview && "italic font-normal text-muted-foreground",
			)}
			onClick={() => props.onSelect?.(tab.id)}
			onDoubleClick={() => {
				if (tab.preview) props.onPromotePreview?.(tab.id);
			}}
			onKeyDown={(event) => handleTabActivationKeys(event, { canClose: true, onSelect: () => props.onSelect?.(tab.id), onClose: () => props.onClose?.(tab.id) })}
			tabIndex={0}
		>
			<span className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
				<span className={cn("min-w-0 flex-1 truncate", tab.preview && "italic")}>{tab.label}</span>
				<button
					type="button"
					role="tab-close"
					aria-label={`${t("tabs.close")} ${tab.label}`}
					title={t("tabs.close")}
					className={cn(TAB_CLOSE_BUTTON_CLASS, TAB_CLOSE_KEYBOARD_CLASS, tab.active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70 group-focus-within:opacity-70")}
					onKeyDown={(event) => {
						if (isTabCloseActivationKey(event.key)) event.stopPropagation();
					}}
					onClick={(event) => {
						event.stopPropagation();
						props.onClose?.(tab.id);
					}}
				>
					<X className="size-3" />
				</button>
			</span>
			{/* 背景仅属于激活 Tab，内容层由 z-10 抬升。 */}
			{tab.active && <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" />}
		</div>
	);
}

/** 页面式宿主插件伪 Tab 用同一套会话 Tab 外观，只提供关闭动作。 */
export function HostPluginTab(props: { tab: { title: string; icon?: React.ComponentType<{ className?: string }>; onClose: () => void } }) {
	const { tab } = props;
	const Icon = tab.icon;
	return (
		<div
			role="tab"
			data-close-scope="plugin"
			aria-selected={true}
			aria-label={tab.title}
			tabIndex={0}
			onKeyDown={(event) => handleTabActivationKeys(event, { canClose: true, onSelect: () => {}, onClose: tab.onClose })}
			className={cn(
				"session-tab group relative flex h-7 shrink-0 cursor-pointer select-none items-center rounded-md border border-transparent px-2 font-medium text-foreground text-[length:var(--font-size-tab)] leading-(--line-height-tab) transition-[color,background-color,border-color,box-shadow,transform] duration-base",
				TAB_KEYBOARD_FOCUS_CLASS,
				"w-fit max-w-(--session-tab-max-w)",
			)}
		>
			<span className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
				{Icon ? <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
				<span className="min-w-0 flex-1 truncate">{tab.title}</span>
				<button
					type="button"
					role="tab-close"
					aria-label={`${t("tabs.close")} ${tab.title}`}
					title={t("tabs.close")}
					className={cn(TAB_CLOSE_BUTTON_CLASS, TAB_CLOSE_KEYBOARD_CLASS, "opacity-70 hover:opacity-100")}
					onKeyDown={(event) => {
						if (isTabCloseActivationKey(event.key)) event.stopPropagation();
					}}
					onClick={(event) => {
						event.stopPropagation();
						tab.onClose();
					}}
				>
					<X className="size-3" />
				</button>
			</span>
			<span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" />
		</div>
	);
}

/**
 * 页面式工作区 Tab（定时任务 / 智能体）：与会话 Tab 同一套 session-tab 皮。
 * 它不是会话：不拖拽、不固定、不参与分屏；点击激活页面，关闭按钮卸载页面。
 * 激活态与文件 Tab 同款（灰色实底只画在激活 Tab 自己身上，无滑动动画）。
 */
export function WorkspacePageTab(props: { tab: WorkspacePageTabItem }) {
	const { tab } = props;
	const Icon = tab.icon;
	return (
		<div
			role="tab"
			data-close-scope="page"
			data-close-id={tab.id}
			aria-selected={Boolean(tab.active)}
			aria-label={tab.title}
			data-workspace-page-tab={tab.id}
			tabIndex={0}
			className={cn(
				"session-tab group relative flex h-7 shrink-0 cursor-pointer select-none items-center rounded-md border border-transparent px-2 text-[length:var(--font-size-tab)] leading-(--line-height-tab) transition-[color,background-color,border-color,box-shadow,transform] duration-base",
				TAB_KEYBOARD_FOCUS_CLASS,
				"w-fit max-w-(--session-tab-max-w)",
				tab.active ? "font-medium text-foreground" : "text-muted-foreground",
			)}
			onClick={tab.onSelect}
			onKeyDown={(event) => handleTabActivationKeys(event, { canClose: true, onSelect: () => tab.onSelect(), onClose: () => tab.onClose() })}
		>
			<span className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
				{Icon ? <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
				<span className="min-w-0 flex-1 truncate">{tab.title}</span>
				<button
					type="button"
					role="tab-close"
					aria-label={`${t("tabs.close")} ${tab.title}`}
					title={t("tabs.close")}
					className={cn(TAB_CLOSE_BUTTON_CLASS, TAB_CLOSE_KEYBOARD_CLASS, tab.active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70 group-focus-within:opacity-70")}
					onKeyDown={(event) => {
						if (isTabCloseActivationKey(event.key)) event.stopPropagation();
					}}
					onClick={(event) => {
						event.stopPropagation();
						tab.onClose();
					}}
				>
					<X className="size-3" />
				</button>
			</span>
			{tab.active && <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" />}
		</div>
	);
}
