import { useEffect, useState } from "react";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { Switch } from "../../ui-shadcn/switch";

export function AcpDiscoveredSessionsSetting() {
	const [enabled, setEnabled] = useState<boolean | undefined>();
	useEffect(() => {
		let cancelled = false;
		void desktopApi.settings
			.get()
			.then((settings) => {
				if (!cancelled) setEnabled(settings.acpShowDiscoveredSessions === true);
			})
			.catch(() => {
				if (!cancelled) setEnabled(false);
			});
		return () => {
			cancelled = true;
		};
	}, []);
	async function toggle(next: boolean) {
		setEnabled(next);
		try {
			await desktopApi.settings.update({ acpShowDiscoveredSessions: next });
			window.dispatchEvent(new CustomEvent("pideck-acp-visibility-changed", { detail: { enabled: next } }));
		} catch {
			setEnabled(!next);
		}
	}
	return (
		<div className="flex items-center justify-between gap-3 pt-2">
			<div className="min-w-0">
				<p className="text-sm">{t("acp.showDiscoveredSessions")}</p>
				<p className="text-caption text-muted-foreground">{t("acp.showDiscoveredSessionsHint")}</p>
			</div>
			<Switch checked={enabled === true} disabled={enabled === undefined} onCheckedChange={(checked) => void toggle(checked)} aria-label={t("acp.showDiscoveredSessions")} />
		</div>
	);
}
