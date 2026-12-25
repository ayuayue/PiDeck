import { useEffect, useRef, useState } from "react";
import type { AppSettings } from "../../../../../shared/types";
import { isSessionAutoArchivePresetDays, parseSessionAutoArchiveDays, SESSION_AUTO_ARCHIVE_DEFAULT_DAYS, SESSION_AUTO_ARCHIVE_MAX_DAYS, SESSION_AUTO_ARCHIVE_MIN_DAYS, SESSION_AUTO_ARCHIVE_PRESET_DAYS } from "../../../../../shared/types/sessionAutoArchive";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { Input } from "../../ui-shadcn/input";
import { DirtyMarker, SettingRow, SettingSwitchRow } from "./SettingRows";
import { SettingsSection } from "./SettingsStorageTab";

type SessionAutoArchiveSectionProps = {
	draft: AppSettings;
	updateDraft: (patch: Partial<AppSettings>) => void;
	isDirty: (field: keyof AppSettings) => boolean;
};

/** 闲置会话自动归档设置区：默认关闭，支持 3/7/14/30 天预设或 1–365 天自定义。 */
export function SessionAutoArchiveSection({ draft, updateDraft, isDirty }: SessionAutoArchiveSectionProps) {
	const enabled = draft.sessionAutoArchiveEnabled ?? false;
	const savedDays = parseSessionAutoArchiveDays(draft.sessionAutoArchiveOlderThanDays) ?? SESSION_AUTO_ARCHIVE_DEFAULT_DAYS;
	const [customMode, setCustomMode] = useState(() => !isSessionAutoArchivePresetDays(savedDays));
	const [customInput, setCustomInput] = useState(() => String(savedDays));
	const [daysInvalid, setDaysInvalid] = useState(false);
	const lastLocalDaysRef = useRef(savedDays);

	useEffect(() => {
		const changedExternally = savedDays !== lastLocalDaysRef.current;
		lastLocalDaysRef.current = savedDays;
		if (changedExternally) setCustomMode(!isSessionAutoArchivePresetDays(savedDays));
		if (!daysInvalid) setCustomInput(String(savedDays));
	}, [savedDays, daysInvalid]);

	const selectPreset = (days: number) => {
		lastLocalDaysRef.current = days;
		setCustomMode(false);
		setCustomInput(String(days));
		setDaysInvalid(false);
		updateDraft({ sessionAutoArchiveOlderThanDays: days });
	};

	const selectCustom = () => {
		setCustomMode(true);
		setCustomInput(String(savedDays));
		setDaysInvalid(false);
	};

	const handleCustomChange = (raw: string) => {
		setCustomInput(raw);
		const trimmed = raw.trim();
		const parsed = trimmed === "" ? undefined : parseSessionAutoArchiveDays(Number(trimmed));
		if (parsed === undefined) {
			setDaysInvalid(true);
			lastLocalDaysRef.current = SESSION_AUTO_ARCHIVE_DEFAULT_DAYS;
			// 非法值即时回退默认值到草稿，确保未失焦直接保存也不会落入非法阈值。
			updateDraft({ sessionAutoArchiveOlderThanDays: SESSION_AUTO_ARCHIVE_DEFAULT_DAYS });
			return;
		}
		setDaysInvalid(false);
		lastLocalDaysRef.current = parsed;
		updateDraft({ sessionAutoArchiveOlderThanDays: parsed });
	};

	const handleCustomBlur = () => {
		if (!daysInvalid) return;
		setCustomInput(String(SESSION_AUTO_ARCHIVE_DEFAULT_DAYS));
		setDaysInvalid(false);
	};

	return (
		<SettingsSection id="settings-section-common-session-auto-archive" title={t("settings.sessionAutoArchiveSection")} description={t("settings.sessionAutoArchiveSectionDesc")}>
			<SettingSwitchRow anchor="common-session-auto-archive-enabled" title={t("settings.sessionAutoArchiveEnabled")} description={t("settings.sessionAutoArchiveEnabledDesc")} checked={enabled} dirty={isDirty("sessionAutoArchiveEnabled")} onChange={(checked) => updateDraft({ sessionAutoArchiveEnabled: checked })} />
			<SettingRow
				stacked
				anchor="common-session-auto-archive-days"
				title={
					<span className="inline-flex items-center gap-1">
						<DirtyMarker dirty={isDirty("sessionAutoArchiveOlderThanDays")} label={t("settings.sessionAutoArchiveOlderThanDays")} />
						{t("settings.sessionAutoArchiveOlderThanDays")}
					</span>
				}
				description={t("settings.sessionAutoArchiveOlderThanDaysDesc")}
			>
				<div className="flex flex-wrap items-center gap-2 pt-1">
					{SESSION_AUTO_ARCHIVE_PRESET_DAYS.map((days) => {
						const active = !customMode && savedDays === days;
						return (
							<Button key={days} type="button" size="sm" variant={active ? "secondary" : "outline"} aria-pressed={active} disabled={!enabled} onClick={() => selectPreset(days)}>
								{t("settings.sessionAutoArchivePresetDays", { days })}
							</Button>
						);
					})}
					<Button type="button" size="sm" variant={customMode ? "secondary" : "outline"} aria-pressed={customMode} disabled={!enabled} onClick={selectCustom}>
						{t("settings.sessionAutoArchiveCustom")}
					</Button>
				</div>
				{customMode && (
					<div className="mt-2 flex flex-wrap items-center gap-2">
						<Input
							type="number"
							min={SESSION_AUTO_ARCHIVE_MIN_DAYS}
							max={SESSION_AUTO_ARCHIVE_MAX_DAYS}
							step={1}
							className="w-24"
							value={customInput}
							disabled={!enabled}
							aria-label={t("settings.sessionAutoArchiveOlderThanDays")}
							aria-invalid={daysInvalid || undefined}
							onChange={(event) => handleCustomChange(event.target.value)}
							onBlur={handleCustomBlur}
						/>
						<span className="shrink-0 text-sm text-muted-foreground tabular-nums">{t("settings.sessionAutoArchiveDaysUnit")}</span>
						{daysInvalid && (
							<span className="text-xs text-destructive" role="alert">
								{t("settings.sessionAutoArchiveDaysInvalid", { min: SESSION_AUTO_ARCHIVE_MIN_DAYS, max: SESSION_AUTO_ARCHIVE_MAX_DAYS, fallback: SESSION_AUTO_ARCHIVE_DEFAULT_DAYS })}
							</span>
						)}
					</div>
				)}
			</SettingRow>
			<SettingSwitchRow
				anchor="common-session-auto-archive-exclude-pinned"
				title={t("settings.sessionAutoArchiveExcludePinned")}
				description={t("settings.sessionAutoArchiveExcludePinnedDesc")}
				checked={draft.sessionAutoArchiveExcludePinned ?? true}
				disabled={!enabled}
				dirty={isDirty("sessionAutoArchiveExcludePinned")}
				onChange={(checked) => updateDraft({ sessionAutoArchiveExcludePinned: checked })}
			/>
		</SettingsSection>
	);
}
