import type { ReactNode, RefObject } from "react";

export interface VirtualRunListProps<T> {
	/** 完整渲染列表，仅对 DOM 挂载做虚拟化。 */
	runs: readonly T[];
	/** 会话身份，用于隔离实测行高和虚拟化键。 */
	cacheKey?: string;
	/** 时间线的滚动容器（.message-timeline），虚拟化以它为 viewport。 */
	scrollRef: RefObject<HTMLElement | null>;
	/** 每轮的渲染函数，只在真正要挂载这一行时调用。 */
	renderRun: (run: T, index: number) => ReactNode;
	/** 取稳定 id（渲染列表里的 message 条目 id 在 message.id 上，所以由调用方提供）。 */
	getRunId: (run: T) => string;
	/** 判断条目是不是 agent-run：渲染列表里 user 气泡与 agent-run 混排，切分必须按轮。 */
	isAgentRun: (run: T) => boolean;
	/**
	 * 这一条是否真的产出 DOM。必须与 renderRun 内部的第一道判定同源
	 * （virtualTimelinePolicy.isRenderableRunItem），否则空 div 会多吃掉一条行距。
	 */
	isRenderable: (run: T) => boolean;
	/** 尾部保持真实渲染的轮数；默认见 virtualTimelinePolicy。 */
	solidTailCount?: number;
	/**
	 * 必须强制挂载的 run key（当前钉住的那一行所在的 run）。
	 *
	 * 为什么需要：扩窗/翻页在顶部插入轮次时，controller 要按 [data-message-id]
	 * 查 DOM 把钉住的行拉回原位（pinBrowseRow -> measurePinnedRowTop）。
	 * 插入后那一行会被推出 overscan，虚拟区不渲染它 -> 查不到 -> 补偿落空 -> 视口掉位。
	 * 这里把它强制加进 rangeExtractor 的渲染范围：只多挂一行，不必整表真实渲染。
	 */
	pinnedRunKeys?: readonly string[];
	/**
	 * 全部行真实渲染（不走 virtualizer）。用于锚点恢复 / 挂起跳转 / 多选导出期间：
	 * 前两者按 [data-message-id] 查 DOM，后者克隆整表，虚拟区外的行都不在 DOM 里。
	 * 用 prop 而不是在父层换组件类型 —— 换类型会整棵卸载，高度缓存随之丢失。
	 */
	solid?: boolean;
	/**
	 * 布局档位切换 / 宽度重排后，本组件会直接写 scrollTop 做锚点补偿。调用方（controller）
	 * 要把这类写入标记成程序化滚动，否则它的 scroll 监听会把补偿当成用户滚动去改写浏览钉
	 * （#401 复审）。传 controller.markProgrammaticScroll 即可。
	 */
	onBeforeScrollCorrection?: () => void;
	onLayout?: () => void;
	/** 贴底时由消息滚动器独占位置，虚拟器仍测量行高。 */
	following?: boolean;
}
