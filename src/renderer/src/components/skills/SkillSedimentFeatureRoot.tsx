/**
 * 技能沉淀全局挂载根：
 * - 托管 Preview/Approval 弹窗；
 * - 订阅 skill-sediment:changed，收到新提案时仅弹非阻塞 toast（不弹模态打断会话）。
 */

import { useEffect } from "react";
import { useStore } from "jotai";
import { skillSedimentPreviewDialogAtom } from "../../atoms/skill-sediment-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { SkillSedimentPreviewDialog } from "./SkillSedimentPreviewDialog";

export function SkillSedimentFeatureRoot() {
	const store = useStore();
	useEffect(() => {
		return desktopApi.skillSediment.onChanged((event) => {
			if (event.reason === "proposal-created" && store.get(skillSedimentPreviewDialogAtom)?.sessionId !== event.sessionId) {
				showNotice(t("skillSediment.notice.proposalCreated"), 5000);
			}
		});
	}, [store]);

	return <SkillSedimentPreviewDialog />;
}
