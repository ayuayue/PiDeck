import { useAtomValue, useSetAtom } from "jotai";
import { isLocalProject } from "../../../../shared/projectLocation";
import type { Project } from "../../../../shared/types";
import { acpEnabledAtom, acpImportProjectAtom } from "../../atoms/acp-atoms";
import { t } from "../../i18n";
import { DropdownMenuItem, DropdownMenuSeparator } from "../ui-shadcn/dropdown-menu";

/**
 * 项目「导入会话」子菜单顶部的原生 ACP 入口：
 * 仅在 ACP 启用且项目为本机非 WSL 目录时出现，直接经 Jotai 打开按需接入弹窗。
 */
export function AcpImportMenuEntry(props: { project: Project }) {
	const acpEnabled = useAtomValue(acpEnabledAtom);
	const setImportProject = useSetAtom(acpImportProjectAtom);
	if (!acpEnabled || props.project.kind === "chat" || !isLocalProject(props.project) || props.project.environment === "wsl") {
		return null;
	}
	return (
		<>
			<DropdownMenuItem onSelect={() => setImportProject(props.project)}>{t("menu.importAcpSessions")}</DropdownMenuItem>
			<DropdownMenuSeparator />
		</>
	);
}
