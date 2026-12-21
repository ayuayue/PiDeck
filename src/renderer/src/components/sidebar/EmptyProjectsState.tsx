import { Ellipsis, FolderPlus, RefreshCw } from "lucide-react";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { AddProjectMenu } from "./AddProjectMenu";
import { emptyProjectsCopyKey, type ComputerScope } from "./computerScope";
import { SIDEBAR_ICON_ACTION_CLASS } from "./sidebarRowStyles";

/** 当前范围一个项目都没有时的引导。本机和远程电脑用不同说明。 */
export function EmptyProjectsState(props: { scope: ComputerScope; onAddLocal: () => void; onRefreshAll: () => void }) {
	return (
		<div className="mt-1">
			<div className="flex items-center justify-between px-1 pb-1">
				<span className="text-caption font-medium text-muted-foreground">{t("app.sidebarProjects")}</span>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button type="button" variant="ghost" size="icon-xs" className={SIDEBAR_ICON_ACTION_CLASS} aria-label={t("sidebar.moreActions")} title={t("sidebar.moreActions")}>
							<Ellipsis size={14} aria-hidden="true" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" sideOffset={4} className="min-w-36">
						<DropdownMenuItem onSelect={props.onRefreshAll}>
							<RefreshCw className="size-3.5" aria-hidden="true" />
							{t("app.projectRefreshAll")}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			<div className="mx-1 rounded-lg border border-dashed border-border-subtle bg-muted/20 px-3 py-4 text-center">
				<FolderPlus className="mx-auto mb-2 size-5 text-muted-foreground" aria-hidden="true" />
				<div className="text-body font-medium text-foreground">{t("sidebar.emptyProjectsTitle")}</div>
				<p className="mt-1 text-caption text-muted-foreground">{t(emptyProjectsCopyKey(props.scope))}</p>
				<AddProjectMenu onAddLocal={props.onAddLocal} labeled />
			</div>
		</div>
	);
}
