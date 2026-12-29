import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { useChat } from "@ai-sdk/react";
import { classifyComposerSlashCommand } from "../utils/composerSlashCommand";
import { dataUrlToFilePart } from "./webMessageParts";
import { shouldFlushQueuedPrompt, type WebQueuedPrompt } from "./webQueueFlush";
import type { WebPendingUiRequest, WebRuntime } from "./webTypes";

type SendMessageFn = ReturnType<typeof useChat>["sendMessage"];

interface UseWebQueuedPromptsOptions {
	activeSessionId: string;
	activeSessionIdRef: MutableRefObject<string>;
	streaming: boolean;
	externalStreaming: boolean;
	runtimeStatus: WebRuntime["status"] | undefined;
	pendingUiRequests: WebPendingUiRequest[] | undefined;
	deliveryPending: boolean;
	sendMessage: SendMessageFn;
	markLocalSend: (sessionId: string) => void;
	runComposerSlashCommand: (command: NonNullable<ReturnType<typeof classifyComposerSlashCommand>>, raw: string) => boolean;
	setCommandError: (error: string | null) => void;
}

/**
 * 排队消息（对齐桌面 followUp 队列语义）：
 * pi 在回合进行中拒绝新 prompt（turnActive），所以 Web 端在客户端暂存、等回合结束再投递。
 * 队列按会话归属（切会话不丢），停止后暂停自动投递（避免「停止」后立刻又发出下一条）。
 */
export function useWebQueuedPrompts({ activeSessionId, activeSessionIdRef, streaming, externalStreaming, runtimeStatus, pendingUiRequests, deliveryPending, sendMessage, markLocalSend, runComposerSlashCommand, setCommandError }: UseWebQueuedPromptsOptions) {
	const [queuedBySession, setQueuedBySession] = useState<Record<string, WebQueuedPrompt[]>>({});
	const queuePausedRef = useRef(false);
	const [queuePaused, setQueuePaused] = useState(false);
	const queueSeqRef = useRef(0);

	const setQueuePausedBoth = (paused: boolean) => {
		queuePausedRef.current = paused;
		setQueuePaused(paused);
	};

	const handleQueue = (text: string, images: string[], agentMessage?: string) => {
		const sessionId = activeSessionIdRef.current;
		if (!sessionId) return;
		if (!text.trim() && images.length === 0) return;
		// 回合进行中提交接管命令：/compact 本轮不可用（给出提示），/new 照常新建；
		// 排队后会以纯文本投递，所以必须在入队前分流。
		if (runComposerSlashCommand(classifyComposerSlashCommand(text), text)) return;
		queueSeqRef.current += 1;
		const item: WebQueuedPrompt = { id: `q-${Date.now()}-${queueSeqRef.current}`, text, images, agentMessage };
		setQueuedBySession((current) => ({ ...current, [sessionId]: [...(current[sessionId] ?? []), item] }));
		// 用户主动排队 = 解除暂停（他期待这些消息被发出）
		setQueuePausedBoth(false);
	};

	const handleRemoveQueued = (id: string) => {
		const sessionId = activeSessionIdRef.current;
		if (!sessionId) return;
		setQueuedBySession((current) => {
			const next = (current[sessionId] ?? []).filter((item) => item.id !== id);
			return { ...current, [sessionId]: next };
		});
	};

	// 队列消费：本轮结束（无流式、runtime 不在跑、无挂起 Ask）后按序投递下一条。
	// 只在当前会话消费（其他会话的队列休眠到切回去），与桌面「按会话归属」一致。
	const queueFlushingRef = useRef(false);
	useEffect(() => {
		const sessionId = activeSessionId;
		if (!sessionId) return;
		const queueForSession = queuedBySession[sessionId] ?? [];
		const flushable = shouldFlushQueuedPrompt({
			streaming,
			externalStreaming,
			runtimeStatus,
			// 挂起 Ask 时不自动发：用户正在回答提问，再叠一条消息会打乱对话
			hasPendingUiRequest: (pendingUiRequests ?? []).some((item) => item.sessionId === sessionId),
			paused: queuePausedRef.current || deliveryPending,
			queuedCount: queueForSession.length,
			flushing: queueFlushingRef.current,
		});
		if (!flushable) return;
		const next = queueForSession[0];
		if (!next) return;
		queueFlushingRef.current = true;
		setQueuedBySession((current) => ({ ...current, [sessionId]: (current[sessionId] ?? []).slice(1) }));
		markLocalSend(sessionId);
		void sendMessage({ text: next.text, files: next.images.map(dataUrlToFilePart), metadata: { timestamp: Date.now() } }, { body: { ...(next.agentMessage ? { agentMessage: next.agentMessage } : {}) } }).then(
			() => {
				queueFlushingRef.current = false;
			},
			(error: unknown) => {
				queueFlushingRef.current = false;
				// 投递失败（pi 拒收/断线）：把这一条放回队首并暂停，让用户看得见、可重试或撤回——
				// 静默吞掉等于丢消息（队列条会直接从界面上消失）。
				setQueuedBySession((current) => ({ ...current, [sessionId]: [next, ...(current[sessionId] ?? [])] }));
				setQueuePausedBoth(true);
				setCommandError(error instanceof Error ? error.message : String(error));
			},
		);
	}, [activeSessionId, streaming, externalStreaming, runtimeStatus, pendingUiRequests, queuedBySession, sendMessage, deliveryPending]);

	return {
		queuedBySession,
		queuePaused,
		queuePausedRef,
		setQueuePausedBoth,
		handleQueue,
		handleRemoveQueued,
	};
}
