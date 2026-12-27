import { useState } from "react";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { Checkbox } from "../ui-shadcn/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";

/**
 * 反重力式 Confirm Undo 确认框（方案 A+）：
 * - 正文明确「在当前会话内原地回退，不分叉、不新建会话，原话放回输入框」；
 * - 勾选框默认【不勾选】（只回退对话、保留代码改动，保守默认）；
 * - 勾选「同时回滚代码文件」后才先备份回滚文件、再原地回退对话。
 * 按 `{undoTarget && <UserTurnUndoDialog .../>}` 条件挂载，挂载即打开；Esc/遮罩关闭走 onCancel。
 */
export function UserTurnUndoDialog(props: { messagePreview: string; busy?: boolean; stopCurrentFirst?: boolean; onConfirm: (revertFiles: boolean) => void; onCancel: () => void }) {
	const [revertFiles, setRevertFiles] = useState(false);
	const preview = props.messagePreview.trim().slice(0, 120) || "…";
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !props.busy) props.onCancel();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("app.treeUndoDialogTitle")}</DialogTitle>
					<DialogDescription>{t("app.treeUndoDialogDesc")}</DialogDescription>
				</DialogHeader>
				<div className="rounded-md border border-border-subtle bg-muted/50 px-3 py-2 text-xs leading-relaxed text-text-secondary line-clamp-2 break-words" data-testid="tree-undo-preview">
					{preview}
				</div>
				{props.stopCurrentFirst && <p className="text-xs text-muted-foreground">{t("app.treeUndoStopFirstHint")}</p>}
				<div className="flex items-start gap-2.5 pt-1">
					<Checkbox id="tree-undo-revert-files" checked={revertFiles} disabled={props.busy} onCheckedChange={(checked) => setRevertFiles(checked === true)} />
					<div className="flex min-w-0 flex-col gap-0.5">
						<label htmlFor="tree-undo-revert-files" className="cursor-pointer text-sm font-medium text-text-primary">
							{t("app.treeUndoRevertFilesLabel")}
						</label>
						<span className="text-xs leading-relaxed text-text-tertiary">{t("app.treeUndoRevertFilesHint")}</span>
					</div>
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" disabled={props.busy} onClick={props.onCancel}>
						{t("common.cancel")}
					</Button>
					<Button type="button" disabled={props.busy} onClick={() => props.onConfirm(revertFiles)}>
						{t("app.undoUserTurn")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
