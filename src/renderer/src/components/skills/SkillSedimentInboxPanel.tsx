/**
 * 技能沉淀收件箱与配置面板：可嵌入 Settings → Skills 的「提案」页签，
 * 也可在命令面板呼出的弹窗里复用。
 */

import { useCallback, useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { ChevronDown, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, type SkillSedimentProposal, type SkillSedimentProposalStatus } from "../../../../shared/types/skillSediment";
import { openSkillSedimentProposalPreviewAtom, proposeSkillSedimentFromMemoryAtom, skillSedimentManagedAtom, skillSedimentProposalsAtom, skillSedimentStatusAtom } from "../../atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { formatSkillSedimentError } from "../../utils/skillSedimentCapabilities";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui-shadcn/collapsible";
import { Input } from "../ui-shadcn/input";
import { Switch } from "../ui-shadcn/switch";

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

export function SkillSedimentInboxPanel(props: { onSkillSaved?: () => void; hideSettings?: boolean }) {
	const status = useAtomValue(skillSedimentStatusAtom);
	const proposals = useAtomValue(skillSedimentProposalsAtom);
	const managed = useAtomValue(skillSedimentManagedAtom);
	const openPreview = useSetAtom(openSkillSedimentProposalPreviewAtom);
	const proposeFromMemory = useSetAtom(proposeSkillSedimentFromMemoryAtom);
	const [archivingId, setArchivingId] = useState<string | null>(null);

	const [filter, setFilter] = useState<"active" | "all">("active");
	const [autoEnabled, setAutoEnabled] = useState(false);
	const [minToolsInput, setMinToolsInput] = useState("8");
	const [savingSettings, setSavingSettings] = useState(false);
	const [resetting, setResetting] = useState(false);
	const [managedOpen, setManagedOpen] = useState(false);

	useEffect(() => {
		if (props.hideSettings) return;
		let cancelled = false;
		void desktopApi.settings
			.get()
			.then((settings) => {
				if (cancelled) return;
				setAutoEnabled(settings.skillSediment?.autoProposeEnabled === true);
				setMinToolsInput(String(settings.skillSediment?.minToolCalls ?? 8));
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [props.hideSettings]);

	// 监听审批落盘，触发宿主技能列表刷新。
	useEffect(() => {
		if (!props.onSkillSaved) return;
		const cb = props.onSkillSaved;
		return desktopApi.skillSediment.onChanged((event) => {
			if (event.reason === "proposal-approved") cb();
		});
	}, [props.onSkillSaved]);

	const persistSettings = useCallback(async (patch: { autoProposeEnabled?: boolean; minToolCalls?: number }) => {
		setSavingSettings(true);
		try {
			const current = await desktopApi.settings.get();
			const next = {
				autoProposeEnabled: patch.autoProposeEnabled ?? current.skillSediment?.autoProposeEnabled ?? false,
				minToolCalls: patch.minToolCalls ?? current.skillSediment?.minToolCalls ?? 8,
				model: current.skillSediment?.model ?? null,
			};
			const saved = await desktopApi.settings.update({ skillSediment: next });
			setAutoEnabled(saved.skillSediment.autoProposeEnabled);
			setMinToolsInput(String(saved.skillSediment.minToolCalls));
			showNotice(t("skillSediment.settings.saved"), 3000);
		} catch {
			showNotice(t("skillSediment.error.generic"), 4000);
		} finally {
			setSavingSettings(false);
		}
	}, []);

	const handleMinToolsBlur = () => {
		const parsed = Number.parseInt(minToolsInput, 10);
		const clamped = Number.isFinite(parsed) ? Math.min(SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, Math.max(SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, parsed)) : 8;
		setMinToolsInput(String(clamped));
		void persistSettings({ minToolCalls: clamped });
	};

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
			{props.hideSettings ? (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-card px-3 py-2 text-micro text-muted-foreground">
					<div className="flex flex-wrap items-center gap-2">
						<span>{t("skillSediment.status.summary", { pending: status.pendingCount, muted: status.mutedSessionCount })}</span>
						{status.cooldownUntil > Date.now() ? <span>{t("skillSediment.status.cooldownUntil", { time: formatCooldownTime(status.cooldownUntil) })}</span> : null}
						{status.lastSkipReason ? <span>{t("skillSediment.status.lastSkip", { reason: status.lastSkipReason })}</span> : null}
					</div>
					{hasCooldown ? (
						<Button type="button" variant="outline" size="xs" disabled={resetting} onClick={() => void handleResetCooldown()}>
							<RotateCcw className="size-3" aria-hidden="true" />
							{t("skillSediment.action.resetCooldown")}
						</Button>
					) : null}
				</div>
			) : (
				<section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-card p-3">
					<div className="flex items-start justify-between gap-3">
						<div className="min-w-0 flex-1">
							<p className="text-control font-medium text-foreground">{t("skillSediment.settings.autoTitle")}</p>
							<p className="text-caption text-muted-foreground">{t("skillSediment.settings.autoDesc")}</p>
						</div>
						<Switch checked={autoEnabled} disabled={savingSettings} aria-label={t("skillSediment.settings.autoTitle")} onCheckedChange={(checked) => void persistSettings({ autoProposeEnabled: checked })} />
					</div>

					<div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
						<div className="flex items-center gap-2">
							<label htmlFor="skill-sediment-min-tools" className="text-caption text-muted-foreground">
								{t("skillSediment.settings.minToolsLabel")}
							</label>
							<Input
								id="skill-sediment-min-tools"
								type="number"
								min={SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN}
								max={SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX}
								value={minToolsInput}
								disabled={savingSettings}
								onChange={(e) => setMinToolsInput(e.target.value)}
								onBlur={handleMinToolsBlur}
								className="h-8 w-20 font-mono text-control tabular-nums"
							/>
						</div>

						<div className="flex flex-wrap items-center gap-2 text-micro text-muted-foreground">
							<span>{t("skillSediment.status.summary", { pending: status.pendingCount, muted: status.mutedSessionCount })}</span>
							{status.cooldownUntil > Date.now() ? <span>{t("skillSediment.status.cooldownUntil", { time: formatCooldownTime(status.cooldownUntil) })}</span> : null}
							{status.lastSkipReason ? <span>{t("skillSediment.status.lastSkip", { reason: status.lastSkipReason })}</span> : null}
							{hasCooldown ? (
								<Button type="button" variant="outline" size="xs" disabled={resetting} onClick={() => void handleResetCooldown()}>
									<RotateCcw className="size-3" aria-hidden="true" />
									{t("skillSediment.action.resetCooldown")}
								</Button>
							) : null}
						</div>
					</div>
				</section>
			)}

			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-1.5">
					<Button type="button" variant={filter === "active" ? "secondary" : "ghost"} size="xs" onClick={() => setFilter("active")}>
						{t("skillSediment.filter.active", { count: proposals.filter((item) => isActive(item.status)).length })}
					</Button>
					<Button type="button" variant={filter === "all" ? "secondary" : "ghost"} size="xs" onClick={() => setFilter("all")}>
						{t("skillSediment.filter.all", { count: proposals.length })}
					</Button>
				</div>
				<div className="flex items-center gap-2">
					<Button type="button" variant="outline" size="xs" disabled={status.running} onClick={() => void proposeFromMemory(undefined)}>
						<Sparkles className="size-3" aria-hidden="true" />
						{t("skillSediment.action.clusterMemory")}
					</Button>
					{status.running ? (
						<span className="inline-flex items-center gap-1 text-micro text-muted-foreground">
							<Loader2 className="size-3 animate-spin" aria-hidden="true" />
							{t("skillSediment.status.running")}
						</span>
					) : null}
				</div>
			</div>

			{/* scroll-ok: bounded */}
			<div className="flex max-h-[380px] flex-col gap-2 overflow-y-auto pr-1">
				{visible.length === 0 ? (
					<div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-default px-4 py-8 text-center">
						<Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
						<p className="text-control text-muted-foreground">{t("skillSediment.inbox.empty")}</p>
						<p className="text-micro text-muted-foreground">{t("skillSediment.inbox.emptyHint")}</p>
					</div>
				) : (
					visible.map((proposal) => (
						<article key={proposal.id} className="flex shrink-0 flex-col gap-2 rounded-lg border border-border-subtle bg-card p-3">
							<div className="flex items-start justify-between gap-3">
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-1.5">
										<span className="truncate font-mono text-control font-medium text-foreground">{proposal.name}</span>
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
									<p className="mt-1 text-caption text-foreground">{proposal.description}</p>
									<p className="mt-0.5 text-micro text-muted-foreground">
										{proposal.sessionTitle ? `${proposal.sessionTitle} · ` : ""}
										{proposal.reason}
									</p>
									{proposal.savedPath ? <p className="mt-1 break-all font-mono text-micro text-muted-foreground">{proposal.savedPath}</p> : null}
								</div>

								{isActive(proposal.status) ? (
									<div className="flex shrink-0 items-center gap-1.5">
										<Button type="button" size="xs" onClick={() => void openPreview(proposal)}>
											{t(proposal.draft ? "skillSediment.action.viewPreview" : "skillSediment.action.generatePreview")}
										</Button>
										<Button type="button" variant="ghost" size="xs" onClick={() => void handleDismiss(proposal)}>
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
					<Button type="button" variant="ghost" size="xs" className="w-fit gap-1 px-1 text-muted-foreground">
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
								<div key={entry.id} data-testid={`skill-sediment-managed-${entry.name}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle px-2.5 py-1.5 text-micro">
									<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
										<span className="truncate font-mono text-foreground">{entry.name}</span>
										<Badge variant={isArchived ? "secondary" : "outline"} className="text-micro font-normal">
											{t(isArchived ? "skillSediment.managed.archived" : "skillSediment.managed.active")}
										</Badge>
										{entry.hostId ? (
											<Badge variant="outline" className="text-micro font-normal">
												{t("skillSediment.source.remote")}
											</Badge>
										) : null}
										<span className="text-muted-foreground">{t("skillSediment.managed.usage", { count: uses })}</span>
										<span className="truncate text-muted-foreground" title={entry.archivePath ?? entry.path}>
											{entry.scope} · {entry.archivePath ?? entry.path}
										</span>
									</div>
									{!entry.hostId ? (
										<Button type="button" variant="ghost" size="xs" disabled={archivingId === entry.id} onClick={() => void handleArchiveToggle(entry.id, isArchived)}>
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
