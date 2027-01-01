import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { ChevronDown, ChevronUp, Loader2, Play, Sparkles, X } from "lucide-react";
import { dshSendBlockReason } from "../../../../shared/types/dshRuntime";
import { dshRuntimeStatusAtom } from "../../atoms";
import { agentProfilesAtom } from "../../atoms/agent-atoms";
import { automationSettingsAtom } from "../../atoms/automation-atoms";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { desktopApi } from "../../desktopApi";
import { useBackendModelCatalog } from "../../hooks/useBackendModelCatalog";
import { t } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { ModelPicker } from "../session/ComposerComponents";
import { THINKING_LEVELS } from "../session/sessionPickerOptions";
import { Button } from "../ui-shadcn/button";
import { Input } from "../ui-shadcn/input";
import { Label } from "../ui-shadcn/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui-shadcn/select";
import { Switch } from "../ui-shadcn/switch";
import { Textarea } from "../ui-shadcn/textarea";
import { CronScheduleBuilder } from "./CronScheduleBuilder";
import type { AutomationDraftProposal, AutomationSchedule, AutomationTask, AutomationTaskMode, CreateAutomationTaskInput, UpdateAutomationTaskInput } from "../../../../shared/types";

interface AutomationTaskEditorProps {
	task?: AutomationTask | null;
	/** 从 AI 一句话生成或模板带入的草稿（仅新建时生效）。 */
	initialDraft?: AutomationDraftProposal | null;
	/** Project scope preselects this project for new tasks. */
	defaultProjectId?: string;
	/** A project-owned task table must not silently move tasks to another workspace. */
	lockProject?: boolean;
	onSave: (saved?: AutomationTask) => void;
	onSaveAndRun?: (saved: AutomationTask) => void;
	onCancel: () => void;
}

/** Radix Select 禁止 value=""；空档位表示跟随项目/全局，用哨兵值落盘时再清掉。 */
const THINKING_INHERIT = "inherit";
const AGENT_NONE = "__none__";

const TASK_MODE_OPTIONS: Array<{
	value: AutomationTaskMode;
	labelKey: "app.composerModeNormal" | "app.composerModePlan" | "app.composerModeGoal";
}> = [
	{ value: "normal", labelKey: "app.composerModeNormal" },
	{ value: "plan", labelKey: "app.composerModePlan" },
	{ value: "goal", labelKey: "app.composerModeGoal" },
];

type TaskBackend = "pi" | "dsh";

/**
 * 定时任务新建与编辑表单（渐进披露）：
 * 首屏聚焦名称/项目、指令（支持 AI 改写为独立指令）、人话调度、绑定智能体与无异常静默；
 * 后端、模型、模式、思考档位与四项预算护栏收拢在可展开的「高级设置」区块内。
 */
