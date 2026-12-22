import { useEffect, useState } from "react";
import { useAtom, useSetAtom } from "jotai";
import { ChevronDown, Monitor } from "lucide-react";
import { computerScopeAtom } from "../../atoms/computer-scope-atom";
import { openSettingsAtom } from "../../atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import type { RemoteComputerRecord } from "../../../../shared/types/remoteComputer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { COMPUTER_SCOPE_LOCAL, computerScopeForRemote } from "./computerScope";
import { remoteSessionViewAtom } from "./remoteSessionView";

export function ComputerSwitcher() {
	const [scope, setScope] = useAtom(computerScopeAtom);
	const openSettings = useAtom(openSettingsAtom)[1];
	const setRemoteSessionView = useSetAtom(remoteSessionViewAtom);
	const [records, setRecords] = useState<RemoteComputerRecord[] | null>(null);

	useEffect(() => {
		void desktopApi.settings
			.remoteComputers()
			.then(setRecords)
			.catch(() => setRecords([]));
	}, [scope]);

	const current = records?.find((record) => computerScopeForRemote(record.id) === scope);
	const label = current?.label ?? t("sidebar.computer.local");

	if (!records || records.length === 0) {
		return (
			<div className="flex h-8 min-w-0 items-center gap-2 px-2 text-left text-control text-text-secondary">
				<Monitor className="size-4 shrink-0" />
				<span className="min-w-0 flex-1 truncate">{label}</span>
			</div>
		);
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger className="flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-left text-control text-text-secondary hover:bg-bg-hover hover:text-foreground">
				<Monitor className="size-4 shrink-0" />
				<span className="min-w-0 flex-1 truncate">{label}</span>
				<ChevronDown className="size-3.5 shrink-0" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-64">
				<DropdownMenuItem
					onSelect={() => {
						setRemoteSessionView(null);
						setScope(COMPUTER_SCOPE_LOCAL);
					}}
				>
					{t("sidebar.computer.local")}
				</DropdownMenuItem>
				{records.map((record) => (
					<DropdownMenuItem
						key={record.id}
						onSelect={() => {
							setRemoteSessionView(null);
							setScope(computerScopeForRemote(record.id));
						}}
					>
						<span className="min-w-0 truncate">{record.label}</span>
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={() => openSettings({ tab: "connections" })}>{t("sidebar.computer.manage")}</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
