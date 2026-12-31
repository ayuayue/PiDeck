import { tr } from "./i18n";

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
  get title() { return tr("定时任务"); }, get create() { return tr("新建任务"); }, get edit() { return tr("编辑任务"); }, get save() { return tr("保存任务"); }, get close() { return tr("关闭定时任务"); }, get cancel() { return tr("取消"); },
  get empty() { return tr("还没有定时任务"); }, get example() { return tr("例如，每个工作日早上检查项目变更，生成一份简报。"); },
  get note() { return tr("本机时间 · 需保持 PiDeck 运行，错过的计划重启后补跑一次。"); },
  get caution() { return tr("每次在所选目录新建 pi 会话，可执行工具并产生模型费用。"); },
  get loading() { return tr("正在加载…"); }, get retry() { return tr("重试"); }, get failed() { return tr("无法读取定时任务"); }, get refresh() { return tr("刷新模型"); }, get noModel() { return tr("没有可用模型，请先在设置中配置 pi 模型。"); },
  get name() { return tr("任务名称"); }, get nameHint() { return tr("例如：每日代码简报"); }, get instruction() { return tr("任务指令"); }, get promptHint() { return tr("描述要在项目中执行的操作，以及期望的输出…"); },
  get project() { return tr("执行项目"); }, get model() { return tr("执行模型"); }, get chooseProject() { return tr("选择本地项目"); }, get chooseModel() { return tr("选择 pi 模型"); }, get noProject() { return tr("请先添加可用的本地项目。"); },
  get filter() { return tr("输入关键词筛选"); }, get noMatch() { return tr("没有匹配项"); }, get frequency() { return tr("执行频率"); }, get time() { return tr("本地时间"); }, get date() { return tr("日期"); }, get minutes() { return tr("间隔（分钟）"); },
  get interval() { return tr("固定间隔"); }, get once() { return tr("仅一次"); }, get weekly() { return tr("每周"); }, get daily() { return tr("每天"); }, get weekdays() { return tr("工作日"); }, get days() { return ["日", "一", "二", "三", "四", "五", "六"].map(day => tr(day)); },
  get next() { return tr("下次执行"); }, get paused() { return tr("已暂停"); }, get done() { return tr("已结束"); }, get running() { return tr("运行中"); }, get queued() { return tr("排队中"); }, get active() { return tr("已启用"); }, get pause() { return tr("暂停"); }, get resume() { return tr("启用"); },
  get run() { return tr("立即运行"); }, get remove() { return tr("删除任务"); }, get confirm() { return tr("确认删除"); }, get deleteHint() { return tr("将删除此任务和运行记录，保留已生成的会话。"); },
  get history() { return tr("运行记录"); }, get noRuns() { return tr("尚未运行"); }, get success() { return tr("成功"); }, get error() { return tr("失败"); }, get auto() { return tr("定时"); }, get manual() { return tr("手动"); }, get back() { return tr("返回"); }, get enable() { return tr("保存后启用"); },
  get invalidName() { return tr("请填写任务名称（最多 100 字）"); }, get invalidPrompt() { return tr("请填写任务指令（最多 16000 字）"); }, get invalidTarget() { return tr("请选择有效的项目和模型"); },
  get invalidSchedule() { return tr("请选择执行日并填写有效时间（HH:MM）"); }, get invalidOnce() { return tr("请填写有效的未来日期和时间"); },
  get invalidInterval() { return tr("间隔应为 1–43200 之间的整数（分钟）"); },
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
  if (s.kind === "interval") return tr("每 %{minutes} 分钟", { minutes: s.minutes });
  if (s.kind === "once") return `${s.date} ${s.time}`;
  const days = s.days.length === 7 ? copy.daily : s.days.join() === workdays.join() ? copy.weekdays : tr("每周%{days}", { days: s.days.map((d) => copy.days[d]).join(tr("、")) });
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
