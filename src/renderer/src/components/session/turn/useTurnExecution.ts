import { useCallback, useEffect, useState } from "react";
import type { RunStepsVisibleMemoryEntry } from "../../../atoms/session-atoms";

export type TurnExecutionState = {
	stepsVisible: boolean;
	setStepsVisibleFromUser: (open: boolean) => void;
	toggleSteps: () => void;
};

/** 过程只属于当前回复。是否有最终正文由 buildTurnDisplay 决定，不猜时间，也不看读者是否在底部。 */
export function useTurnExecution(opts: {
	runId: string;
	agentRunning?: boolean;
	hasFinalAnswer: boolean;
	isLatestRun?: boolean;
	expandInterimDuringStream?: boolean;
	newTurnCollapseTick?: number;
	sendPinAnimating?: boolean;
	stepsVisibleMemory?: RunStepsVisibleMemoryEntry;
	onStepsVisibleMemoryChange?: (entry: RunStepsVisibleMemoryEntry | undefined) => void;
}): TurnExecutionState {
	const { runId, agentRunning, isLatestRun, stepsVisibleMemory, onStepsVisibleMemoryChange } = opts;
	const complete = !agentRunning && opts.hasFinalAnswer;
	const tick = opts.newTurnCollapseTick ?? 0;
	// 挂载、切回和实时更新共用同一条规则。流中打开的过程不等于读完后主动复查。
	const [local, setLocal] = useState<{ runId: string; entry: RunStepsVisibleMemoryEntry }>();
	const memory = stepsVisibleMemory ?? (local?.runId === runId ? local.entry : undefined);
	const previousTurn = isLatestRun === false && !opts.sendPinAnimating;
	const expired = !!memory && ((complete && !memory.afterAnswer) || (previousTurn && memory.atTick < tick));
	// 中断、失败或最终快照尚未送达时，不主动关闭读者正在看的过程。
	const [expandedDuring, setExpandedDuring] = useState<{ runId: string; tick: number }>();
	const expandLive = !!agentRunning && !!opts.expandInterimDuringStream && isLatestRun !== false;
	// 错误提示可能追加在本轮后面。只有真的发出了下一问，才算上一轮。
	const past = previousTurn && expandedDuring !== undefined && expandedDuring.tick < tick;
	const keepOpen = expandedDuring?.runId === runId && !past;
	const stepsVisible = memory && !expired ? memory.visible : !complete && (expandLive || keepOpen);
	useEffect(() => {
		if (expired) {
			setLocal(undefined);
			onStepsVisibleMemoryChange?.(undefined);
		}
	}, [expired, onStepsVisibleMemoryChange]);
	useEffect(() => {
		if (complete || past) setExpandedDuring(undefined);
		else if (expandLive) setExpandedDuring({ runId, tick });
	}, [runId, complete, expandLive, past, tick]);
	const setStepsVisibleFromUser = useCallback(
		(visible: boolean) => {
			const entry = { visible, atTick: tick, afterAnswer: complete };
			if (onStepsVisibleMemoryChange) onStepsVisibleMemoryChange(entry);
			else setLocal({ runId, entry });
		},
		[runId, tick, complete, onStepsVisibleMemoryChange],
	);
	const toggleSteps = useCallback(() => setStepsVisibleFromUser(!stepsVisible), [setStepsVisibleFromUser, stepsVisible]);
	return { stepsVisible, setStepsVisibleFromUser, toggleSteps };
}
