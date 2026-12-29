import { FileText, Trash2 } from "lucide-react";
import { isActiveProposal, isSkillSedimentHistory, type SkillSedimentProposal, type SkillSedimentProposalStatus } from "../../../../shared/types/skillSediment";
import { t, type TranslationKey } from "../../i18n";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui-shadcn/collapsible";

export const SEDIMENT_STATUS_LABELS: Record<SkillSedimentProposalStatus, TranslationKey> = {
	"pending-brief": "skillSediment.status.pendingBrief",
	materializing: "skillSediment.status.materializing",
	ready: "skillSediment.status.ready",
	approved: "skillSediment.status.approved",
	dismissed: "skillSediment.status.dismissed",
	expired: "skillSediment.status.expired",
};
export function SkillSedimentProposalRow({ proposal, busy, onPreview, onDismiss, onDelete }: { proposal: SkillSedimentProposal; busy: boolean; onPreview: () => void; onDismiss: () => void; onDelete: () => void }) {
	const source = proposal.sourceKind === "memory" ? t("skillSediment.source.memory") : proposal.sourceKind === "mcp" ? t("skillSediment.source.mcp") : proposal.sessionTitle;
	return (
		<article data-testid={"skill-sediment-proposal-" + proposal.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle py-4 last:border-b-0">
			<div className="flex min-w-0 flex-[1_1_320px] items-start gap-3">
				<FileText className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 flex-wrap items-center gap-2">
						<span className="text-control font-semibold text-foreground [overflow-wrap:anywhere]">{proposal.name}</span>
						<Badge variant="neutral" size="sm">
							{t(SEDIMENT_STATUS_LABELS[proposal.status])}
						</Badge>
						<span className="text-caption text-muted-foreground">{t(proposal.action === "update" ? "skillSediment.action.update" : "skillSediment.action.create")}</span>
					</div>
					<p className="mt-1 text-control leading-relaxed text-foreground [overflow-wrap:anywhere]">{proposal.description}</p>
					<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
						{source ? (
							<span className="min-w-0 truncate" title={source}>
								{source}
							</span>
						) : null}
						{proposal.remoteHostId ? <span>{t("skillSediment.source.remote")}</span> : null}
						<time dateTime={Number.isFinite(proposal.updatedAt) ? new Date(proposal.updatedAt).toISOString() : undefined}>{new Date(proposal.updatedAt).toLocaleString()}</time>
						{proposal.reason && proposal.reason !== proposal.description ? (
							<Collapsible>
								<CollapsibleTrigger asChild>
									<Button type="button" variant="link" size="xs" className="px-0 text-muted-foreground">
										{t("skillSediment.proposal.reason")}
									</Button>
								</CollapsibleTrigger>
								<CollapsibleContent className="mt-1 text-caption leading-relaxed [overflow-wrap:anywhere]">{proposal.reason}</CollapsibleContent>
							</Collapsible>
						) : null}
					</div>
					{proposal.savedPath ? <p className="mt-2 font-mono text-caption text-muted-foreground select-text [overflow-wrap:anywhere]">{proposal.savedPath}</p> : null}
				</div>
			</div>
			{isActiveProposal(proposal) ? (
				<div className="flex shrink-0 items-center gap-2">
					<Button type="button" size="sm" disabled={busy || proposal.status === "materializing"} onClick={onPreview}>
						{t(proposal.draft ? "skillSediment.action.viewPreview" : "skillSediment.action.generatePreview")}
					</Button>
					<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDismiss}>
						{t("skillSediment.action.dismiss")}
					</Button>
				</div>
			) : isSkillSedimentHistory(proposal.status) ? (
				<Button type="button" variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={onDelete}>
					<Trash2 className="size-3.5" aria-hidden="true" />
					{t("skillSediment.action.deleteProposal")}
				</Button>
			) : null}
		</article>
	);
}
