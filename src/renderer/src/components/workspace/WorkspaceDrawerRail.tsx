import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, PanelRight, Plus, X } from "lucide-react";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { isWideDrawerTabStrip } from "../../utils/rightSidebarTabs";
import { handleTabActivationKeys, isTabCloseActivationKey } from "../../utils/tabActivationKeys";
import { TAB_CLOSE_BUTTON_CLASS } from "../../utils/tabCloseButton";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";

const TAB_KEYBOARD_FOCUS_CLASS = "focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[var(--space-1)] has-[:focus-visible]:outline-ring";
const TAB_CLOSE_KEYBOARD_CLASS = "focus-visible:opacity-100 focus-visible:outline-none";

/** Descriptor for a single tab inside the unified right-sidebar tab strip. */
export type WorkspaceDrawerTabItem = {
	id: string;
	testId: string;
	closeTestId?: string;
	label: ReactNode;
	/** Full unabbreviated label shown in the overflow dropdown and tooltips. */
	fullLabel?: ReactNode;
	ariaLabel: string;
	icon?: ReactNode;
	active: boolean;
	canClose: boolean;
	onClick: () => void;
	onClose?: () => void;
};

/**
 * Unified right-sidebar multi-tab bar (Scheme C):
 * - Very narrow rails use the menu alone or show the active icon and close button.
 * - In narrow rails, only the active tab expands its short label + `×`; inactive tabs
 *   collapse to crisp 28×28 icon pills with full tooltips and middle-click close.
 * - In wide rails, every tab expands its short label + `×`.
 * - Active tab automatically scrolls into view so it is never lost off-screen.
 * - When tabs still overflow horizontally, a compact `N ▾` dropdown lists every open
 *   tab with its full unabbreviated title and per-row close button.
 */
