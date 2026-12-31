import { tr } from './i18n';
import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { dialogAnimation } from "./plugins/motion";
import { ChevronRight, Clock, History, Pencil, Play, Plus, Trash2, X } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { Action, ScheduleEditor } from "./ScheduleEditor";
import { copy as c, frequency, stamp, type ScheduleAction, type ScheduledTask } from "./schedules";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, tip } from "./widgets";

type Props = { wb: Workbench; p: Palette };
const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: GAP.related };

function scheduleFrequency(task: ScheduledTask): string {
  const s = task.schedule;
  if (s.kind === 'interval') return tr('每 %{minutes} 分钟', { minutes: s.minutes });
  if (s.kind === 'once') return frequency(s);
  const days = s.days.length === 7 ? tr(c.daily) : s.days.join() === '1,2,3,4,5' ? tr(c.weekdays)
    : tr('每周 %{days}', { days: s.days.map((day) => tr(c.days[day])).join(', ') });
  return `${days} ${s.time}`;
}

export function ScheduleEntry(props: Props) {
  const { wb, p } = props;
  const open = signal(false);
  return (
    <View style={{ paddingHorizontal: SPACE.md }}>
      <View accessible focusable role="button" accessibilityLabel={tr(c.title)} onPress={() => open.set(true)}
        style={{ ...row, height: CONTROL.md, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }} hoverStyle={{ backgroundColor: p.ashHover }}>
        <Icon icon={Clock} size={15} style={{ color: p.slate }} />
        <Text style={{ flex: 1, fontSize: TYPE.control, fontFamily: FONT_SANS, fontWeight: 500, color: p.charcoal }}>{tr(c.title)}</Text>
        <Icon icon={ChevronRight} size={14} style={{ color: p.graphite }} />
      </View>
      <If when={open()}>{() => <ScheduleDialog wb={wb} p={p} close={() => open.set(false)} />}</If>
    </View>
  );
}

