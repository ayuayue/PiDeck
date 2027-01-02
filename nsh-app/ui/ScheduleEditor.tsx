import { tr } from './i18n';
import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Check, ChevronDown } from "nsh-icon-lucide";
import type { ModelInfo } from "./api";
import { providerLabel } from "./ComposerPickers";
import { Icon } from "./icon";
import { copy as c, dateOf, preview, stamp, week, workdays, type Schedule, type ScheduledTask, type ScheduleAction } from "./schedules";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";

export function Action(props: {
  p: Palette; label: string; onPress: () => void; active?: boolean; disabled?: boolean; primary?: boolean; danger?: boolean; icon?: string;
}) {
  const { p } = props;
  const color = () => props.primary ? p.onBrand : props.danger ? p.danger : props.active ? p.brand : p.charcoal;
  return (
    <View role="button" accessible focusable accessibilityLabel={tr(props.label)} onPress={() => { if (!props.disabled) props.onPress(); }}
      focusVisibleStyle={{ borderColor: p.ink }}
      hoverStyle={{ backgroundColor: props.primary ? p.brandHover : p.ashHover }}
      style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, borderRadius: RADIUS.control, flexDirection: "row", gap: GAP.tight,
        alignItems: "center", justifyContent: "center", opacity: props.disabled ? 0.5 : 1,
        backgroundColor: props.primary ? p.brand : props.active ? p.brandSoft : props.danger ? p.dangerBg : "transparent",
        borderWidth: 1, borderColor: props.active ? p.brandBorder : "transparent" }}>
      <If when={!!props.icon}>{() => <Icon icon={props.icon!} size={14} style={{ color: color() }} />}</If>
      <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, fontWeight: 500, color: color() }}>{tr(props.label)}</Text>
    </View>
  );
}

