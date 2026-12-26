import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { liveTextStreamingBySessionAtom, liveThinkingStreamingBySessionAtom, sessionMessageCacheBySessionIdAtomFamily, sessionMessageLoadStateAtom, sessionRecordByIdAtomFamily, sessionRuntimeBySessionIdAtomFamily, sessionSendStateByIdAtom } from "../../atoms";
import { askEchoBySessionIdAtomFamily } from "../../atoms/ask-echo-atoms";
import { deriveSessionSurfaceRuntime, type SessionTimelineController } from "../../hooks/useSessionTimelineController";
import { useAcpHistoryRestorePending } from "../../hooks/useAcpRestoreHint";
import { groupToolMessagesCached } from "../app/AppUtils";
import { injectAskEchoMessage } from "../../utils/askUi";
import { RespondingIndicator } from "./SurfaceParts";
import { resolveActivityIndicatorPlacement } from "./timeline/activityIndicatorPlacement";
import { deriveRetryProgress } from "./timeline/retryProgress";
import { deriveTimelineRunActivity } from "./timeline/timelineRunActivity";

/** 响应状态与功能 tips 是 composer 的固定首项，不随消息流的位置或滚动而变化。 */
export function SessionRespondingIndicator({ sessionId, controller }: { sessionId: string; controller: SessionTimelineController }) {
	const session = useAtomValue(sessionRecordByIdAtomFamily(sessionId));
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(sessionId));
	const messageLoadStateSelector = useMemo(() => selectAtom(sessionMessageLoadStateAtom, (states) => states[sessionId], Object.is), [sessionId]);
	const sendStateSelector = useMemo(() => selectAtom(sessionSendStateByIdAtom, (states) => states[sessionId], Object.is), [sessionId]);
	const messageLoadState = useAtomValue(messageLoadStateSelector);
	const sendState = useAtomValue(sendStateSelector);
	const surfaceCachedEntry = useAtomValue(sessionMessageCacheBySessionIdAtomFamily(sessionId));
	const liveTextStreaming = useAtomValue(liveTextStreamingBySessionAtom(sessionId));
	const liveThinkingStreaming = useAtomValue(liveThinkingStreamingBySessionAtom(sessionId));
	const acpRestorePending = useAcpHistoryRestorePending(sessionId);
	const surfaceState = deriveSessionSurfaceRuntime(controller.visibleMessages.length, messageLoadState?.status, sendState?.status, runtime?.status, runtime?.state, Boolean(surfaceCachedEntry), controller.knownEmpty);
	const { isCompacting, isRuntimeBusy, isTurnRunning } = deriveTimelineRunActivity({
		isRuntimeBusy: surfaceState.isBusy,
		isCompacting: runtime?.state?.isCompacting,
		isTurnActive: runtime?.state?.isTurnActive,
	});
	const isOpening = surfaceState.status === "starting" || (acpRestorePending && !runtime);
	const activityIndicatorPlacement = resolveActivityIndicatorPlacement({
		hasActiveConversation: Boolean(session),
		cancelling: false,
		isRuntimeBusy,
		isStarting: isOpening,
		activity: runtime?.activity,
	});
	const retryProgress = useMemo(() => deriveRetryProgress(controller.messages), [controller.messages]);
	const askEchoEntry = useAtomValue(askEchoBySessionIdAtomFamily(sessionId));
	const askEchoPlacement = useMemo(() => {
		if (!askEchoEntry) return undefined;
		if (runtime?.agentId !== askEchoEntry.agentId || runtime.runtimeGeneration !== askEchoEntry.runtimeGeneration) return undefined;
		return {
			echo: askEchoEntry.echo,
			agentId: askEchoEntry.agentId,
			...(askEchoEntry.anchorMessageId ? { anchorMessageId: askEchoEntry.anchorMessageId } : {}),
			answeredAt: askEchoEntry.answeredAt,
		};
	}, [askEchoEntry, runtime?.agentId, runtime?.runtimeGeneration]);
	// 与轮末固定耗时同一口径：扣除等待用户回答的时间，提问阻塞时冻结计时。
	const liveRunTiming = useMemo(() => {
		if (!isTurnRunning || controller.hasNewerMessages) return undefined;
		const messages = injectAskEchoMessage(controller.visibleMessages, askEchoPlacement);
		const runs = groupToolMessagesCached(messages, { agentBusy: true });
		const last = runs.at(-1);
		if (!last || last.kind !== "agent-run" || !(last.startedAt > 0)) return undefined;
		return { startedAt: last.startedAt + (last.askWaitMs ?? 0), frozenAt: last.askPending ? last.askPendingAt : undefined };
	}, [askEchoPlacement, controller.hasNewerMessages, controller.visibleMessages, isTurnRunning]);

	if (!activityIndicatorPlacement) return null;
	return (
		<RespondingIndicator
			activity={runtime?.activity}
			isCompacting={isCompacting}
			isStarting={isOpening}
			isExecutingTool={runtime?.state?.isExecutingTool}
			executingToolName={runtime?.state?.executingToolName}
			liveTextStreaming={liveTextStreaming}
			liveThinkingStreaming={liveThinkingStreaming}
			retry={retryProgress}
			contextPercent={runtime?.state?.contextPercent}
			runStartedAt={liveRunTiming?.startedAt}
			runFrozenAt={liveRunTiming?.frozenAt}
		/>
	);
}
