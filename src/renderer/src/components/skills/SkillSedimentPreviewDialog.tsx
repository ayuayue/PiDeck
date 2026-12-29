/**
 * 技能沉淀预览与审批弹窗：展示 Stage 2 草稿、目标作用域、正文长度/安全校验、
 * 保存前实时重算 approvalHash，以及保存后对本机 idle pi 会话提供一键重载资源。
 */

import { useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { AlertCircle, Check, CheckCircle2, ChevronDown, FolderOpen, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { SKILL_SEDIMENT_MAX_BODY_BYTES, SKILL_SEDIMENT_MAX_BODY_LINES, type SkillTargetKind } from "../../../../shared/types/skillSediment";
import { projectByIdAtomFamily, refreshSkillSedimentPreviewAtom, sessionRuntimeBySessionIdAtomFamily, skillSedimentPreviewDialogAtom, type SkillSedimentPreviewDialogState } from "../../atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { availableSkillTargetKinds, computeClientApprovalHash, formatSkillSedimentError, measureSkillBody, syncSkillDraftName } from "../../utils/skillSedimentCapabilities";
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

export function SkillSedimentPreviewDialog() {
	const dialog = useAtomValue(skillSedimentPreviewDialogAtom);
	if (!dialog?.open) return null;
	// 刷新只更换磁盘基线，表单在关闭或切换提案时才重建。
	return <SkillSedimentPreview key={dialog.mode + ":" + dialog.proposal?.id} dialog={dialog} />;
}

function SkillSedimentPreview({ dialog }: { dialog: SkillSedimentPreviewDialogState }) {
	const setDialog = useSetAtom(skillSedimentPreviewDialogAtom);
	const refreshPreview = useSetAtom(refreshSkillSedimentPreviewAtom);
	const workspace = useRef<HTMLDivElement>(null);
	const proposal = dialog.proposal;
	const project = useAtomValue(projectByIdAtomFamily(proposal?.projectId ?? ""));
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(dialog.sessionId ?? ""));
	const updating = proposal?.action === "update";
	const isRemoteProposal = Boolean(proposal?.remoteHostId);
	const draftRefs = isRemoteProposal ? [] : (proposal?.draft?.references ?? []);
	const allowedTargets = availableSkillTargetKinds(project, proposal);
	const [inlineError, setInlineError] = useState<{ code: string; detail?: string } | null>(null);
	const [selectedTarget, setSelectedTarget] = useState<SkillTargetKind>(proposal?.suggestedTargetKind ?? "project-agents");
	const projectMissing = allowedTargets.length === 0 || inlineError?.code === "project-missing";
	const targetKind = projectMissing && proposal ? proposal.suggestedTargetKind : selectedTarget;
	const targetUnavailable = projectMissing || !allowedTargets.includes(targetKind);
	const [name, setName] = useState(proposal?.draft?.name ?? "");
	const [markdown, setMarkdown] = useState(proposal?.draft?.markdown ?? "");
	const [confirmOverwrite, setConfirmOverwrite] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [reloading, setReloading] = useState(false);
	const [needsUnmanagedConfirm, setNeedsUnmanagedConfirm] = useState(false);
	const [needsRefresh, setNeedsRefresh] = useState(false);
	const [viewMode, setViewMode] = useState<SkillDocumentMode>(updating && proposal.draft?.baseContent !== undefined ? "diff" : "read");
	const [selectedRefNames, setSelectedRefNames] = useState(() => new Set(draftRefs.map((ref) => ref.filename)));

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
		setMarkdown((prev) => syncSkillDraftName(prev, name.trim(), nextName.trim()));
	};

	const handleToggleReference = (filename: string, checked: boolean) => {
		setSelectedRefNames((prev) => {
			const next = new Set(prev);
			if (checked) next.add(filename);
			else next.delete(filename);
			return next;
		});
	};

	const handleRefresh = async () => {
		if (submitting || !needsRefresh || targetUnavailable) return;
		setSubmitting(true);
		try {
			const result = await refreshPreview();
			if (!result) return;
			if (!result.ok) {
				setInlineError(result);
				return;
			}
			setNeedsRefresh(false);
			setInlineError(null);
			setViewMode("diff");
			workspace.current?.scrollTo({ top: 0 });
		} catch {
			setInlineError({ code: "operation-failed" });
		} finally {
			setSubmitting(false);
		}
	};

	const canApprove = !submitting && !targetUnavailable && !needsRefresh && !!name.trim() && !!markdown.trim() && !overBytes && !overLines && (!needsUnmanagedConfirm || confirmOverwrite);
	const handleApprove = async () => {
		if (!proposal || !canApprove) return;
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
				if (updating && (res.code === "base-content-changed" || res.code === "managed-skill-changed")) {
					setNeedsRefresh(true);
					setConfirmOverwrite(false);
				}
				setInlineError(res);
				return;
			}
			setDialog((current) => (current === dialog ? { ...dialog, savedOutcome: res.value } : current));
		} catch {
			setInlineError({ code: "operation-failed" });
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
				setInlineError(res);
				return;
			}
			showNotice(t(proposal.sourceKind === "memory" || proposal.sourceKind === "mcp" ? "skillSediment.notice.dismissedHistory" : "skillSediment.notice.dismissed"), 3500);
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

	const error = targetUnavailable ? t("skillSediment.error.projectMissing") : inlineError && formatSkillSedimentError(inlineError.code, (key) => t(key as TranslationKey), inlineError.detail);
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
						<Loader2 className="size-6 animate-pideck-spin text-primary" aria-hidden="true" />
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
									<RefreshCw className={reloading ? "size-3.5 animate-pideck-spin" : "size-3.5"} aria-hidden="true" />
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
						<div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_336px] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden" ref={workspace} data-testid="skill-sediment-workspace">
							<SkillSedimentDocument key={proposal.draft.previewId} markdown={markdown} name={name.trim() || proposal.name} baseContent={updating ? proposal.draft.baseContent : undefined} mode={viewMode} onMode={setViewMode} onChange={setMarkdown} disabled={submitting} />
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
											disabled={updating || submitting || projectMissing}
											onValueChange={(value) => {
												const kind = allowedTargets.find((k) => k === value);
												if (kind) setSelectedTarget(kind);
											}}
										>
											<SelectTrigger id="skill-sediment-target" className="w-full min-w-0 bg-background disabled:opacity-100 [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate">
												<SelectValue>{t(TARGET_LABEL_KEYS[targetKind])}</SelectValue>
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
						{error || needsUnmanagedConfirm ? (
							<div className="shrink-0 border-t border-border-subtle bg-background px-5 py-3" role="alert">
								{error ? (
									<div className="flex items-center gap-2 text-control text-destructive">
										<AlertCircle aria-hidden="true" className="size-4 shrink-0" />
										<span className="flex-1">{error}</span>
										{needsRefresh && !targetUnavailable ? (
											<Button type="button" variant="outline" size="sm" className="shrink-0 text-foreground" disabled={submitting} onClick={() => void handleRefresh()}>
												<RefreshCw aria-hidden="true" className="size-4" />
												{t("skillSediment.action.refreshDiff")}
											</Button>
										) : null}
									</div>
								) : null}
								{needsUnmanagedConfirm && !needsRefresh && !targetUnavailable ? (
									<Label className="flex cursor-pointer items-center gap-2 text-control leading-relaxed not-first:mt-2">
										<Checkbox aria-label={t("skillSediment.preview.confirmUnmanaged")} disabled={submitting} checked={confirmOverwrite} onCheckedChange={(checked) => setConfirmOverwrite(checked === true)} />
										{t("skillSediment.preview.confirmUnmanaged")}
									</Label>
								) : null}
							</div>
						) : null}
						<DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-5 py-3 sm:justify-between">
							<div data-testid="skill-sediment-final-target" className="flex min-w-0 basis-full items-start gap-2 text-caption lg:hidden">
								<span className="shrink-0 font-medium">
									{isRemoteProposal ? t("skillSediment.source.remote") + " · " : ""}
									{t(targetKind.startsWith("project-") ? "common.project" : "common.global")}
								</span>
								<span className="line-clamp-2 min-w-0 select-text font-mono break-all text-muted-foreground" title={targetPath}>
									{targetPath}
								</span>
							</div>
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
								<Button data-testid="skill-sediment-approve-btn" type="button" loading={submitting} disabled={!canApprove} onClick={() => void handleApprove()}>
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
