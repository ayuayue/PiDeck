import { Animated, createAnimatedValue, Easing, effect, reduceMotion, Text, View, type Placement } from "nsh";
import { tr } from "./i18n";
import { Tooltip } from "nsh/base";
import { Icon } from "./icon";
import { LoaderCircle as ICON_LOADER } from "nsh-icon-lucide";
import type { Palette } from "./theme";
import { GAP, CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, RADIUS, SPACE, TYPE } from "./theme";

export function tip(
  p: Palette,
  text: string,
  options?: { placement?: Placement; offset?: number; delay?: number },
) {
  const placement = options?.placement;
  const shift =
    placement === "left"
      ? "translateX(3px) scale(0.97)"
      : placement === "right"
        ? "translateX(-3px) scale(0.97)"
        : "translateY(2px) scale(0.96)";
  return (
    <Tooltip
      placement={placement}
      offset={options?.offset}
      delay={options?.delay}
      startingStyle={{ opacity: 0, transform: shift }}
      endingStyle={{ opacity: 0, transform: shift }}
      style={{
        backgroundColor: p.inkStrong,
        borderWidth: 1,
        borderColor: p.hairlineBold,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.xs,
        boxShadow: p.shadowPopover,
        transitionProperty: "opacity, transform",
        transitionDuration: 130,
        transitionTimingFunction: "ease-out",
      }}
    >
      <Text style={{ fontSize: 11, lineHeight: 15, color: p.paper, fontFamily: FONT_SANS }}>{text}</Text>
    </Tooltip>
  );
}

export function onAccent(p: Palette, scheme: "light" | "dark"): string {
  return scheme === "dark" ? "#141413" : "#ffffff";
}

export function IconButton(props: {
  p: Palette;
  icon: any;
  onPress: () => void;
  tooltip?: string;
  size?: number;
  iconSize?: number;
  active?: boolean;
  disabled?: boolean;
  variant?: "ghost" | "outline" | "primary" | "danger" | "paper";
  accessibilityLabel?: string;
}) {
  const p = props.p;
  const size = props.size ?? CONTROL.sm;
  const iconSize = props.iconSize ?? 15;
  const variant = props.variant ?? "ghost";
  const bg =
    variant === "primary"
      ? p.ink
      : variant === "danger"
        ? p.dangerBg
        : variant === "paper"
          ? p.paper
          : variant === "outline"
            ? "transparent"
            : props.active
              ? p.ashActive
              : "transparent";
  const fg =
    variant === "primary"
      ? props.p === undefined
        ? p.paper
        : p.paper
      : variant === "danger"
        ? p.danger
        : props.active
          ? p.ink
          : p.graphite;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={props.accessibilityLabel ?? props.tooltip ?? tr("按钮")}
      tooltip={props.tooltip ? tip(p, props.tooltip) : undefined}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        width: size,
        height: size,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        backgroundColor: bg,
        borderWidth: variant === "outline" ? 1 : 0,
        borderColor: p.hairline,
        opacity: props.disabled ? 0.4 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: props.disabled ? bg : variant === "primary" ? p.slate : p.ashHover }}
      activeStyle={{ backgroundColor: variant === "primary" ? p.charcoal : p.ashActive }}
    >
      <Icon
        icon={props.icon}
        size={iconSize}
        style={{ color: variant === "primary" ? (p.paper === "#ffffff" ? "#ffffff" : "#141413") : fg }}
      />
    </View>
  );
}

export function IconTile(props: {
  p: Palette;
  icon: any;
  tone?: "neutral" | "brand" | "solid";
  size?: number;
  iconSize?: number;
  radius?: number;
  style?: Record<string, unknown>;
}) {
  const p = props.p;
  const size = props.size ?? 30;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: props.radius ?? 9,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.tone === "brand" ? p.brandSoft : props.tone === "solid" ? p.ink : p.ash,
        borderWidth: props.tone === "brand" ? 1 : 0,
        borderColor: p.brandBorder,
        flexShrink: 0,
        ...(props.style ?? {}),
      }}
    >
      <Icon
        icon={props.icon}
        size={props.iconSize ?? 14}
        style={{
          color:
            props.tone === "brand"
              ? p.brand
              : props.tone === "solid"
                ? (p.paper === "#ffffff" ? "#ffffff" : "#141413")
                : p.slate,
        }}
      />
    </View>
  );
}

