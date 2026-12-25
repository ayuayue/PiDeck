import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelRight, Plus, X } from "lucide-react";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { handleTabActivationKeys, isTabCloseActivationKey } from "../../utils/tabActivationKeys";
import { TAB_CLOSE_BUTTON_CLASS } from "../../utils/tabCloseButton";
import { Button } from "../ui-shadcn/button";

const TAB_KEYBOARD_FOCUS_CLASS = "focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)] focus-visible:outline-ring has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[var(--space-1)] has-[:focus-visible]:outline-ring";
const TAB_CLOSE_KEYBOARD_CLASS = "focus-visible:opacity-100 focus-visible:outline-none";

/** Descriptor for a single tab inside the unified right-sidebar tab strip. */
export type WorkspaceDrawerTabItem = {
	id: string;
	testId: string;
	closeTestId?: string;
	label: ReactNode;
	ariaLabel: string;
	icon?: ReactNode;
	active: boolean;
	canClose: boolean;
	onClick: () => void;
	onClose?: () => void;
};

/**
 * Unified right-sidebar multi-tab bar.
 *
 * Replaces the old fixed icon-only activity rail with document-style tabs
 * (`[icon + short label + ×]`) and a trailing `+` trigger that opens the
 * modular card launcher.
 */
export function WorkspaceDrawerRail(props: { tabs: readonly WorkspaceDrawerTabItem[]; launcherActive: boolean; addLabel: string; emptyTitle?: string; onToggleLauncher: () => void; onClose?: () => void }) {
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const scrollRef = useRef<HTMLDivElement>(null);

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
	}, [handleWheel]);

	const tabStopId = props.tabs.find((tab) => tab.id === focusedId)?.id ?? props.tabs.find((tab) => tab.active)?.id ?? props.tabs[0]?.id;

	return (
		<div className="drawer-activity-rail flex h-full min-w-0 flex-1 items-center gap-1 pr-2 pl-1">
			{/* Native-titlebar fallback close button: hidden under custom titlebar where .drawer-titlebar-close takes over. */}
			{props.onClose ? (
				<span className="flex shrink-0 items-center pl-2 workspace-titlebar:hidden">
					<Button type="button" variant="ghost" size="icon" className="drawer-rail-close -ml-2 size-7 shrink-0 [-webkit-app-region:no-drag]" title={t("app.closeDrawer")} aria-label={t("app.closeDrawer")} onClick={props.onClose}>
						<PanelRight size={16} aria-hidden="true" />
					</Button>
					<span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border/60" />
				</span>
			) : null}

			{props.tabs.length > 0 ? (
				<div
					ref={scrollRef}
					role="tablist"
					aria-orientation="horizontal"
					className="flex h-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden px-0.5 overscroll-x-contain [-webkit-app-region:no-drag] [scrollbar-width:none]"
					onBlur={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
					}}
				>
					{props.tabs.map((tab) => (
						<div
							key={tab.id}
							role="tab"
							aria-selected={tab.active}
							aria-label={tab.ariaLabel}
							title={tab.ariaLabel}
							tabIndex={tab.id === tabStopId ? 0 : -1}
							data-testid={tab.testId}
							className={cn(
								"drawer-activity-rail-button group relative flex h-7 w-fit max-w-40 shrink-0 cursor-pointer select-none items-center rounded-md border border-transparent px-2 text-[length:var(--font-size-tab)] leading-(--line-height-tab) [-webkit-app-region:no-drag] transition-[color,background-color,border-color] duration-fast",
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
							<span className="relative z-10 flex min-w-0 flex-1 items-center gap-1.5">
								{tab.icon ? (
									<span className="flex shrink-0 items-center" aria-hidden="true">
										{tab.icon}
									</span>
								) : null}
								<span className={cn("min-w-0 flex-1 truncate", tab.active ? "font-medium" : "font-normal")}>{tab.label}</span>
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
							</span>
							{tab.active ? <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-md bg-accent" /> : null}
						</div>
					))}
				</div>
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
