/** 设置中的提案工作区：需要决定的事、历史记录与文件治理分开。 */
import { useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { isActiveProposal, isSkillSedimentHistory, type SkillSedimentHistoryStatus, type SkillSedimentProposal } from "../../../../shared/types/skillSediment";
import { openSkillSedimentProposalPreviewAtom, skillSedimentManagedAtom, skillSedimentProposalsAtom } from "../../atoms/skill-sediment-atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { formatSkillSedimentError } from "../../utils/skillSedimentCapabilities";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui-shadcn/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui-shadcn/select";
import { SkillSedimentAutoStatus } from "./SkillSedimentAutoStatus";
import { SkillSedimentDeleteDialog } from "./SkillSedimentDeleteDialog";
import { SkillSedimentManagedList } from "./SkillSedimentManagedList";
import { SEDIMENT_STATUS_LABELS, SkillSedimentProposalRow } from "./SkillSedimentProposalRow";

export { SkillSedimentMemoryAction } from "./SkillSedimentMemoryAction";
type Section = "pending" | "history" | "managed";
const SECTIONS: ReadonlyArray<{ id: Section; key: TranslationKey }> = [
	{ id: "pending", key: "skillSediment.filter.active" },
	{ id: "history", key: "skillSediment.filter.history" },
	{ id: "managed", key: "skillSediment.filter.managed" },
];
const HISTORY: SkillSedimentHistoryStatus[] = ["dismissed", "expired", "approved"];

export function SkillSedimentInboxPanel() {
	const proposals = useAtomValue(skillSedimentProposalsAtom),
		managed = useAtomValue(skillSedimentManagedAtom),
		openPreview = useSetAtom(openSkillSedimentProposalPreviewAtom);
	const [section, setSection] = useState<Section>("pending");
	const [historyFilter, setHistoryFilter] = useState<"all" | SkillSedimentHistoryStatus>("all");
	const [managedFilter, setManagedFilter] = useState<"all" | "active" | "archived">("all");
	const [busyId, setBusyId] = useState<string | null>(null),
		[archivingId, setArchivingId] = useState<string | null>(null),
		[deleting, setDeleting] = useState<SkillSedimentProposal | null>(null);
	const historyRef = useRef<HTMLButtonElement>(null);
	const pending = proposals.filter(isActiveProposal),
		history = proposals.filter((p) => isSkillSedimentHistory(p.status));
	const visibleHistory = historyFilter === "all" ? history : history.filter((p) => p.status === historyFilter);
	const visibleManaged = managed.filter((entry) => managedFilter === "all" || Boolean(entry.archivedAt) === (managedFilter === "archived"));
	const counts = { pending: pending.length, history: history.length, managed: managed.length };
	const showError = (code: string, detail?: string) =>
		showNotice(
			formatSkillSedimentError(code, (key) => t(key as TranslationKey), detail),
			4000,
		);
	const dismiss = async (proposal: SkillSedimentProposal) => {
		if (busyId) return;
		setBusyId(proposal.id);
		try {
			const result = await desktopApi.skillSediment.dismiss(proposal.id);
			if (!result.ok) {
				showError(result.code, result.detail);
				return;
			}
			showNotice(t(proposal.sourceKind === "mcp" || proposal.sourceKind === "memory" ? "skillSediment.notice.dismissedHistory" : "skillSediment.notice.dismissed"), 3000);
		} catch {
			showError("operation-failed");
		} finally {
			setBusyId(null);
		}
	};
	const move = async (id: string, restore: boolean) => {
		if (archivingId) return;
		setArchivingId(id);
		try {
			const result = restore ? await desktopApi.skillSediment.restore(id) : await desktopApi.skillSediment.archive(id);
			if (!result.ok) {
				showError(result.code, result.detail);
				return;
			}
			showNotice(t(restore ? "skillSediment.notice.restored" : "skillSediment.notice.archived", { name: result.value.name }), 3000);
		} catch {
			showError("operation-failed");
		} finally {
			setArchivingId(null);
		}
	};
	const rows = (items: SkillSedimentProposal[]) => items.map((proposal) => <SkillSedimentProposalRow key={proposal.id} proposal={proposal} busy={busyId !== null} onPreview={() => void openPreview(proposal)} onDismiss={() => void dismiss(proposal)} onDelete={() => setDeleting(proposal)} />);
	const empty = (title: TranslationKey, hint: TranslationKey) => (
		<div className="space-y-2 py-8 text-center">
			<p className="text-control font-medium text-foreground">{t(title)}</p>
			<p className="mx-auto max-w-md text-caption leading-relaxed text-muted-foreground">{t(hint)}</p>
		</div>
	);
	return (
		<div className="min-w-0 space-y-3 p-3">
			<Tabs
				value={section}
				onValueChange={(value) => {
					if (value === "pending" || value === "history" || value === "managed") setSection(value);
				}}
				className="min-w-0 gap-3"
			>
				<TabsList aria-label={t("skillSediment.navigation.label")} className="grid w-full grid-cols-3">
					{SECTIONS.map(({ id, key }) => (
						<TabsTrigger key={id} ref={id === "history" ? historyRef : undefined} value={id} className="min-w-0 px-2">
							{t(key, { count: counts[id] })}
						</TabsTrigger>
					))}
				</TabsList>
				<TabsContent value="pending" className="min-w-0">
					<p className="text-caption leading-relaxed text-muted-foreground">{t("skillSediment.pending.hint")}</p>
					{pending.length ? rows(pending) : empty("skillSediment.inbox.empty", "skillSediment.inbox.emptyHint")}
				</TabsContent>
				<TabsContent value="history" className="min-w-0">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<p className="min-w-0 flex-[1_1_240px] text-caption leading-relaxed text-muted-foreground">{t("skillSediment.history.hint")}</p>
						<Select
							value={historyFilter}
							onValueChange={(value) => {
								if (value === "all" || isSkillSedimentHistory(value)) setHistoryFilter(value);
							}}
						>
							<SelectTrigger size="sm" aria-label={t("skillSediment.history.filter")}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="all">{t("skillSediment.history.all")}</SelectItem>
								{HISTORY.map((status) => (
									<SelectItem key={status} value={status}>
										{t(SEDIMENT_STATUS_LABELS[status])}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					{visibleHistory.length ? rows(visibleHistory) : empty(history.length ? "skillSediment.filter.empty" : "skillSediment.history.empty", "skillSediment.history.emptyHint")}
				</TabsContent>
				<TabsContent value="managed" className="min-w-0">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<p className="min-w-0 flex-[1_1_240px] text-caption leading-relaxed text-muted-foreground">{t("skillSediment.managed.hint")}</p>
						<Select
							value={managedFilter}
							onValueChange={(value) => {
								if (value === "all" || value === "active" || value === "archived") setManagedFilter(value);
							}}
						>
							<SelectTrigger size="sm" aria-label={t("skillSediment.managed.filter")}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="all">{t("skillSediment.managed.all")}</SelectItem>
								<SelectItem value="active">{t("skillSediment.managed.active")}</SelectItem>
								<SelectItem value="archived">{t("skillSediment.managed.archived")}</SelectItem>
							</SelectContent>
						</Select>
					</div>
					{visibleManaged.length ? <SkillSedimentManagedList entries={visibleManaged} busyId={archivingId} onMove={(id, restore) => void move(id, restore)} /> : empty(managed.length ? "skillSediment.filter.empty" : "skillSediment.managed.empty", "skillSediment.managed.emptyHint")}
				</TabsContent>
			</Tabs>
			<SkillSedimentAutoStatus />
			{deleting ? <SkillSedimentDeleteDialog proposal={deleting} onClose={() => setDeleting(null)} onAfterClose={() => historyRef.current?.focus()} /> : null}
		</div>
	);
}
