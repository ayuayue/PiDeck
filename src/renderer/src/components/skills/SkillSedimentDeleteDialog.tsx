import { useState } from "react";
import { isSkillSedimentHistory, type SkillSedimentProposal } from "../../../../shared/types/skillSediment";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { formatSkillSedimentError } from "../../utils/skillSedimentCapabilities";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui-shadcn/alert-dialog";

/** 只删除终态提案。失败留在当前确认框，用户可以重试或取消。 */
export function SkillSedimentDeleteDialog({ proposal, onClose, onAfterClose }: { proposal: SkillSedimentProposal; onClose: () => void; onAfterClose: () => void }) {
	const [busy, setBusy] = useState(false),
		[error, setError] = useState<string | null>(null);
	const remove = async () => {
		if (busy || !isSkillSedimentHistory(proposal.status)) return;
		setBusy(true);
		setError(null);
		try {
			const result = await desktopApi.skillSediment.deleteProposal(proposal.id, proposal.status);
			if (!result.ok) {
				setError(formatSkillSedimentError(result.code, (key) => t(key as TranslationKey), result.detail));
				return;
			}
			showNotice(t("skillSediment.notice.proposalDeleted"), 3000);
			onClose();
		} catch {
			setError(t("skillSediment.error.generic"));
		} finally {
			setBusy(false);
		}
	};
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) onClose();
			}}
		>
			<AlertDialogContent
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					onAfterClose();
				}}
				onEscapeKeyDown={(event) => {
					if (busy) event.preventDefault();
				}}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>{t("skillSediment.delete.title")}</AlertDialogTitle>
					<AlertDialogDescription className="space-y-3" asChild>
						<div>
							<p className="font-mono text-control text-foreground [overflow-wrap:anywhere]">{proposal.name}</p>
							<p>{t("skillSediment.delete.description")}</p>
						</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				{error ? (
					<p role="alert" className="text-control text-destructive [overflow-wrap:anywhere]">
						{error}
					</p>
				) : null}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
					<AlertDialogAction
						className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
						disabled={busy}
						onClick={(event) => {
							event.preventDefault();
							void remove();
						}}
					>
						{t(busy ? "skillSediment.action.deletingProposal" : "skillSediment.action.deleteProposal")}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
