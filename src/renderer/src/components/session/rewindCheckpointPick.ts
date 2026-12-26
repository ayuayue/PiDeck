import type { RewindCheckpointSummary } from "../../../../shared/types";

/**
 * 「回退到此消息」用的检查点：时刻不晚于该消息的最近一个 ≈ 该消息开始动文件之前的状态；
 * 该轮没有文件类工具时自然落到上一轮的检查点，语义仍成立（撤销本消息起的改动）。
 *
 * 跳过 before-restore：那是用户回退时放弃的状态，自动选中它等于把放弃的改动又带回来；
 * 需要找回时由用户在检查点列表里显式选择。
 */
export function pickCheckpointForMessage(checkpoints: readonly RewindCheckpointSummary[], messageTimestamp: number): RewindCheckpointSummary | undefined {
	return [...checkpoints].sort((a, b) => b.timestamp - a.timestamp).find((cp) => cp.trigger !== "before-restore" && cp.timestamp <= messageTimestamp);
}
