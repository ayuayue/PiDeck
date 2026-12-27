/**
 * 「技能沉淀」系统设置 tab：跨 pi / DSH / ACP 的可复用技能沉淀配置与提案收件箱。
 */

import { useEffect, useState } from "react";
import type { AppSettings, AvailableModel, ModelListReport } from "../../../../../shared/types";
import { createDefaultSkillSedimentSettings, SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN } from "../../../../../shared/types/skillSediment";
import { t } from "../../../i18n";
import { Input } from "../../ui-shadcn/input";
import { ModelPicker } from "../../session/ComposerComponents";
import { SkillSedimentInboxPanel } from "../../skills/SkillSedimentInboxPanel";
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
};

export function SkillSedimentTab({ draft, updateDraft, isDirty, models = [], modelsReport = null, modelsRefreshing = false, onRefreshModels, onToggleModelFavorite }: SkillSedimentTabProps) {
	const current = draft.skillSediment ?? createDefaultSkillSedimentSettings();
	const [minToolsInput, setMinToolsInput] = useState(String(current.minToolCalls));
	const [pickerOpen, setPickerOpen] = useState(false);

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
			<SettingsSection id="settings-section-skillsediment-settings" title={t("skillSediment.settings.sectionTitle")} description={t("skillSediment.settings.sectionDesc")}>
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

			<SettingsSection id="settings-section-skillsediment-inbox" title={t("skillSediment.inbox.sectionTitle")} description={t("skillSediment.inbox.sectionDesc")} divided>
				<SkillSedimentInboxPanel />
			</SettingsSection>
		</div>
	);
}
