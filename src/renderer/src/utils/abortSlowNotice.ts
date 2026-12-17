import { t } from "../i18n";

/**
 * 「停止要等很久」的提示。
 *
 * abort RPC 在 pi 侧的语义是「中止并等会话真的空闲才回包」（`Session.abort` → `waitForIdle`），
 * 而工具（bash / 脚本）卡住时要十几秒才收尾。这段期间用户只看到点了停止没反应，
 * 所以在超时未回包时补一条说明；`abort` 回包后调用返回的清理函数。
 *
 * 抽成小模块是因为两个停止入口（composer 的停止按钮、`useSessionRunControl` 的 abortAgent）
 * 都要它，而那两个文件都在行数基线上。
 */
export function armAbortSlowNotice(
	show: (message: string, duration?: number) => void,
	delayMs = 3000,
	durationMs = 6000,
): () => void {
	const timer = window.setTimeout(() => show(t("sessionCommand.abortTakingLong"), durationMs), delayMs);
	return () => window.clearTimeout(timer);
}
