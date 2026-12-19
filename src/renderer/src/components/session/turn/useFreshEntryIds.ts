import { useRef } from "react";

/** 新回合刚起步时允许直接播放底部滑入的首批条目上限（避免展开已有长历史组时整屏同时滑入）。 */
const INITIAL_FRESH_LIMIT = 2;

/**
 * 追踪当前运行态下新出现的步骤/工具卡片 id，用于给新增动作卡片触发一次性「从底部滑入」入场动画。
 *
 * 边界保障：
 * - 非活跃态（历史已完成轮次、收起态）直接重置并返回空集合，翻看历史或展开旧组绝不重播入场动画；
 * - 活跃态首次进入时若已有 >2 条（如切到运行很久的会话或中途点开已有多条工具的过程组），
 *   全部记为已见静默就位，仅对之后新追加的卡片播放底部滑入；
 * - 刚起跑的首批 1~2 条动作允许立即滑入，使整轮从第一步就具备顺滑的进入反馈；
 * - fresh 集合在同一次活跃期内单调累积（同 DOM 节点 CSS animation 只播一次），不因后续新增而闪烁重播。
 */
export function useFreshEntryIds(ids: readonly string[], active: boolean): ReadonlySet<string> {
	const seenRef = useRef<Set<string> | null>(null);
	const freshRef = useRef<Set<string>>(new Set());

	if (!active) {
		seenRef.current = null;
		if (freshRef.current.size > 0) freshRef.current = new Set();
		return freshRef.current;
	}

	if (seenRef.current === null) {
		seenRef.current = new Set(ids);
		if (ids.length > 0 && ids.length <= INITIAL_FRESH_LIMIT) {
			for (const id of ids) freshRef.current.add(id);
		}
		return freshRef.current;
	}

	for (const id of ids) {
		if (!seenRef.current.has(id)) {
			seenRef.current.add(id);
			freshRef.current.add(id);
		}
	}
	return freshRef.current;
}
