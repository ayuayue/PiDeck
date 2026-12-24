import { useEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import type { ChatMessage } from "../../../../shared/types";
import { liveThinkingIdBySessionIdAtomFamily, streamingTextBySessionIdAtomFamily, streamingThinkingByIdAtom } from "../../atoms";
import { createNewOutputSnapshot, hasNewOutputSince, newOutputTailKey, type NewOutputSnapshot } from "../../utils/newOutputHint";

/**
 * 「有新内容，移动到最新」提示：只在用户离开底部之后实际出现新输出才亮。
 *
 * 基线在进入上滚态的瞬间采样（尾部消息指纹 + live 正文/思考当前文本），
 * 不在每次流式 token 更新时推进；live 文本/思考增量经 store.sub 监听且只在
 * 首次命中时 setState，避免每次 token 都触发本组件重渲染。
 */
export function useNewOutputHint(input: { sessionId: string; showScrollToBottom: boolean; tailMessage: ChatMessage | undefined }): boolean {
	const { sessionId, showScrollToBottom, tailMessage } = input;
	const store = useStore();
	const [hasNewOutput, setHasNewOutput] = useState(false);
	const baselineRef = useRef<{ sessionId: string; snapshot: NewOutputSnapshot } | null>(null);

	useEffect(() => {
		if (!showScrollToBottom) {
			baselineRef.current = null;
			setHasNewOutput(false);
			return;
		}
		const textAtom = streamingTextBySessionIdAtomFamily(sessionId);
		const thinkingIdAtom = liveThinkingIdBySessionIdAtomFamily(sessionId);
		const readLive = () => {
			const liveText = store.get(textAtom)?.content ?? "";
			const thinkingId = store.get(thinkingIdAtom);
			const liveThinking = thinkingId ? (store.get(streamingThinkingByIdAtom)[thinkingId]?.text ?? "") : "";
			return { liveText, liveThinking };
		};
		const baseline = createNewOutputSnapshot({ tail: tailMessage, ...readLive() });
		baselineRef.current = { sessionId, snapshot: baseline };
		setHasNewOutput(false);
		const checkLive = () => {
			const base = baselineRef.current;
			if (!base || base.sessionId !== sessionId) return;
			if (hasNewOutputSince(base.snapshot, readLive())) setHasNewOutput((prev) => (prev ? prev : true));
		};
		const unsubscribeText = store.sub(textAtom, checkLive);
		const unsubscribeThinkingId = store.sub(thinkingIdAtom, checkLive);
		const unsubscribeThinking = store.sub(streamingThinkingByIdAtom, checkLive);
		return () => {
			unsubscribeText();
			unsubscribeThinkingId();
			unsubscribeThinking();
			if (baselineRef.current?.snapshot === baseline) baselineRef.current = null;
		};
		// 基线只在进入上滚态/切会话时采样；tailMessage 变化由下方 effect 监听。
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [sessionId, showScrollToBottom, store]);

	useEffect(() => {
		if (!showScrollToBottom) return;
		const base = baselineRef.current;
		if (!base || base.sessionId !== sessionId) return;
		if (hasNewOutputSince(base.snapshot, { tailKey: newOutputTailKey(tailMessage) })) setHasNewOutput((prev) => (prev ? prev : true));
	}, [sessionId, showScrollToBottom, tailMessage]);

	return hasNewOutput;
}
