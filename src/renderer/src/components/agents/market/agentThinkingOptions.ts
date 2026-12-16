import { AGENT_PROFILE_THINKING_LEVELS, type AgentThinkingLevel } from "../../../../../shared/types/agentProfile";
import { t, type TranslationKey } from "../../../i18n";

/**
 * Radix SelectItem 禁止 value=""：用哨兵承接「跟随默认（undefined）」，
 * 选中哨兵时提交 undefined（主进程按删除 thinkingLevel 字段处理）。
 */
export const FOLLOW_DEFAULT_THINKING_VALUE = "follow-default";

/** 思考强度展示文案复用会话底栏的 `thinking.levelLabel.*`。 */
export const AGENT_THINKING_LABEL_KEYS: Record<AgentThinkingLevel, TranslationKey> = {
	off: "thinking.levelLabel.off",
	minimal: "thinking.levelLabel.minimal",
	low: "thinking.levelLabel.low",
	medium: "thinking.levelLabel.medium",
	high: "thinking.levelLabel.high",
	xhigh: "thinking.levelLabel.xhigh",
	max: "thinking.levelLabel.max",
};

/** Select 的 value 是 string：只接受规范档位枚举，不写 as 强转。 */
export function isAgentThinkingLevel(value: string): value is AgentThinkingLevel {
	return AGENT_PROFILE_THINKING_LEVELS.some((level) => level === value);
}

/** 思考强度标签：undefined = 跟随默认（编辑器、详情面板与 Web 端共用）。 */
export function agentThinkingLevelLabel(level: AgentThinkingLevel | undefined): string {
	return level && isAgentThinkingLevel(level) ? t(AGENT_THINKING_LABEL_KEYS[level]) : t("agentMarket.thinkingFollow");
}
