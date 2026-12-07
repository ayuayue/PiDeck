/**
 * 刻度条目的共享定义：类型 + 稳定键。
 *
 * 为什么要单独一个文件：`outlineRailTicks` 与 `outlineRailDateMatch` 互相当前者的
 * 消费者——ticks 用 dateMatch 做「目录 ↔ 已加载」配对，dateMatch 用 ticks 的
 * `railKeyOf` 与 `OutlineRailItem`。两个模块互相 import 形成循环，Node 在按
 * 无扩展名说明符解析时会直接报 ERR_MODULE_NOT_FOUND（实测 `outlineRailJumpDirection`
 * 与 `outlineRailCapacity` 两个测试文件因此整份失败）。把这两项纯定义搬到这里，
 * 两边都只依赖本文件，环断开，行为一个字没改。
 */

export type OutlineRailItem = {
	id: string;
	role: string;
	title: string;
	time: string;
	entryId?: string;
	pending?: boolean;
	persistedTimestamp?: number;
};

/** 刻度的稳定键：有 entryId 用 entryId，否则用 message id（两侧配对都靠它）。 */
export function railKeyOf(item: { entryId?: string; id: string }): string {
	return item.entryId ? "e:" + item.entryId : "m:" + item.id;
}
