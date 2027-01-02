import { tr } from "./i18n";
import type { ChatRetryState } from "./api";
import type { LiveActivityState, TimelineEntry } from "./timelineModel";

export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const time = { hours, minutes: minutes % 60, seconds: seconds % 60 };
  if (hours) return tr("%{hours}小时%{minutes}分%{seconds}秒", time);
  return minutes ? tr("%{minutes}分%{seconds}秒", time) : tr("%{seconds}秒", time);
}

// 时钟只在活动变化时记录起点，恢复运行中的会话时用本轮首条消息时间补齐总计，
// 发送消息时间晚到时只允许把总计起点提前。定时刷新不重算消息列表。并行调用分别计时，
// 和运行条一样显示最后一个未结束的调用，切回较早的调用时沿用原起点。
export function createActivityClock() {
  let turn = "";
  let totalStart = 0;
  let step = "";
  let stepStart = 0;
  const tools = new Map<string, number>();
  return (context: string, entries: TimelineEntry[], activity: LiveActivityState | null, retry: ChatRetryState | null, now: number) => {
    if (!activity) {
      turn = "";
      tools.clear();
      return null;
    }
    const lastUserIndex = entries.findLastIndex(entry => entry.kind === "user");
    const user = lastUserIndex >= 0 ? entries[lastUserIndex] : undefined;
    const assistantEntries = entries.slice(lastUserIndex + 1)
      .filter((entry): entry is Extract<TimelineEntry, { kind: "assistant-turn" }> => entry.kind === "assistant-turn");
    const firstAssistantTime = assistantEntries
      .flatMap(entry => entry.messages)
      .map(message => message.timestamp)
      .find((timestamp): timestamp is number => typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0);
    const assistant = assistantEntries[assistantEntries.length - 1]?.messages.at(-1);
    const key = `${context}:${user?.renderKey ?? assistant?.renderKey ?? assistant?.id ?? ""}`;
    if (key !== turn) {
      turn = key;
      step = "";
      tools.clear();
      stepStart = 0;
      totalStart = now;
    }
    const userTimestamp = user?.kind === "user" ? user.message.timestamp : undefined;
    const normalizeTimestamp = (timestamp: number | undefined) => {
      if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0) return undefined;
      const milliseconds = timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
      return milliseconds <= now ? milliseconds : undefined;
    };
    const candidateStart = normalizeTimestamp(userTimestamp) ?? normalizeTimestamp(firstAssistantTime);
    if (candidateStart !== undefined && candidateStart < totalStart) {
      totalStart = candidateStart;
    }
    const ids = activity.runningToolIds;
    if (ids?.length) {
      for (const id of ids) if (!tools.has(id)) tools.set(id, now);
      step = "tool";
      stepStart = tools.get(ids[ids.length - 1])!;
    } else {
      const phase = retry ? `${retry.attempt}:${!!retry.inFlight}` : assistant?.renderKey ?? assistant?.id ?? "";
      const next = `${activity.kind}:${phase}`;
      if (step !== next) {
        step = next;
        stepStart = retry?.startedAt && !retry.inFlight ? Math.max(totalStart, Math.min(now, retry.startedAt)) : now;
      }
    }
    return { totalStart, stepStart };
  };
}
