import type { AgentUiRequest } from "../../../shared/types";

/**
 * 提问卡兜底超时的续期节流窗口。
 * 主进程兜底是 30 分钟级别，30 秒续一次足以表达「用户正在打字」，不必逐键打 IPC。
 */
export const ASK_TIMEOUT_TOUCH_INTERVAL_MS = 30_000;

/**
 * 续期器：用户作答时推迟主进程的兜底超时。
 *
 * 主进程给每个提问挂了兜底超时（pi 侧不自己超时，不兜底就会永久阻塞）。到点直接取消会把
 * 用户已写的内容丢掉、模型只收到「取消」（用户反馈）。草稿/选择一有变化就续期，
 * 语义是「人还在答」——因此只接输入动作，展开/折叠等纯展示操作不调用。
 */
export function createAskTimeoutToucher(touch: (request: AgentUiRequest) => void) {
	let lastTouchAt = 0;
	return (request: AgentUiRequest | undefined) => {
		if (!request) return;
		const now = Date.now();
		if (now - lastTouchAt < ASK_TIMEOUT_TOUCH_INTERVAL_MS) return;
		lastTouchAt = now;
		touch(request);
	};
}
