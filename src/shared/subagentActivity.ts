import type { PiSubagentActivity } from "./types/subagents";

/** 未上报与尚未调用（0）在折叠行需要区分。 */
function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** 只投影折叠行使用的三个字段，不复制参数、近期输出等大块内容。 */
export function parseSubagentActivity(value: unknown): PiSubagentActivity | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const currentTool = "currentTool" in value && typeof value.currentTool === "string" ? value.currentTool.trim() || undefined : undefined;
	const turnCount = count("turnCount" in value ? value.turnCount : undefined);
	const toolCount = count("toolCount" in value ? value.toolCount : undefined);
	if (!currentTool && turnCount === undefined && toolCount === undefined) return undefined;
	return { currentTool, turnCount, toolCount };
}
