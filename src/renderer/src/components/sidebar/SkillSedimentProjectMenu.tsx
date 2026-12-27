import { Sparkles } from "lucide-react";
import type { Project } from "../../../../shared/types";
import { t } from "../../i18n";
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../ui-shadcn/dropdown-menu";

/** 项目右键菜单的「技能沉淀自动发现」三态子菜单（全局默认 + 项目覆盖）。 */
export function SkillSedimentProjectMenu(props: { project: Project; globalDefault: boolean; onChange: (value: boolean | null) => void }) {
	const value = props.project.skillSedimentAuto === true ? "on" : props.project.skillSedimentAuto === false ? "off" : "follow";
	const isWorktreeChild = "worktreeParentId" in props.project && Boolean(props.project.worktreeParentId);
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<Sparkles className="size-3.5" aria-hidden="true" />
				{t("menu.skillSedimentAuto")}
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>
				<DropdownMenuRadioGroup value={value} onValueChange={(next) => props.onChange(next === "follow" ? null : next === "on" ? true : false)}>
					<DropdownMenuRadioItem value="follow">{isWorktreeChild ? t("menu.skillSedimentAutoFollowParent") : t("menu.skillSedimentAutoFollowGlobal", { state: props.globalDefault ? t("menu.skillSedimentAutoOn") : t("menu.skillSedimentAutoOff") })}</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="on">{t("menu.skillSedimentAutoOn")}</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="off">{t("menu.skillSedimentAutoOff")}</DropdownMenuRadioItem>
				</DropdownMenuRadioGroup>
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
