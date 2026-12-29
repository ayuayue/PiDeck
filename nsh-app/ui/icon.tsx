import { Icon as NshIcon } from "nsh-icon";
import { BRIGHT_WHITE, DARK, LIGHT, PARCHMENT, type Palette } from "./theme";

/**
 * NSH 图标继承文字颜色，颜色只能由 class 决定。
 * 这里把 Ink Workbench 调色板映射到 nsh.json 里注册的主题颜色类（text-primary 等）。
 */
const FIELD_CLASS: [keyof Palette, string][] = [
  ["ink", "text-primary"],
  ["inkStrong", "text-foreground"],
  ["charcoal", "text-charcoal"],
  ["slate", "text-slate"],
  ["graphite", "text-muted-foreground"],
  ["mist", "text-mist"],
  ["danger", "text-destructive"],
  ["success", "text-success"],
  ["warning", "text-warning"],
  ["statusRunning", "text-warning"],
  ["info", "text-info"],
  ["thinking", "text-thinking"],
  ["brand", "text-brand"],
  ["onBrand", "text-on-brand"],
  ["paper", "text-paper"],
  ["canvas", "text-background"],
];

const COLOR_CLASS: Record<string, string> = {};
for (const palette of [BRIGHT_WHITE, LIGHT, PARCHMENT, DARK]) {
  for (const [field, cls] of FIELD_CLASS) {
    COLOR_CLASS[String(palette[field]).toLowerCase()] = cls;
  }
}
// 反相前景色（主按钮上的图标）：浅色主题白、深色主题近黑。
COLOR_CLASS["#ffffff"] = "text-primary-foreground";
COLOR_CLASS["#121212"] = "text-primary-foreground";
COLOR_CLASS["#141413"] = "text-primary-foreground";

function resolveIconClass(style: any, extra?: string): string | undefined {
  const color = style?.color;
  const colorClass = color ? COLOR_CLASS[String(color).toLowerCase()] ?? "text-foreground" : "";
  const cls = `${colorClass} ${extra ?? ""}`.trim();
  return cls || undefined;
}

function stripIconColor(style: any): any {
  if (!style || !("color" in style)) return style;
  const { color: _color, ...rest } = style;
  return rest;
}

export function Icon(props: {
  icon: any;
  size?: number;
  style?: any;
  class?: string;
}) {
  return (
    <NshIcon
      icon={props.icon}
      size={props.size}
      class={resolveIconClass(props.style, props.class)}
      style={stripIconColor(props.style)}
    />
  );
}