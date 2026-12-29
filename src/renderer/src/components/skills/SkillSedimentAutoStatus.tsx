import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { RotateCcw, Volume2 } from "lucide-react";
import { skillSedimentStatusAtom } from "../../atoms/skill-sediment-atoms";
import { desktopApi } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { formatSkillSedimentError } from "../../utils/skillSedimentCapabilities";
import { Button } from "../ui-shadcn/button";

/** 频控属于自动发现，不混入提案列表。冷却、静音、拒绝指纹相互独立。 */
export function SkillSedimentAutoStatus() {
	const status = useAtomValue(skillSedimentStatusAtom);
	const [busy, setBusy] = useState<"cooldown" | "unmute" | null>(null),
		[now, setNow] = useState(Date.now);
	useEffect(() => {
		if (status.cooldownUntil <= Date.now()) return;
		const id = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(id);
	}, [status.cooldownUntil]);
	const cooling = status.cooldownUntil > Math.max(now, Date.now());
	const reset = async (action: "cooldown" | "unmute") => {
		if (busy) return;
		setBusy(action);
		try {
			const result = action === "cooldown" ? await desktopApi.skillSediment.resetCooldown() : await desktopApi.skillSediment.unmuteAll();
			if (!result.ok) {
				showNotice(
					formatSkillSedimentError(result.code, (key) => t(key as TranslationKey), result.detail),
					4000,
				);
				return;
			}
			showNotice(t(action === "cooldown" ? "skillSediment.notice.cooldownReset" : "skillSediment.notice.unmutedAll"), 3000);
		} catch {
			showNotice(t("skillSediment.error.generic"), 4000);
		} finally {
			setBusy(null);
		}
	};
	return (
		<div className="flex flex-wrap items-start justify-between gap-3 border-t border-border-subtle pt-3">
			<details className="min-w-0 flex-[1_1_260px] text-caption text-muted-foreground">
				<summary className="w-fit max-w-full cursor-pointer rounded-sm text-control focus-visible:outline-2 focus-visible:outline-ring">
					{t("skillSediment.autoStatus.title")} · {t(status.running ? "skillSediment.status.running" : status.autoProposeEnabled ? "skillSediment.autoStatus.on" : "skillSediment.autoStatus.off")}
					{status.mutedSessionCount > 0 ? <span> · {t("skillSediment.autoStatus.muted", { count: status.mutedSessionCount })}</span> : null}
				</summary>
				<div className="mt-2 space-y-2 leading-relaxed [overflow-wrap:anywhere]">
					<p>{t("skillSediment.autoStatus.hint")}</p>
					{status.lastSkipReason ? <p>{t("skillSediment.status.lastSkip", { reason: status.lastSkipReason })}</p> : null}
					{status.lastRunAt ? <p>{t("skillSediment.autoStatus.lastRun", { time: new Date(status.lastRunAt).toLocaleString() })}</p> : null}
				</div>
			</details>
			<div className="flex max-w-full flex-wrap items-center gap-2 text-caption text-muted-foreground">
				{cooling ? <span>{t("skillSediment.status.cooldownUntil", { time: new Date(status.cooldownUntil).toLocaleString() })}</span> : null}
				{cooling || status.consecutiveDismisses > 0 ? (
					<Button type="button" variant="ghost" size="sm" disabled={busy !== null} loading={busy === "cooldown"} onClick={() => void reset("cooldown")}>
						<RotateCcw className="size-3" aria-hidden="true" />
						{t("skillSediment.action.resetCooldown")}
					</Button>
				) : null}
				{status.mutedSessionCount > 0 ? (
					<Button type="button" variant="ghost" size="sm" disabled={busy !== null} loading={busy === "unmute"} onClick={() => void reset("unmute")}>
						<Volume2 className="size-3" aria-hidden="true" />
						{t("skillSediment.action.unmuteAll")}
					</Button>
				) : null}
			</div>
		</div>
	);
}
