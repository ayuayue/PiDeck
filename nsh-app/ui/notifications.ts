import { tr } from "./i18n";
import { computed, signal } from "nsh";
import type { ChatRuntime } from "./api";

const titles = {
  ask: "等待回答", plan: "计划待确认", permission: "等待授权",
  completed: "任务已完成", failed: "任务失败",
};
export type Attention = { kind: keyof typeof titles; id: string | number; text?: string | null };
export type Destination = { projectId: string; sessionId: string | null };
export type ToastTone = "info" | "danger" | "success";
export type ToastItem = {
  id: number;
  text: string;
  tone: ToastTone;
  title: string;
  name?: string;
  target?: Destination;
  pending?: boolean;
  sticky?: boolean;
  preferSystem?: boolean;
};

/** 普通操作与会话提醒共用一个限长列表。去重状态独立于卡片寿命，关闭后不会在下次轮询重现。 */
export function createNotifications() {
  const items = signal<ToastItem[]>([]);
  const latest = computed(() => items()[0] ?? null);
  const waiting: ToastItem[] = [];
  const timers = new Map<number, number>();
  const pauseTimers = new Map<number, number>();
  const seen = new Map<string, { key: string; item?: ToastItem }>();
  const goalCursors = new Map<string, number>();
  let serial = 0;
  let desktop: { show: (item: ToastItem) => void; remove: (id: number) => void } | undefined;

  function clearTimer(id: number) {
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
    const paused = pauseTimers.get(id);
    if (paused !== undefined) clearTimeout(paused);
    pauseTimers.delete(id);
  }
  function pause(id: number) {
    if (!items().some(item => item.id === id && !item.sticky)) return;
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
    // 悬停/聚焦可暂停计时，但焦点或悬停事件丢失时也必须兜底关闭，不能永久停留。
    if (!pauseTimers.has(id)) {
      pauseTimers.set(id, setTimeout(() => dismiss(id), 15000));
    }
  }
  function dismiss(id: number) {
    clearTimer(id);
    const queued = waiting.findIndex(item => item.id === id);
    if (queued >= 0) {
      waiting.splice(queued, 1);
      return;
    }
    if (!items().some(item => item.id === id)) return;
    items.set(items().filter(item => item.id !== id));
    desktop?.remove(id);
    const next = waiting.shift();
    if (next) display(next);
  }
  function opened(id: number) {
    // 点击只负责回到提问所在的会话，不能代替回答或手动关闭。
    if (items().some(item => item.id === id && item.sticky)) desktop?.remove(id);
    else dismiss(id);
  }
  function resume(item: ToastItem) {
    clearTimer(item.id);
    if (item.sticky || !items().some(current => current.id === item.id)) return;
    const ms = item.tone === "danger" ? 8000 : item.pending ? 15000 : item.target ? 8000 : 3500;
    timers.set(item.id, setTimeout(() => dismiss(item.id), ms));
  }
  function display(item: ToastItem) {
    items.set([item, ...items()]);
    resume(item);
    if (item.target) desktop?.show(item);
  }
  function post(data: Omit<ToastItem, "id">) {
    // 同一普通文案重复出现时不重建卡片，避免连续失败不断重置寿命导致一直显示。
    if (!data.target) {
      const duplicate = items().find(old => !old.target && old.text === data.text && old.tone === data.tone);
      if (duplicate) return duplicate;
    }
    const item = { ...data, get title() { return data.title; }, id: ++serial };
    for (const old of items()) {
      if (old.sticky) continue;
      if (data.target ? old.target?.sessionId === data.target.sessionId && old.target?.projectId === data.target.projectId
        : !old.target && old.text === data.text) dismiss(old.id);
    }
    if (items().length >= 3) {
      const oldest = items().filter(old => !old.sticky).at(-1);
      if (!oldest) {
        // 三条全是待回答问题时，新提问排队，不能挤掉仍在等待的提问。
        if (item.sticky) waiting.push(item);
        return item;
      }
      dismiss(oldest.id);
    }
    display(item);
    return item;
  }
  function showToast(text: string, tone: ToastTone = "info", target?: Destination, title?: string) {
    post({ text, tone, target, preferSystem: !!target && tone !== "info",
      get title() { return title ?? tr(tone === "danger" ? "操作失败" : tone === "success" ? "操作成功" : "提示"); } });
  }
  function sync(runtimes: ChatRuntime[], resolve: (rt: ChatRuntime) => { sessionId: string | null; name: string; skip?: boolean }) {
    const current = new Set<string>();
    for (const rt of runtimes) {
      const runtime = `${rt.backend}:${rt.runtimeId}`;
      const attention = rt.attention;
      if (!attention) continue;
      current.add(runtime);
      const { kind, id, text } = attention;
      const key = `${kind}:${id}`;
      const previous = seen.get(runtime);
      if (previous?.key === key) continue;
      if (previous?.item?.pending) dismiss(previous.item.id);
      const { sessionId, name, skip } = resolve(rt);
      const handled = kind === "completed" && typeof id === "number" && id <= (goalCursors.get(runtime) ?? -1);
      const item = skip || handled ? undefined : post({
        tone: kind === "failed" ? "danger" : kind === "completed" ? "success" : "info",
        preferSystem: kind === "ask" || kind === "completed" || kind === "failed",
        get title() { return tr(titles[kind]); }, name, text: text || name,
        target: { sessionId, projectId: rt.projectId }, pending: kind !== "completed" && kind !== "failed", sticky: kind === "ask",
      });
      seen.set(runtime, { key, item });
    }
    for (const runtime of goalCursors.keys()) {
      if (!runtimes.some(rt => `${rt.backend}:${rt.runtimeId}` === runtime)) goalCursors.delete(runtime);
    }
    for (const [runtime, previous] of seen) {
      if (current.has(runtime)) continue;
      if (previous.item?.pending) dismiss(previous.item.id);
      seen.delete(runtime);
    }
  }
  function clear() {
    waiting.length = 0;
    for (const item of items()) dismiss(item.id);
    seen.clear();
    goalCursors.clear();
    desktop = undefined;
  }
  return { items, latest, showToast, dismiss, opened, pause, resume, sync, clear,
    // 会话轮询可能先于全局快照结算目标。只抑制这一轮，下一轮有更大的游标。
    goalSettled(backend: string, runtimeId: number, cursor: number) {
      goalCursors.set(`${backend}:${runtimeId}`, cursor);
    },
    connect(driver: NonNullable<typeof desktop>) { desktop = driver; },
  };
}
export type NotificationCenter = ReturnType<typeof createNotifications>;
