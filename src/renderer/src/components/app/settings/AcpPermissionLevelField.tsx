/**
 * 工具行的「权限档」选择器 + 该档下发方式说明。
 *
 * 从 AcpToolsTab 抽出（巨文件只准降不准升）。这里只表达**意图**（归一档位），
 * 「这条工具怎么兑现」全部来自 `acpPermissionDelivery`（声明表 + 降级矩阵）：
 * 硬编码某个 CLI 的 flag 或取值是最容易过时的一种写法，UI 里一律不做。
 */
import { ACP_PERMISSION_LEVELS, acpPermissionDelivery, isAcpAutoApproveLevel, resolveAcpPermissionAgent, type AcpPermissionLevel } from "../../../../../shared/acpPermissionLevels";
import { t } from "../../../i18n";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";

/** 「跟随 agent」在下拉里的占位值：Radix Select 不接受空串作为 item value。 */
const FOLLOW_AGENT_VALUE = "follow-agent";

/** 档位显示名（三份词典，JSX 不写死文案）。 */
const PERMISSION_LEVEL_LABEL_KEYS: Record<AcpPermissionLevel, "acp.permissionLevelReadOnly" | "acp.permissionLevelAsk" | "acp.permissionLevelAcceptEdits" | "acp.permissionLevelAuto" | "acp.permissionLevelBypass"> = {
	"read-only": "acp.permissionLevelReadOnly",
	ask: "acp.permissionLevelAsk",
	"accept-edits": "acp.permissionLevelAcceptEdits",
	auto: "acp.permissionLevelAuto",
	bypass: "acp.permissionLevelBypass",
};

/** 一档在该工具上的下发方式说明。 */
function permissionDeliveryText(tool: { command: string; args: string[]; protocol?: string }, level: AcpPermissionLevel): string {
	const agent = resolveAcpPermissionAgent(tool);
	const delivery = acpPermissionDelivery(agent, level);
	if (delivery.kind === "option") return t("acp.permissionLevelDeliveryOption", { value: delivery.value });
	if (delivery.kind === "flag") {
		const args = delivery.args.join(" ");
		// 全放行档的 flag：不写参数也能兑现（PiDeck 在审批时就地放行），文案必须说出来，
		// 否则用户会以为“只能改启动参数”，明明已经是零确认了还去改配置。
		return isAcpAutoApproveLevel(level) ? t("acp.permissionLevelDeliveryFlagFallback", { args }) : t("acp.permissionLevelDeliveryFlag", { args });
	}
	if (delivery.kind === "client-auto-approve") return t("acp.permissionLevelDeliveryAutoApprove");
	return agent === "unknown" ? t("acp.permissionLevelDeliveryUnverified") : t("acp.permissionLevelDeliveryUnsupported");
}

export function AcpPermissionLevelField(props: { tool: { command: string; args: string[]; protocol?: string }; value?: AcpPermissionLevel; onChange: (level: AcpPermissionLevel | undefined) => void }) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<span className="text-micro text-muted-foreground">{t("acp.permissionLevelLabel")}</span>
			<Select value={props.value ?? FOLLOW_AGENT_VALUE} onValueChange={(value) => props.onChange(value === FOLLOW_AGENT_VALUE ? undefined : (value as AcpPermissionLevel))}>
				<SelectTrigger className="w-full" aria-label={t("acp.permissionLevelLabel")}>
					<SelectValue>{props.value ? t(PERMISSION_LEVEL_LABEL_KEYS[props.value]) : t("acp.permissionLevelFollowAgent")}</SelectValue>
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={FOLLOW_AGENT_VALUE}>{t("acp.permissionLevelFollowAgent")}</SelectItem>
					{ACP_PERMISSION_LEVELS.map((level) => (
						<SelectItem key={level} value={level}>
							<span className="flex min-w-0 flex-col">
								<span>{t(PERMISSION_LEVEL_LABEL_KEYS[level])}</span>
								<span className="text-micro text-muted-foreground">{permissionDeliveryText(props.tool, level)}</span>
							</span>
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<span className="text-micro text-muted-foreground/80">{props.value ? permissionDeliveryText(props.tool, props.value) : t("acp.permissionLevelHint")}</span>
		</div>
	);
}