export function Pill(props: {
  p: Palette;
  children?: any;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger" | "info" | "outline";
  mono?: boolean;
}) {
  const p = props.p;
  const tone = props.tone ?? "neutral";
  const fg =
    tone === "success"
      ? p.success
      : tone === "warning"
        ? p.warning
        : tone === "danger"
          ? p.danger
          : tone === "info"
            ? p.info
            : tone === "accent"
              ? p.ink
              : p.graphite;
  const bg =
    tone === "success"
      ? p.successBg
      : tone === "warning"
        ? p.warningBg
        : tone === "danger"
          ? p.dangerBg
          : tone === "info"
            ? "rgba(29,78,216,0.08)"
            : tone === "accent"
              ? p.accentSoft
              : tone === "outline"
                ? "transparent"
                : p.ash;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.tight,
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.xs,
        borderRadius: RADIUS.pill,
        backgroundColor: bg,
        borderWidth: tone === "outline" ? 1 : 0,
        borderColor: p.hairline,
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          fontSize: TYPE.micro,
          lineHeight: 14,
          fontWeight: 500,
          color: fg,
          fontFamily: props.mono ? FONT_MONO : FONT_SANS,
          numberOfLines: 1,
        }}
      >
        {props.children}
      </Text>
    </View>
  );
}

export function Dot(props: { color: string; size?: number; pulse?: boolean; testID?: string }) {
  const s = props.size ?? 6;
  return (
    <View
      testID={props.testID}
      class={props.pulse ? "animate-pulse" : undefined}
      style={{ width: s, height: s, borderRadius: s, backgroundColor: props.color, flexShrink: 0 }}
    />
  );
}

export function SectionLabel(props: { p: Palette; children?: any; right?: any }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: SPACE.sm, paddingTop: GAP.group, paddingBottom: SPACE.xs }}>
      <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.6, color: props.p.graphite }}>
        {props.children}
      </Text>
      {props.right ?? null}
    </View>
  );
}

export function Kbd(props: { p: Palette; children?: any }) {
  return (
    <View
      style={{
        height: 18,
        paddingHorizontal: SPACE.xs,
        borderRadius: RADIUS.xs,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.p.accentSoft,
        flexShrink: 0,
      }}
    >
      <Text style={{ fontSize: 10, lineHeight: 12, fontWeight: 500, color: props.p.graphite, fontFamily: FONT_MONO }}>
        {props.children}
      </Text>
    </View>
  );
}

export function Spinner(props: { p: Palette; color?: string; size?: number; pendingSend?: boolean }) {
  // 只绑定旋转，避免每次收起加载提示都要释放整组位移、缩放和透明度动画。
  const angle = createAnimatedValue(0);
  effect(() => {
    const reduced = reduceMotion();
    if (reduced && !props.pendingSend) return;
    const spin = Animated.loop(Animated.timing(angle, {
      toValue: 360, duration: reduced ? 2000 : 1000, easing: Easing.linear, frameRate: 30,
    }), { iterations: -1 });
    void spin.start();
    return () => spin.reset();
  });
  return (
    <View style={{ alignItems: "center", justifyContent: "center", transform: [{ rotate: angle }] }}>
      <Icon icon={ICON_LOADER} size={props.size ?? 14} style={{ color: props.color ?? props.p.graphite }} />
    </View>
  );
}

export function Divider(props: { p: Palette; vertical?: boolean; style?: Record<string, unknown> }) {
  return (
    <View
      style={{
        backgroundColor: props.p.hairline,
        ...(props.vertical ? { width: 1, alignSelf: "stretch" } : { height: 1 }),
        ...(props.style ?? {}),
      }}
    />
  );
}