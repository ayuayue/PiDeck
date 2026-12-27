/**
 * 技能沉淀预览与审批弹窗：展示 Stage 2 草稿、目标作用域、正文长度/安全校验、
 * 保存前实时重算 approvalHash，以及保存后对本机 idle pi 会话提供一键重载资源。
 */

import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { AlertCircle, CheckCircle2, ChevronDown, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { SKILL_SEDIMENT_MAX_BODY_BYTES, SKILL_SEDIMENT_MAX_BODY_LINES, type SkillTargetKind } from "../../../../shared/types/skillSediment";
import { projectByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, skillSedimentPreviewDialogAtom } from "../../atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { availableSkillTargetKinds, computeClientApprovalHash, formatSkillSedimentError, measureSkillBody } from "../../utils/skillSedimentCapabilities";
import { Alert, AlertDescription } from "../ui-shadcn/alert";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui-shadcn/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { Input } from "../ui-shadcn/input";
import { Label } from "../ui-shadcn/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui-shadcn/select";
import { Textarea } from "../ui-shadcn/textarea";
import { SkillSedimentReferencesSection } from "./SkillSedimentReferencesSection";

const CodeDiffView = lazy(() => import("../app/CodeDiffView").then((m) => ({ default: m.CodeDiffView })));

const TARGET_LABEL_KEYS: Record<SkillTargetKind, TranslationKey> = {
	"project-agents": "skillSediment.target.projectAgents",
	"project-pi": "skillSediment.target.projectPi",
	"global-agents": "skillSediment.target.globalAgents",
	"global-pi": "skillSediment.target.globalPi",
};

function syncFrontmatterName(markdown: string, nextName: string): string {
	const normalized = markdown.replace(/\r\n/g, "\n");
	const match = normalized.match(/^---\n([\s\S]*?)\n---/);
	if (!match) return normalized;
	const lines = match[1].split("\n").map((line) => (/^name:\s*/.test(line) ? `name: ${nextName}` : line));
	return normalized.replace(match[0], `---\n${lines.join("\n")}\n---`);
}

export function SkillSedimentPreviewDialog() {
	const [dialog, setDialog] = useAtom(skillSedimentPreviewDialogAtom);
	const proposal = dialog?.proposal;
	const project = useAtomValue(projectByIdAtomFamily(proposal?.projectId ?? ""));
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(dialog?.sessionId ?? ""));

	const allowedTargets = useMemo(() => availableSkillTargetKinds(project ?? null), [project]);
	const [targetKind, setTargetKind] = useState<SkillTargetKind>("global-agents");
	const [name, setName] = useState("");
	const [markdown, setMarkdown] = useState("");
	const [confirmOverwrite, setConfirmOverwrite] = useState(false);
	const [evidenceOpen, setEvidenceOpen] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [reloading, setReloading] = useState(false);
	const [inlineError, setInlineError] = useState<string | null>(null);
	const [needsUnmanagedConfirm, setNeedsUnmanagedConfirm] = useState(false);
	const [viewMode, setViewMode] = useState<"diff" | "edit">("edit");
	const [selectedRefNames, setSelectedRefNames] = useState<Set<string>>(() => new Set());

	const hasBaseDiff = proposal?.action === "update" && typeof proposal.draft?.baseContent === "string";
	const isRemoteProposal = Boolean(proposal?.remoteHostId);
	const draftRefs = isRemoteProposal ? [] : (proposal?.draft?.references ?? []);

	useEffect(() => {
		if (!dialog?.open || dialog.mode !== "ready" || !proposal?.draft) return;
		const initialTarget = allowedTargets.includes(proposal.suggestedTargetKind) ? proposal.suggestedTargetKind : allowedTargets[0];
		setTargetKind(initialTarget);
		setName(proposal.draft.name);
		setMarkdown(proposal.draft.markdown);
		setConfirmOverwrite(false);
		setNeedsUnmanagedConfirm(false);
		setInlineError(null);
		setViewMode(proposal.action === "update" && typeof proposal.draft.baseContent === "string" ? "diff" : "edit");
		setSelectedRefNames(new Set((proposal.draft.references ?? []).map((ref) => ref.filename)));
	}, [dialog?.open, dialog?.mode, proposal?.id, proposal?.action, proposal?.draft?.approvalHash, proposal?.suggestedTargetKind, allowedTargets]);

	if (!dialog?.open) return null;

	const close = () => {
		setInlineError(null);
		setNeedsUnmanagedConfirm(false);
		setDialog(null);
	};

	const cancelRun = () => {
		void desktopApi.skillSediment.cancel().catch(() => undefined);
		close();
	};

	const bodyMetrics = measureSkillBody(markdown);
	const overBytes = bodyMetrics.bytes > SKILL_SEDIMENT_MAX_BODY_BYTES;
	const overLines = bodyMetrics.lines > SKILL_SEDIMENT_MAX_BODY_LINES;

	const handleNameChange = (nextName: string) => {
		setName(nextName);
		setMarkdown((prev) => syncFrontmatterName(prev, nextName.trim()));
	};

	const handleToggleReference = (filename: string, checked: boolean) => {
		setSelectedRefNames((prev) => {
			const next = new Set(prev);
			if (checked) next.add(filename);
			else next.delete(filename);
			return next;
		});
	};

	const handleApprove = async () => {
		if (!proposal || submitting) return;
		setSubmitting(true);
		setInlineError(null);
		try {
			const includedRefs = draftRefs.filter((ref) => selectedRefNames.has(ref.filename));
			const approvalHash = await computeClientApprovalHash(markdown, includedRefs);
			const res = await desktopApi.skillSediment.approve({
				proposalId: proposal.id,
				targetKind,
				name: name.trim(),
				markdown,
				approvalHash,
				...(proposal.draft?.baseHash ? { expectedBaseHash: proposal.draft.baseHash } : {}),
				...(confirmOverwrite ? { confirmUnmanagedOverwrite: true } : {}),
				...(includedRefs.length > 0 ? { references: includedRefs } : {}),
			});
			if (!res.ok) {
				if (res.code === "unmanaged-skill-protected") setNeedsUnmanagedConfirm(true);
				setInlineError(formatSkillSedimentError(res.code, (key) => t(key as TranslationKey), res.detail));
				return;
			}
			setDialog({ ...dialog, savedOutcome: res.value });
			showNotice(t("skillSediment.notice.saved", { name: res.value.managed.name }), 4000);
		} catch {
			setInlineError(t("skillSediment.error.generic"));
		} finally {
			setSubmitting(false);
		}
	};

	const handleDismiss = async () => {
		if (!proposal || submitting) return;
		setSubmitting(true);
		try {
			const res = await desktopApi.skillSediment.dismiss(proposal.id);
			if (!res.ok) {
				setInlineError(formatSkillSedimentError(res.code, (key) => t(key as TranslationKey), res.detail));
				return;
			}
			showNotice(t("skillSediment.notice.dismissed"), 3500);
			close();
		} finally {
			setSubmitting(false);
		}
	};

	const handleReloadPi = async () => {
		if (!runtime?.agentId || runtime.runtimeGeneration === undefined || !dialog?.sessionId || reloading) return;
		setReloading(true);
		try {
			const res = await desktopApi.sessions.reloadResources({
				sessionId: dialog.sessionId,
				agentId: runtime.agentId,
				runtimeGeneration: runtime.runtimeGeneration,
			});
			if (res.ok) showNotice(t("skillSediment.notice.reloaded"), 3500);
			else showNotice(t("skillSediment.error.reloadFailed"), 4500);
		} catch {
			showNotice(t("skillSediment.error.reloadFailed"), 4500);
		} finally {
			setReloading(false);
		}
	};

	const saved = dialog.savedOutcome;
	const showAgentsHint = targetKind === "project-agents" || targetKind === "global-agents";

	return (
		<Dialog open onOpenChange={(next) => !next && close()}>
			<DialogContent data-testid="skill-sediment-preview-dialog" className="flex max-h-[min(86vh,820px)] max-w-2xl flex-col gap-4 overflow-hidden">
				<DialogHeader className="shrink-0 text-left">
					<DialogTitle className="flex items-center gap-2 text-base">
						<Sparkles className="size-4 text-primary" aria-hidden="true" />
						{t("skillSediment.preview.title")}
						{proposal ? (
							<Badge variant="outline" className="text-micro font-normal">
								{t(proposal.action === "update" ? "skillSediment.action.update" : "skillSediment.action.create")}
							</Badge>
						) : null}
					</DialogTitle>
					{proposal ? (
						<DialogDescription className="text-caption text-muted-foreground">
							{proposal.sessionTitle ? `${proposal.sessionTitle} · ` : ""}
							{proposal.reason}
						</DialogDescription>
					) : (
						<DialogDescription className="text-caption text-muted-foreground">{t("skillSediment.preview.loadingDesc")}</DialogDescription>
					)}
				</DialogHeader>

				{dialog.mode === "loading" ? (
					<div className="flex flex-col items-center justify-center gap-3 py-10">
						<Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
						<p className="text-control text-muted-foreground">{t("skillSediment.preview.analyzing")}</p>
						<Button type="button" variant="outline" size="sm" onClick={cancelRun}>
							{t("common.cancel")}
						</Button>
					</div>
				) : dialog.mode === "error" ? (
					<>
						<Alert variant="destructive">
							<AlertCircle className="size-4" aria-hidden="true" />
							<AlertDescription>{formatSkillSedimentError(dialog.errorCode ?? "operation-failed", (key) => t(key as TranslationKey), dialog.errorDetail)}</AlertDescription>
						</Alert>
						<DialogFooter>
							<Button type="button" variant="outline" size="sm" onClick={close}>
								{t("common.close")}
							</Button>
						</DialogFooter>
					</>
				) : saved ? (
					<>
						<Alert>
							<CheckCircle2 className="size-4 text-primary" aria-hidden="true" />
							<AlertDescription className="flex flex-col gap-1">
								<span className="font-medium text-foreground">{t("skillSediment.preview.savedTitle", { name: saved.managed.name })}</span>
								<span className="break-all font-mono text-micro text-muted-foreground">{saved.path}</span>
								<span className="text-caption text-muted-foreground">{t(saved.canReloadPi ? "skillSediment.preview.reloadReadyHint" : "skillSediment.preview.nextSessionHint")}</span>
							</AlertDescription>
						</Alert>
						<DialogFooter>
							{saved.canReloadPi && runtime ? (
								<Button type="button" size="sm" disabled={reloading} onClick={() => void handleReloadPi()}>
									<RefreshCw className={reloading ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />
									{t("skillSediment.preview.reloadNow")}
								</Button>
							) : null}
							<Button type="button" variant="outline" size="sm" onClick={close}>
								{t("common.close")}
							</Button>
						</DialogFooter>
					</>
				) : proposal?.draft ? (
					<>
						{/* scroll-ok: bounded */}
						<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
							{inlineError ? (
								<Alert variant="destructive">
									<AlertCircle className="size-4" aria-hidden="true" />
									<AlertDescription>{inlineError}</AlertDescription>
								</Alert>
							) : null}

							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<div className="flex flex-col gap-1.5">
									<Label htmlFor="skill-sediment-target" className="text-caption">
										{t("skillSediment.preview.targetLabel")}
									</Label>
									<Select value={targetKind} onValueChange={(value) => setTargetKind(value as SkillTargetKind)}>
										<SelectTrigger id="skill-sediment-target" className="h-8">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{allowedTargets.map((kind) => (
												<SelectItem key={kind} value={kind}>
													{t(TARGET_LABEL_KEYS[kind])}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>

								<div className="flex flex-col gap-1.5">
									<Label htmlFor="skill-sediment-name" className="text-caption">
										{t("skillSediment.preview.nameLabel")}
									</Label>
									<Input id="skill-sediment-name" className="h-8 font-mono text-control" value={name} onChange={(e) => handleNameChange(e.target.value)} />
								</div>
							</div>

							{showAgentsHint ? <p className="text-micro text-muted-foreground">{t("skillSediment.preview.agentsSharedHint")}</p> : null}
							{isRemoteProposal ? <p className="text-micro text-muted-foreground">{t("skillSediment.preview.remoteHint")}</p> : null}
							{proposal.backend === "acp" ? <p className="text-micro text-muted-foreground">{t("skillSediment.preview.acpCompatHint")}</p> : null}

							{proposal.evidenceQuotes.length > 0 ? (
								<Collapsible open={evidenceOpen} onOpenChange={setEvidenceOpen}>
									<CollapsibleTrigger asChild>
										<Button type="button" variant="ghost" size="xs" className="w-fit gap-1 px-1 text-muted-foreground">
											<ChevronDown className={evidenceOpen ? "size-3.5 rotate-180 transition-transform duration-fast" : "size-3.5 transition-transform duration-fast"} aria-hidden="true" />
											{t("skillSediment.preview.evidenceLabel", { count: proposal.evidenceQuotes.length })}
										</Button>
									</CollapsibleTrigger>
									<CollapsibleContent className="mt-1 space-y-1 rounded-md border border-border-subtle bg-muted/40 p-2.5 text-micro text-muted-foreground">
										{proposal.evidenceQuotes.map((ev, idx) => (
											<p key={`${idx}-${ev.quote.slice(0, 12)}`}>• {ev.quote}</p>
										))}
									</CollapsibleContent>
								</Collapsible>
							) : null}

							<div className="flex flex-col gap-1.5">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<Label htmlFor="skill-sediment-markdown" className="text-caption">
											{t("skillSediment.preview.markdownLabel")}
										</Label>
										{hasBaseDiff ? (
											<div className="flex items-center gap-1 rounded-md border border-border-subtle bg-muted/40 p-0.5">
												<Button type="button" variant={viewMode === "diff" ? "secondary" : "ghost"} size="xs" onClick={() => setViewMode("diff")}>
													{t("skillSediment.preview.modeDiff")}
												</Button>
												<Button type="button" variant={viewMode === "edit" ? "secondary" : "ghost"} size="xs" onClick={() => setViewMode("edit")}>
													{t("skillSediment.preview.modeEdit")}
												</Button>
											</div>
										) : null}
									</div>
									<span className={overBytes || overLines ? "font-mono text-micro text-destructive" : "font-mono text-micro text-muted-foreground"}>
										{t("skillSediment.preview.sizeCounter", {
											bytes: bodyMetrics.bytes,
											maxBytes: SKILL_SEDIMENT_MAX_BODY_BYTES,
											lines: bodyMetrics.lines,
											maxLines: SKILL_SEDIMENT_MAX_BODY_LINES,
										})}
									</span>
								</div>
								{hasBaseDiff && viewMode === "diff" ? (
									<div data-testid="skill-sediment-diff-view" className="flex flex-col gap-1">
										{proposal.draft.baseContent!.replace(/\r\n/g, "\n") === markdown.replace(/\r\n/g, "\n") ? <p className="text-micro text-muted-foreground">{t("skillSediment.preview.noChanges")}</p> : null}
										{/* scroll-ok: bounded */}
										<div className="max-h-[340px] min-h-[220px] overflow-auto rounded-md border border-border-subtle bg-bg-panel">
											<Suspense fallback={<div className="grid min-h-[220px] place-items-center text-caption text-muted-foreground">{t("common.loading")}</div>}>
												<CodeDiffView oldContent={proposal.draft.baseContent!} newContent={markdown} filePath={`${name.trim() || proposal.name}/SKILL.md`} viewMode="unified" wordWrap />
											</Suspense>
										</div>
									</div>
								) : (
									/* scroll-ok: text */
									<Textarea data-testid="skill-sediment-markdown-input" id="skill-sediment-markdown" value={markdown} onChange={(e) => setMarkdown(e.target.value)} className="min-h-[260px] resize-y overflow-y-auto font-mono text-caption leading-relaxed" />
								)}
							</div>

							<SkillSedimentReferencesSection references={draftRefs} selectedNames={selectedRefNames} onToggle={handleToggleReference} />

							{needsUnmanagedConfirm ? (
								<label className="flex cursor-pointer items-center gap-2 rounded-md border border-border-default bg-muted/30 p-2 text-caption text-foreground">
									<input type="checkbox" checked={confirmOverwrite} onChange={(e) => setConfirmOverwrite(e.target.checked)} />
									<span>{t("skillSediment.preview.confirmUnmanaged")}</span>
								</label>
							) : null}
						</div>

						<DialogFooter className="shrink-0 gap-2 sm:justify-between">
							<Button data-testid="skill-sediment-dismiss-btn" type="button" variant="ghost" size="sm" disabled={submitting} onClick={() => void handleDismiss()}>
								{t("skillSediment.action.dismiss")}
							</Button>
							<div className="flex items-center gap-2">
								<Button type="button" variant="outline" size="sm" disabled={submitting} onClick={close}>
									{t("common.cancel")}
								</Button>
								<Button data-testid="skill-sediment-approve-btn" type="button" size="sm" disabled={submitting || !name.trim() || !markdown.trim() || overBytes || overLines} onClick={() => void handleApprove()}>
									{submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
									{t("skillSediment.action.approveSave")}
								</Button>
							</div>
						</DialogFooter>
					</>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
