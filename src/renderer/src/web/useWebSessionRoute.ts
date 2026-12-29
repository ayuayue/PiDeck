import { useEffect, useRef } from "react";
import { sessionFromPath, sessionPath } from "./webSessionRoute";

interface UseWebSessionRouteOptions {
	sessions: ReadonlyArray<{ id: string }>;
	connected: boolean;
	activeSessionId: string;
	setActiveSessionId: (sessionId: string) => void;
	hasManagement: boolean;
}

/**
 * 会话路由（URL ↔ activeSessionId）：
 * 刷新/分享/回退能回到同一会话；首次恢复前不回写 URL，避免落地页加载瞬间把 /s/<id> 冲掉。
 */
export function useWebSessionRoute({ sessions, connected, activeSessionId, setActiveSessionId, hasManagement }: UseWebSessionRouteOptions) {
	const routeRestoredRef = useRef(false);

	useEffect(() => {
		if (routeRestoredRef.current) return;
		const id = sessionFromPath(window.location.pathname);
		if (!id) {
			routeRestoredRef.current = true;
			return;
		}
		// 列表未拉到（空且未确认连通）时等待下一轮；确认后无此会话 → 死链，回根路径
		if (sessions.some((session) => session.id === id)) {
			setActiveSessionId(id);
			routeRestoredRef.current = true;
		} else if (sessions.length > 0 || connected) {
			window.history.replaceState(null, "", "/");
			routeRestoredRef.current = true;
		}
	}, [sessions, connected, setActiveSessionId]);

	// 选中变化 → pushState（popstate 驱动的变化路径已一致，自然短路不回写）
	useEffect(() => {
		if (!routeRestoredRef.current) return;
		const desired = sessionPath(activeSessionId);
		if (window.location.pathname === desired) return;
		if (hasManagement && !activeSessionId) {
			window.history.replaceState({ mobileRoot: true }, "", desired);
			return;
		}
		window.history.pushState(null, "", desired);
	}, [activeSessionId, hasManagement]);

	// 浏览器回退/前进：按 URL 恢复选中
	useEffect(() => {
		const onPopState = () => {
			setActiveSessionId(sessionFromPath(window.location.pathname));
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, [setActiveSessionId]);
}
