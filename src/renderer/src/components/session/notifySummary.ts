/**
 * notifySummary — 「扩展通知」类 custom 消息的纯解析与展示判定。
 *
 * 背景：pi 用 `sendCustomMessage(customType, content, { display })` 给界面发扩展消息，
 * 会话文件里落成 `custom_message` 条目。子代理插件在后台任务完成时正是用这条通道
 * 唤醒父会话（`triggerTurn`），所以这条消息既是「通知」，也是**回合边界**。
 * 旧实现整条丢弃（projector 只认 user/assistant/toolResult），导致唤醒不可见、
 * 两个回合被并进同一个 run，上一轮「最终回答」退化成「中间回答」被折叠。
 *
 * 本模块只做两件纯事：
 * 1. 白名单判定：只把面向用户的「通知」类 customType 渲染成卡片。像
 *    `pi-deck-plan-mode-context` 这类 display:false 的内部上下文注入（实测 22 条）
 *    继续不显示——否则时间线会多出一整类噪声卡片。
 * 2. 文案解析：把插件固定格式的首行解析成状态与子代理名，供折叠行展示；
 *    解析不出来就退化成「首行原文」，绝不隐藏信息。
 *
 * 纯函数，无 React 依赖；tests/sessionNotifySummary.test.mjs 覆盖。
 */

/**
 * 白名单：会被渲染成时间线卡片的 customType。
 *
 * subagent-notify / subagent-notification：pi-subagents 后台任务完成/失败/暂停/停止
 * （notify.ts 的 sendCompletion 使用 `subagent-notify`，历史版本用过另一种命名）。
 * subagent_control_notice / subagent_supervisor_request：子代理控制与请求父代理介入。
 */
export const NOTIFY_CUSTOM_TYPES: ReadonlySet<string> = new Set(["subagent-notify", "subagent-notification", "subagent_control_notice", "subagent_supervisor_request"]);

/** customType 是否为需要展示的通知类消息。 */
export function isNotifiableCustomType(customType: unknown): boolean {
	return typeof customType === "string" && NOTIFY_CUSTOM_TYPES.has(customType);
}

export type NotifySummaryStatus = "completed" | "failed" | "paused" | "stopped" | "unknown";

export type NotifySummary = {
	kind: "extension" | "subagent";
	status: NotifySummaryStatus;
	agents: string[];
	headline: string;
	body: string;
	durationMs?: number;
	toolUses?: number;
};

function taskStatus(value: string): NotifySummaryStatus {
	if (/^(?:done|completed?|success|已?完成)$/i.test(value)) return "completed";
	if (/^(?:fail(?:ed)?|error|失败)$/i.test(value)) return "failed";
	if (/^(?:paused?|已?暂停)$/i.test(value)) return "paused";
	if (/^(?:stop(?:ped)?|cancelled|canceled|已?(?:停止|中止|取消))$/i.test(value)) return "stopped";
	return "unknown";
}

function count(value: string | undefined): number | undefined {
	return value && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

// result 是未转义的自由文本（可含代码、标签和 &），不是合法 XML。
// 分别从结果前后读取元数据，避免结果里的示例覆盖真实状态或用量。
function parseTaskNotification(text: string): NotifySummary {
	const start = text.indexOf("<result>");
	const end = text.lastIndexOf("</result>");
	const header = start < 0 ? text : text.slice(0, start);
	const usage = start < 0 ? text : end > start ? text.slice(end + "</result>".length) : "";
	const headline = header.match(/<summary>([\s\S]*?)<\/summary>/)?.[1].trim() ?? "";
	const name = headline.match(/^Agent\s+"(.+)"(?:\s|$)/i)?.[1].trim();
	return {
		kind: "subagent",
		status: taskStatus(header.match(/<status>([^<]*)<\/status>/)?.[1].trim() ?? ""),
		agents: name ? [name] : [],
		headline,
		body: start >= 0 && end > start ? text.slice(start + "<result>".length, end).trim() : "",
		durationMs: count(usage.match(/<duration_ms>(\d+)<\/duration_ms>/)?.[1]),
		toolUses: count(usage.match(/<tool_uses>(\d+)<\/tool_uses>/)?.[1]),
	};
}

export function parseNotifySummary(text: string): NotifySummary {
	const raw = (text ?? "").trim();
	if (raw.startsWith("<task-notification>")) return parseTaskNotification(raw);

	const split = raw.indexOf("\n");
	const headline = split < 0 ? raw : raw.slice(0, split).trim();
	const body = split < 0 ? "" : raw.slice(split + 1).trim();
	// 旧版任务模板只看状态槽位，不从普通通知、代理名称或正文猜测执行结果。
	const legacy = headline.match(/^(?:(?:detached )?(?:background|foreground) tasks?\s+([a-z]+)|(?:后台任务|子代理)([^：:（(\s]+))/i);
	if (!legacy) return { kind: "extension", status: "unknown", agents: [], headline, body };
	const agents = [...headline.matchAll(/\*\*(.+?)\*\*/g)].map((match) => match[1].trim()).filter(Boolean);
	return { kind: "subagent", status: taskStatus(legacy[1] ?? legacy[2]), agents, headline, body };
}
