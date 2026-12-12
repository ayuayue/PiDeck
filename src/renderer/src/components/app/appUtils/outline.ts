/**
 * 从 AppUtils 拆出的「会话大纲」域：定位轴条目（一条用户提问一根刻度）。
 */

import type { ChatMessage } from "../../../../../shared/types";
import { replaceExpandedRefBlocksWithLabels } from "../../session/composer/quoteChip";
import { isCommandOnlyText } from "../../../../../shared/commandOnlyText";
import { formatTime, summarizeMessage } from "./textFormat";

/* ── 会话大纲 ── */

export type OutlineItem = {
	id: string;
	entryId?: string;
	persistedTimestamp?: number;
	role: string;
	title: string;
	time: string;
};

/**
 * 会话定位轴条目：**一条用户提问一根**，助手回复不进刻度。
 *
 * 2026-11 真机反馈：「显示的太多了，还是回复，只显示用户的消息」。此前是「一轮两条」
 * （提问 + 本轮最终回答），一轮占两根，最近 30 根的窗口只装得下十几轮；助手刻度对
 * 「我在会话的哪里」没有帮助，却让同样高度里的提问密度翻倍。收成用户提问后，一根刻度
 * 就是一次提问，窗口覆盖的轮数翻倍，标题也只剩用户自己写的话。
 *
 * 助手回复本来就有同样的问题：pi 一轮里每次调工具都是一条独立 assistant 消息，按消息
 * 出刻度时一轮能冒出 4~9 根；投影层还把 thinking 内联成 <thinking> 标签混进 text
 * （2026-11：某会话 53 条助手刻度标题全部以 <thinking> 开头）。不再收助手条目，
 * 这两个问题一并消失。
 *
 * 无提问的后台唤醒回合（groupToolMessages 的 hasFinishedTurnInRun）同样不再单独成刻度：
 * 定位轴回答的是「用户问过什么」，没有提问就没有落点。
 */

/**
 * 按消息 id 去重（保留较新的一份，顺序按首次出现）。
 *
 * 为什么需要：目录由 history 页与当前窗口拼接而成，分页 / 跳转 replace 之后同一轮
 * 可能同时出现在两侧；直接拼接会让同一轮在目录里算两次，轮次号整体漂移
 * （用户实测：第 90 项标题与内容错位）。
 */
export function dedupeMessagesById<T extends { id: string }>(messages: T[]): T[] {
	if (messages.length < 2) return messages;
	const byId = new Map<string, T>();
	for (const message of messages) byId.set(message.id, message);
	return byId.size === messages.length ? messages : [...byId.values()];
}

export function buildOutline(messages: ChatMessage[]): OutlineItem[] {
	const items: OutlineItem[] = [];
	for (const message of messages) {
		if (message.role !== "user") continue;
		// 纯命令没有可读内容，不该占刻度（规则在 shared/commandOnlyText，主进程目录侧同用）。
		if (isCommandOnlyText(message.text ?? "")) continue;
		// 定位轴标题是纯文本出口：先折叠自包含引用块，否则标题就是 <quoted_context …>
		const title = summarizeMessage(replaceExpandedRefBlocksWithLabels(message.text));
		if (!title) continue;
		items.push({
			id: message.id,
			// 导轨目录用 entryId 对齐未加载检查点；缺 meta.entryId 的 live 消息退回 id。
			entryId: typeof message.meta?.entryId === "string" ? message.meta.entryId : undefined,
			// 实时消息往往没有 meta.persistedTimestamp（投影层只给历史条目写），而目录项有。
			// 缺它 = 两侧时间戳一边 undefined，`mergeOutlineRailItems` 的配对永远落空，
			// 同一条提问就被算成两条刻度（实测：新会话前 3 条提问各出现两次）。
			// 退回 message.timestamp：目录侧的 messageTimestamp 本来就来自同一个消息时间戳。
			persistedTimestamp: typeof message.meta?.persistedTimestamp === "number" ? message.meta.persistedTimestamp : typeof message.timestamp === "number" ? message.timestamp : undefined,
			role: message.role,
			title,
			time: formatTime(message.timestamp),
		});
	}
	return items;
}
