export type Schedule =
  | { kind: "once"; date: string; time: string }
  | { kind: "interval"; minutes: number }
  | { kind: "weekly"; days: number[]; time: string };

export interface TaskDefinition {
  name: string;
  projectId: string;
  provider: string;
  modelId: string;
  prompt: string;
  schedule: Schedule;
}

export interface ScheduledTask extends TaskDefinition {
  id: string;
  projectPath: string;
  nextAt: number | null;
  queued: boolean;
  running: boolean;
  history: { startedAt: number; manual: boolean; ok: boolean; message: string }[];
}

export type ScheduleAction =
  | { action: "list" }
  | { action: "save"; id?: string; enabled: boolean; task: TaskDefinition }
  | { action: "enable"; id: string; enabled: boolean }
  | { action: "run" | "delete"; id: string };

export const copy = {
  title: "定时任务", create: "新建任务", edit: "编辑任务", save: "保存任务", close: "关闭定时任务", cancel: "取消",
  empty: "还没有定时任务", example: "例如，每个工作日早上检查项目变更，生成一份简报。",
  note: "本机时间 · 需保持 PiDeck 运行，错过的计划重启后补跑一次。",
  caution: "每次在所选目录新建 pi 会话，可执行工具并产生模型费用。",
  loading: "正在加载…", retry: "重试", failed: "无法读取定时任务", refresh: "刷新模型", noModel: "没有可用模型，请先在设置中配置 pi 模型。",
  name: "任务名称", nameHint: "例如：每日代码简报", instruction: "任务指令", promptHint: "描述要在项目中执行的操作，以及期望的输出…",
  project: "执行项目", model: "执行模型", chooseProject: "选择本地项目", chooseModel: "选择 pi 模型", noProject: "请先添加可用的本地项目。",
  filter: "输入关键词筛选", noMatch: "没有匹配项", frequency: "执行频率", time: "本地时间", date: "日期", minutes: "间隔（分钟）",
  interval: "固定间隔", once: "仅一次", weekly: "每周", daily: "每天", weekdays: "工作日", days: ["日", "一", "二", "三", "四", "五", "六"],
  next: "下次执行", paused: "已暂停", done: "已结束", running: "运行中", queued: "排队中", active: "已启用", pause: "暂停", resume: "启用",
  run: "立即运行", remove: "删除任务", confirm: "确认删除", deleteHint: "将删除此任务和运行记录，保留已生成的会话。",
  history: "运行记录", noRuns: "尚未运行", success: "成功", error: "失败", auto: "定时", manual: "手动", back: "返回", enable: "保存后启用",
  invalidName: "请填写任务名称（最多 100 字）", invalidPrompt: "请填写任务指令（最多 16000 字）", invalidTarget: "请选择有效的项目和模型",
  invalidSchedule: "请选择执行日并填写有效时间（HH:MM）", invalidOnce: "请填写有效的未来日期和时间",
  invalidInterval: "间隔应为 1–43200 之间的整数（分钟）",
};

export const week = [1, 2, 3, 4, 5, 6, 0];
export const workdays = week.slice(0, 5);
const two = (n: number) => String(n).padStart(2, "0");
export const dateOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export function stamp(ms: number) {
  const d = new Date(ms);
  return `${dateOf(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function frequency(s: Schedule) {
  if (s.kind === "interval") return `每 ${s.minutes} 分钟`;
  if (s.kind === "once") return `${s.date} ${s.time}`;
  const days = s.days.length === 7 ? copy.daily : s.days.join() === workdays.join() ? copy.weekdays : `每周${s.days.map((d) => copy.days[d]).join("、")}`;
  return `${days} ${s.time}`;
}

/** Editor preview only. The native scheduler validates and persists the actual next slot. */
export function preview(s: Schedule, at: number): number | null {
  if (s.kind === "interval") return Number.isInteger(s.minutes) && s.minutes >= 1 && s.minutes <= 43200 ? at + s.minutes * 60000 : null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) return null;
  const [hour, minute] = s.time.split(":").map(Number);
  if (s.kind === "once") {
    const [y, m, day] = s.date.split("-").map(Number);
    const d = new Date(y, m - 1, day, hour, minute);
    return d.getTime() > at && stamp(d.getTime()) === `${s.date} ${s.time}` ? d.getTime() : null;
  }
  for (let i = 0; i <= 14; i++) {
    const d = new Date(at);
    d.setDate(d.getDate() + i);
    d.setHours(hour, minute, 0, 0);
    if (d.getTime() > at && s.days.includes(d.getDay()) && d.getHours() === hour && d.getMinutes() === minute) return d.getTime();
  }
  return null;
}
