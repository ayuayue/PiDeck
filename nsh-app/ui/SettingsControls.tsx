import { tr } from './i18n';
import { Text, View } from "nsh";
import { Icon } from "./icon";
import { EASE_OUT, FONT_SANS, GAP, SPACE, type Palette } from "./theme";

export function inputStyle(p: Palette) {
  return {
    height: 32,
    paddingHorizontal: SPACE.sm,
    backgroundColor: p.canvas,
    color: p.charcoal,
    fontSize: 12.5,
    lineHeight: 17,
    fontFamily: FONT_SANS,
    placeholderColor: p.mist,
    caretColor: p.ink,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 7,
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
      activeStyle={{ backgroundColor: tone === "primary" ? p.brandHover : p.ashActive }}
      style={{
        height: props.small ? 26 : 32,
        paddingHorizontal: props.small ? SPACE.sm : SPACE.md,
        borderRadius: props.small ? 6 : 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: GAP.tight,
        backgroundColor: bg,
        borderWidth: solid || tone === "ghost" || tone === "danger" ? 0 : 1,
        borderColor: p.hairlineStrong,
        opacity: props.disabled ? 0.45 : 1,
        flexShrink: 0,
        ...EASE_OUT,
      }}
    >
      {props.icon ? <Icon icon={props.icon} size={props.small ? 12 : 13} style={{ color: fg }} /> : null}
      <Text style={{ fontSize: props.small ? 11.5 : 12.5, lineHeight: props.small ? 15 : 17, fontWeight: 500, color: fg }}>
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
        <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: 500, color: p.charcoal, fontFamily: FONT_SANS }}>{tr(props.title)}</Text>
        {props.desc ? <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite, fontFamily: FONT_SANS }}>{tr(props.desc)}</Text> : null}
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
        borderRadius: 12,
        borderCurve: "continuous",
        overflow: "hidden",
        ...(props.style ?? {}),
      }}
    >
      {props.children ?? null}
    </View>
  );
}
