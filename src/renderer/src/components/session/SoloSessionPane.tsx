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
	const same = ids.length === mountedIds.length && ids.every((id) => mountedIds.includes(id));
	if (!same) setMountedIds(ids);

	return (
		<div className="flex h-full min-h-0 flex-1 flex-col">
			{ids.map((sessionId) => {
				const active = sessionId === props.activeSessionId;
				return (
					<div key={sessionId} className={active ? "flex h-full min-h-0 flex-1 flex-col" : "hidden"} hidden={!active} inert={!active}>
						<ChatSessionPane sessionId={sessionId} focused={active} parked={!active} onFocusPane={() => props.onFocusPane(sessionId)} splitPane={false} />
					</div>
				);
			})}
		</div>
	);
}
