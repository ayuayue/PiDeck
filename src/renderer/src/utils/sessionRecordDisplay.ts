import type { SessionRecord } from "../../../shared/types";

/**
 * 会话记录是否具备「可显示身份」——即会话列表/最近列表渲染它时不会是空标题行。
 *
 * 判据的唯一来源：`sessionRecordToSummary`（显示管线）对不满足该判据的记录返回
 * `undefined`。DSH / 生图 / ACP 会话没有 pi 会话文件（分别由 DSH host / ImageSessionStore /
 * ACP CLI 自持久化），也必须算可显示，否则它们会从所有列表里消失（ACP 重启/运行时
 * 释放后侧栏直接丢行，正是 #logo 消失问题的成因之一）。
 *
 * 放在纯 util 里，让显示管线（atoms/session-selectors）与侧栏行的收集模型
 * （components/sidebar/activitySessionsModel）共用同一判据，避免两处各写一遍后漂移
 * ——过滤通过但渲染返回 null 会留下一行空标题。
 */
export function isDisplayableSessionRecord(session: Pick<SessionRecord, "filePath" | "backend" | "locator" | "automationRun">): boolean {
	// ssh locator 的 filePath 在规范化时被清空（远端路径不是本机路径），但记录本身可显示：
	// 导入的远端会话必须留在活动列表/最近列表里，否则用户一导入就从侧栏消失。
	// 判据必须与 sessionRecordToSummary（显示管线）同源，否则会留下空标题行。
	return Boolean(session.automationRun) || Boolean(session.filePath) || session.locator?.kind === "ssh" || session.backend === "dsh" || session.backend === "imagegen" || session.backend === "acp";
}
