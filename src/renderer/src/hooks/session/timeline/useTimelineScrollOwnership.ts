import { type Atom } from "jotai";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ChatMessage } from "../../../../../shared/types";
import { type SessionSendState } from "../../../atoms";
import type { SessionTimelineViewportHandle } from "../../../components/session/timeline/SessionTimelineViewport";
import { latestConfirmedUserMessageId, latestUserMessage, resolveSendBaselineTransition, type SendMessageBaseline } from "../../timeline/sendScroll";

/** 只需读能力的 jotai store（与 useStore() 的返回值结构兼容）。 */
export type TimelineAtomStore = { get: <Value>(atom: Atom<Value>) => Value };

export interface TimelineScrollOwnershipOptions {
	ownerKey: string;
	messages: ChatMessage[];
	autoScrollRef: RefObject<boolean>;
	setAutoScroll: (following: boolean) => void;
	setShowScrollToBottom: (show: boolean) => void;
	sendMessageBaselineRef: RefObject<SendMessageBaseline | undefined>;
	pendingSendScrollRef: RefObject<{ ownerKey: string; messageId: string } | undefined>;
	positionedSendMessageRef: RefObject<string | undefined>;
	/** 发送态快照按会话归属：恢复完成后用它判「这条 user 消息就是本次提交」。 */
	sessionId: string | undefined;
	invalidateHistoryBrowsing: () => void;
	/**
	 * jotai store 与两个 atom 由主 hook 传入，子 hook 不直接 import 它们：单测按 specifier
	 * stub 掉 ../atoms，子 hook 自己 import 会变成「真实 atom 对替身 store」，
	 * 发送态判据（requestId === 消息 id）会静默失效。
	 */
	store: TimelineAtomStore;
	scrollToLatestOnSendAtom: Atom<boolean> | undefined;
	sessionSendStateByIdAtom: Atom<Record<string, SessionSendState>> | undefined;
}

export interface TimelineScrollOwnership {
	flatTimelineRef: RefObject<SessionTimelineViewportHandle | null>;
	setAutoScrollFromScroller: (following: boolean) => void;
}

