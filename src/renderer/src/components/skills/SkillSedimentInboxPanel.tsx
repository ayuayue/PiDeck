/**
 * 技能沉淀收件箱与配置面板：可嵌入 Settings → Skills 的「提案」页签，
 * 也可在命令面板呼出的弹窗里复用。
 */

import { useId, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Archive, BookOpen, ChevronDown, FileText, Loader2, RotateCcw, Sparkles } from "lucide-react";
import type { SkillSedimentProposal, SkillSedimentProposalStatus } from "../../../../shared/types/skillSediment";
import { openSkillSedimentProposalPreviewAtom, proposeSkillSedimentFromMemoryAtom, skillSedimentManagedAtom, skillSedimentProposalsAtom, skillSedimentStatusAtom } from "../../atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { formatSkillSedimentError } from "../../utils/skillSedimentCapabilities";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui-shadcn/collapsible";
const STATUS_LABEL_KEYS: Record<SkillSedimentProposalStatus, TranslationKey> = {
	"pending-brief": "skillSediment.status.pendingBrief",
	materializing: "skillSediment.status.materializing",
	ready: "skillSediment.status.ready",
	approved: "skillSediment.status.approved",
	dismissed: "skillSediment.status.dismissed",
	expired: "skillSediment.status.expired",
};

function isActive(status: SkillSedimentProposalStatus): boolean {
	return status === "pending-brief" || status === "materializing" || status === "ready";
}

function formatCooldownTime(timestamp: number): string {
	return new Date(timestamp).toLocaleString();
}

