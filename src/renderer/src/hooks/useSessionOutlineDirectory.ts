import { useEffect, useState } from "react";
import { desktopApi } from "../desktopApi";
import type { SessionOutlineEntry } from "../../../shared/types/outline";

/**
 * 用户检查点目录（导轨）的取数：pi 会话走索引派生，dsh/ACP 返回空目录后由调用方回退已加载大纲。
 *
 * 以会话总消息数触发，窗口换页只更换正文，不重复请求整个目录。
 * 目录本身是索引投影（主进程有 LRU），重复拉取不读正文。
 */
export function useSessionOutlineDirectory(sessionId: string | undefined, loadedCount: number): SessionOutlineEntry[] {
	const [entries, setEntries] = useState<SessionOutlineEntry[]>([]);
	useEffect(() => {
		if (!sessionId) {
			setEntries([]);
			return;
		}
		let disposed = false;
		void desktopApi.sessions
			.readOutline(sessionId)
			.then((snapshot) => {
				if (!disposed) setEntries(snapshot.entries);
			})
			.catch(() => {
				if (!disposed) setEntries([]);
			});
		return () => {
			disposed = true;
		};
	}, [sessionId, loadedCount]);
	return entries;
}
