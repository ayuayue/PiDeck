/**
 * 手机端输入框的启动默认和浏览器通知。从 WebChatApp 拆出，避免超长组件继续涨行。
 */
import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { AgentBackend } from "../../../shared/types";
import { installBrowserAlertVisibility, noteBrowserAlertState } from "./browserNotifications";
import { fetchLaunchDefaults } from "./webLaunchApi";
import { sessionFromPath } from "./webSessionRoute";

export function useWebComposerChrome(input: { activeSessionId: string; pendingBackend: AgentBackend | null; setPendingModel: Dispatch<SetStateAction<{ provider: string; modelId: string; modelName: string } | null>>; setPendingThinkingLevel: Dispatch<SetStateAction<string | null>> }): void {
	const { activeSessionId, pendingBackend, setPendingModel, setPendingThinkingLevel } = input;
	useEffect(() => installBrowserAlertVisibility(), []);
	useEffect(() => {
		if (activeSessionId) return;
		const backend = pendingBackend ?? "pi";
		if (backend !== "pi" && backend !== "dsh") return;
		let disposed = false;
		void fetchLaunchDefaults(backend)
			.then((defaults) => {
				if (disposed) return;
				if (defaults.model) {
					setPendingModel((current) => current ?? { provider: defaults.model!.provider, modelId: defaults.model!.modelId, modelName: defaults.model!.modelName ?? defaults.model!.modelId });
				}
				if (defaults.thinkingLevel) setPendingThinkingLevel((current) => current ?? defaults.thinkingLevel ?? null);
			})
			.catch(() => undefined);
		return () => {
			disposed = true;
		};
	}, [activeSessionId, pendingBackend, setPendingModel, setPendingThinkingLevel]);
}

/** 复用 SSE 载荷或回退拉取，并在同一处记完成通知。刷新函数因此不必再涨行。 */
export async function loadNotedState<T>(payload: unknown, fetchState: () => Promise<T>): Promise<T> {
	const direct = payload && typeof payload === "object" && Array.isArray((payload as { runtimes?: unknown }).runtimes) ? (payload as T) : null;
	const next = direct ?? (await fetchState());
	noteBrowserAlertState(next, sessionFromPath(window.location.pathname));
	return next;
}
