import { tr } from './i18n';
import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { TaskDialog } from "./api";
import { CONTROL, FONT_SANS, GAP, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";

function Action(props: {
  p: Palette;
  label: string;
  press: () => void;
  primary?: boolean;
  disabled: () => boolean;
}) {
  const { p, primary } = props;
  return (
    <View role="button" accessible focusable accessibilityLabel={tr(props.label)}
      onPress={() => { if (!props.disabled()) props.press(); }}
      style={{ minHeight: CONTROL.md, paddingHorizontal: SPACE.md, alignItems: "center", justifyContent: "center",
        borderRadius: RADIUS.control, backgroundColor: primary ? p.accent : p.paper, opacity: props.disabled() ? 0.5 : 1 }}
      hoverStyle={{ backgroundColor: primary ? p.charcoal : p.ash }} activeStyle={{ opacity: 0.8 }}>
      <Text style={{ fontSize: TYPE.control, lineHeight: 18, fontWeight: 500, color: primary ? p.paper : p.charcoal }}>
        {tr(props.label)}
      </Text>
    </View>
  );
}

// 切换主题会重建组件；草稿跟随本次请求，结束后随请求对象释放。
function newDraft(count: number) {
  return {
    active: signal(0),
    drafts: Array.from({ length: count }, () => ({ selected: signal<string[]>([]), custom: signal("") })),
  };
}
const requestDrafts = new WeakMap<TaskDialog, ReturnType<typeof newDraft>>();

function Request(props: { wb: Workbench; p: Palette; request: TaskDialog }) {
  const { wb, p, request } = props;
  const busy = wb.chat.answering;
  const questions = request.kind === "ask" ? request.questions : [];
  const draft = requestDrafts.get(request) ?? newDraft(questions.length);
  requestDrafts.set(request, draft);
  const { active, drafts } = draft;
  const answers = computed(() => drafts.map(({ selected, custom }) => [...selected(), custom().trim()].filter(Boolean)));
  const complete = computed(() => answers().map((values) => values.length > 0 && values.every((s) => s.length <= 500)));
  const disabled = () => busy() || complete().includes(false);
  const heading = { fontSize: TYPE.body, fontWeight: 600, lineHeight: 20, color: p.inkStrong, fontFamily: FONT_SANS } as const;
  const caption = { fontSize: TYPE.caption, lineHeight: 16, color: p.graphite } as const;
  return (
    <View style={{ width: "100%", maxWidth: wb.plugins.active().layout.contentMax, alignSelf: "center", padding: SPACE.md,
      gap: GAP.related, borderRadius: RADIUS.panel, borderWidth: 1, borderColor: p.hairlineStrong, backgroundColor: p.paper }}>
      <If when={questions.length > 1}>
        {() => (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight }}>
            <Each of={questions} key={(_, i) => String(i)}>
              {(question, i) => {
                const current = () => active() === i();
                return (
                  <View role="button" accessible focusable accessibilityLabel={tr("问题 %{number}：%{question}", { number: i() + 1, question: question().question })}
                    accessibilityState={{ selected: current() }} onPress={() => active.set(i())}
                    style={{ flex: 1, minWidth: CONTROL.md * 3, minHeight: CONTROL.sm, flexDirection: "row", alignItems: "center",
                      gap: GAP.tight, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, borderWidth: 1,
                      borderColor: current() ? p.accent : p.hairlineStrong, backgroundColor: current() ? p.ash : p.paper }}
                    hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ borderColor: p.inkStrong, borderWidth: 2 }}>
                    <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{i() + 1}.</Text>
                    <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, numberOfLines: 1, textOverflow: "ellipsis",
                      color: current() ? p.inkStrong : p.slate }}>{question().question}</Text>
                    <If when={complete()[i()]}>{() => <Text style={{ ...caption, color: p.success }}>✓</Text>}</If>
                  </View>
                );
              }}
            </Each>
          </View>
        )}
      </If>
      <If when={questions.length <= 1}>
        {() => <Text style={caption}>{tr(request.kind === "plan" ? "计划确认 · 批准后将替换当前待办并开始执行" : "等待回答 · 请选择或填写答案")}</Text>}
      </If>
      <If when={request.kind === "plan"}>
        {() => {
          if (request.kind !== "plan") return null;
          return (
            <Scroll style={{ maxHeight: 200 }}>
              <View style={{ gap: GAP.related }}>
                <Text style={heading}>{request.title}</Text>
                <Each of={request.steps} key={(_, i) => String(i)}>
                  {(step, i) => (
                    <View style={{ flexDirection: "row", gap: GAP.related }}>
                      <Text style={{ ...caption, lineHeight: 20 }}>{i() + 1}.</Text>
                      <Text style={{ flex: 1, fontSize: TYPE.control, lineHeight: 20, color: p.charcoal }}>{step()}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          );
        }}
      </If>
      <Each of={questions.length ? [active()] : []} key={(index) => String(index)}>
        {(i) => {
          const { custom, selected } = drafts[i()];
          const q = questions[i()];
          return (
            <Scroll style={{ maxHeight: 200 }}>
              <View style={{ gap: GAP.related }}>
                <Text style={heading}>{q.question}{q.multiple ? tr("（多选）") : ""}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                  <Each of={q.options} key={(option) => option}>
                    {(option) => {
                      const checked = () => selected().includes(option());
                      return (
                        <View role="button" accessible focusable accessibilityLabel={option()}
                          onPress={() => {
                            if (busy()) return;
                            if (!q.multiple) custom.set("");
                            selected.set(checked() ? selected().filter((s) => s !== option()) : q.multiple ? [...selected(), option()] : [option()]);
                          }}
                          style={{ maxWidth: "100%", minHeight: CONTROL.sm, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs,
                            justifyContent: "center", borderRadius: RADIUS.control, borderWidth: 1,
                            borderColor: checked() ? p.accent : p.hairlineStrong, backgroundColor: checked() ? p.ash : p.paper }}
                          hoverStyle={{ borderColor: p.charcoal }}>
                          <Text style={{ fontSize: TYPE.control, lineHeight: 18, color: checked() ? p.accent : p.charcoal }}>
                            {checked() ? "✓ " : ""}{option()}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
                <Input accessibilityLabel={tr('回答问题 %{number}', { number: i() + 1 })} placeholder={tr(q.options.length ? "其他答案…" : "填写答案…")}
                  value={custom()} onChange={({ value }) => {
                    if (value.trim() && !q.multiple) selected.set([]);
                    custom.set(value);
                  }}
                  style={{ height: CONTROL.md, borderWidth: 1, borderColor: p.hairline, borderRadius: RADIUS.control,
                    color: p.charcoal, paddingHorizontal: SPACE.sm, backgroundColor: p.paper, fontSize: TYPE.control }} />
                <If when={custom().trim().length > 500}>{() => <Text style={{ ...caption, color: p.danger }}>{tr('答案不能超过 500 字')}</Text>}</If>
              </View>
            </Scroll>
          );
        }}
      </Each>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: GAP.related }}>
        <If when={questions.length > 1}>
          {() => <Text style={{ ...caption, flex: 1 }}>{tr("已答 %{done}/%{total}", { done: complete().filter(Boolean).length, total: questions.length })}</Text>}
        </If>
        <Action p={p} label={request.kind === "plan" ? "暂不执行" : "取消回答"} disabled={busy}
          press={() => void wb.answerDialog(request.id, null)} />
        <Action p={p} label={request.kind === "plan" ? "批准并执行" : "提交回答"} primary disabled={disabled}
          press={() => void wb.answerDialog(request.id, request.kind === "plan" ? true : answers())} />
      </View>
    </View>
  );
}

export function TaskPanel(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const current = computed(() => {
    const req = wb.chat.dialog();
    return req ? [req] : [];
  });
  return (
    <View style={{ flexShrink: 0, paddingHorizontal: LAYOUT.gutter }}>
      <If when={wb.chat.planning() && !current().length}>
        {() => (
          <Text style={{ alignSelf: "center", fontSize: TYPE.caption, lineHeight: 20, color: p.graphite }}>
            {tr('只读规划中 · 发送 /%{command} off 退出', { command: wb.planCommand() ?? "plan" })}
          </Text>
        )}
      </If>
      <Each of={current()} key={(req) => req.id}>
        {(req) => <Request wb={wb} p={p} request={req()} />}
      </Each>
    </View>
  );
}
