/**
 * 「技能沉淀」系统设置 tab：跨 pi / DSH / ACP 的可复用技能沉淀配置与提案收件箱。
 */

import { useEffect, useRef, useState } from "react";
import type { AppSettings, AvailableModel, ModelListReport, Project } from "../../../../../shared/types";
import { createDefaultSkillSedimentSettings, SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN } from "../../../../../shared/types/skillSediment";
import { t } from "../../../i18n";
import { Input } from "../../ui-shadcn/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { ModelPicker } from "../../session/ComposerComponents";
import { SkillSedimentInboxPanel, SkillSedimentMemoryAction } from "../../skills/SkillSedimentInboxPanel";
import { SettingsSection } from "./SettingsStorageTab";
import { SettingRow, SettingsModelPickerControl, SettingSwitchRow } from "./SettingRows";

type SkillSedimentTabProps = {
	draft: AppSettings;
	updateDraft: (patch: Partial<AppSettings>) => void;
	isDirty: (field: keyof AppSettings) => boolean;
	models?: readonly AvailableModel[];
	modelsReport?: ModelListReport | null;
	modelsRefreshing?: boolean;
	onRefreshModels?: () => void;
	onToggleModelFavorite?: (provider: string, modelId: string) => void;
	projects?: readonly Project[];
	onSetProjectSkillSedimentAuto?: (project: Project, value: boolean | null) => Promise<void>;
	/** 已保存的全局默认开关：项目行「跟随全局（当前：X）」不能拿未保存草稿当生效值。 */
	savedGlobalDefault?: boolean;
};

