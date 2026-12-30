import { preview, type ScheduleAction, type ScheduledTask } from "../ui/schedules";

let tasks: ScheduledTask[] = [];
let seq = 0;
export async function fixtureSchedules(action: ScheduleAction): Promise<ScheduledTask[]> {
  if (action.action === "list") return tasks;
  const old = tasks.find((t) => t.id === action.id);
  if (action.action === "save") {
    const next = { ...action.task, id: old?.id ?? String(++seq), queued: false, running: false, projectPath: "",
      nextAt: action.enabled ? preview(action.task.schedule, Date.now()) : null, history: old?.history ?? [] };
    tasks = [next, ...tasks.filter((t) => t !== old)];
  } else if (old) {
    if (action.action === "delete") tasks = tasks.filter((t) => t !== old);
    if (action.action === "enable") old.nextAt = action.enabled ? preview(old.schedule, Date.now()) : null;
    if (action.action === "run") old.history.unshift({ startedAt: Date.now(), manual: true, ok: true, message: "已生成项目简报" });
  }
  return [...tasks];
}
