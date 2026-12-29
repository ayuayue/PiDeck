import { t } from "../../../i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui-shadcn/alert-dialog";
import { buttonVariants } from "../../ui-shadcn/button";
import type { SettingsUnsavedItem, SettingsUnsavedSummary } from "./unsavedChangesSummary";

export type SettingsUnsavedCloseDialogProps = {
	onClose: () => void;
	unsavedSummary: SettingsUnsavedSummary | null;
	configPaneHasDirty: boolean;
	unsavedCloseMessage: string;
	mergedUnsavedCount: number;
	mergedUnsavedItems: SettingsUnsavedItem[];
	onDiscardAndClose: () => void;
	onSaveAndClose: () => void;
};

/** 设置页关闭前的未保存变更确认对话框（合并系统设置与配置管理两区变更清单）。 */
export function SettingsUnsavedCloseDialog({ onClose, unsavedSummary, configPaneHasDirty, unsavedCloseMessage, mergedUnsavedCount, mergedUnsavedItems, onDiscardAndClose, onSaveAndClose }: SettingsUnsavedCloseDialogProps) {
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{t("settings.unsavedTitle")}</AlertDialogTitle>
					<AlertDialogDescription asChild>
						{/* scroll-ok: transient —— 一次性弹窗 / 设置面板：内容随交互生命周期结束，不是随数据增长的列表。 */}
						<div className="grid max-h-56 gap-1 overflow-auto text-left">
							{unsavedSummary && unsavedSummary.totalCount === 1 && !configPaneHasDirty ? (
								/* 单项且仅设置区：沿用带「是否在关闭前保存？」的单行提示，不需要列表 */
								<p>{unsavedCloseMessage}</p>
							) : (
								<>
									{/* 多项或跨分区：先给总数，再逐条列出两区变更项（footer 按钮承担保存/放弃语义） */}
									<p>{t("settings.unsavedListIntro", { count: mergedUnsavedCount })}</p>
									<ul className="grid gap-1 pl-4 list-disc">
										{mergedUnsavedItems.map((item) => (
											<li key={`${item.tabKey}\u0000${item.itemKey}`}>
												{t(item.tabKey)} · {t(item.itemKey)}
											</li>
										))}
									</ul>
								</>
							)}
						</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
					<AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={onDiscardAndClose}>
						{t("settings.discardChanges")}
					</AlertDialogAction>
					<AlertDialogAction onClick={onSaveAndClose}>{t("settings.saveAndClose")}</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