export function SkillSedimentInboxPanel() {
	const status = useAtomValue(skillSedimentStatusAtom);
	const proposals = useAtomValue(skillSedimentProposalsAtom);
	const managed = useAtomValue(skillSedimentManagedAtom);
	const openPreview = useSetAtom(openSkillSedimentProposalPreviewAtom);
	const proposeFromMemory = useSetAtom(proposeSkillSedimentFromMemoryAtom);
	const memoryScopeId = useId();
	const [archivingId, setArchivingId] = useState<string | null>(null);

	const [filter, setFilter] = useState<"active" | "all">("active");
	const [resetting, setResetting] = useState(false);
	const [managedOpen, setManagedOpen] = useState(false);

	const handleResetCooldown = async () => {
		setResetting(true);
		try {
			const res = await desktopApi.skillSediment.resetCooldown();
			if (res.ok) showNotice(t("skillSediment.notice.cooldownReset"), 3000);
		} finally {
			setResetting(false);
		}
	};

	const handleDismiss = async (proposal: SkillSedimentProposal) => {
		const res = await desktopApi.skillSediment.dismiss(proposal.id);
		if (!res.ok) {
			showNotice(
				formatSkillSedimentError(res.code, (key) => t(key as TranslationKey), res.detail),
				4000,
			);
			return;
		}
		showNotice(t("skillSediment.notice.dismissed"), 3000);
	};

	const handleArchiveToggle = async (managedId: string, restore: boolean) => {
		if (archivingId) return;
		setArchivingId(managedId);
		try {
			const res = restore ? await desktopApi.skillSediment.restore(managedId) : await desktopApi.skillSediment.archive(managedId);
			if (!res.ok) {
				showNotice(
					formatSkillSedimentError(res.code, (key) => t(key as TranslationKey), res.detail),
					4000,
				);
				return;
			}
			showNotice(t(restore ? "skillSediment.notice.restored" : "skillSediment.notice.archived", { name: res.value.name }), 3000);
		} finally {
			setArchivingId(null);
		}
	};

	const visible = filter === "active" ? proposals.filter((item) => isActive(item.status)) : proposals;
	const hasCooldown = status.cooldownUntil > Date.now() || status.mutedSessionCount > 0 || status.consecutiveDismisses > 0;

	return (
		<div className="flex min-h-0 flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
				<div className="flex flex-wrap items-center gap-2">
					<span>{t("skillSediment.status.summary", { pending: status.pendingCount, muted: status.mutedSessionCount })}</span>
					{status.cooldownUntil > Date.now() ? <span>{t("skillSediment.status.cooldownUntil", { time: formatCooldownTime(status.cooldownUntil) })}</span> : null}
					{status.lastSkipReason ? <span className="break-all">{t("skillSediment.status.lastSkip", { reason: status.lastSkipReason })}</span> : null}
				</div>
				{hasCooldown ? (
					<Button type="button" variant="outline" size="sm" disabled={resetting} onClick={() => void handleResetCooldown()}>
						<RotateCcw className="size-3.5" aria-hidden="true" />
						{t("skillSediment.action.resetCooldown")}
					</Button>
				) : null}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-1 rounded-lg bg-muted p-1">
					<Button type="button" variant="ghost" aria-pressed={filter === "active"} className="aria-pressed:bg-background aria-pressed:shadow-xs" size="sm" onClick={() => setFilter("active")}>
						{t("skillSediment.filter.active", { count: proposals.filter((item) => isActive(item.status)).length })}
					</Button>
					<Button type="button" variant="ghost" aria-pressed={filter === "all"} className="aria-pressed:bg-background aria-pressed:shadow-xs" size="sm" onClick={() => setFilter("all")}>
						{t("skillSediment.filter.all", { count: proposals.length })}
					</Button>
				</div>
				<div className="flex flex-wrap items-center justify-end gap-2">
					<span id={memoryScopeId} className="max-w-xs text-caption text-muted-foreground">
						{t("skillSediment.memoryScope")}
					</span>
					<Button type="button" variant="outline" size="sm" aria-describedby={memoryScopeId} disabled={status.running} onClick={() => void proposeFromMemory(undefined)}>
						<Sparkles className="size-3" aria-hidden="true" />
						{t("skillSediment.action.clusterMemory")}
					</Button>
					{status.running ? (
						<span className="inline-flex items-center gap-1 text-micro text-muted-foreground">
							<Loader2 className="size-3 animate-pideck-spin" aria-hidden="true" />
							{t("skillSediment.status.running")}
						</span>
					) : null}
				</div>
			</div>

			{/* scroll-ok: bounded */}
			<div className="flex max-h-[400px] flex-col gap-2 overflow-y-auto">
				{visible.length === 0 ? (
					<div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-default px-4 py-8 text-center">
						<Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
						<p className="text-control text-muted-foreground">{t("skillSediment.inbox.empty")}</p>
						<p className="text-micro text-muted-foreground">{t("skillSediment.inbox.emptyHint")}</p>
					</div>
				) : (
					visible.map((proposal) => (
						<article key={proposal.id} className="shrink-0 rounded-lg border border-border-subtle bg-background p-4">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div className="flex min-w-0 flex-[1_1_280px] items-start gap-3">
									<FileText className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
									<div className="min-w-0 flex-1">
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="truncate text-body font-semibold text-foreground" title={proposal.name}>
												{proposal.name}
											</span>
											<Badge variant="outline" className="text-micro font-normal">
												{t(proposal.action === "update" ? "skillSediment.action.update" : "skillSediment.action.create")}
											</Badge>
											<Badge variant="secondary" className="text-micro font-normal">
												{t(STATUS_LABEL_KEYS[proposal.status])}
											</Badge>
											{proposal.sourceKind === "memory" ? (
												<Badge variant="outline" className="text-micro font-normal">
													{t("skillSediment.source.memory")}
												</Badge>
											) : proposal.sourceKind === "mcp" ? (
												<Badge variant="outline" className="text-micro font-normal">
													{t("skillSediment.source.mcp")}
												</Badge>
											) : null}
											{proposal.remoteHostId ? (
												<Badge variant="outline" className="text-micro font-normal">
													{t("skillSediment.source.remote")}
												</Badge>
											) : null}
										</div>
										<p className="mt-1.5 text-control leading-relaxed text-foreground [overflow-wrap:anywhere]">{proposal.description}</p>
										<p className="mt-1 text-caption text-muted-foreground [overflow-wrap:anywhere]">
											{proposal.sessionTitle ? `${proposal.sessionTitle} · ` : ""}
											{proposal.reason !== proposal.description ? proposal.reason : null}
										</p>
										{proposal.savedPath ? <p className="mt-1 break-all font-mono text-micro text-muted-foreground">{proposal.savedPath}</p> : null}
									</div>
								</div>
								{isActive(proposal.status) ? (
									<div className="flex shrink-0 items-center gap-1.5">
										<Button type="button" size="sm" onClick={() => void openPreview(proposal)}>
											{t(proposal.draft ? "skillSediment.action.viewPreview" : "skillSediment.action.generatePreview")}
										</Button>
										<Button type="button" variant="ghost" size="sm" onClick={() => void handleDismiss(proposal)}>
											{t("skillSediment.action.dismiss")}
										</Button>
									</div>
								) : null}
							</div>
						</article>
					))
				)}
			</div>

			<Collapsible open={managedOpen} onOpenChange={setManagedOpen}>
				<CollapsibleTrigger asChild>
					<Button type="button" variant="ghost" size="sm" className="w-fit gap-2 px-1 text-control text-foreground">
						<ChevronDown className={managedOpen ? "size-3.5 rotate-180 transition-transform duration-fast" : "size-3.5 transition-transform duration-fast"} aria-hidden="true" />
						{t("skillSediment.managed.title", { count: managed.length })}
					</Button>
				</CollapsibleTrigger>
				<CollapsibleContent className="mt-2 flex flex-col gap-1.5">
					{managed.length === 0 ? (
						<p className="text-micro text-muted-foreground">{t("skillSediment.managed.empty")}</p>
					) : (
						managed.map((entry) => {
							const isArchived = Boolean(entry.archivedAt);
							const uses = entry.useCount ?? 0;
							return (
								<div key={entry.id} data-testid={`skill-sediment-managed-${entry.name}`} className="flex items-center gap-3 rounded-lg border border-border-subtle bg-background px-4 py-3">
									{isArchived ? <Archive className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
									<div className="min-w-0 flex-1 space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<span className="truncate text-body font-semibold" title={entry.name}>
												{entry.name}
											</span>
											<Badge variant="secondary" className="text-caption font-normal">
												{t(isArchived ? "skillSediment.managed.archived" : "skillSediment.managed.active")}
											</Badge>
											<span className="text-caption text-muted-foreground">
												{t(entry.scope === "project" ? "common.project" : "common.global")} · {t("skillSediment.managed.usage", { count: uses })}
											</span>
											{entry.hostId ? <span className="text-caption text-muted-foreground">{t("skillSediment.source.remote")}</span> : null}
											{entry.archivedAt ? <time className="text-caption text-muted-foreground">{new Date(entry.archivedAt).toLocaleString()}</time> : null}
										</div>
										<p className="truncate font-mono text-caption text-muted-foreground select-text" title={entry.archivePath ?? entry.path}>
											{entry.path}
										</p>
									</div>
									{!entry.hostId ? (
										<Button type="button" variant="outline" size="sm" disabled={!!archivingId} loading={archivingId === entry.id} onClick={() => void handleArchiveToggle(entry.id, isArchived)}>
											{t(isArchived ? "skillSediment.action.restore" : "skillSediment.action.archive")}
										</Button>
									) : null}
								</div>
							);
						})
					)}
				</CollapsibleContent>
			</Collapsible>
		</div>
	);
}
