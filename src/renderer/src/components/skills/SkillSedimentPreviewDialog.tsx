/**
 * 技能沉淀预览与审批弹窗：展示 Stage 2 草稿、目标作用域、正文长度/安全校验、
 * 保存前实时重算 approvalHash，以及保存后对本机 idle pi 会话提供一键重载资源。
 */

import { useEffect, useMemo, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { AlertCircle, Check, CheckCircle2, ChevronDown, FolderOpen, Loader2, RefreshCw, Sparkles } from "lucide-react";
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
import { Checkbox } from "../ui-shadcn/checkbox";
import { SkillSedimentDocument, type SkillDocumentMode } from "./SkillSedimentDocument";
import { SkillSedimentReferencesSection } from "./SkillSedimentReferencesSection";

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

	const allowedTargets = useMemo(() => availableSkillTargetKinds(project ?? null), [project?.kind, project?.id]);
	const [targetKind, setTargetKind] = useState<SkillTargetKind>("global-agents");
	const [name, setName] = useState("");
	const [markdown, setMarkdown] = useState("");
	const [confirmOverwrite, setConfirmOverwrite] = useState(false);

	const [submitting, setSubmitting] = useState(false);
	const [reloading, setReloading] = useState(false);
	const [inlineError, setInlineError] = useState<string | null>(null);
	const [needsUnmanagedConfirm, setNeedsUnmanagedConfirm] = useState(false);
	const [viewMode, setViewMode] = useState<SkillDocumentMode>("read");
	const [selectedRefNames, setSelectedRefNames] = useState<Set<string>>(() => new Set());

	const updating = proposal?.action === "update";
	const isRemoteProposal = Boolean(proposal?.remoteHostId);
	const draftRefs = isRemoteProposal ? [] : (proposal?.draft?.references ?? []);

	useEffect(() => {
		if (!dialog?.open || dialog.mode !== "ready" || !proposal?.draft) return;
		const initialTarget = proposal.action === "update" || allowedTargets.includes(proposal.suggestedTargetKind) ? proposal.suggestedTargetKind : allowedTargets[0];
		setTargetKind(initialTarget);
		setName(proposal.draft.name);
		setMarkdown(proposal.draft.markdown);
		setConfirmOverwrite(false);
		setNeedsUnmanagedConfirm(false);
		setInlineError(null);
		setViewMode(proposal.action === "update" && typeof proposal.draft.baseContent === "string" ? "diff" : "read");
		setSelectedRefNames(new Set((proposal.draft.references ?? []).map((ref) => ref.filename)));
	}, [dialog?.open, dialog?.mode, proposal?.id, proposal?.action, proposal?.draft?.approvalHash, proposal?.draft?.previewId, proposal?.suggestedTargetKind, allowedTargets]);

	if (!dialog?.open) return null;

	const close = () => {
		if (submitting) return;
		setDialog(null);
		if (dialog.mode === "loading") void desktopApi.skillSediment.cancel().catch(() => undefined);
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
				...(proposal.draft?.baseHash ? { expectedBaseHash: proposal.draft.baseHash, previewId: proposal.draft.previewId } : {}),
				...(confirmOverwrite ? { confirmUnmanagedOverwrite: true } : {}),
				...(includedRefs.length > 0 ? { references: includedRefs } : {}),
			});
			if (!res.ok) {
				if (res.code === "unmanaged-skill-protected") setNeedsUnmanagedConfirm(true);
				setInlineError(formatSkillSedimentError(res.code, (key) => t(key as TranslationKey), res.detail));
				return;
			}
			setDialog((current) => (current === dialog ? { ...dialog, savedOutcome: res.value } : current));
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
	const reviewing = dialog.mode === "ready" && proposal?.draft && !saved;
	const targetRoot = { "project-agents": ".agents/skills", "project-pi": ".pi/skills", "global-agents": "~/.agents/skills", "global-pi": "~/.pi/agent/skills" }[targetKind];
	const targetPath = [targetRoot, name.trim(), "SKILL.md"].filter(Boolean).join("/");

	return (
		<Dialog open onOpenChange={(next) => !next && close()}>
			<DialogContent data-testid="skill-sediment-preview-dialog" className={reviewing ? "flex h-[min(780px,calc(100dvh-88px))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1040px,calc(100vw-64px))]" : "flex max-h-[calc(100dvh-64px)] flex-col gap-5 sm:max-w-xl"}>
				<DialogHeader className={reviewing ? "shrink-0 gap-1.5 border-b border-border-subtle px-6 py-4 pr-12 text-left" : "shrink-0 pr-6 text-left"}>
					<DialogTitle className="flex flex-wrap items-center gap-2 text-title">
						<Sparkles className="size-4 text-primary" aria-hidden="true" />
						{t("skillSediment.preview.title")}
						{proposal ? (
							<Badge variant="outline" className="text-micro font-normal">
								{t(proposal.action === "update" ? "skillSediment.action.update" : "skillSediment.action.create")}
							</Badge>
						) : null}
					</DialogTitle>
					{proposal ? (
						<DialogDescription className="line-clamp-2 text-control leading-relaxed text-muted-foreground [overflow-wrap:anywhere]" title={proposal.reason}>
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
						<Button type="button" variant="outline" size="sm" onClick={close}>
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
						<div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_336px] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden" data-testid="skill-sediment-workspace">
							<SkillSedimentDocument markdown={markdown} name={name.trim() || proposal.name} baseContent={updating ? proposal.draft.baseContent : undefined} mode={viewMode} onMode={setViewMode} onChange={setMarkdown} disabled={submitting} />
							{/* scroll-ok: bounded */}
							<aside className="min-w-0 shrink-0 space-y-5 border-t border-border-subtle bg-muted/40 p-5 lg:overflow-y-auto lg:border-t-0 lg:border-l">
								<div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-1">
									<div className="min-w-0 space-y-2">
										<Label htmlFor="skill-sediment-name" className="text-control">
											{t("skillSediment.preview.nameLabel")}
										</Label>
										<Input id="skill-sediment-name" readOnly={updating} disabled={submitting} value={name} onChange={(e) => handleNameChange(e.target.value)} className="h-9 w-full min-w-0 bg-background font-mono text-control" />
									</div>
									<div className="min-w-0 space-y-2">
										<Label htmlFor="skill-sediment-target" className="text-control">
											{t("skillSediment.preview.targetLabel")}
										</Label>
										<Select
											value={targetKind}
											disabled={updating || submitting}
											onValueChange={(value) => {
												const kind = allowedTargets.find((k) => k === value);
												if (kind) setTargetKind(kind);
											}}
										>
											<SelectTrigger id="skill-sediment-target" className="w-full min-w-0 bg-background disabled:opacity-100 [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate">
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
								</div>
								<div className="space-y-2 text-caption leading-relaxed text-muted-foreground">
									<div className="flex items-start gap-2">
										<FolderOpen className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
										<span className="select-text font-mono break-all" title={proposal?.draft?.basePath ?? targetPath}>
											{targetPath}
										</span>
									</div>
									{updating ? <p>{t("skillSediment.preview.fixedTarget")}</p> : null}
									{showAgentsHint ? <p>{t("skillSediment.preview.agentsSharedHint")}</p> : null}
									{isRemoteProposal ? <p>{t("skillSediment.preview.remoteHint")}</p> : null}
									{proposal.backend === "acp" ? <p>{t("skillSediment.preview.acpCompatHint")}</p> : null}
								</div>
								{proposal.evidenceQuotes.length ? (
									<Collapsible defaultOpen className="border-t border-border-subtle pt-4">
										<CollapsibleTrigger asChild>
											<Button type="button" variant="ghost" size="sm" className="group w-full justify-between px-0 hover:bg-transparent">
												{t("skillSediment.preview.evidenceLabel", { count: proposal.evidenceQuotes.length })}
												<ChevronDown className="size-4 text-muted-foreground group-data-[state=open]:rotate-180" aria-hidden="true" />
											</Button>
										</CollapsibleTrigger>
										<CollapsibleContent className="mt-1 space-y-3">
											{proposal.evidenceQuotes.map((ev, i) => (
												<blockquote key={i} className="border-l-2 border-border-strong pl-3 text-control leading-relaxed break-words text-muted-foreground select-text">
													{ev.quote}
												</blockquote>
											))}
										</CollapsibleContent>
									</Collapsible>
								) : null}
								<SkillSedimentReferencesSection baseHashes={proposal.draft.baseReferenceHashes} references={draftRefs} selectedNames={selectedRefNames} onToggle={handleToggleReference} disabled={submitting} />
							</aside>
						</div>
						{inlineError ? (
							<div className="shrink-0 border-t border-border-subtle bg-background px-5 py-3" role="alert">
								<div className="flex items-center gap-2 text-control text-destructive">
									<AlertCircle aria-hidden="true" className="size-4 shrink-0" />
									{inlineError}
								</div>
								{needsUnmanagedConfirm ? (
									<Label className="mt-2 flex cursor-pointer items-center gap-2 text-control">
										<Checkbox disabled={submitting} checked={confirmOverwrite} onCheckedChange={(checked) => setConfirmOverwrite(checked === true)} />
										{t("skillSediment.preview.confirmUnmanaged")}
									</Label>
								) : null}
							</div>
						) : null}
						<DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-5 py-3 sm:justify-between">
							<div className="flex flex-wrap items-center gap-3">
								<Button data-testid="skill-sediment-dismiss-btn" type="button" variant="ghost" size="sm" disabled={submitting} onClick={() => void handleDismiss()}>
									{t("skillSediment.action.dismiss")}
								</Button>
								<span className={overBytes || overLines ? "text-caption text-destructive" : "text-caption text-muted-foreground tabular-nums"}>
									{t("skillSediment.preview.sizeCounter", { bytes: bodyMetrics.bytes, maxBytes: SKILL_SEDIMENT_MAX_BODY_BYTES, lines: bodyMetrics.lines, maxLines: SKILL_SEDIMENT_MAX_BODY_LINES })}
								</span>
							</div>
							<div className="ml-auto flex items-center gap-2">
								<Button type="button" variant="outline" disabled={submitting} onClick={close}>
									{t("common.cancel")}
								</Button>
								<Button data-testid="skill-sediment-approve-btn" type="button" loading={submitting} disabled={!name.trim() || !markdown.trim() || overBytes || overLines || (needsUnmanagedConfirm && !confirmOverwrite)} onClick={() => void handleApprove()}>
									{!submitting ? <Check aria-hidden="true" className="size-4" /> : null}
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
