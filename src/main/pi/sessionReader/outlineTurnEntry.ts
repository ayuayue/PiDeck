/**
 * 把「纯斜杠命令不是提问」的规则接到会话索引上。
 *
 * 为什么单独一个文件：SessionHistoryReader 是存量巨文件（>1400 行），门禁规定
 * 「行数只准降不准升，新逻辑放新模块」。这里只做一件事——按 shared 的同一条规则
 * 过滤掉纯命令条目，让主进程目录与渲染层刻度收到同一集合。
 */
import { isCommandOnlyText } from "../../../shared/commandOnlyText";

/** 这条索引条目是否应出现在刻度目录里（用户提问、且不是纯命令）。 */
export function isOutlineTurnEntry(entry: { type?: string; role?: string; preview?: string }): boolean {
	if (entry.type !== "message" || entry.role !== "user") return false;
	return !isCommandOnlyText(entry.preview ?? "");
}
