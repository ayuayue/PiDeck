import { useRef } from "react";
import { Code2, FolderSearch, Link2 } from "lucide-react";
import { t } from "../../i18n";
import { canCopyFileTargetPath, canOpenFileTargetWithEditor, canRevealFileTarget, resolveMenuTriggerAnchor, type FileActionTarget, type FileLocateActionHandler } from "../../utils/chatFileActions";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";

/**
 * 文件预览 / diff 头部「打开与定位」菜单（与项目菜单同序：定位 → 打开方式 → 复制路径）。
 *
 * 触发按钮只占一个图标位：预览头部已有重新加载、预览切换、换行、系统打开等多个动作，
 * 把定位与外部编辑器收进这一处菜单，与侧栏项目菜单的「打开与定位」分组保持一致。
 */
export function FileOpenLocateMenu(props: { target: FileActionTarget; onAction: FileLocateActionHandler; canOpenWithEditor?: boolean }) {
	const anchorRef = useRef<{ x: number; y: number }>({ x: 80, y: 80 });
	const canReveal = canRevealFileTarget(props.target);
	const canOpenWithEditor = props.canOpenWithEditor !== false && canOpenFileTargetWithEditor(props.target);
	const canCopyPath = canCopyFileTargetPath(props.target);
	if (!canReveal && !canOpenWithEditor && !canCopyPath) return null;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					title={t("menu.group.open")}
					aria-label={t("menu.group.open")}
					onPointerDown={(event) => {
						anchorRef.current = resolveMenuTriggerAnchor(event, anchorRef.current);
					}}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
							anchorRef.current = resolveMenuTriggerAnchor(event, anchorRef.current);
						}
					}}
				>
					<FolderSearch size={15} aria-hidden="true" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" sideOffset={4} className="min-w-40">
				<DropdownMenuLabel>{t("menu.group.open")}</DropdownMenuLabel>
				{canReveal && (
					<DropdownMenuItem onSelect={() => props.onAction("reveal", props.target)}>
						<FolderSearch className="size-3.5" aria-hidden="true" />
						{t("menu.revealFile")}
					</DropdownMenuItem>
				)}
				{canOpenWithEditor && (
					<DropdownMenuItem onSelect={() => props.onAction("open-with-editor", props.target, anchorRef.current)}>
						<Code2 className="size-3.5" aria-hidden="true" />
						{t("app.openWithEditor")}
					</DropdownMenuItem>
				)}
				{canCopyPath && (
					<DropdownMenuItem onSelect={() => props.onAction("copy-path", props.target)}>
						<Link2 className="size-3.5" aria-hidden="true" />
						{t("menu.copyPath")}
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
