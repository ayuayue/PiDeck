import type { ReactNode } from "react";
import { ArrowLeft, Pin } from "lucide-react";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui-shadcn/button";

export type RightSidebarLauncherGroup = "core" | "workspace" | "more";

export type RightSidebarLauncherItem = {
	id: string;
	group: RightSidebarLauncherGroup;
	label: string;
	description: string;
	icon: ReactNode;
	opened?: boolean;
	pinned?: boolean;
	onTogglePin?: () => void;
	disabled?: boolean;
	onSelect: () => void;
};

export type RightSidebarLauncherProps = {
	items: readonly RightSidebarLauncherItem[];
	canGoBack?: boolean;
	onGoBack?: () => void;
};

function LauncherCard(props: { item: RightSidebarLauncherItem }) {
	const { item } = props;
	const pinLabel = item.pinned ? t("drawer.unpinFromQuickBar") : t("drawer.pinToQuickBar");
	return (
		<div className="group relative flex min-w-0">
			<button
				type="button"
				data-testid={`drawer-launcher-${item.id}`}
				disabled={item.disabled}
				onClick={item.onSelect}
				className={cn(
					"flex w-full min-w-0 flex-col items-start gap-2 rounded-xl border border-border-subtle/80 bg-bg-panel/80 p-3 text-left transition-[background-color,border-color,box-shadow,transform] duration-fast ease-out-quint",
					"hover:border-border-strong hover:bg-bg-panel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.99]",
					"disabled:cursor-not-allowed disabled:opacity-50",
				)}
			>
				<div className="flex w-full min-w-0 items-center justify-between gap-2 pr-6">
					<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-ink-subtle text-text-secondary transition-colors group-hover:bg-accent group-hover:text-foreground" aria-hidden="true">
						{item.icon}
					</span>
					{item.opened ? <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-micro font-medium leading-none text-foreground/80">{t("drawer.launcherOpened")}</span> : null}
				</div>
				<div className="flex w-full min-w-0 flex-col gap-0.5">
					<span className="truncate text-control font-medium text-foreground">{item.label}</span>
					<span className="line-clamp-2 text-micro leading-4 text-text-tertiary">{item.description}</span>
				</div>
			</button>
			{item.onTogglePin ? (
				<button
					type="button"
					data-testid={`drawer-launcher-pin-${item.id}`}
					title={pinLabel}
					aria-label={pinLabel}
					aria-pressed={Boolean(item.pinned)}
					onClick={(event) => {
						event.stopPropagation();
						item.onTogglePin?.();
					}}
					className={cn(
						"absolute top-2.5 right-2.5 grid size-6 place-items-center rounded-md transition-[opacity,background-color,color] duration-fast hover:bg-bg-hover focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
						item.pinned ? "bg-accent text-foreground opacity-100" : "text-text-tertiary opacity-0 group-hover:opacity-100 hover:text-foreground",
					)}
				>
					<Pin size={12} className={item.pinned ? "fill-current" : undefined} aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}

function LauncherCompactRow(props: { item: RightSidebarLauncherItem }) {
	const { item } = props;
	const pinLabel = item.pinned ? t("drawer.unpinFromQuickBar") : t("drawer.pinToQuickBar");
	return (
		<div className="group flex min-w-0 items-center gap-1 rounded-lg border border-transparent pr-1 transition-colors duration-fast ease-out-quint hover:border-border-subtle/70 hover:bg-bg-panel/70">
			<button
				type="button"
				data-testid={`drawer-launcher-${item.id}`}
				disabled={item.disabled}
				onClick={item.onSelect}
				className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
			>
				<span className="shrink-0 text-text-tertiary transition-colors group-hover:text-foreground" aria-hidden="true">
					{item.icon}
				</span>
				<span className="min-w-0 flex-1 truncate text-caption font-medium text-text-secondary transition-colors group-hover:text-foreground">{item.label}</span>
				{item.opened ? <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-micro font-medium leading-none text-foreground/80">{t("drawer.launcherOpened")}</span> : null}
			</button>
			{item.onTogglePin ? (
				<button
					type="button"
					data-testid={`drawer-launcher-pin-${item.id}`}
					title={pinLabel}
					aria-label={pinLabel}
					aria-pressed={Boolean(item.pinned)}
					onClick={(event) => {
						event.stopPropagation();
						item.onTogglePin?.();
					}}
					className={cn(
						"grid size-6 shrink-0 place-items-center rounded-md transition-[opacity,background-color,color] duration-fast hover:bg-bg-hover focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
						item.pinned ? "bg-accent text-foreground opacity-100" : "text-text-tertiary opacity-0 group-hover:opacity-100 hover:text-foreground",
					)}
				>
					<Pin size={12} className={item.pinned ? "fill-current" : undefined} aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}

/**
 * Antigravity-style modular launcher rendered inside the unified right sidebar
 * when no tab is open or when the user clicks `+` in the right-sidebar tab bar.
 */
export function RightSidebarLauncher(props: RightSidebarLauncherProps) {
	const coreItems = props.items.filter((item) => item.group === "core");
	const workspaceItems = props.items.filter((item) => item.group === "workspace");
	const moreItems = props.items.filter((item) => item.group === "more");

	// scroll-ok: bounded —— launcher 只列右侧栏固定注册的面板入口（core/workspace/more 固定枚举），条数有硬上限、不随数据无限增长。
	return (
		<div data-testid="right-sidebar-launcher" className="@container flex h-full min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-bg-page-raised px-4 py-4">
			<div className="mb-4 flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-0.5">
					<h2 className="truncate text-sm font-semibold text-foreground">{t("drawer.launcherTitle")}</h2>
					<p className="text-micro leading-4 text-text-tertiary">{t("drawer.launcherSubtitle")}</p>
				</div>
				{props.canGoBack && props.onGoBack ? (
					<Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground" onClick={props.onGoBack}>
						<ArrowLeft size={13} aria-hidden="true" />
						<span>{t("common.back")}</span>
					</Button>
				) : null}
			</div>

			<div className="flex flex-col gap-5 pb-4">
				{coreItems.length > 0 ? (
					<section className="flex flex-col gap-2">
						<h3 className="px-0.5 text-micro font-medium text-text-tertiary">{t("drawer.launcherGroupCore")}</h3>
						<div className="grid grid-cols-1 gap-2 @[300px]:grid-cols-2">
							{coreItems.map((item) => (
								<LauncherCard key={item.id} item={item} />
							))}
						</div>
					</section>
				) : null}

				{workspaceItems.length > 0 ? (
					<section className="flex flex-col gap-2">
						<h3 className="px-0.5 text-micro font-medium text-text-tertiary">{t("drawer.launcherGroupWorkspace")}</h3>
						<div className="grid grid-cols-1 gap-2 @[300px]:grid-cols-2">
							{workspaceItems.map((item) => (
								<LauncherCard key={item.id} item={item} />
							))}
						</div>
					</section>
				) : null}

				{moreItems.length > 0 ? (
					<section className="flex flex-col gap-1.5">
						<h3 className="px-0.5 text-micro font-medium text-text-tertiary">{t("drawer.launcherGroupMore")}</h3>
						<div className="flex flex-col gap-0.5 rounded-xl border border-border-subtle/60 bg-bg-panel/40 p-1">
							{moreItems.map((item) => (
								<LauncherCompactRow key={item.id} item={item} />
							))}
						</div>
					</section>
				) : null}
			</div>
		</div>
	);
}
