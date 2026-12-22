import { Download } from "lucide-react";
import type { Project } from "../../../../shared/types";
import { t } from "../../i18n";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../ui-shadcn/dropdown-menu";
import { AcpImportMenuEntry } from "./AcpImportMenuEntry";
import { OmpImportMenuEntry } from "./OmpImportMenuEntry";

type ProjectImportActions = {
	project: Project;
	onImportCodexSessions: () => void;
	onImportClaudeSessions: () => void;
	onImportQoderSessions: () => void;
	onImportOpenCodeSessions: () => void;
	onImportZCodeSessions: () => void;
	onImportWorkBuddySessions: () => void;
	onImportCodeBuddySessions: () => void;
	onImportCursorSessions: () => void;
	onImportKimiSessions: () => void;
	onImportKimiWorkSessions: () => void;
	onImportMinimaxSessions: () => void;
	onImportDoubaoWorkSessions: () => void;
	onImportDirectorySessions: () => void;
	onImportOmpSessions?: () => void;
};

/** 项目右键里的「导入会话」子菜单。Chat 项目没有工作目录，调用方不渲染。 */
export function ProjectImportMenu(props: ProjectImportActions) {
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<Download className="size-3.5" aria-hidden="true" />
				{t("menu.importSessions")}
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>
				<AcpImportMenuEntry project={props.project} />
				<DropdownMenuItem onSelect={props.onImportCodexSessions}>{t("menu.importCodex")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportClaudeSessions}>{t("menu.importClaude")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportQoderSessions}>{t("menu.importQoder")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportOpenCodeSessions}>{t("menu.importOpenCode")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportZCodeSessions}>{t("menu.importZCode")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportWorkBuddySessions}>{t("menu.importWorkBuddy")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportCodeBuddySessions}>{t("menu.importCodeBuddy")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportCursorSessions}>{t("menu.importCursor")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportKimiSessions}>{t("menu.importKimi")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportKimiWorkSessions}>{t("menu.importKimiWork")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportMinimaxSessions}>{t("menu.importMinimax")}</DropdownMenuItem>
				<DropdownMenuItem onSelect={props.onImportDoubaoWorkSessions}>{t("menu.importDoubaoWork")}</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={props.onImportDirectorySessions}>{t("menu.importDirectorySessions")}</DropdownMenuItem>
				<OmpImportMenuEntry onImport={props.onImportOmpSessions} />
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
