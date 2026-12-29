import { X } from "lucide-react";
import type { ConfigPaneState } from "../../../ConfigModal";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";

export type SettingsModalHeaderProps = {
	isConfigPane: boolean;
	configPaneState: ConfigPaneState;
	settingsSaving: boolean;
	visionDraft: { saving: boolean; dirty: boolean; modelMissing: boolean };
	shortcutsInvalid: boolean;
	hasAnyDirtyChanges: boolean;
	onSaveConfig: () => void;
	onExportConfig: () => void;
	onImportConfig: () => void;
	onSaveAll: () => void;
	onCancelAll: () => void;
	onClose: () => void;
};

/** 设置页顶部标题栏与操作按钮组（配置管理分区与系统设置分区各自对应动作）。 */
export function SettingsModalHeader({ isConfigPane, configPaneState, settingsSaving, visionDraft, shortcutsInvalid, hasAnyDirtyChanges, onSaveConfig, onExportConfig, onImportConfig, onSaveAll, onCancelAll, onClose }: SettingsModalHeaderProps) {
	return (
		<header className="flex shrink-0 flex-row items-center justify-between border-b border-border/40 px-4 py-3">
			<h2 className="text-base font-semibold leading-none">{t("settings.title")}</h2>
			<div className="flex items-center gap-2">
				{isConfigPane ? (
					/* 配置管理分区：复用 ConfigPane ref handler 与上报状态 */
					<>
						<Button variant="default" size="sm" onClick={onSaveConfig} disabled={configPaneState.saving} title={configPaneState.hasDirty ? t("config.dirtyTooltip") : undefined}>
							{configPaneState.hasDirty && <span className="size-1.5 rounded-[2px] bg-warning" aria-hidden="true" />}
							{configPaneState.saving ? t("common.saving") : t("common.save")}
						</Button>
						<Button variant="outline" size="sm" onClick={onExportConfig} disabled={!configPaneState.exportImportAllowed} title={configPaneState.exportImportAllowed ? undefined : t("config.target.exportLocalOnly")}>
							{t("common.export")}
						</Button>
						{/* 导入与导出统一 outline 白底描边（与独立 ConfigModal 同款），避免一描边一填充的不一致 */}
						<Button variant="outline" size="sm" onClick={onImportConfig} disabled={!configPaneState.exportImportAllowed} title={configPaneState.exportImportAllowed ? undefined : t("config.target.exportLocalOnly")}>
							{t("common.import")}
						</Button>
					</>
				) : (
					/* 应用设置分区：保存常驻且不因「无修改」禁用（无修改也允许再次保存）；
					   视觉桥保存中禁用防重复提交；有未保存变更时显示「放弃更改」 */
					<>
						<Button
							variant="default"
							size="sm"
							onClick={onSaveAll}
							disabled={settingsSaving || visionDraft.saving || (visionDraft.dirty && visionDraft.modelMissing) || shortcutsInvalid}
							aria-busy={settingsSaving}
							// 视觉桥开启但未选模型时禁用保存：悬停说明原因（对应 visionDraft 的 modelRequired 提示）
							title={shortcutsInvalid ? t("settings.shortcuts.saveBlocked") : visionDraft.dirty && visionDraft.modelMissing ? t("settings.vision.modelRequired") : undefined}
						>
							{settingsSaving ? t("common.saving") : t("common.save")}
						</Button>
						{hasAnyDirtyChanges ? (
							/* 放弃更改用 outline（白底描边）而非灰底 secondary：与黑色主按钮形成
							   清晰的主次层级（shadcn dialog 的 confirm/cancel 惯例），避免一对按钮
								   都是灰色填充分不出哪个是提交。 */
							<Button variant="outline" size="sm" onClick={onCancelAll} disabled={settingsSaving || configPaneState.saving}>
								{t("common.cancel")}
							</Button>
						) : undefined}
					</>
				)}
				<Button variant="ghost" size="icon" aria-label={t("common.close")} title={settingsSaving || configPaneState.saving ? t("common.saving") : t("common.close")} disabled={settingsSaving || configPaneState.saving} onClick={onClose}>
					<X size={18} aria-hidden="true" />
				</Button>
			</div>
		</header>
	);
}
