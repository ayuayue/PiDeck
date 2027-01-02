import { getToolName, getToolStatus, toolFailure } from "../TimelineFormat.ts";
import { hasTimelineAnswerBody } from "./answerText.ts";
import { toolActivityCategory, type ToolActivityCategory } from "./toolCategory.ts";
import type { TurnDisplayItem } from "./types";

type ProcessActivity = { kind: "tool"; category: ToolActivityCategory; count: number } | { kind: "thinking" | "responding" | "retrying" };

export type ProcessSummary = {
	toolCount: number;
	failedToolCount: number;
	abortedToolCount?: number;
	thinkingCount: number;
	interimCount: number;
	extensionCount: number;
	retryCount: number;
	/** 错误诊断行，独立于失败的工具调用。 */
	errorCount: number;
	activity?: ProcessActivity;
};

/** 与展开列表同口径，按调用而非外层工具组计数。不订阅流式正文，也不在摘要泄露参数。 */
export function buildProcessSummary(items: readonly TurnDisplayItem[], running = false, liveInterimId?: string): ProcessSummary {
	const summary: ProcessSummary = { toolCount: 0, failedToolCount: 0, thinkingCount: 0, interimCount: 0, extensionCount: 0, retryCount: 0, errorCount: 0 };
	let activity: ProcessActivity | undefined;
	for (const item of items) {
		if (item.kind === "interim-answer") {
			// 空骨架不截断前面的思考或工具；有正文才是一段可展开的中间回复。
			if (hasTimelineAnswerBody(item.message)) {
				summary.interimCount++;
				activity = item.message.stopReason === "pending" ? { kind: "responding" } : undefined;
			}
			continue;
		}
		if (item.kind !== "process-entry") continue;
		const { entry } = item;
		switch (entry.kind) {
			case "tool-entry":
				if (activity?.kind !== "tool") activity = undefined;
				for (const message of entry.group.messages) {
					summary.toolCount++;
					const status = getToolStatus(message);
					if (status === "running") {
						// 并行结果可能乱序返回，取仍在执行的最后一个，而不是数组末项。
						if (running) activity = { kind: "tool", category: toolActivityCategory(getToolName(message)), count: (activity?.count ?? 0) + 1 };
					} else {
						const failure = toolFailure(message);
						if (failure === "aborted") summary.abortedToolCount = (summary.abortedToolCount ?? 0) + 1;
						else if (failure) summary.failedToolCount++;
					}
				}
				break;
			case "thinking-entry":
				summary.thinkingCount++;
				activity = entry.group.endedAt === 0 ? { kind: "thinking" } : undefined;
				break;
			case "extension-entry":
				summary.extensionCount += entry.messages.length;
				break;
			case "retry-entry":
				summary.retryCount++;
				activity = entry.message.meta?.status === "running" ? { kind: "retrying" } : undefined;
				break;
			case "error-entry":
				summary.errorCount++;
				activity = undefined;
				break;
		}
	}
	if (running) summary.activity = liveInterimId ? { kind: "responding" } : activity;
	return summary;
}

export function isEmptySummary(summary: ProcessSummary): boolean {
	return summary.toolCount === 0 && summary.thinkingCount === 0 && summary.interimCount === 0 && summary.extensionCount === 0 && summary.retryCount === 0 && summary.errorCount === 0;
}
