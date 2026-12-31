import { signal, Text, View } from "nsh";
import { Popover } from "nsh/base";
import { Check, ChevronDown, ChevronUp, ListChecks, MessageSquare, Target } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { CONTROL, EASE_OUT, FONT_SANS, GAP, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";
import { tr } from "./i18n";
import type { Workbench } from "./workbench";

const modes = [
  { id: "normal", name: "常规", icon: MessageSquare, hint: "直接处理请求" },
  { id: "plan", name: "计划", icon: ListChecks, hint: "只读分析，批准计划后执行" },
  { id: "goal", name: "目标", icon: Target, hint: "持续推进目标，可随时暂停" },
] as const;

export function ComposerMode(props: { wb: Workbench; p: Palette; compact: boolean; disabled?: boolean }) {
  const { wb, p } = props;
  const open = signal(false);
  const current = () => wb.chat.planning() ? modes[1] : wb.currentGoal()?.status === "active" || wb.currentGoal()?.status === "blocked" ? modes[2] : modes[0];
  const color = () => current().id === "plan" ? p.info : current().id === "goal" ? p.brand : p.slate;
  const row = { flexDirection: "row", alignItems: "center", borderRadius: RADIUS.control, ...EASE_OUT } as const;
  const label = { fontSize: TYPE.caption, fontFamily: FONT_SANS, fontWeight: 500 } as const;
  return (
    <Popover open={open()} placement="top" align="start" offset={SPACE.sm} margin={SPACE.md} closeOnEscape closeOnPressOutside
      onOpenChange={({ open: next }) => open.set(next && !props.disabled && !wb.switchingMode())}
      popupStyle={{ width: LAYOUT.actionMin, backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel, borderCurve: "continuous", boxShadow: p.shadowPopover }}
      trigger={
        <View testID="composer-mode" role="button" accessible focusable accessibilityLabel={tr("切换模式：%{mode}", { mode: tr(current().name) })}
          tooltip={tip(p, wb.switchingMode() ? tr("正在切换模式…") : tr("%{mode}模式 · %{hint}", { mode: tr(current().name), hint: tr(current().hint) }))}
          style={{ ...row, height: CONTROL.sm, flexShrink: 0, gap: GAP.tight, paddingHorizontal: props.compact ? SPACE.sm : SPACE.xs,
            opacity: props.disabled || wb.switchingMode() ? 0.5 : 1, backgroundColor: open() ? p.ashActive : "transparent" }}
          hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
          <Icon icon={current().icon} size={TYPE.control} style={{ color: color() }} />
          <If when={!props.compact}>
            <Text style={{ ...label, color: color() }}>{tr(current().name)}</Text>
            <Icon icon={open() ? ChevronUp : ChevronDown} size={TYPE.micro} style={{ color: p.mist }} />
          </If>
        </View>
      }>
      <View style={{ padding: SPACE.xs }}>
        <Each of={modes} key={mode => mode.id}>
          {(mode) => {
            const unavailable = () => mode().id === "plan" && wb.usesAcp();
            const selected = () => mode().id === current().id;
            return (
              <View role="button" accessible focusable accessibilityLabel={tr("%{mode}模式", { mode: tr(mode().name) })} disabled={unavailable()}
                onPress={() => { if (!unavailable()) { open.set(false); void wb.switchMode(mode().id); } }}
                style={{ ...row, gap: GAP.related, padding: SPACE.sm, backgroundColor: selected() ? p.ash : "transparent" }}
                hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
                <Icon icon={mode().icon} size={TYPE.title} style={{ color: selected() ? color() : p.graphite }} />
                <View style={{ flex: 1, gap: GAP.tight }}>
                  <Text style={{ ...label, color: unavailable() ? p.graphite : p.ink, fontSize: TYPE.control }}>{tr(mode().name)}</Text>
                  <Text style={{ ...label, color: p.graphite }}>{unavailable() ? tr("只读计划仅适用于 pi 会话") : tr(mode().hint)}</Text>
                </View>
                <If when={selected()}><Icon icon={Check} size={TYPE.body} style={{ color: color() }} /></If>
              </View>
            );
          }}
        </Each>
      </View>
    </Popover>
  );
}