export function AutomationTaskEditor({ task, initialDraft, defaultProjectId, lockProject = false, onSave, onSaveAndRun, onCancel }: AutomationTaskEditorProps) {
	const projects = useAtomValue(projectInventoryAtom);
	const agents = useAtomValue(agentProfilesAtom);
	const automationSettings = useAtomValue(automationSettingsAtom);
	const seed = task ?? initialDraft ?? null;
	// The draft keeps its source project even when a background refresh replaces the task prop.
	const sourceProjectId = useRef(task?.projectId);
	const defaultQuietWhenClean = automationSettings?.quietWhenClean ?? true;

	const [name, setName] = useState(seed?.name ?? "");
	const [projectId, setProjectId] = useState(lockProject && defaultProjectId ? defaultProjectId : (seed?.projectId ?? defaultProjectId ?? (projects[0]?.id || "")));
	// 手动任务只有显式切换后才使用 Cron 草稿，编辑名称或提示词不能开启定时执行。
	const [manualOnly, setManualOnly] = useState(seed?.schedule.type === "manual");
	const [cronExpression, setCronExpression] = useState(seed?.schedule.type === "cron" ? seed.schedule.expression : "0 9 * * 1-5");
	const activeCron = manualOnly ? "" : cronExpression.trim();
	const [prompt, setPrompt] = useState(seed?.prompt ?? "");
	const [agentId, setAgentId] = useState<string>(seed?.agentId ?? "");
	const [quietWhenClean, setQuietWhenClean] = useState<boolean>(seed?.quietWhenClean ?? defaultQuietWhenClean);
	const [selectedModel, setSelectedModel] = useState<{ provider: string; modelId: string } | undefined>(task?.model);
	const [backend, setBackend] = useState<TaskBackend>(task?.backend === "dsh" ? "dsh" : "pi");
	const [thinkingLevel, setThinkingLevel] = useState(task?.thinkingLevel ?? "");
	const [mode, setMode] = useState<AutomationTaskMode | "">(seed?.mode ?? "");
	const [enabled, setEnabled] = useState(task?.enabled ?? true);
	const [advancedOpen, setAdvancedOpen] = useState(Boolean(task && (task.backend === "dsh" || task.model || task.thinkingLevel || (task.mode && task.mode !== "normal") || task.budget?.timeoutMs || task.budget?.maxTokens || task.budget?.maxCostUsd)));
	const [modelPickerOpen, setModelPickerOpen] = useState(false);
	const [rewriting, setRewriting] = useState(false);
	// Editing either input or submitting the draft supersedes a pending rewrite, even after undo or a failed save.
	const rewriteRevision = useRef(0);
	const [favoriteModels, setFavoriteModels] = useState<string[]>([]);
	const [recentProviders, setRecentProviders] = useState<string[]>([]);
	const [providerOrder, setProviderOrder] = useState<string[]>([]);
	const [hiddenProviders, setHiddenProviders] = useState<string[]>([]);

	const initialTimeoutMinutes = task?.budget?.timeoutMs != null ? String(Math.round(task.budget.timeoutMs / 60000)) : "";
	const [timeoutMinutes, setTimeoutMinutes] = useState<string>(initialTimeoutMinutes);
	const [maxTokens, setMaxTokens] = useState<string>(task?.budget?.maxTokens ? String(task.budget.maxTokens) : "");
	const [maxCostUsd, setMaxCostUsd] = useState<string>(task?.budget?.maxCostUsd ? String(task.budget.maxCostUsd) : "");

	// 切换触发方式或修改表达式后，旧的预览不能参与当前表单的校验。
	const [preview, setPreview] = useState<{ expression: string; runs: number[]; error: string | null } | null>(null);
	const currentPreview = preview?.expression === activeCron ? preview : null;
	const isPreviewingCron = !manualOnly && activeCron.length > 0 && currentPreview === null;
	const cronPreviews = currentPreview?.runs ?? [];
	const cronError = currentPreview?.error ?? null;
	const hasMissingAgent = Boolean(agentId) && !(agents ?? []).some((a) => a.id === agentId);
	const hasMissingProject = !lockProject && Boolean(projectId) && !projects.some((p) => p.id === projectId);
	const [isSubmitting, setIsSubmitting] = useState(false);
	const submittingRef = useRef(false);
	// A late save may finish after the user has closed this editor and opened another.
	const mounted = useRef(false);
	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useEffect(() => {
		if (task || projectId) return;
		const fallbackProjectId = defaultProjectId ?? projects[0]?.id;
		if (fallbackProjectId) setProjectId(fallbackProjectId);
	}, [defaultProjectId, projectId, projects, task?.id]);

	const lockedProjectName = projects.find((project) => project.id === projectId)?.name ?? projectId;

	const dshRuntimeStatus = useAtomValue(dshRuntimeStatusAtom);
	const dshBlockReason = dshSendBlockReason(dshRuntimeStatus.state);

	const isDsh = backend === "dsh";
	const effectiveMode: AutomationTaskMode | typeof THINKING_INHERIT = isDsh ? "normal" : mode || THINKING_INHERIT;
	const effectiveThinking = isDsh ? THINKING_INHERIT : thinkingLevel || THINKING_INHERIT;

	useEffect(() => {
		void desktopApi.settings
			.get()
			.then((settings) => {
				setFavoriteModels(settings.favoriteModels ?? []);
				setRecentProviders(settings.recentProviders ?? []);
				setProviderOrder(settings.providerOrder ?? []);
				setHiddenProviders(settings.hiddenProviders ?? []);
			})
			.catch(() => undefined);
	}, []);

	const {
		models,
		report,
		loading: catalogLoading,
		refreshing,
		reload,
	} = useBackendModelCatalog({
		sessionId: "automation-editor",
		projectId: projectId || undefined,
		backend: isDsh ? "dsh" : undefined,
		enabled: modelPickerOpen,
	});

	useEffect(() => {
		if (!activeCron) {
			setPreview(null);
			return;
		}
		let isCancelled = false;

		desktopApi.automation
			.previewCron(activeCron, 3)
			.then((res) => {
				if (isCancelled) return;
				setPreview({ expression: activeCron, runs: res.valid ? res.nextRuns : [], error: res.valid ? null : res.error || t("automation.cronInvalid") });
			})
			.catch(() => {
				if (isCancelled) return;
				setPreview({ expression: activeCron, runs: [], error: t("automation.cronInvalid") });
			});

		return () => {
			isCancelled = true;
		};
	}, [activeCron]);

	const currentModel = models.find((model) => model.provider === selectedModel?.provider && model.id === selectedModel?.modelId);
	const modelLabel = selectedModel ? (currentModel?.name ?? `${selectedModel.provider}/${selectedModel.modelId}`) : t("automation.modelUnset");

	const toggleFavorite = async (provider: string, modelId: string) => {
		const key = `${provider}/${modelId}`;
		const next = favoriteModels.includes(key) ? favoriteModels.filter((item) => item !== key) : [...favoriteModels, key];
		setFavoriteModels(next);
		try {
			await desktopApi.settings.update({ favoriteModels: next });
		} catch (error) {
			setFavoriteModels(favoriteModels);
			showNotice(error instanceof Error ? error.message : String(error), 4000);
		}
	};

	const handleRewritePrompt = async () => {
		if (rewriting || submittingRef.current) return;
		const source = prompt.trim() || name.trim();
		if (!source) {
			showNotice(t("automation.promptPlaceholder"), 2000);
			return;
		}
		const revision = ++rewriteRevision.current;
		const isCurrent = () => mounted.current && rewriteRevision.current === revision;
		setRewriting(true);
		try {
			const result = await desktopApi.automation.rewritePrompt({
				prompt: source,
				...(name.trim() ? { name: name.trim() } : {}),
			});
			if (!isCurrent()) return;
			if (!result.ok) {
				showNotice(result.message, 3500);
				return;
			}
			setPrompt(result.prompt);
			showNotice(t("automation.aiRewritten"), 2000);
		} catch (error) {
			if (isCurrent()) showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			setRewriting(false);
		}
	};

	const saveTask = async (runAfterSave: boolean) => {
		if (submittingRef.current) return;
		if (!name.trim()) {
			showNotice(t("automation.namePlaceholder"), 2000);
			return;
		}
		if (!projectId) {
			showNotice(t("automation.projectSelect"), 2000);
			return;
		}
		if (!prompt.trim()) {
			showNotice(t("automation.promptPlaceholder"), 2000);
			return;
		}
		if (!manualOnly && (cronError || cronPreviews.length === 0)) {
			showNotice(t("automation.cronInvalid"), 2000);
			return;
		}

		rewriteRevision.current++;
		submittingRef.current = true;
		setIsSubmitting(true);
		try {
			const schedule: AutomationSchedule = manualOnly ? { type: "manual" } : { type: "cron", expression: activeCron };
			const timeoutMinNum = timeoutMinutes.trim() ? Number(timeoutMinutes) : undefined;
			const budget = {
				timeoutMs: timeoutMinNum && timeoutMinNum > 0 ? timeoutMinNum * 60000 : null,
				maxTokens: maxTokens.trim() && Number(maxTokens) > 0 ? Number(maxTokens) : null,
				maxCostUsd: maxCostUsd.trim() && Number(maxCostUsd) > 0 ? Number(maxCostUsd) : null,
			};

			let saved: AutomationTask;
			if (task) {
				const patch: UpdateAutomationTaskInput = {
					name: name.trim(),
					projectId,
					schedule,
					prompt: prompt.trim(),
					model: selectedModel ?? { provider: "", modelId: "" },
					thinkingLevel: isDsh ? "" : thinkingLevel.trim(),
					mode: isDsh ? "normal" : ((mode || "normal") as AutomationTaskMode),
					agentId: agentId || null,
					quietWhenClean,
					backend,
					enabled,
					budget,
				};
				saved = await desktopApi.automation.updateTask(task.id, patch, sourceProjectId.current);
			} else {
				const input: CreateAutomationTaskInput = {
					name: name.trim(),
					projectId,
					schedule,
					prompt: prompt.trim(),
					enabled,
					quietWhenClean,
					budget,
					backend,
					...(agentId ? { agentId } : {}),
					...(selectedModel ? { model: selectedModel } : {}),
					...(!isDsh && thinkingLevel.trim() ? { thinkingLevel: thinkingLevel.trim() } : {}),
					...(!isDsh && mode && mode !== "normal" ? { mode } : {}),
				};
				saved = await desktopApi.automation.createTask(input);
			}

			let ran = false;
			if (runAfterSave && saved) {
				try {
					const run = await desktopApi.automation.runNow(saved.id, saved.projectId);
					showNotice(run?.status === "skipped" ? t("automation.runSkippedAlreadyRunning") : t("automation.runStarted"), 2500);
					ran = true;
				} catch (runError) {
					// 任务本身已成功落盘：关闭抽屉并走已保存回调，避免留在新建态重试时重复建任务。
					showNotice(t("automation.savedButRunFailed", { error: runError instanceof Error ? runError.message : String(runError) }), 4000);
				}
			} else {
				showNotice(t("automation.taskSaved"), 2000);
			}
			if (!mounted.current) return;
			if (ran && onSaveAndRun) onSaveAndRun(saved);
			else onSave(saved);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3500);
		} finally {
			submittingRef.current = false;
			setIsSubmitting(false);
		}
	};

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		await saveTask(false);
	};

	return (
		<form onSubmit={handleSubmit} inert={isSubmitting} className="flex flex-col gap-4 py-1">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				<div className="flex flex-col gap-1">
					<Label htmlFor="task-name" className="text-caption font-medium">
						{t("automation.name")} <span className="text-destructive">*</span>
					</Label>
					<Input
						id="task-name"
						size="sm"
						value={name}
						onChange={(e) => {
							rewriteRevision.current++;
							setName(e.target.value);
						}}
						placeholder={t("automation.namePlaceholder")}
						required
					/>
				</div>

				<div className="flex flex-col gap-1">
					<Label htmlFor="task-project" className="text-caption font-medium">
						{t("automation.project")} <span className="text-destructive">*</span>
					</Label>
					{lockProject ? (
						<Input id="task-project" value={lockedProjectName} size="sm" disabled />
					) : (
						<Select value={projectId} onValueChange={setProjectId}>
							<SelectTrigger id="task-project" size="sm">
								<SelectValue placeholder={t("automation.projectSelect")} />
							</SelectTrigger>
							<SelectContent>
								{hasMissingProject && <SelectItem value={projectId}>{t("automation.missingProjectOption", { id: projectId })}</SelectItem>}
								{projects.map((p) => (
									<SelectItem key={p.id} value={p.id}>
										{p.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					)}
				</div>
			</div>

			<div className="flex flex-col gap-1">
				<div className="flex items-center justify-between gap-2">
					<Label htmlFor="task-prompt" className="text-caption font-medium">
						{t("automation.prompt")} <span className="text-destructive">*</span>
					</Label>
					<Button type="button" variant="ghost" size="xs" disabled={rewriting || isSubmitting} onClick={() => void handleRewritePrompt()} className="gap-1 text-primary">
						{rewriting ? <Loader2 className="size-3 animate-pideck-spin" aria-hidden="true" /> : <Sparkles className="size-3" aria-hidden="true" />}
						{rewriting ? t("automation.aiRewriting") : t("automation.aiRewritePrompt")}
					</Button>
				</div>
				<Textarea
					id="task-prompt"
					value={prompt}
					onChange={(e) => {
						rewriteRevision.current++;
						setPrompt(e.target.value);
					}}
					placeholder={t("automation.promptPlaceholder")}
					rows={4}
					className="font-mono text-control"
					required
				/>
			</div>

			<div className="flex flex-col gap-2">
				<div className="flex items-center gap-2">
					<Switch id="task-manual" checked={manualOnly} onCheckedChange={setManualOnly} />
					<Label htmlFor="task-manual" className="cursor-pointer text-caption">
						{t("automation.manualTrigger")}
					</Label>
				</div>
				{!manualOnly && <CronScheduleBuilder value={cronExpression} onChange={setCronExpression} previews={cronPreviews} error={cronError} />}
			</div>

			<div className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface-ink-subtle p-3">
				<div className="flex flex-col gap-1">
					<Label htmlFor="task-agent" className="text-caption font-medium">
						{t("automation.agentBinding")}
					</Label>
					<Select value={agentId || AGENT_NONE} onValueChange={(value) => setAgentId(value === AGENT_NONE ? "" : value)}>
						<SelectTrigger id="task-agent" size="sm">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={AGENT_NONE}>{t("automation.agentBindingNone")}</SelectItem>
							{hasMissingAgent && <SelectItem value={agentId}>{t("automation.missingAgentOption", { id: agentId })}</SelectItem>}
							{(agents ?? []).map((agent) => (
								<SelectItem key={agent.id} value={agent.id}>
									{agent.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>

				<div className="flex items-center justify-between gap-3 border-t border-border-subtle pt-3">
					<div className="flex flex-col gap-1">
						<Label htmlFor="task-quiet-clean" className="cursor-pointer text-caption font-medium text-foreground">
							{t("automation.quietWhenClean")}
						</Label>
						<span className="text-micro text-text-tertiary">{t("automation.quietWhenCleanDesc")}</span>
					</div>
					<Switch id="task-quiet-clean" checked={quietWhenClean} onCheckedChange={setQuietWhenClean} />
				</div>
			</div>

			<div className="flex flex-col">
				<button
					type="button"
					onClick={() => setAdvancedOpen((open) => !open)}
					aria-expanded={advancedOpen}
					className="flex h-9 items-center justify-between rounded-md border border-border-subtle bg-surface-ink-subtle px-3 text-caption font-medium text-text-secondary transition-colors duration-fast hover:bg-bg-hover hover:text-foreground"
				>
					<span className="truncate">{t("automation.advancedSection")}</span>
					<span className="inline-flex shrink-0 items-center gap-1 text-micro">
						{advancedOpen ? t("automation.advancedCollapse") : t("automation.advancedExpand")}
						{advancedOpen ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
					</span>
				</button>

				{advancedOpen && (
					<div className="flex flex-col gap-4 rounded-b-md border border-t-0 border-border-subtle bg-bg-panel p-3">
						<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
							<div className="flex flex-col gap-1">
								<Label htmlFor="task-backend" className="text-caption font-medium">
									{t("automation.backend")}
								</Label>
								<Select value={backend} onValueChange={(value) => setBackend(value as TaskBackend)}>
									<SelectTrigger id="task-backend" size="sm">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="pi">{t("automation.backendPi")}</SelectItem>
										<SelectItem value="dsh">{t("automation.backendDsh")}</SelectItem>
									</SelectContent>
								</Select>
								{isDsh && dshBlockReason ? <p className="text-micro leading-snug text-destructive">{t("automation.backendDshUnavailable")}</p> : <p className="text-micro leading-snug text-muted-foreground">{t("automation.backendHint")}</p>}
							</div>

							<div className="flex flex-col gap-1">
								<Label htmlFor="task-mode" className="text-caption font-medium">
									{t("automation.mode")}
								</Label>
								<Select
									value={effectiveMode}
									disabled={isDsh}
									onValueChange={(value) => {
										setMode(value === THINKING_INHERIT ? "" : (value as AutomationTaskMode));
									}}
								>
									<SelectTrigger id="task-mode" size="sm">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value={THINKING_INHERIT}>{t("automation.modeInherit")}</SelectItem>
										{TASK_MODE_OPTIONS.map((option) => (
											<SelectItem key={option.value} value={option.value}>
												{t(option.labelKey)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<p className="text-micro leading-snug text-muted-foreground">{isDsh ? t("automation.dshModeHint") : t("automation.modeHint")}</p>
							</div>
						</div>

						<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
							<div className="flex flex-col gap-1">
								<Label className="text-caption font-medium">{t("automation.model")}</Label>
								<div className="flex items-center gap-1">
									<Button type="button" variant="outline" size="sm" className="min-w-0 flex-1 justify-between px-2 font-mono" title={modelLabel} onClick={() => setModelPickerOpen(true)}>
										<span className="min-w-0 truncate">{modelLabel}</span>
										<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
									</Button>
									{selectedModel && (
										<Button type="button" variant="ghost" size="icon-sm" className="size-8" title={t("automation.modelUnset")} onClick={() => setSelectedModel(undefined)}>
											<X className="size-3.5" />
										</Button>
									)}
								</div>
							</div>

							<div className="flex flex-col gap-1">
								<Label htmlFor="task-thinking" className="text-caption font-medium">
									{t("automation.thinkingLevel")}
								</Label>
								<Select
									value={effectiveThinking}
									disabled={isDsh}
									onValueChange={(value) => {
										setThinkingLevel(value === THINKING_INHERIT ? "" : value);
									}}
								>
									<SelectTrigger id="task-thinking" size="sm">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value={THINKING_INHERIT}>{t("automation.thinkingInherit")}</SelectItem>
										{THINKING_LEVELS.map((level) => (
											<SelectItem key={level.value} value={level.value}>
												{t(level.labelKey)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
						</div>

						<div className="flex flex-col gap-2">
							<Label className="text-caption font-medium">{t("automation.budgets")}</Label>
							<div className="grid grid-cols-2 gap-3 md:grid-cols-3">
								<div className="flex flex-col gap-1">
									<span className="text-micro text-muted-foreground">{t("automation.timeoutMinutes")}</span>
									<Input type="number" min="0" value={timeoutMinutes} onChange={(e) => setTimeoutMinutes(e.target.value)} placeholder={t("automation.unlimited")} size="sm" className="font-mono" />
								</div>
								<div className="flex flex-col gap-1">
									<span className="text-micro text-muted-foreground">{t("automation.maxTokens")}</span>
									<Input type="number" min="0" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} placeholder={t("automation.unlimited")} size="sm" className="font-mono" />
								</div>
								<div className="flex flex-col gap-1">
									<span className="text-micro text-muted-foreground">{t("automation.maxCostUsd")}</span>
									<Input type="number" step="0.01" min="0" value={maxCostUsd} onChange={(e) => setMaxCostUsd(e.target.value)} placeholder={t("automation.unlimited")} size="sm" className="font-mono" />
								</div>
							</div>
						</div>
					</div>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
				<div className="flex items-center gap-2">
					<Switch id="task-enabled" checked={enabled} onCheckedChange={setEnabled} />
					<Label htmlFor="task-enabled" className="cursor-pointer text-caption">
						{enabled ? t("automation.enabled") : t("automation.disabled")}
					</Label>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={isSubmitting}>
						{t("automation.cancel")}
					</Button>
					<Button type="button" variant="outline" size="sm" className="gap-1" disabled={isSubmitting || isPreviewingCron || !!cronError} onClick={() => void saveTask(true)}>
						<Play className="size-3.5" aria-hidden="true" />
						{t("automation.saveAndRun")}
					</Button>
					<Button type="submit" size="sm" loading={isSubmitting} aria-busy={isSubmitting} disabled={isSubmitting || isPreviewingCron || !!cronError}>
						{t("automation.saveTask")}
					</Button>
				</div>
			</div>

			{modelPickerOpen && (
				<ModelPicker
					models={models}
					report={report}
					loading={catalogLoading}
					refreshing={refreshing}
					onRefresh={() => reload(true)}
					current={selectedModel}
					favoriteModels={favoriteModels}
					recentProviders={recentProviders}
					providerOrder={providerOrder}
					hiddenProviders={hiddenProviders}
					onClose={() => setModelPickerOpen(false)}
					onPick={(model) => {
						setSelectedModel({ provider: model.provider, modelId: model.id });
						setModelPickerOpen(false);
					}}
					onToggleFavorite={(provider, modelId) => void toggleFavorite(provider, modelId)}
				/>
			)}
		</form>
	);
}
