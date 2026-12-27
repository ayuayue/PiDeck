/**
 * 设置一级 Tab「文件图标」：与「外观设置」平级独立成项，专门承载文件图标主题、大小档位与第三方图标包导入。
 */
import type { AppSettings } from "../../../../../shared/types";
import { t } from "../../../i18n";
import { SettingsSection } from "./SettingsStorageTab";
import { FileIconThemeSettings } from "./FileIconThemeSettings";

export function FileIconTab(props: { draft: AppSettings; updateDraft: (patch: Partial<AppSettings>) => void; isDirty: (field: keyof AppSettings) => boolean }) {
	return (
		<SettingsSection title={t("settings.tabs.fileIcons")}>
			<FileIconThemeSettings draft={props.draft} updateDraft={props.updateDraft} isDirty={props.isDirty} />
		</SettingsSection>
	);
}