export function ScheduleEditor(props: {
  p: Palette; wb: Workbench; task?: ScheduledTask; busy: boolean; cancel: () => void; save: (action: ScheduleAction) => void;
}) {
  const { p, wb, task } = props;
  const projects = () => wb.projects().filter((x) => x.kind !== "chat" && x.exists && !!x.path);
  const projectId = signal(task?.projectId ?? projects().find((x) => x.id === wb.selectedProjectId())?.id ?? projects()[0]?.id ?? "");
  const project = () => projects().find((x) => x.id === projectId());
  const models = signal<ModelInfo[]>([]);
  const key = (m: ModelInfo) => `${m.provider}/${m.id}`;
  const modelLabel = (m: ModelInfo) => m.groupName ? `${providerLabel(m)} / ${m.id}` : key(m);
  const modelKey = signal(task ? `${task.provider}/${task.modelId}` : "");
  const model = () => models().find((m) => key(m) === modelKey());
  const loading = signal(false);
  const error = signal("");
  const picker = signal<"project" | "model" | null>(null);
  const query = signal("");
  const name = signal(task?.name ?? "");
  const prompt = signal(task?.prompt ?? "");
  const enabled = signal(!task || !!task.nextAt);
  const initial = task?.schedule;
  const kind = signal<Schedule["kind"]>(initial?.kind ?? "weekly");
  const time = signal(initial && initial.kind !== "interval" ? initial.time : "09:00");
  const date = signal(initial?.kind === "once" ? initial.date : dateOf(new Date(Date.now() + 86400000)));
  const minutes = signal(initial?.kind === "interval" ? String(initial.minutes) : "60");
  const days = signal(initial?.kind === "weekly" ? initial.days : workdays);
  const schedule = (): Schedule => kind() === "interval" ? { kind: "interval", minutes: /^\d+$/.test(minutes()) ? Number(minutes()) : 0 }
    : kind() === "once" ? { kind: "once", time: time(), date: date() } : { kind: "weekly", time: time(), days: days() };
  const next = () => {
    const s = schedule();
    if (s.kind === "interval" && initial?.kind === "interval" && s.minutes === initial.minutes && task?.nextAt) return task.nextAt;
    return preview(s, Date.now());
  };
  const scheduleError = () => tr(kind() === "interval" ? c.invalidInterval : kind() === "once" ? c.invalidOnce : c.invalidSchedule);
  const load = async (sync: boolean) => {
    if (loading()) return;
    loading.set(true);
    error.set("");
    try {
      const data = await (sync ? wb.api.modelCatalogSync?.() : wb.api.modelCatalog?.());
      models.set(data?.models ?? []);
      if (!modelKey() && models().length && !data?.ambiguousDefault && !data?.defaultModel?.groupDisabled) {
        const preferred = data?.defaultModel;
        modelKey.set(key(preferred && models().some((m) => key(m) === key(preferred)) ? preferred : models()[0]));
      }
    } catch (err) { error.set(String(err)); } finally { loading.set(false); }
  };
  void load(false);
  const save = () => {
    const m = model();
    if (!name().trim() || name().trim().length > 100) return error.set(tr(c.invalidName));
    if (!prompt().trim() || prompt().trim().length > 16000) return error.set(tr(c.invalidPrompt));
    if (!project() || !m) return error.set(tr(c.invalidTarget));
    if (!next()) return error.set(scheduleError());
    error.set("");
    props.save({ action: "save", id: task?.id, enabled: enabled(), task: {
      name: name().trim(), prompt: prompt().trim(), projectId: projectId(), provider: m.provider, modelId: m.id, schedule: schedule(),
    } });
  };
  const options = () => (picker() === "project" ? projects().map((x) => ({ id: x.id, label: x.name, detail: x.path }))
    : models().map((x) => ({ id: key(x), label: x.name || x.id, detail: modelLabel(x) })))
    .filter((x) => `${x.label} ${x.detail}`.toLowerCase().includes(query().trim().toLowerCase()));
  const label = { fontFamily: FONT_SANS, fontSize: TYPE.control, color: p.charcoal, fontWeight: 600 as const };
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, color: p.graphite };
  const field = { height: CONTROL.lg, paddingHorizontal: SPACE.md, borderWidth: 1, borderColor: p.hairlineStrong,
    backgroundColor: p.canvasRaised, borderRadius: RADIUS.control, color: p.ink, fontFamily: FONT_SANS, fontSize: TYPE.control, placeholderColor: p.graphite };
  const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: GAP.related };
  const footer = { ...row, backgroundColor: p.rail, paddingHorizontal: SPACE.panel, paddingVertical: SPACE.md, borderTopWidth: 1, borderTopColor: p.hairline };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={!!picker()}>
        {() => <View style={{ flex: 1, minHeight: 0, padding: SPACE.panel, gap: GAP.group }}>
          <View style={row}>
            <Action p={p} label={c.back} onPress={() => picker.set(null)} />
            <Input autoFocus value={query()} placeholder={tr(c.filter)} onChange={({ value }) => query.set(value)} style={{ ...field, flex: 1 }} />
            <If when={picker() === "model"}><Action p={p} label={c.refresh} disabled={loading()} onPress={() => void load(true)} /></If>
          </View>
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <If when={!options().length}><Text style={hint}>{tr(loading() ? c.loading : query() ? c.noMatch : picker() === "project" ? c.noProject : c.noModel)}</Text></If>
            <Each of={options()} key={(x) => x.id}>{(get) => (
              <View accessible role="button" focusable accessibilityLabel={get().label} hoverStyle={{ backgroundColor: p.ashHover }}
                focusVisibleStyle={{ backgroundColor: p.ashActive }}
                style={{ ...row, backgroundColor: get().id === (picker() === "project" ? projectId() : modelKey()) ? p.ash : "transparent", padding: SPACE.md, borderRadius: RADIUS.control }} onPress={() => {
                  if (picker() === "project") projectId.set(get().id); else modelKey.set(get().id);
                  picker.set(null);
                }}>
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <Text style={label}>{get().label}</Text><Text style={hint}>{get().detail}</Text>
                </View>
                <If when={get().id === (picker() === "project" ? projectId() : modelKey())}><Icon icon={Check} size={16} style={{ color: p.brand }} /></If>
              </View>
            )}</Each>
          </Scroll>
        </View>}
      </If>
      <If when={!picker()}>
        {() => <View style={{ flex: 1, minHeight: 0 }}>
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: SPACE.panel, paddingVertical: SPACE.lg, gap: GAP.group }}>
              <View style={{ gap: GAP.tight }}>
                <Text style={label}>{tr(c.name)}</Text>
                <Input value={name()} placeholder={tr(c.nameHint)} accessibilityLabel={tr(c.name)} onChange={({ value }) => name.set(value)} style={field} />
              </View>
              <View style={row}>
                <Each of={["project", "model"]} key={(id) => id}>{(id) => (
                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                    <Text style={label}>{tr(id() === "project" ? c.project : c.model)}</Text>
                    <View accessible role="button" focusable accessibilityLabel={tr(id() === "project" ? c.chooseProject : c.chooseModel)}
                      onPress={() => { query.set(""); picker.set(id() === "project" ? "project" : "model"); }}
                      focusVisibleStyle={{ borderColor: p.ink }} hoverStyle={{ backgroundColor: p.ashHover }} style={{ ...field, ...row }}>
                      <Text style={{ ...label, flex: 1, numberOfLines: 1 }}>{id() === "project" ? project()?.name ?? tr(c.chooseProject) : loading() ? tr(c.loading) : model() ? modelLabel(model()!) : tr(c.chooseModel)}</Text>
                      <Icon icon={ChevronDown} size={14} style={{ color: p.graphite }} />
                    </View>
                  </View>
                )}</Each>
              </View>
              <View style={{ gap: GAP.tight }}>
                <Text style={label}>{tr(c.instruction)}</Text>
                <Input multiline value={prompt()} placeholder={tr(c.promptHint)} accessibilityLabel={tr(c.instruction)} onChange={({ value }) => prompt.set(value)}
                  style={{ ...field, height: 76, paddingVertical: SPACE.sm, lineHeight: 19 }} />
              </View>
              <View style={{ ...row, gap: GAP.group }}>
                <Text style={label}>{tr(c.frequency)}</Text>
                <View style={{ ...row, flexShrink: 1, flexWrap: "wrap", gap: GAP.tight, borderRadius: RADIUS.panel, backgroundColor: p.ash, padding: SPACE.xs }}>
                  <Action p={p} label={c.weekdays} active={kind() === "weekly" && days().join() === workdays.join()} onPress={() => { days.set(workdays); kind.set("weekly"); }} />
                  <Action p={p} label={c.daily} active={kind() === "weekly" && days().length === 7} onPress={() => { days.set(week); kind.set("weekly"); }} />
                  <Action p={p} label={c.weekly} active={kind() === "weekly" && days().length !== 7 && days().join() !== workdays.join()} onPress={() => { days.set([1]); kind.set("weekly"); }} />
                  <Action p={p} label={c.interval} active={kind() === "interval"} onPress={() => kind.set("interval")} />
                  <Action p={p} label={c.once} active={kind() === "once"} onPress={() => kind.set("once")} />
                </View>
              </View>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <If when={kind() === "weekly"}>
                  <Each of={week} key={(day) => day}>{(day) => (
                    <Action p={p} label={c.days[day()]} active={days().includes(day())}
                      onPress={() => days.set(week.filter((d) => d === day() ? !days().includes(d) : days().includes(d)))} />
                  )}</Each>
                </If>
                <If when={kind() === "interval"}>
                  <Text style={label}>{tr(c.minutes)}</Text>
                  <Input value={minutes()} accessibilityLabel={tr(c.minutes)} onChange={({ value }) => minutes.set(value)} style={{ ...field, width: 100 }} />
                </If>
                <If when={kind() === "once"}>
                  <Text style={label}>{tr(c.date)}</Text>
                  <Input value={date()} placeholder="YYYY-MM-DD" accessibilityLabel={tr(c.date)} onChange={({ value }) => date.set(value)} style={{ ...field, width: 140 }} />
                </If>
                <If when={kind() !== "interval"}>
                  <Text style={label}>{tr(c.time)}</Text>
                  <Input value={time()} placeholder="HH:MM" accessibilityLabel={tr(c.time)} onChange={({ value }) => time.set(value)} style={{ ...field, width: 88 }} />
                </If>
              </View>
              <Text style={hint}>{tr(c.caution)}</Text>
            </View>
          </Scroll>
          <View style={footer}>
            <Action p={p} label={c.enable} active={enabled()} icon={enabled() ? Check : undefined} onPress={() => enabled.set(!enabled())} />
            <Text style={{ ...hint, flex: 1, color: next() ? p.graphite : p.danger }}>{!next() ? scheduleError() : enabled() ? `${tr(c.next)}  ${stamp(next()!)}` : tr(c.paused)}</Text>
            <Action p={p} label={c.cancel} onPress={props.cancel} />
            <Action p={p} label={c.save} disabled={props.busy || loading()} primary onPress={save} />
          </View>
        </View>}
      </If>
      <If when={!!error()}><Text style={{ ...hint, paddingHorizontal: SPACE.panel, paddingBottom: SPACE.md, color: p.danger }}>{error()}</Text></If>
    </View>
  );
}