export function WorkspaceDrawerRail(props: { tabs: readonly WorkspaceDrawerTabItem[]; launcherActive: boolean; addLabel: string; emptyTitle?: string; onToggleLauncher: () => void; onClose?: () => void }) {
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const [railWidth, setRailWidth] = useState(0);
	const [overflowing, setOverflowing] = useState(false);
	const railRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLButtonElement>(null);

	const activeTabId = props.tabs.find((tab) => tab.active)?.id ?? null;
	const isWide = isWideDrawerTabStrip(railWidth);
	// 紧凑布局下，内边距和加号占 36px，菜单占 32px，图标与关闭钮连同留白需要 50px。
	const menuOnly = railWidth < 118;
	const compact = railWidth < 180;
	// 双标签时只让选中项收窄，给另一个图标留足空间，避免再挤入溢出菜单。
	const paired = !isWide && props.tabs.length === 2;
	const iconsOnly = compact && (props.tabs.length > 2 || (paired && railWidth < 136));
	const showTabs = props.tabs.length > 0 && !menuOnly;

	// Measure the tab rail container itself (excludes Windows/native titlebar controls).
	useLayoutEffect(() => {
		const el = railRef.current;
		if (!el) return;
		const measure = () => setRailWidth(el.clientWidth);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// Detect horizontal overflow on the tab strip so Scheme C shows the `N ▾` trigger only when needed.
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) {
			setOverflowing(false);
			return;
		}
		const check = () => {
			// 按隐藏菜单后能放下多少标签来判断，避免菜单挤占的宽度让它无法消失。
			const menu = menuRef.current;
			const reclaimed = menu ? menu.getBoundingClientRect().right - el.getBoundingClientRect().right : 0;
			setOverflowing(el.scrollWidth > el.clientWidth + reclaimed + 1);
		};
		check();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(check);
		observer.observe(el);
		return () => observer.disconnect();
	}, [props.tabs, isWide, compact, showTabs]);

	// Always keep the active tab scrolled inside the visible strip area.
	useLayoutEffect(() => {
		const container = scrollRef.current;
		if (!container || !activeTabId) return;
		const target = container.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
		if (!target) return;
		const cRect = container.getBoundingClientRect();
		const tRect = target.getBoundingClientRect();
		if (tRect.left >= cRect.left - 1 && tRect.right <= cRect.right + 1) return;
		container.scrollLeft += tRect.left < cRect.left ? tRect.left - cRect.left : tRect.right - cRect.right;
	}, [activeTabId, props.tabs.length, railWidth, overflowing]);

	// Convert vertical wheel scrolling to horizontal scrolling when tabs overflow.
	const handleWheel = useCallback((event: WheelEvent) => {
		const el = scrollRef.current;
		if (!el) return;
		const scrollWidth = el.scrollWidth;
		const clientWidth = el.clientWidth;
		if (scrollWidth <= clientWidth) return;
		const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
		const prev = el.scrollLeft;
		el.scrollLeft = prev + delta;
		if (event.deltaY && el.scrollLeft > 0 && el.scrollLeft < scrollWidth - clientWidth) {
			event.preventDefault();
		}
	}, []);
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		el.addEventListener("wheel", handleWheel, { passive: false });
		return () => el.removeEventListener("wheel", handleWheel);
	}, [handleWheel, showTabs]);

	const tabStopId = props.tabs.find((tab) => tab.id === focusedId)?.id ?? activeTabId ?? props.tabs[0]?.id;

	return (
		<div ref={railRef} className={cn("drawer-activity-rail flex h-full min-w-0 flex-1 items-center", menuOnly ? "gap-0.5" : compact ? "gap-1 px-0.5" : "gap-1 pr-2 pl-1")}>
			{/* Native-titlebar fallback close button: hidden under custom titlebar where .drawer-titlebar-close takes over. */}
			{props.onClose ? (
				<span className="flex shrink-0 items-center pl-2 workspace-titlebar:hidden workspace-titlebar:@max-[184px]/drawer-shell:flex!">
					<Button type="button" variant="ghost" size="icon" className="drawer-rail-close -ml-2 size-7 shrink-0 [-webkit-app-region:no-drag]" title={t("app.closeDrawer")} aria-label={t("app.closeDrawer")} onClick={props.onClose}>
						<PanelRight size={16} aria-hidden="true" />
					</Button>
					<span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border/60" />
				</span>
			) : null}

			{showTabs ? (
				<div
					ref={scrollRef}
					role="tablist"
					aria-orientation="horizontal"
					className="flex h-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden px-0.5 overscroll-x-contain [-webkit-app-region:no-drag] [scrollbar-width:none]"
					onBlur={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
					}}
				>
					{props.tabs.map((tab) => {
						const expanded = isWide || tab.active;
						const hideLabel = iconsOnly && Boolean(tab.icon);
						return (
							<div
								key={tab.id}
								role="tab"
								aria-selected={tab.active}
								aria-label={tab.ariaLabel}
								title={tab.ariaLabel}
								tabIndex={tab.id === tabStopId ? 0 : -1}
								data-tab-id={tab.id}
								data-testid={tab.testId}
								data-collapsed={!expanded || undefined}
								className={cn(
									"drawer-activity-rail-button group relative flex h-7 shrink-0 cursor-pointer select-none items-center rounded-md border border-transparent text-[length:var(--font-size-tab)] leading-(--line-height-tab) [-webkit-app-region:no-drag] transition-[color,background-color,border-color] duration-fast",
									expanded ? "w-fit" : "w-7 justify-center px-0",
									expanded && (compact ? "px-1" : "px-2"),
									expanded && (paired ? "min-w-0 max-w-[116px] shrink" : "max-w-[min(116px,100%)]"),
									TAB_KEYBOARD_FOCUS_CLASS,
									tab.active ? "active font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
								)}
								onClick={tab.onClick}
								onFocus={() => setFocusedId(tab.id)}
								onAuxClick={(event) => {
									if (event.button === 1 && tab.canClose && tab.onClose) {
										event.preventDefault();
										tab.onClose();
									}
								}}
								onKeyDown={(event) => {
									const tabs = Array.from(event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
									const index = tabs.indexOf(event.currentTarget);
									const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length] : undefined;
									if (next) {
										event.preventDefault();
										next.focus();
										return;
									}
									handleTabActivationKeys(event, {
										canClose: tab.canClose && Boolean(tab.onClose),
										onSelect: tab.onClick,
										onClose: () => tab.onClose?.(),
									});
								}}
							>
								<span className={cn("relative z-10 flex min-w-0 items-center", expanded ? "flex-1" : "justify-center", expanded && (compact ? "gap-0.5" : "gap-1.5"))}>
									{tab.icon ? (
										<span className="flex shrink-0 items-center" aria-hidden="true">
											{tab.icon}
										</span>
									) : null}
									{expanded ? (
										<>
											{!hideLabel && <span className={cn("min-w-0 flex-1 truncate", tab.active ? "font-medium" : "font-normal")}>{tab.label}</span>}
											{tab.canClose && tab.onClose ? (
												<button
													type="button"
													role="tab-close"
													data-testid={tab.closeTestId}
													title={t("drawer.closeTab", { label: tab.ariaLabel })}
													aria-label={t("drawer.closeTab", { label: tab.ariaLabel })}
													className={cn(TAB_CLOSE_BUTTON_CLASS, TAB_CLOSE_KEYBOARD_CLASS, tab.active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70 group-focus-within:opacity-70")}
													onKeyDown={(event) => {
														if (isTabCloseActivationKey(event.key)) event.stopPropagation();
													}}
													onClick={(event) => {
														event.stopPropagation();
														tab.onClose?.();
													}}
												>
													<X className="size-3" />
												</button>
											) : null}
										</>
									) : (
										<span className="sr-only">{tab.label}</span>
									)}
								</span>
								{tab.active ? <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" /> : null}
							</div>
						);
					})}
				</div>
			) : null}

			{(menuOnly || overflowing) && props.tabs.length > 0 ? (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							ref={menuRef}
							type="button"
							variant="ghost"
							size="icon"
							data-testid="drawer-rail-overflow"
							className={cn("h-7 shrink-0 gap-0.5 rounded-md text-xs text-muted-foreground [-webkit-app-region:no-drag] hover:text-foreground", compact ? "w-7" : "w-auto px-1.5")}
							title={t("drawer.openTabsMenu")}
							aria-label={t("drawer.openTabsMenu")}
						>
							{!compact && <span className="font-mono tabular-nums">{props.tabs.length}</span>}
							<ChevronDown size={12} aria-hidden="true" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" sideOffset={4} className="w-60">
						<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("drawer.openTabsCount", { count: props.tabs.length })}</DropdownMenuLabel>
						<DropdownMenuSeparator />
						{props.tabs.map((tab) => (
							<DropdownMenuItem key={tab.id} onSelect={tab.onClick} className={cn("flex items-center gap-2 pr-1", tab.active && "bg-accent font-medium text-foreground")}>
								{tab.icon ? (
									<span className="flex shrink-0 items-center" aria-hidden="true">
										{tab.icon}
									</span>
								) : null}
								<span className="min-w-0 flex-1 truncate">{tab.fullLabel ?? tab.label}</span>
								{tab.canClose && tab.onClose ? (
									<button
										type="button"
										title={t("drawer.closeTab", { label: tab.ariaLabel })}
										aria-label={t("drawer.closeTab", { label: tab.ariaLabel })}
										className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-70 hover:bg-bg-hover hover:text-foreground hover:opacity-100"
										onPointerDown={(event) => event.stopPropagation()}
										onClick={(event) => {
											event.stopPropagation();
											tab.onClose?.();
										}}
									>
										<X className="size-3" />
									</button>
								) : null}
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			) : null}

			{props.tabs.length > 0 ? (
				<Button
					type="button"
					data-testid="drawer-rail-add"
					variant={props.launcherActive ? "secondary" : "ghost"}
					size="icon"
					className="size-7 shrink-0 rounded-md text-muted-foreground [-webkit-app-region:no-drag] hover:text-foreground"
					title={props.addLabel}
					aria-label={props.addLabel}
					aria-pressed={props.launcherActive}
					onClick={props.onToggleLauncher}
				>
					<Plus size={15} />
				</Button>
			) : null}
		</div>
	);
}
