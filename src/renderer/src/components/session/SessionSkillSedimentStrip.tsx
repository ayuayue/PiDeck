/**
 * 会话时间线底部非阻塞技能沉淀提示条：
 * 仅在当前会话有活跃提案时显示，严禁弹模态或抢占输入框焦点。
 */

import { useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Sparkles } from "lucide-react";
import { openSkillSedimentProposalPreviewAtom, skillSedimentProposalsAtom } from "../../atoms";
import { desktopApi, isLanWeb } from "../../desktopApi";
import { t, type TranslationKey } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { formatSkillSedimentError } from "../../utils/skillSedimentCapabilities";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { ComposerWidgetFrame } from "./ComposerWidgetLayout";

export function SessionSkillSedimentStrip(props: { sessionId: string }) {
	const proposals = useAtomValue(skillSedimentProposalsAtom);
	const openPreview = useSetAtom(openSkillSedimentProposalPreviewAtom);
	const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
	const [busy, setBusy] = useState(false);

	if (isLanWeb) return null;

	const proposal = proposals.find((item) => item.sessionId === props.sessionId && (item.status === "pending-brief" || item.status === "ready") && !hiddenIds.has(item.id));
	if (!proposal) return null;

	const handleDismiss = async () => {
		if (busy) return;
		setBusy(true);
		try {
			const res = await desktopApi.skillSediment.dismiss(proposal.id);
			if (!res.ok) {
				showNotice(
					formatSkillSedimentError(res.code, (key) => t(key as TranslationKey), res.detail),
					4000,
				);
				return;
			}
			showNotice(t("skillSediment.notice.dismissed"), 3000);
		} finally {
			setBusy(false);
		}
	};

	const handleDisableAuto = async () => {
		if (busy) return;
		setBusy(true);
		try {
			const current = await desktopApi.settings.get();
			await desktopApi.settings.update({
				skillSediment: {
					autoProposeEnabled: false,
					minToolCalls: current.skillSediment?.minToolCalls ?? 8,
					model: current.skillSediment?.model ?? null,
				},
			});
			setHiddenIds((prev) => new Set(prev).add(proposal.id));
			showNotice(t("skillSediment.strip.autoDisabled"), 3500);
		} catch {
			showNotice(t("skillSediment.error.generic"), 4000);
		} finally {
			setBusy(false);
		}
	};

	return (
		<ComposerWidgetFrame data-testid="session-skill-sediment-strip" aria-label={t("skillSediment.strip.aria")}>
			<div className="flex min-h-9 w-full items-center justify-between gap-2 px-3 py-1.5">
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<Sparkles size={14} className="shrink-0 text-primary" aria-hidden="true" />
					<Badge variant="outline" className="shrink-0 font-mono text-micro font-normal">
						{proposal.name}
					</Badge>
					<span className="min-w-0 truncate text-caption text-muted-foreground" title={proposal.reason}>
						{t("skillSediment.strip.label", { reason: proposal.reason })}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<Button type="button" size="xs" variant="secondary" disabled={busy} onClick={() => void openPreview(proposal)}>
						{t(proposal.draft ? "skillSediment.action.viewPreview" : "skillSediment.action.generatePreview")}
					</Button>
					<Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void handleDismiss()}>
						{t("skillSediment.action.dismiss")}
					</Button>
					<Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void handleDisableAuto()}>
						{t("skillSediment.strip.disableAuto")}
					</Button>
				</div>
			</div>
		</ComposerWidgetFrame>
	);
}
