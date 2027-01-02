import { tr } from './i18n';
import { Text, View } from "nsh";
import { Icon } from "./icon";
import { CONTROL, RADIUS, TYPE, EASE_OUT, FONT_SANS, GAP, SPACE, type Palette } from "./theme";

export function inputStyle(p: Palette) {
  return {
    height: CONTROL.md,
    paddingHorizontal: SPACE.sm,
    backgroundColor: p.canvas,
    color: p.charcoal,
    fontSize: TYPE.control,
    lineHeight: 17,
    fontFamily: FONT_SANS,
    placeholderColor: p.graphite,
    caretColor: p.ink,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: RADIUS.control,
  };
}

export function multilineInputStyle(p: Palette, rows = 3) {
  const lineHeight = TYPE.heading;
  return {
    ...inputStyle(p),
    lineHeight,
    height: rows * lineHeight + SPACE.sm * 2 + 2,
    paddingVertical: SPACE.sm,
    flexShrink: 0,
  };
}

export function Btn(props: {
  p: Palette;
  label: string;
  onPress: () => void;
  icon?: any;
  tone?: "primary" | "outline" | "ghost" | "danger";
  disabled?: boolean;
  small?: boolean;
  accessibilityLabel?: string;
  rawLabel?: boolean;
}) {
  const p = props.p;
  const tone = props.tone ?? "outline";
  const solid = tone === "primary";
  const bg = tone === "primary" ? p.brand : tone === "danger" ? p.dangerBg : tone === "ghost" ? "transparent" : p.paper;
  const fg = tone === "primary" ? p.onBrand : tone === "danger" ? p.danger : tone === "ghost" ? p.graphite : p.charcoal;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={props.accessibilityLabel ? tr(props.accessibilityLabel) : (props.rawLabel ? props.label : tr(props.label))}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      hoverStyle={{ backgroundColor: props.disabled ? bg : tone === "primary" ? p.brandHover : tone === "danger" ? p.dangerBg : p.ashHover }}
      focusVisibleStyle={{ borderColor: p.ink }}
      activeStyle={{ backgroundColor: tone === "primary" ? p.brandHover : p.ashActive }}
      style={{
        height: props.small ? CONTROL.sm : CONTROL.md,
        paddingHorizontal: props.small ? SPACE.sm : SPACE.md,
        borderRadius: RADIUS.control,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: GAP.tight,
        backgroundColor: bg,
        borderWidth: 1,
        borderColor: solid || tone === "ghost" || tone === "danger" ? "transparent" : p.hairlineStrong,
        opacity: props.disabled ? 0.45 : 1,
        flexShrink: 0,
        ...EASE_OUT,
      }}
    >
      {props.icon ? <Icon icon={props.icon} size={props.small ? 12 : 13} style={{ color: fg }} /> : null}
      <Text style={{ fontSize: props.small ? TYPE.caption : TYPE.control, lineHeight: props.small ? 15 : 17, fontWeight: 500, color: fg }}>
        {props.rawLabel ? props.label : tr(props.label)}
      </Text>
    </View>
  );
}

export function Row(props: { p: Palette; title: string; desc?: string; children?: any; last?: boolean }) {
  const p = props.p;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.block,
        paddingVertical: SPACE.md,
        paddingHorizontal: SPACE.lg,
        borderTopWidth: props.last ? 0 : 1,
        borderTopColor: p.hairline,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
        <Text style={{ fontSize: TYPE.control, lineHeight: 18, fontWeight: 500, color: p.charcoal, fontFamily: FONT_SANS }}>{tr(props.title)}</Text>
        {props.desc ? <Text style={{ fontSize: TYPE.caption, lineHeight: 17, color: p.graphite, fontFamily: FONT_SANS }}>{tr(props.desc)}</Text> : null}
      </View>
      {props.children ?? null}
    </View>
  );
}

export function Card(props: { p: Palette; children?: any; style?: Record<string, unknown> }) {
  return (
    <View
      style={{
        backgroundColor: props.p.paper,
        borderWidth: 1,
        borderColor: props.p.hairline,
        borderRadius: RADIUS.panel,
        borderCurve: "continuous",
        overflow: "hidden",
        ...(props.style ?? {}),
      }}
    >
      {props.children ?? null}
    </View>
  );
}
