import { useLayoutEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { AlertTriangle, Loader2, Play, SlidersHorizontal, Sparkles, X } from "lucide-react";
import type { AutomationDraftProposal, AutomationTask } from "../../../../shared/types";
import { agentProfilesAtom } from "../../atoms/agent-atoms";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { formatScheduleHuman } from "./automationPresentation";

interface AutomationAiCreatorProps {
	projectId?: string;
	page: "tasks" | "history" | "settings" | "editor" | "inactive";
	draft: AutomationDraftProposal | null;
	onDraftChange: (draft: AutomationDraftProposal | null) => void;
	onCustomizeDraft: (draft: AutomationDraftProposal) => void;
	onCreated: (task: AutomationTask, runNow: boolean) => void;
}

const EXAMPLES: ReadonlyArray<{ labelKey: TranslationKey; promptKey: TranslationKey }> = [
	{ labelKey: "automation.aiExamplePrLabel", promptKey: "automation.aiExamplePrPrompt" },
	{ labelKey: "automation.aiExampleDigestLabel", promptKey: "automation.aiExampleDigestPrompt" },
	{ labelKey: "automation.aiExampleAuditLabel", promptKey: "automation.aiExampleAuditPrompt" },
];

/**
 * 顶部「AI 一句话创建」浮卡（PiDeck Composer 签名风格）。
 * 复用主进程 `automation:generate-draft`（pi-enhance-host 侧车），将自然语言直接转为可确认/试跑/微调的结构化草稿。
 */
export function AutomationAiCreator({ projectId, page, draft, onDraftChange, onCustomizeDraft, onCreated }: AutomationAiCreatorProps) {
	const projects = useAtomValue(projectInventoryAtom);
	const agents = useAtomValue(agentProfilesAtom);
	const [instruction, setInstruction] = useState("");
	const [generating, setGenerating] = useState(false);
	const [committing, setCommitting] = useState<"confirm" | "run" | null>(null);
	const generatingRef = useRef(false);
	const committingRef = useRef(false);
	const scope = useRef(0);
	const navigation = useRef(0);
	// A project change releases its controls. Old requests may finish, but no longer own this draft.
	useLayoutEffect(() => {
		generatingRef.current = false;
		committingRef.current = false;
		setGenerating(false);
		setCommitting(null);
		return () => {
			scope.current++;
		};
	}, [projectId]);
	// Opening a drawer only invalidates navigation, not the requested create or run.
	useLayoutEffect(
		() => () => {
			navigation.current++;
		},
		[page],
	);

	const busy = generating || committing !== null;
	const effectiveProjectId = draft ? (projectId ?? draft.projectId) : "";
	const projectName = draft ? (projects.find((p) => p.id === effectiveProjectId)?.name ?? effectiveProjectId) : "";
	const matchedAgent = draft?.agentId ? agents.find((a) => a.id === draft.agentId) : undefined;
	const agentName = matchedAgent?.name;
	const missingAgentId = draft?.agentId && !matchedAgent ? draft.agentId : undefined;

	const runGenerate = async (textOverride?: string) => {
		const text = (textOverride ?? instruction).trim();
		if (!text || generatingRef.current || committingRef.current) return;
		if (textOverride !== undefined) setInstruction(text);
		generatingRef.current = true;
		setGenerating(true);
		const seq = scope.current;
		try {
			const result = await desktopApi.automation.generateDraft({
				instruction: text,
				...(projectId ? { projectId } : {}),
			});
			if (seq !== scope.current) return;
			if (!result.ok) {
				showNotice(result.message, 3500);
				return;
			}
			// 单项目视图下强制钳制草稿归属到当前锁定项目，禁止跨项目逃逸。
			const normalizedDraft = projectId ? { ...result.draft, projectId } : result.draft;
			onDraftChange(normalizedDraft);
		} catch (error) {
			if (seq !== scope.current) return;
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			if (seq === scope.current) {
				generatingRef.current = false;
				setGenerating(false);
			}
		}
	};

	const commitDraft = async (runNow: boolean) => {
		if (!draft || committingRef.current || generatingRef.current) return;
		const owner = scope.current;
		const origin = navigation.current;
		committingRef.current = true;
		setCommitting(runNow ? "run" : "confirm");
		try {
			const targetProjectId = projectId ?? draft.projectId;
			const created = await desktopApi.automation.createTask({
				name: draft.name,
				projectId: targetProjectId,
				prompt: draft.prompt,
				schedule: draft.schedule,
				enabled: true,
				quietWhenClean: draft.quietWhenClean,
				...(draft.mode ? { mode: draft.mode } : {}),
				...(draft.agentId ? { agentId: draft.agentId } : {}),
			});
			let runSucceeded = false;
			if (runNow) {
				try {
					const run = await desktopApi.automation.runNow(created.id, created.projectId);
					runSucceeded = true;
					showNotice(run?.status === "skipped" ? t("automation.runSkippedAlreadyRunning") : t("automation.runStarted"), 2500);
				} catch (runError) {
					// 任务本身已成功落盘：务必清空草稿并按已创建收口，避免重试时重复建任务。
					showNotice(t("automation.savedButRunFailed", { error: runError instanceof Error ? runError.message : String(runError) }), 4000);
				}
			} else {
				showNotice(t("automation.taskSaved"), 2000);
			}
			if (owner !== scope.current) return;
			onDraftChange(null);
			setInstruction("");
			if (origin === navigation.current && page !== "editor" && page !== "inactive") onCreated(created, runSucceeded);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			if (owner === scope.current) {
				committingRef.current = false;
				setCommitting(null);
			}
		}
	};

	return (
		<div className="flex shrink-0 flex-col gap-2 rounded-lg border border-border-default bg-bg-panel p-3 shadow-(--shadow-composer) transition-[border-color,box-shadow] duration-fast ease-out-quint focus-within:border-primary/45 focus-within:shadow-(--shadow-composer-focused)">
			<form
				className="flex items-center gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					void runGenerate();
				}}
			>
				<Sparkles className="size-4 shrink-0 text-primary" aria-hidden="true" />
				<input type="text" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t("automation.aiPlaceholder")} disabled={busy} className="h-8 min-w-0 flex-1 bg-transparent px-1 text-control text-foreground placeholder:text-text-faint focus:outline-none" />
				<Button type="submit" size="sm" disabled={busy || !instruction.trim()} className="gap-1">
					{generating ? <Loader2 className="size-3.5 animate-pideck-spin" aria-hidden="true" /> : <Sparkles className="size-3.5" aria-hidden="true" />}
					{generating ? t("automation.aiGenerating") : t("automation.aiGenerate")}
				</Button>
			</form>

			<div className="flex flex-wrap items-center gap-1 pl-6">
				<span className="text-micro text-text-faint">{t("automation.aiExamplesLabel")}</span>
				{EXAMPLES.map((example) => (
					<button
						key={example.labelKey}
						type="button"
						disabled={busy}
						onClick={() => void runGenerate(t(example.promptKey))}
						className="rounded-sm border border-border-subtle bg-surface-ink-subtle px-2 py-1 text-micro text-text-secondary transition-[background-color,color,border-color] duration-fast ease-out-quint hover:border-border-default hover:bg-bg-hover hover:text-foreground disabled:opacity-50"
					>
						{t(example.labelKey)}
					</button>
				))}
			</div>

			{draft && (
				<div className="mt-1 flex flex-col gap-3 border-t border-border-subtle pt-3 animate-pideck-surface-in">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-2">
							<span className="truncate text-body font-semibold text-foreground">{draft.name}</span>
							<Badge variant="info" size="sm">
								{t("automation.aiDraftBadge")}
							</Badge>
						</div>
						<div className="flex flex-wrap items-center gap-1">
							<Badge variant="neutral" size="sm" title={draft.schedule.type === "cron" ? draft.schedule.expression : undefined}>
								{formatScheduleHuman(draft.schedule)}
							</Badge>
							<Badge variant="outline" size="sm">
								{projectName}
							</Badge>
							{agentName && (
								<Badge variant="neutral" size="sm">
									{t("automation.agentBadge", { name: agentName })}
								</Badge>
							)}
							{missingAgentId && (
								<Badge variant="warning" size="sm">
									{t("automation.missingAgentOption", { id: missingAgentId })}
								</Badge>
							)}
							{draft.quietWhenClean && (
								<Badge variant="success" size="sm">
									{t("automation.quietBadge")}
								</Badge>
							)}
						</div>
					</div>

					{draft.cronFallbackWarning && (
						<div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
							<AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
							<span>{t("automation.aiCronFallbackNotice", { raw: draft.cronFallbackWarning })}</span>
						</div>
					)}

					<div className="flex flex-col gap-1">
						<div className="flex flex-wrap items-center justify-between gap-2 text-micro text-text-tertiary">
							<span>{t("automation.aiDraftPromptHint")}</span>
							<span className="font-mono">
								{draft.schedule.type === "cron" ? draft.schedule.expression : t("automation.manualTrigger")} · {draft.timezone}
							</span>
						</div>
						<div className="break-words [overflow-wrap:anywhere] rounded-md border border-border-subtle bg-bg-muted px-3 py-2 text-caption leading-5 whitespace-pre-wrap text-text-secondary">{draft.prompt}</div>
					</div>

					<div className="flex flex-wrap items-center justify-between gap-2">
						<Button type="button" variant="ghost" size="sm" className="gap-1 text-muted-foreground" disabled={busy} onClick={() => onDraftChange(null)}>
							<X className="size-3.5" aria-hidden="true" />
							{t("automation.aiDraftDiscard")}
						</Button>
						<div className="flex flex-wrap items-center gap-2">
							<Button type="button" variant="outline" size="sm" className="gap-1" disabled={busy} onClick={() => onCustomizeDraft(projectId ? { ...draft, projectId } : draft)}>
								<SlidersHorizontal className="size-3.5" aria-hidden="true" />
								{t("automation.aiDraftCustomize")}
							</Button>
							<Button type="button" variant="secondary" size="sm" className="gap-1" disabled={busy} loading={committing === "run"} onClick={() => void commitDraft(true)}>
								<Play className="size-3.5" aria-hidden="true" />
								{t("automation.aiDraftTryRun")}
							</Button>
							<Button type="button" size="sm" className="gap-1" disabled={busy} loading={committing === "confirm"} onClick={() => void commitDraft(false)}>
								{t("automation.aiDraftConfirm")}
							</Button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
