import type { AgentUiRequest } from "../../../shared/types";
import type { AskInteractionDraft } from "../atoms/ask-draft-atoms";

/**
 * 提问卡兜底超时的续期节流窗口。
 * 主进程兜底是 30 分钟级别，30 秒续一次足以表达「用户正在打字」，不必逐键打 IPC。
 */
export const ASK_TIMEOUT_TOUCH_INTERVAL_MS = 30_000;

export type AskTimeoutTouchState = { requestKey: string; lastTouchAt: number };

/**
 * 续期器：用户作答时推迟主进程的兜底超时。
 *
 * 主进程给每个提问挂了兜底超时（pi 侧不自己超时，不兜底就会永久阻塞）。到点直接取消会把
 * 用户已写的内容丢掉、模型只收到「取消」（用户反馈）。草稿/选择一有变化就续期，
 * 语义是「人还在答」——因此只接输入动作，展开/折叠等纯展示操作不调用。
 */
export function askDraftAnswerContentChanged(previous: AskInteractionDraft | undefined, next: AskInteractionDraft): boolean {
	if (!previous || previous.key !== next.key) return false; // 初始化 / 换请求不是用户正在输入
	if (previous.single && next.single) {
		return previous.single.value !== next.single.value || previous.single.selectedOption !== next.single.selectedOption;
	}
	if (previous.batch && next.batch) {
		const answerContent = (draft: AskInteractionDraft["batch"]) => JSON.stringify([draft?.answers ?? {}, draft?.labels ?? {}, draft?.customAnswerIds ?? [], draft?.skippedIds ?? [], draft?.inputValues ?? {}]);
		return answerContent(previous.batch) !== answerContent(next.batch);
	}
	return false;
}

/**
 * 续期器：用户作答时推迟主进程的兜底超时。
 *
 * state 由调用方按 requestKey 持有（通常是 useRef），因此函数可以随 React render 重建，
 * 节流时间戳仍跨 render 保留；requestKey 换代时调用方重置 state，下一次真实输入立即续期。
 */
export function createAskTimeoutToucher(touch: (request: AgentUiRequest) => void, state: AskTimeoutTouchState, now: () => number = Date.now) {
	return (request: AgentUiRequest | undefined) => {
		if (!request) return;
		const currentTime = now();
		if (currentTime - state.lastTouchAt < ASK_TIMEOUT_TOUCH_INTERVAL_MS) return;
		state.lastTouchAt = currentTime;
		touch(request);
	};
}
