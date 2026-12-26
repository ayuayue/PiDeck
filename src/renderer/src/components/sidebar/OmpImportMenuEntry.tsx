import { t } from "../../i18n";
import { DropdownMenuItem } from "../ui-shadcn/dropdown-menu";

/** 本机没有 ~/.omp/agent/sessions 时不传回调，菜单项随之消失。 */
export function OmpImportMenuEntry(props: { onImport?: () => void }) {
	if (!props.onImport) return null;
	return <DropdownMenuItem onSelect={props.onImport}>{t("menu.importOmp")}</DropdownMenuItem>;
}
