import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { Sliders } from "lucide-react";
import { automationSettingsAtom } from "../../atoms/automation-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { Button } from "../ui-shadcn/button";
import { Input } from "../ui-shadcn/input";
import { Label } from "../ui-shadcn/label";
import { Switch } from "../ui-shadcn/switch";

/**
 * 定时任务全局偏好设置（无异常静默、并发执行数与运行历史保留条数）。
 */
export function AutomationSettingsTab() {
	const currentSettings = useAtomValue(automationSettingsAtom);

	const [maxConcurrentRuns, setMaxConcurrentRuns] = useState<string>(String(currentSettings.maxConcurrentRuns ?? 1));
	const [historyLimit, setHistoryLimit] = useState<string>(String(currentSettings.historyLimit ?? 200));
	const [quietWhenClean, setQuietWhenClean] = useState<boolean>(currentSettings.quietWhenClean ?? true);
	const [isSaving, setIsSaving] = useState(false);

	// 初始快照异步到达或设置在其他位置更新时同步表单态，避免用默认值覆写已持久化配置。
	useEffect(() => {
		setMaxConcurrentRuns(String(currentSettings.maxConcurrentRuns ?? 1));
		setHistoryLimit(String(currentSettings.historyLimit ?? 200));
		setQuietWhenClean(currentSettings.quietWhenClean ?? true);
	}, [currentSettings.maxConcurrentRuns, currentSettings.historyLimit, currentSettings.quietWhenClean]);

	const handleSave = async (e: React.FormEvent) => {
		e.preventDefault();
		if (isSaving) return;
		setIsSaving(true);
		try {
			const parsedConcurrent = Number(maxConcurrentRuns);
			const parsedHistory = Number(historyLimit);
			const saved = await desktopApi.automation.updateSettings({
				maxConcurrentRuns: Math.max(1, Math.min(8, Number.isFinite(parsedConcurrent) && parsedConcurrent > 0 ? Math.floor(parsedConcurrent) : 1)),
				historyLimit: Math.max(20, Math.min(2000, Number.isFinite(parsedHistory) && parsedHistory > 0 ? Math.floor(parsedHistory) : 200)),
				quietWhenClean,
			});
			if (saved) {
				setMaxConcurrentRuns(String(saved.maxConcurrentRuns));
				setHistoryLimit(String(saved.historyLimit));
				setQuietWhenClean(saved.quietWhenClean ?? true);
			}
			showNotice(t("automation.settingsSaved"), 2000);
		} catch (error) {
			showNotice(error instanceof Error ? error.message : String(error), 3000);
		} finally {
			setIsSaving(false);
		}
	};

	return (
		<form onSubmit={handleSave} className="flex max-w-xl flex-col gap-4 py-1">
			<div className="flex items-center gap-2 text-control font-semibold text-foreground">
				<Sliders className="size-4 text-muted-foreground" aria-hidden="true" />
				{t("automation.settingsTab")}
			</div>

			<div className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-bg-panel p-4">
				<div className="flex items-center justify-between gap-4">
					<div className="flex flex-col gap-1">
						<Label htmlFor="automation-quiet-clean" className="cursor-pointer text-control font-medium text-foreground">
							{t("automation.quietWhenClean")}
						</Label>
						<span className="text-caption text-text-tertiary">{t("automation.quietWhenCleanDesc")}</span>
					</div>
					<Switch id="automation-quiet-clean" checked={quietWhenClean} onCheckedChange={setQuietWhenClean} />
				</div>

				<div className="flex items-center justify-between gap-4 border-t border-border-subtle pt-3">
					<div className="flex flex-col gap-1">
						<Label htmlFor="automation-max-concurrent" className="text-control font-medium text-foreground">
							{t("automation.maxConcurrentRuns")}
						</Label>
						<span className="text-caption text-text-tertiary">{t("automation.maxConcurrentRunsDesc")}</span>
					</div>
					<Input id="automation-max-concurrent" type="number" min="1" max="8" size="sm" value={maxConcurrentRuns} onChange={(e) => setMaxConcurrentRuns(e.target.value)} className="w-24 shrink-0 font-mono" />
				</div>

				<div className="flex items-center justify-between gap-4 border-t border-border-subtle pt-3">
					<div className="flex flex-col gap-1">
						<Label htmlFor="automation-history-limit" className="text-control font-medium text-foreground">
							{t("automation.historyLimit")}
						</Label>
						<span className="text-caption text-text-tertiary">{t("automation.historyLimitDesc")}</span>
					</div>
					<Input id="automation-history-limit" type="number" min="20" max="2000" size="sm" value={historyLimit} onChange={(e) => setHistoryLimit(e.target.value)} className="w-24 shrink-0 font-mono" />
				</div>
			</div>

			<p className="text-caption text-text-tertiary">{t("automation.chatCreationHint")}</p>

			<div className="flex justify-end">
				<Button type="submit" size="sm" loading={isSaving} disabled={isSaving}>
					{t("common.save")}
				</Button>
			</div>
		</form>
	);
}