function ScheduleDialog(props: Props & { close: () => void }) {
  const { wb, p } = props;
  const tasks = signal<ScheduledTask[]>([]);
  const editing = signal<ScheduledTask | "new" | null>(null);
  const history = signal("");
  const confirming = signal("");
  const busy = signal(false);
  const loaded = signal(false);
  const error = signal("");
  const hint = { color: p.graphite, fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18 };
  const title = { color: p.ink, fontFamily: FONT_SANS, fontSize: TYPE.body, fontWeight: 600 as const };
  const close = () => { if (!busy()) props.close(); };
  const reset = () => { error.set(""); editing.set(null); confirming.set(""); };
  let version = 0;
  const request = async (action: ScheduleAction) => {
    if (busy()) return;
    const id = ++version;
    if (action.action !== "list") busy.set(true);
    try {
      const result = await wb.api.schedules(action);
      if (id !== version) return;
      tasks.set(result);
      if (action.action !== "list") reset();
    } catch (err) {
      if (id === version) error.set(String(err) || tr(c.failed));
    } finally {
      if (id === version) { busy.set(false); loaded.set(true); }
    }
  };
  const refresh = () => void request({ action: "list" });
  refresh();
  const timer = setInterval(() => { if (!editing() && !error() && !confirming()) refresh(); }, 3000);
  cleanup(() => { version++; clearInterval(timer); });
  const ended = (t: ScheduledTask) => !t.nextAt && t.schedule.kind === "once" && t.history.some((h) => !h.manual);
  const status = (t: ScheduledTask) => tr(t.running ? c.running : t.queued ? c.queued : t.nextAt ? c.active : ended(t) ? c.done : c.paused);
  const disabled = (t: ScheduledTask) => busy() || t.running || t.queued;
  return (
    <Dialog open animation={dialogAnimation(wb)} accessibilityLabel={tr(c.title)} backdropStyle={{ backgroundColor: p.overlay }}
      onCancel={close} onOpenChange={({ open }) => { if (!open) close(); }}
      style={{ width: 680, height: 552, alignSelf: "center", marginHorizontal: "auto", marginVertical: "auto", backgroundColor: p.paper,
        borderRadius: RADIUS.card, borderCurve: "continuous", overflow: "hidden", boxShadow: p.shadowModal }}>
      <View style={{ width: "100%", height: "100%", minHeight: 0 }}>
        <View style={{ ...row, paddingHorizontal: SPACE.panel, paddingVertical: SPACE.md, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
          <Icon icon={Clock} size={18} style={{ color: p.brand }} />
          <View style={{ flex: 1, gap: GAP.tight }}>
            <Text style={{ ...title, fontSize: TYPE.title }}>{tr(editing() ? editing() === "new" ? c.create : c.edit : c.title)}</Text>
            <Text style={hint}>{tr(c.note)}</Text>
          </View>
          <If when={!editing() && loaded() && !error()}><Action primary p={p} icon={Plus} label={c.create} onPress={() => editing.set("new")} /></If>
          <IconButton p={p} icon={X} tooltip={c.close} accessibilityLabel={c.close} onPress={close} />
        </View>
        <If when={!!error()}>
          <View style={{ ...row, paddingHorizontal: SPACE.panel, paddingVertical: SPACE.sm, backgroundColor: p.dangerBg }}>
            <Text style={{ ...hint, flex: 1, color: p.danger, numberOfLines: 2 }}>{error()}</Text>
            <If when={!editing()}><Action p={p} label={c.retry} onPress={() => { error.set(""); refresh(); }} /></If>
          </View>
        </If>
        <If when={!!editing()}>{() => {
          const task = editing();
          return <ScheduleEditor wb={wb} p={p} task={task && task !== "new" ? task : undefined} busy={busy()} save={(a) => void request(a)} cancel={reset} />;
        }}</If>
        <If when={!editing()}>{() => (
          <View style={{ flex: 1, minHeight: 0 }}>
            <If when={!tasks().length && !error()}>
              <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: GAP.related }}>
                <Icon icon={Clock} size={30} style={{ color: p.graphite }} />
                <Text style={title}>{tr(loaded() ? c.empty : c.loading)}</Text>
                <Text style={hint}>{tr(c.example)}</Text>
              </View>
            </If>
            <If when={tasks().length > 0}>
              <Scroll style={{ flex: 1, minHeight: 0 }}>
                <Each of={tasks()} key={(t) => `${t.id}:${t.nextAt}:${t.running}:${t.queued}:${t.history[0]?.startedAt}:${t.name}`}>{(get) => {
                  const t = () => tasks().find((x) => x.id === get().id) ?? get();
                  const project = () => wb.projects().find((x) => x.id === t().projectId)?.name ?? t().projectPath;
                  const target = () => `${project()}   ·   ${t().provider}/${t().modelId}`;
                  return (
                    <View style={{ paddingHorizontal: SPACE.panel, paddingVertical: SPACE.lg, gap: GAP.related, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
                      <View style={row}>
                        <Text tooltip={tip(p, t().name)} style={{ ...title, flex: 1, numberOfLines: 1 }}>{t().name}</Text>
                        <Text style={{ ...hint, color: t().nextAt ? p.success : p.graphite }}>{status(t())}</Text>
                        <Action p={p} icon={Play} label={c.run} disabled={disabled(t())} onPress={() => void request({ action: "run", id: t().id })} />
                        <If when={!ended(t())}><Action p={p} label={t().nextAt ? c.pause : c.resume} disabled={disabled(t())}
                          onPress={() => void request({ action: "enable", id: t().id, enabled: !t().nextAt })} /></If>
                        <IconButton p={p} icon={Pencil} tooltip={c.edit} accessibilityLabel={c.edit} disabled={disabled(t())} onPress={() => editing.set(t())} />
                        <IconButton p={p} icon={History} tooltip={c.history} accessibilityLabel={c.history} onPress={() => history.set(history() === t().id ? "" : t().id)} />
                        <IconButton p={p} icon={Trash2} tooltip={c.remove} accessibilityLabel={c.remove} disabled={disabled(t())} onPress={() => confirming.set(t().id)} />
                      </View>
                      <Text tooltip={tip(p, target())} style={{ ...hint, color: p.charcoal, numberOfLines: 1 }}>{target()}</Text>
                      <View style={row}>
                        <Text style={{ ...hint, flex: 1 }}>{scheduleFrequency(t())}{t().nextAt ? `   ·   ${tr(c.next)} ${stamp(t().nextAt!)}` : ""}</Text>
                        <If when={!!t().history.length && !t().running}>
                          <Text style={{ ...hint, color: t().history[0]?.ok ? p.success : p.danger }}>{tr(t().history[0]?.ok ? c.success : c.error)}</Text>
                        </If>
                      </View>
                      <If when={confirming() === t().id}>
                        <View style={row}>
                          <Text style={{ ...hint, flex: 1 }}>{tr(c.deleteHint)}</Text>
                          <Action p={p} label={c.cancel} onPress={() => confirming.set("")} />
                          <Action p={p} danger label={c.confirm} disabled={disabled(t())} onPress={() => void request({ action: "delete", id: t().id })} />
                        </View>
                      </If>
                      <If when={history() === t().id}>
                        <View style={{ padding: SPACE.md, backgroundColor: p.canvasRaised, borderRadius: RADIUS.control, gap: GAP.related }}>
                          <Text style={title}>{tr(c.history)}</Text>
                          <If when={!t().history.length}><Text style={hint}>{tr(c.noRuns)}</Text></If>
                          <Each of={t().history} key={(h) => h.startedAt}>{(run) => (
                            <View style={{ gap: GAP.tight }}>
                              <Text style={hint}>{stamp(run().startedAt)} · {tr(run().manual ? c.manual : c.auto)}</Text>
                              <Text style={{ ...hint, color: run().ok ? p.charcoal : p.danger }}>{run().message}</Text>
                            </View>
                          )}</Each>
                        </View>
                      </If>
                    </View>
                  );
                }}</Each>
              </Scroll>
            </If>
          </View>
        )}</If>
      </View>
    </Dialog>
  );
}
