/**
 * 「技能沉淀」系统设置 tab：跨 pi / DSH / ACP 的可复用技能沉淀配置与提案收件箱。
 */

import { useEffect, useState } from "react";
import type { AppSettings, AvailableModel } from "../../../../../shared/types";
import { createDefaultSkillSedimentSettings, SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN } from "../../../../../shared/types/skillSediment";
import { t } from "../../../i18n";
import { Input } from "../../ui-shadcn/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { SkillSedimentInboxPanel } from "../../skills/SkillSedimentInboxPanel";
import { SettingsSection } from "./SettingsStorageTab";
import { SettingRow, SettingSwitchRow } from "./SettingRows";

const DEFAULT_MODEL_VALUE = "__default__";

type SkillSedimentTabProps = {
	draft: AppSettings;
	updateDraft: (patch: Partial<AppSettings>) => void;
	isDirty: (field: keyof AppSettings) => boolean;
	models?: readonly AvailableModel[];
};

function encodeModelValue(provider: string, modelId: string): string {
	return `${provider}\0${modelId}`;
}

export function SkillSedimentTab({ draft, updateDraft, isDirty, models = [] }: SkillSedimentTabProps) {
	const current = draft.skillSediment ?? createDefaultSkillSedimentSettings();
	const [minToolsInput, setMinToolsInput] = useState(String(current.minToolCalls));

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

	const selectedModelValue = current.model ? encodeModelValue(current.model.provider, current.model.modelId) : DEFAULT_MODEL_VALUE;
	const hasCurrentInList = !current.model || models.some((m) => m.provider === current.model?.provider && m.id === current.model?.modelId);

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
				<SettingRow anchor="skillsediment-model" title={t("skillSediment.settings.modelLabel")} description={t("skillSediment.settings.modelDesc")} alignEnd={false}>
					<Select
						value={selectedModelValue}
						onValueChange={(value) => {
							if (value === DEFAULT_MODEL_VALUE) {
								updateDraft({ skillSediment: { ...current, model: null } });
								return;
							}
							const sep = value.indexOf("\0");
							if (sep <= 0) return;
							updateDraft({ skillSediment: { ...current, model: { provider: value.slice(0, sep), modelId: value.slice(sep + 1) } } });
						}}
					>
						<SelectTrigger className="h-8 w-full" aria-label={t("skillSediment.settings.modelLabel")}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={DEFAULT_MODEL_VALUE}>{t("skillSediment.settings.modelDefault")}</SelectItem>
							{!hasCurrentInList && current.model ? <SelectItem value={encodeModelValue(current.model.provider, current.model.modelId)}>{`${current.model.provider}/${current.model.modelId}`}</SelectItem> : null}
							{models.map((model) => {
								const val = encodeModelValue(model.provider, model.id);
								return (
									<SelectItem key={val} value={val}>
										{`${model.provider}/${model.id}`}
									</SelectItem>
								);
							})}
						</SelectContent>
					</Select>
				</SettingRow>
			</SettingsSection>

			<SettingsSection id="settings-section-skillsediment-inbox" title={t("skillSediment.inbox.sectionTitle")} description={t("skillSediment.inbox.sectionDesc")} divided>
				<SkillSedimentInboxPanel hideSettings />
			</SettingsSection>
		</div>
	);
}