export function SkillSedimentTab({ draft, updateDraft, isDirty, models = [], modelsReport = null, modelsRefreshing = false, onRefreshModels, onToggleModelFavorite, projects = [], onSetProjectSkillSedimentAuto, savedGlobalDefault }: SkillSedimentTabProps) {
	const current = draft.skillSediment ?? createDefaultSkillSedimentSettings();
	const [minToolsInput, setMinToolsInput] = useState(String(current.minToolCalls));
	const [pickerOpen, setPickerOpen] = useState(false);
	const [pendingProjectIds, setPendingProjectIds] = useState<ReadonlySet<string>>(() => new Set());
	const projectWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
	const globalDefault = savedGlobalDefault ?? current.autoProposeEnabled === true;
	const updateProjectOverride = (project: Project, next: string) => {
		if (!onSetProjectSkillSedimentAuto) return;
		const value = next === "follow" ? null : next === "on";
		setPendingProjectIds((prev) => new Set(prev).add(project.id));
		projectWriteQueueRef.current = projectWriteQueueRef.current.then(async () => {
			try {
				await onSetProjectSkillSedimentAuto(project, value);
			} catch {
				// 失败提示由 action hook 统一 toast，这里只保证队列继续。
			} finally {
				setPendingProjectIds((prev) => {
					const nextPending = new Set(prev);
					nextPending.delete(project.id);
					return nextPending;
				});
			}
		});
	};

	useEffect(() => {
		setMinToolsInput(String(current.minToolCalls));
	}, [current.minToolCalls]);

	const commitMinTools = (raw: string) => {
		const parsed = Number.parseInt(raw, 10);
		const clamped = Number.isFinite(parsed) ? Math.min(SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, Math.max(SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN, parsed)) : current.minToolCalls;
		setMinToolsInput(String(clamped));
		if (clamped !== current.minToolCalls) {
			updateDraft({ skillSediment: { ...current, minToolCalls: clamped } });
		}
	};

	return (
		<div className="flex flex-col">
			<SettingsSection id="settings-section-skillsediment-inbox" title={t("skillSediment.inbox.sectionTitle")} action={<SkillSedimentMemoryAction />}>
				<SkillSedimentInboxPanel />
			</SettingsSection>
			<SettingsSection id="settings-section-skillsediment-settings" title={t("skillSediment.settings.sectionTitle")} description={t("skillSediment.settings.sectionDesc")} divided>
				<SettingSwitchRow
					anchor="skillsediment-auto"
					title={t("skillSediment.settings.autoTitle")}
					description={t("skillSediment.settings.autoDesc")}
					checked={current.autoProposeEnabled}
					dirty={isDirty("skillSediment")}
					onChange={(checked) => updateDraft({ skillSediment: { ...current, autoProposeEnabled: checked } })}
				/>
				<SettingRow anchor="skillsediment-min-tools" title={t("skillSediment.settings.minToolsLabel")} description={t("skillSediment.settings.minToolsDesc")}>
					<Input
						type="number"
						min={SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN}
						max={SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX}
						value={minToolsInput}
						aria-label={t("skillSediment.settings.minToolsLabel")}
						onChange={(e) => {
							setMinToolsInput(e.target.value);
							const parsed = Number.parseInt(e.target.value, 10);
							if (Number.isFinite(parsed) && parsed >= SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN && parsed <= SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX) {
								updateDraft({ skillSediment: { ...current, minToolCalls: parsed } });
							}
						}}
						onBlur={(e) => commitMinTools(e.target.value)}
						className="h-8 w-24 font-mono text-control tabular-nums"
					/>
				</SettingRow>
				<SettingRow anchor="skillsediment-model" title={t("skillSediment.settings.modelLabel")} description={t("skillSediment.settings.modelDesc")}>
					<SettingsModelPickerControl value={current.model ? `${current.model.provider}/${current.model.modelId}` : ""} placeholder={t("skillSediment.settings.modelDefault")} onOpen={() => setPickerOpen(true)} onClear={() => updateDraft({ skillSediment: { ...current, model: null } })} />
				</SettingRow>
			</SettingsSection>
			{pickerOpen && (
				<ModelPicker
					models={[...models]}
					report={modelsReport}
					refreshing={modelsRefreshing}
					onRefresh={onRefreshModels}
					current={current.model ?? undefined}
					favoriteModels={draft.favoriteModels ?? []}
					onToggleFavorite={onToggleModelFavorite}
					onPick={(model) => {
						updateDraft({ skillSediment: { ...current, model: { provider: model.provider, modelId: model.id } } });
						setPickerOpen(false);
					}}
					onClose={() => setPickerOpen(false)}
				/>
			)}

			{projects.length > 0 && (
				<SettingsSection id="settings-section-skillsediment-projects" title={t("skillSediment.settings.projectOverridesTitle")} description={t("skillSediment.settings.projectOverridesDesc")} divided>
					{projects.map((project) => {
						const value = project.skillSedimentAuto === true ? "on" : project.skillSedimentAuto === false ? "off" : "follow";
						const globalState = t(globalDefault ? "skillSediment.settings.projectOn" : "skillSediment.settings.projectOff");
						const parentId = "worktreeParentId" in project ? project.worktreeParentId : undefined;
						const parent = parentId ? projects.find((candidate) => candidate.id === parentId) : undefined;
						const isWorktreeChild = Boolean(parentId);
						return (
							<SettingRow key={project.id} title={<span>{parent ? `${project.name} · ${parent.name}` : project.name}</span>} alignEnd={false}>
								<Select value={value} disabled={!onSetProjectSkillSedimentAuto || pendingProjectIds.has(project.id)} onValueChange={(next) => updateProjectOverride(project, next)}>
									<SelectTrigger size="sm" className="w-full" aria-label={project.name}>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="follow">{isWorktreeChild ? t("skillSediment.settings.projectFollowParent") : t("skillSediment.settings.projectFollowGlobal", { state: globalState })}</SelectItem>
										<SelectItem value="on">{t("skillSediment.settings.projectOn")}</SelectItem>
										<SelectItem value="off">{t("skillSediment.settings.projectOff")}</SelectItem>
									</SelectContent>
								</Select>
							</SettingRow>
						);
					})}
				</SettingsSection>
			)}
		</div>
	);
}
