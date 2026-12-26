import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { AppSettings } from "../../../../shared/types";
import { desktopApi as api } from "../../desktopApi";

/** Pi 配置和桌面设置分开保存。只从主进程取派生值，不把 hideThinkingBlock 复制到桌面草稿。 */
export function usePiSettingsRefresh(activeAgentId: string | undefined, setSettings: Dispatch<SetStateAction<AppSettings>>) {
	const version = useRef(0);
	const refresh = useCallback(
		(onlyThinking: boolean) => {
			const request = ++version.current;
			void api.settings
				.get()
				.then((saved) => {
					if (request !== version.current) return;
					if (!onlyThinking) setSettings(saved);
					else setSettings((current) => (current.showThinking === saved.showThinking ? current : { ...current, showThinking: saved.showThinking }));
				})
				.catch(() => undefined);
		},
		[setSettings],
	);
	useEffect(() => {
		if (activeAgentId) refresh(false);
		return () => {
			version.current++;
		};
	}, [activeAgentId, refresh]);
	return useCallback(() => refresh(true), [refresh]);
}