export function useTimelineScrollOwnership(options: TimelineScrollOwnershipOptions): TimelineScrollOwnership {
	const { ownerKey, messages, autoScrollRef, setAutoScroll, setShowScrollToBottom, sendMessageBaselineRef, pendingSendScrollRef, positionedSendMessageRef, sessionId, invalidateHistoryBrowsing, store, scrollToLatestOnSendAtom, sessionSendStateByIdAtom } = options;

	const flatTimelineRef = useRef<SessionTimelineViewportHandle>(null);
	const setAutoScrollFromScroller = useCallback(
		(following: boolean) => {
			if (following && !autoScrollRef.current) {
				invalidateHistoryBrowsing();
			}
			autoScrollRef.current = following;
			setAutoScroll(following);
			setShowScrollToBottom(!following);
		},
		[invalidateHistoryBrowsing],
	);

	const sendMessage = latestUserMessage(messages);
	const sendMessageId = sendMessage?.id;
	useLayoutEffect(() => {
		const baseline = sendMessageBaselineRef.current;
		// 发送态用于区分「用户提交」和「读盘/投影填充历史」：部分单测沙箱会整体 stub
		// ../atoms 后单独加载真实模块，缺这个 atom 时按「无在途发送」处理（生产恒存在）。
		const sendState = sessionId && sessionSendStateByIdAtom != null ? store.get(sessionSendStateByIdAtom)[sessionId] : undefined;
		const sendingRequestId = sendState && (sendState.status === "activating" || sendState.status === "sending") ? sendState.requestId : undefined;
		const isCurrentPending = Boolean(sendMessage && (sendMessage.pending || sendMessage.id === sendingRequestId));
		const nextLastConfirmedId = latestConfirmedUserMessageId(messages, sendingRequestId);
		sendMessageBaselineRef.current = {
			ownerKey,
			messageId: sendMessageId,
			entryId: sendMessage?.entryId,
			pending: isCurrentPending,
			lastConfirmedId: nextLastConfirmedId,
		};
		const ownedBaseline = baseline?.ownerKey === ownerKey ? baseline : undefined;
		// 用户关掉「发送消息后自动滚动到最新」：发送不动视口，也不登记挂起定位。
		// baseline 仍照常推进（上面已写），否则重新打开开关后会把这条旧发送误判成新消息再拽一次。
		// 停在底部时仍由跟底引擎按内容增长跟随新回复——这里只禁止「发送那一刻的强制定位」。
		// 沙箱兜底：部分单测整体 stub ../atoms（见下方 sendState 同款处理），缺该 atom 时按默认「开启」。
		if (scrollToLatestOnSendAtom != null && store.get(scrollToLatestOnSendAtom) === false) {
			pendingSendScrollRef.current = undefined;
			positionedSendMessageRef.current = sendMessageId;
			return;
		}
		const changed = Boolean(sendMessageId && ownedBaseline && ownedBaseline.messageId !== sendMessageId);
		// 重投影同 entryId / 乐观气泡被后端确认换 id：只迁移追踪目标，避免垫片失联冻结；
		// 乐观气泡被回滚或追踪目标消失：清掉孤儿垫片（纯策略见 sendScroll.ts）。
		const transition =
			ownedBaseline &&
			resolveSendBaselineTransition({
				baseline: ownedBaseline,
				nextMessageId: sendMessageId,
				nextEntryId: sendMessage?.entryId,
				nextPending: isCurrentPending,
				baselineStillInMessages: Boolean(ownedBaseline.messageId) && messages.some((message) => message.id === ownedBaseline.messageId),
			});
		if (transition?.kind === "rebind") {
			flatTimelineRef.current?.rebindSubmission(transition.previousId, transition.nextId);
			if (positionedSendMessageRef.current === transition.previousId) positionedSendMessageRef.current = transition.nextId;
			const pending = pendingSendScrollRef.current;
			if (pending?.ownerKey === ownerKey && pending.messageId === transition.previousId) pending.messageId = transition.nextId;
			return;
		}
		if (transition?.kind === "reset") {
			flatTimelineRef.current?.resetSubmission(transition.previousId);
			if (positionedSendMessageRef.current === transition.previousId) positionedSendMessageRef.current = undefined;
			const pending = pendingSendScrollRef.current;
			if (pending?.ownerKey === ownerKey && pending.messageId === transition.previousId) pendingSendScrollRef.current = undefined;
		}
		// During initial mount keep the submission queued until the one viewport is available.
		const viewport = flatTimelineRef.current;
		if (!viewport) {
			// 恢复/激活期间的用户提交暂存，恢复完成后补定位（DSH 新会话首发就走这条窗口）。
			// 仅在发送态 in-flight 时登记：读盘/投影填充历史也会改变末条 user id，
			// 没有在途提交时不能误判为一次发送（否则会重播历史定位）。
			if (sendMessageId) {
				const pending = pendingSendScrollRef.current;
				if (pending?.ownerKey === ownerKey) {
					// 宿主回填把乐观 id 换成投影 id 时沿用同一条挂起项。
					if (changed) pending.messageId = sendMessageId;
				} else if (sendingRequestId) {
					pendingSendScrollRef.current = { ownerKey, messageId: sendMessageId };
				}
			}
			return;
		}
		if (!sendMessageId) {
			pendingSendScrollRef.current = undefined;
			return;
		}
		if (positionedSendMessageRef.current === sendMessageId) return;
		const pending = pendingSendScrollRef.current;
		const pendingMatches = Boolean(pending && pending.ownerKey === ownerKey && pending.messageId === sendMessageId);
		// 无历史锚点的面板挂载时乐观气泡已在缓存（如引导页首发）：此前的 id 变化没人观察到，
		// 但发送态仍 in-flight 且 requestId 就是这条 user 消息，恢复完成后补一次定位。
		const submissionMatches = !viewport.hasSavedReadingPosition?.() && sendingRequestId === sendMessageId && !changed;
		// 替换文件页也会改变最后一条 user id；
		// 仅匹配的提交可启动发送动画并重新取得跟随所有权。
		const submittedChange = changed && sendingRequestId === sendMessageId;
		if (!submittedChange && !pendingMatches && !submissionMatches) {
			if (pending?.ownerKey === ownerKey) pendingSendScrollRef.current = undefined;
			return;
		}
		pendingSendScrollRef.current = undefined;
		positionedSendMessageRef.current = sendMessageId;
		viewport.positionSubmission(sendMessageId);
	}, [sessionId, ownerKey, sendMessageId]);
	useEffect(
		() => () => {
			pendingSendScrollRef.current = undefined;
			positionedSendMessageRef.current = undefined;
		},
		[],
	);

	return { flatTimelineRef, setAutoScrollFromScroller };
}
