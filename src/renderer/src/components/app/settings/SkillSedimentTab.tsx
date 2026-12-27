/**
 * 「技能沉淀」系统设置 tab：跨 pi / DSH / ACP 的可复用技能沉淀配置与提案收件箱。
 */

import { useEffect, useState } from "react";
import type { AppSettings } from "../../../../../shared/types";
import { createDefaultSkillSedimentSettings, SKILL_SEDIMENT_MIN_TOOL_CALLS_MAX, SKILL_SEDIMENT_MIN_TOOL_CALLS_MIN } from "../../../../../shared/types/skillSediment";
import { t } from "../../../i18n";
import { Input } from "../../ui-shadcn/input";
import { SkillSedimentInboxPanel } from "../../skills/SkillSedimentInboxPanel";
import { SettingsSection } from "./SettingsStorageTab";
import { SettingRow, SettingSwitchRow } from "./SettingRows";

type SkillSedimentTabProps = {
	draft: AppSettings;
	updateDraft: (patch: Partial<AppSettings>) => void;
	isDirty: (field: keyof AppSettings) => boolean;
};

export function SkillSedimentTab({ draft, updateDraft, isDirty }: SkillSedimentTabProps) {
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
			</SettingsSection>

			<SettingsSection id="settings-section-skillsediment-inbox" title={t("skillSediment.inbox.sectionTitle")} description={t("skillSediment.inbox.sectionDesc")} divided>
				<SkillSedimentInboxPanel hideSettings />
			</SettingsSection>
		</div>
	);
}
