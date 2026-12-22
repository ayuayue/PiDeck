import { useState } from "react";
import { ChatSessionPane } from "./ChatSessionPane";
import { retainMountedSessionIds } from "./soloPaneKeepAlive";

/**
 * 单栏会话切换：打开的 Tab 都留下，切换只做显隐。
 * 每次拆掉时间线再重建会卡住主线程，过渡动画盖不住。分屏不走这里，那边本来就按会话挂着。
 */
export function SoloSessionPane(props: { activeSessionId: string; retainIds: readonly string[]; onFocusPane: (sessionId: string) => void }) {
	const [mountedIds, setMountedIds] = useState<string[]>(() => (props.activeSessionId ? [props.activeSessionId] : []));
	const ids = retainMountedSessionIds(mountedIds, props.activeSessionId, props.retainIds);
	if (ids.length !== mountedIds.length || ids.some((id, index) => id !== mountedIds[index])) setMountedIds(ids);

	return (
		<div className="flex h-full min-h-0 flex-1 flex-col">
			{/* 最近使用顺序只决定淘汰谁。切换时移动已挂载的 DOM 会清掉嵌套滚动位置。 */}
			{ids.toSorted().map((sessionId) => {
				const active = sessionId === props.activeSessionId;
				return (
					<div key={sessionId} className={active ? "flex h-full min-h-0 flex-1 flex-col [view-transition-name:session-pane]" : "hidden"} hidden={!active} inert={!active}>
						<ChatSessionPane sessionId={sessionId} focused={active} parked={!active} onFocusPane={() => props.onFocusPane(sessionId)} splitPane={false} />
					</div>
				);
			})}
		</div>
	);
}
