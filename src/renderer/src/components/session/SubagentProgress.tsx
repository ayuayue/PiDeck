import { parseSubagentActivity } from "../../../../shared/subagentActivity";
import { t } from "../../i18n";

/** 前台工具和后台子代理的折叠行共用同一摘要；窄栏优先显示当前工具。 */
export function SubagentProgress({ activity }: { activity: unknown }) {
	const progress = parseSubagentActivity(activity);
	if (!progress) return null;
	const { currentTool, turnCount, toolCount } = progress;
	const label = [currentTool, turnCount !== undefined && t("session.trajectory.turns", { count: turnCount }), toolCount !== undefined && t("sessionSubagents.detailToolUses", { count: toolCount })].filter(Boolean).join(" · ");
	return (
		<span className="min-w-0 truncate text-chat-detail tabular-nums text-text-secondary" title={label}>
			{label}
		</span>
	);
}
